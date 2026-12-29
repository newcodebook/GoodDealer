import {
  marketplaceCapabilityDescriptors,
  type CanonicalDomainName,
  type ImplementedProviderPlatform,
  type MarketListing,
  type MarketplaceCapabilityDescriptor,
  type MarketplaceCurrency,
  type WorkflowsPort,
  type WorkflowStepStatus,
} from "@gooddealer/client-core";

/** V2 reprice orchestration over the attribute-driven `WorkflowsPort` (ADR-0036). */
export interface ListingRepricePorts {
  readonly workflows: WorkflowsPort;
  readonly onWorkspaceUpdated?: ((listener: () => void) => Promise<() => void>) | undefined;
}

export interface RepriceTarget {
  readonly marketplace: ImplementedProviderPlatform;
  readonly connectionId: string;
}

/** `all` sets one price on every market that admits it; a `repriceKey` changes that market alone. */
export type RepriceScope = "all" | string;

/** One market listing's identity: a domain can be listed on one market through two connections. */
export const repriceKey = (target: { readonly marketplace: string; readonly connectionId: string }) =>
  `${target.marketplace}:${target.connectionId}`;

export type RepriceItemState = "preview" | "pending" | "changed" | "refused" | "unconfirmed" | "expired";

export interface RepricePlan extends RepriceTarget {
  readonly ref: string;
  readonly hash: string;
  readonly currency: MarketplaceCurrency;
  /** Exact cents in `currency` the market held when the plan was previewed; null when absent or another currency. */
  readonly previousCents: number | null;
  readonly nextCents: number;
  readonly state: RepriceItemState;
  readonly highRisk?: boolean;
}

function repriceSupportedPlatforms(
  descriptors: readonly MarketplaceCapabilityDescriptor[] = marketplaceCapabilityDescriptors,
): ReadonlySet<string> {
  return new Set(
    descriptors
      .filter((entry) => entry.supportedActions.includes("reprice_listing"))
      .map((entry) => entry.platform),
  );
}

/** The markets of a detail read whose price the Host admits a change on via V2 descriptors. */
export function repriceTargets(
  markets: readonly MarketListing[],
  descriptors: readonly MarketplaceCapabilityDescriptor[] = marketplaceCapabilityDescriptors,
): readonly RepriceTarget[] {
  const supported = repriceSupportedPlatforms(descriptors);
  return markets.flatMap((market) =>
    market.actions.includes("change_price") && supported.has(market.marketplace)
      ? [{ marketplace: market.marketplace as ImplementedProviderPlatform, connectionId: market.connectionId }]
      : [],
  );
}

/**
 * Exact USD cents from user input, or null. Rejects fractional cents when any targeted marketplace
 * descriptor requires whole dollars rather than silently rounding.
 */
export function parseRepriceCents(
  input: string,
  targets: readonly RepriceTarget[],
  descriptors: readonly MarketplaceCapabilityDescriptor[] = marketplaceCapabilityDescriptors,
): number | null {
  const match = /^([0-9]{1,12})(?:\.([0-9]{1,2}))?$/u.exec(input.trim().replace(/,/gu, ""));
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (cents < 1 || !Number.isSafeInteger(cents)) return null;
  if (cents % 100 !== 0) {
    const wholeDollarRequired = targets.some((target) => {
      const descriptor = descriptors.find((entry) => entry.platform === target.marketplace);
      return descriptor !== undefined && !descriptor.supportsDecimalCents;
    });
    if (wholeDollarRequired) return null;
  }
  return cents;
}

const allMarketplaceCurrencies: readonly MarketplaceCurrency[] = ["USD", "EUR", "GBP", "CNY"];

function isMarketplaceCurrency(value: string | undefined): value is MarketplaceCurrency {
  return value === "USD" || value === "EUR" || value === "GBP" || value === "CNY";
}

/**
 * Resolves the currency for a reprice submission:
 * - Single-target reprice preserves the market's existing currency when admitted by its descriptor.
 * - Multi-target reprice preserves a uniform admitted currency if all chosen markets share it, else intersects (`USD` preferred).
 */
export function currencyForRepriceTargets(
  targets: readonly RepriceTarget[],
  markets: readonly MarketListing[],
  descriptors: readonly MarketplaceCapabilityDescriptor[] = marketplaceCapabilityDescriptors,
): MarketplaceCurrency {
  if (targets.length === 0) return "USD";
  const intersected = allMarketplaceCurrencies.filter((code) =>
    targets.every((target) => {
      const desc = descriptors.find((entry) => entry.platform === target.marketplace);
      return desc !== undefined && desc.supportedCurrencies.includes(code);
    }),
  );
  const allowed: readonly MarketplaceCurrency[] = intersected.length > 0 ? intersected : ["USD"];
  const marketCurrencies = targets.map(
    (target) => markets.find((m) => repriceKey(m) === repriceKey(target))?.askingPrice?.currency,
  );
  if (targets.length === 1) {
    const existing = marketCurrencies[0];
    return isMarketplaceCurrency(existing) && allowed.includes(existing)
      ? existing
      : (allowed[0] ?? "USD");
  }
  const first = marketCurrencies[0];
  if (
    isMarketplaceCurrency(first) &&
    allowed.includes(first) &&
    marketCurrencies.every((item) => item === first)
  ) {
    return first;
  }
  return allowed.includes("USD") ? "USD" : (allowed[0] ?? "USD");
}

