import type {
  AfternicListingWritePlan,
  AfternicListingWritePort,
  CanonicalDomainName,
  MarketListing,
  SellerHubBinPricePlan,
  SellerHubBinPricePort,
  SellerHubPort,
} from "@gooddealer/client-core";

/**
 * Changes one domain's listing price on the markets the person picks, from domain detail. Each
 * market keeps its own plan flow (preview against the observing connection, one approval, Host
 * dispatch, exact read-back); this module only fans one price out to those flows and reads their
 * outcome back, so detail never writes a price the batch flows would refuse.
 */
export interface ListingRepricePorts {
  readonly sellerhub?: SellerHubPort | undefined;
  readonly sellerhubBinPrice?: SellerHubBinPricePort | undefined;
  readonly afternicListingWrite?: AfternicListingWritePort | undefined;
  readonly onWorkspaceUpdated?: ((listener: () => void) => Promise<() => void>) | undefined;
}

/** Markets whose price write the Desktop runs; the Host's `change_price` action names the rest out. */
export type RepriceMarket = "spaceship" | "afternic";

export interface RepriceTarget {
  readonly marketplace: RepriceMarket;
  readonly connectionId: string;
}

/** `all` sets one price on every market that admits it; a `repriceKey` changes that market alone. */
export type RepriceScope = "all" | string;

/** One market listing's identity: a domain can be listed on one market through two connections. */
export const repriceKey = (target: { readonly marketplace: string; readonly connectionId: string }) => `${target.marketplace}:${target.connectionId}`;

export type RepriceItemState = "preview" | "pending" | "changed" | "refused" | "unconfirmed" | "expired";

export interface RepricePlan extends RepriceTarget {
  readonly ref: string;
  readonly hash: string;
  /** Exact USD cents the market held when the plan was previewed; null when it had no price. */
  readonly previousCents: number | null;
  readonly nextCents: number;
  readonly state: RepriceItemState;
}

const repriceMarkets: readonly string[] = ["spaceship", "afternic"] satisfies readonly RepriceMarket[];

/** The markets of a detail read whose price the Host admits a change on now. */
export function repriceTargets(markets: readonly MarketListing[]): readonly RepriceTarget[] {
  return markets.flatMap((market) => market.actions.includes("change_price") && repriceMarkets.includes(market.marketplace)
    ? [{ marketplace: market.marketplace as RepriceMarket, connectionId: market.connectionId }]
    : []);
}

/**
 * Exact USD cents from the person's input, or null. Afternic takes whole dollars only, so a price
 * with cents is refused whenever an Afternic listing is among the targets rather than rounded.
 */
export function parseRepriceCents(input: string, targets: readonly RepriceTarget[]): number | null {
  const match = /^([0-9]{1,12})(?:\.([0-9]{1,2}))?$/u.exec(input.trim().replace(/,/gu, ""));
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (cents < 1 || !Number.isSafeInteger(cents)) return null;
  if (cents % 100 !== 0 && targets.some((target) => target.marketplace === "afternic")) return null;
  return cents;
}

/** Exact cents of a USD market price; null for no price or another currency. */
export function marketPriceCents(market: MarketListing | undefined): number | null {
  const price = market?.askingPrice;
  if (!price || price.currency !== "USD") return null;
  const [whole = "0", fraction = ""] = price.amount.split(".");
  if (fraction.replace(/0+$/u, "").length > 2) return null;
  return Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
}

const sellerHubState = (plan: SellerHubBinPricePlan): RepriceItemState => {
  if (plan.state === "expired") return "expired";
  const item = plan.items[0];
  if (item === undefined || item.state === "preview") return "preview";
  if (item.state === "changed") return "changed";
  if (item.state === "refused") {
    return item.reason === "reconciliation_expired" ? "unconfirmed" : "refused";
  }
  return "pending";
};

const afternicState = (plan: AfternicListingWritePlan): RepriceItemState => {
  if (plan.state === "expired") return "expired";
  const item = plan.items[0];
  return item === undefined || item.state === "preview" ? "preview"
    : item.state === "applied" ? "changed" : item.state === "conflict" ? "refused" : "pending";
};

const fromSellerHub = (target: RepriceTarget, plan: SellerHubBinPricePlan): RepricePlan => ({
  ...target, ref: plan.planId, hash: plan.planHash,
  previousCents: plan.items[0]?.previousPriceCents ?? null, nextCents: plan.items[0]?.priceCents ?? 0, state: sellerHubState(plan),
});

const fromAfternic = (target: RepriceTarget, plan: AfternicListingWritePlan, nextCents: number): RepricePlan => {
  const before = plan.items[0]?.before?.buynowPriceMicroUsd ?? null;
  return {
    ...target, ref: plan.planRef, hash: plan.planHash,
    previousCents: before === null ? null : before / 10_000, nextCents, state: afternicState(plan),
  };
};

/** Previews the price on every target; nothing is written until `approveReprice`. */
export async function previewReprice(
  ports: ListingRepricePorts,
  domain: CanonicalDomainName,
  targets: readonly RepriceTarget[],
  cents: number,
): Promise<readonly RepricePlan[]> {
  return Promise.all(targets.map(async (target) => {
    if (target.marketplace === "spaceship") {
      if (!ports.sellerhubBinPrice) throw new TypeError("SellerHub price writes are unavailable");
      const plan = await ports.sellerhubBinPrice.preview({
        schemaVersion: 1, connectionId: target.connectionId, items: [{ domain, priceCents: cents }],
      });
      return fromSellerHub(target, plan);
    }
    if (!ports.afternicListingWrite) throw new TypeError("Afternic listing writes are unavailable");
    const plan = await ports.afternicListingWrite.preview({
      schemaVersion: 1, connectionId: target.connectionId, action: "update",
      items: [{ domain, patch: { buynowPriceMicroUsd: cents * 10_000 } }],
    });
    return fromAfternic(target, plan, cents);
  }));
}

/** Approves every previewed plan exactly as previewed. */
export async function approveReprice(ports: ListingRepricePorts, plans: readonly RepricePlan[]): Promise<void> {
  // One market refusing must not stop the others: every approval is attempted, then any failure
  // is reported so the person rereads the markets instead of assuming all moved.
  const results = await Promise.allSettled(plans.map(async (plan) => {
    if (plan.marketplace === "spaceship") {
      if (!ports.sellerhubBinPrice) throw new TypeError("SellerHub price writes are unavailable");
      await ports.sellerhubBinPrice.approve({ schemaVersion: 1, planId: plan.ref, planHash: plan.hash });
    } else {
      if (!ports.afternicListingWrite) throw new TypeError("Afternic listing writes are unavailable");
      await ports.afternicListingWrite.approve({ schemaVersion: 1, planRef: plan.ref, planHash: plan.hash });
    }
  }));
  if (results.some((result) => result.status === "rejected")) throw new Error("a listing price approval failed");
}

/** Reads each plan's current outcome back from its market's Host status. */
export async function readReprice(ports: ListingRepricePorts, plans: readonly RepricePlan[]): Promise<readonly RepricePlan[]> {
  return Promise.all(plans.map(async (plan) => {
    if (plan.marketplace === "spaceship") {
      const status = await ports.sellerhubBinPrice?.status({ schemaVersion: 1, planId: plan.ref });
      return status?.plan?.planId === plan.ref ? { ...fromSellerHub(plan, status.plan), previousCents: plan.previousCents } : plan;
    }
    const status = await ports.afternicListingWrite?.status({ schemaVersion: 1, planRef: plan.ref });
    return status?.detail?.planRef === plan.ref ? { ...fromAfternic(plan, status.detail, plan.nextCents), previousCents: plan.previousCents } : plan;
  }));
}

export const repriceSettled = (plans: readonly RepricePlan[]) => plans.every((plan) => plan.state !== "pending" && plan.state !== "preview");

/** True when a settled SellerHub change still has its post-write inventory scan pending commit. */
export async function repriceSyncing(
  ports: ListingRepricePorts,
  plans: readonly RepricePlan[],
): Promise<boolean> {
  const changedIds = new Set(
    plans
      .filter((plan) => plan.marketplace === "spaceship" && plan.state === "changed")
      .map((plan) => plan.connectionId),
  );
  if (changedIds.size === 0 || ports.sellerhub === undefined) return false;
  try {
    const status = await ports.sellerhub.status();
    return status.connections.some((connection) => changedIds.has(connection.connectionId) && connection.scanPending);
  } catch {
    return false;
  }
}