/** Exact cents of a market price in `expectedCurrency`; null for no price or another currency. */
export function marketPriceCents(
  market: MarketListing | undefined,
  expectedCurrency: MarketplaceCurrency = "USD",
): number | null {
  const price = market?.askingPrice;
  if (!price || price.currency !== expectedCurrency) return null;
  const [whole = "0", fraction = ""] = price.amount.split(".");
  if (fraction.replace(/0+$/u, "").length > 2) return null;
  return Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
}

function stepToItemState(planPhase: string, step: WorkflowStepStatus | undefined): RepriceItemState {
  if (planPhase === "expired") return "expired";
  if (!step) return planPhase === "cancelled" ? "refused" : "pending";
  switch (step.effectiveStatus) {
    case "succeeded":
      return "changed";
    case "outcome_unknown":
    case "manual_action_required":
      return "unconfirmed";
    case "blocked":
    case "failed_final":
    case "cancelled":
    case "rolled_back":
      return step.reconcileOutcome === "absent" ? "unconfirmed" : "refused";
    default:
      return "pending";
  }
}

/** Previews one composite V2 `reprice_listings` plan for all chosen targets. */
export async function previewReprice(
  ports: ListingRepricePorts,
  domain: CanonicalDomainName,
  targets: readonly RepriceTarget[],
  cents: number,
  markets: readonly MarketListing[] = [],
  currency?: MarketplaceCurrency,
): Promise<readonly RepricePlan[]> {
  if (targets.length === 0) return [];
  const resolvedCurrency = currency ?? currencyForRepriceTargets(targets, markets);
  const targetPlatforms = [...new Set(targets.map((item) => item.marketplace))];
  const preview = await ports.workflows.previewPlan({
    intent: {
      intentKind: "reprice_listings",
      targets: [
        {
          entityId: domain,
          targetPlatforms,
          terms: {
            currency: resolvedCurrency,
            buyNowCents: cents,
            floorPriceCents: null,
            minOfferCents: null,
            autoAcceptCents: null,
            hidden: null,
            leaseToOwn: null,
            leaseMaxMonths: null,
            forSale: null,
            disclosureAccepted: false,
          },
        },
      ],
    },
  });

  const prevCentsFor = (target: RepriceTarget) => {
    const matched = markets.find((m) => repriceKey(m) === repriceKey(target));
    return marketPriceCents(matched, resolvedCurrency);
  };

  return targets.map((target) => {
    const step =
      preview.steps.find(
        (s) => s.platform === target.marketplace && (s.connectionId === null || s.connectionId === target.connectionId),
      ) ?? preview.steps.find((s) => s.platform === target.marketplace);
    return {
      ...target,
      ref: preview.planId,
      hash: preview.planHash,
      currency: resolvedCurrency,
      previousCents: prevCentsFor(target),
      nextCents: cents,
      state: step?.mode === "blocked" ? "refused" : "preview",
      highRisk: preview.workflowRiskLevel === "high",
    };
  });
}

/** Approves each unique previewed workflow plan once. */
export async function approveReprice(ports: ListingRepricePorts, plans: readonly RepricePlan[]): Promise<void> {
  const seenPlanIds = new Set<string>();
  const uniquePlans: RepricePlan[] = [];
  for (const plan of plans) {
    if (!seenPlanIds.has(plan.ref)) {
      seenPlanIds.add(plan.ref);
      uniquePlans.push(plan);
    }
  }
  const results = await Promise.allSettled(
    uniquePlans.map((plan) =>
      ports.workflows.approvePlan({
        planId: plan.ref,
        expectedPlanHash: plan.hash,
        highRiskAcknowledged: Boolean(plan.highRisk),
      }),
    ),
  );
  if (results.some((result) => result.status === "rejected")) {
    throw new Error("a listing price approval failed");
  }
}

/** Reads each workflow plan's current status back from `workflows.readStatus`. */
export async function readReprice(
  ports: ListingRepricePorts,
  plans: readonly RepricePlan[],
): Promise<readonly RepricePlan[]> {
  const uniquePlanIds = [...new Set(plans.map((plan) => plan.ref))];
  const statusMap = new Map<string, Awaited<ReturnType<WorkflowsPort["readStatus"]>>["plans"][number]>();
  await Promise.all(
    uniquePlanIds.map(async (planId) => {
      const res = await ports.workflows.readStatus({ planId });
      const found = res.plans.find((entry) => entry.planId === planId);
      if (found) statusMap.set(planId, found);
    }),
  );

  return plans.map((plan) => {
    const status = statusMap.get(plan.ref);
    if (!status) return plan;
    const step =
      status.steps.find(
        (s) => s.platform === plan.marketplace && (s.connectionId === null || s.connectionId === plan.connectionId),
      ) ?? status.steps.find((s) => s.platform === plan.marketplace);
    return {
      ...plan,
      state: stepToItemState(status.planPhase, step),
    };
  });
}

export const repriceSettled = (plans: readonly RepricePlan[]) =>
  plans.every((plan) => plan.state !== "pending" && plan.state !== "preview");
