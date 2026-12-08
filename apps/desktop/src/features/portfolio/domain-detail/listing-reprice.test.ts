import type { AfternicListingWritePort, MarketListing, SellerHubBinPricePort, SellerHubPort } from "@gooddealer/client-core";
import { describe, expect, it, vi } from "vitest";

import {
  approveReprice, marketPriceCents, parseRepriceCents, previewReprice, readReprice, repriceSettled, repriceSyncing, repriceTargets,
} from "./listing-reprice";

const planId = "11111111-1111-4111-8111-111111111111";
const planRef = "22222222-2222-4222-8222-222222222222";
const hash = "a".repeat(64);
const spaceship = "33333333-3333-4333-8333-333333333333";
const afternic = "44444444-4444-4444-8444-444444444444";

const market = (marketplace: MarketListing["marketplace"], connectionId: string, amount: string | null, actions: MarketListing["actions"]): MarketListing => ({
  marketplace, connectionId, listingStatus: "active", askingPrice: amount === null ? null : { currency: "USD", amount }, actions,
});

function sellerHub(state: "preview" | "queued" | "changed") {
  const plan = {
    schemaVersion: 1 as const, planId, connectionId: spaceship, connectionLabel: "Spaceship",
    state: state === "preview" ? "awaiting_approval" as const : state === "queued" ? "executing" as const : "completed" as const,
    planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
    items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state, reason: null, retryAt: null }],
  };
  return {
    preview: vi.fn<SellerHubBinPricePort["preview"]>(async () => plan),
    approve: vi.fn<SellerHubBinPricePort["approve"]>(async () => ({ schemaVersion: 1, operationId: planId })),
    status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan })),
  } satisfies SellerHubBinPricePort;
}

describe("Domain detail listing reprice", () => {
  it("targets only markets whose price change the Host admits", () => {
    const markets = [
      market("afternic", afternic, "1000", ["change_price", "delist_listing"]),
      market("atom", "atom-1", "1000", ["delist_listing"]),
      market("spaceship", spaceship, "1200", []),
    ];
    expect(repriceTargets(markets)).toEqual([{ marketplace: "afternic", connectionId: afternic }]);
  });

  it("parses exact cents and refuses cents when Afternic is a target", () => {
    const spaceshipOnly = [{ marketplace: "spaceship" as const, connectionId: spaceship }];
    const withAfternic = [...spaceshipOnly, { marketplace: "afternic" as const, connectionId: afternic }];
    expect(parseRepriceCents("1,201.5", spaceshipOnly)).toBe(120_150);
    expect(parseRepriceCents("1201.50", withAfternic)).toBeNull();
    expect(parseRepriceCents("1201", withAfternic)).toBe(120_100);
    for (const bad of ["", "0", "-5", "1.234", "abc", "1e3"]) expect(parseRepriceCents(bad, spaceshipOnly)).toBeNull();
    expect(marketPriceCents(market("spaceship", spaceship, "1200.5", []))).toBe(120_050);
    expect(marketPriceCents({ ...market("spaceship", spaceship, null, []), askingPrice: { currency: "EUR", amount: "5" } })).toBeNull();
  });

  it("previews each market on its own connection, approves exactly the preview and reads results back", async () => {
    const sellerhubBinPrice = sellerHub("preview");
    const afternicPlan = {
      schemaVersion: 1 as const, planRef, planHash: hash, action: "update" as const, connectionLabel: "Afternic",
      createdAt: "2026-11-25T00:00:00Z", expiresAt: "2026-11-26T00:00:00Z", approvedAt: null, state: "awaiting_approval" as const,
      items: [{
        domain: "alpha.test", changes: { buynowPriceMicroUsd: 1_201_000_000 }, fieldsMatched: false, state: "preview" as const, reason: null, retryAt: null, latest: null,
        before: { providerStatus: "ACTIVE" as const, buynowPriceMicroUsd: 1_000_000_000, floorPriceMicroUsd: null, minbidPriceMicroUsd: null, hidden: false, observedAt: "2026-11-24T00:00:00Z" },
      }],
    };
    const afternicListingWrite = {
      preview: vi.fn<AfternicListingWritePort["preview"]>(async () => afternicPlan),
      approve: vi.fn<AfternicListingWritePort["approve"]>(async () => afternicPlan),
      status: vi.fn<AfternicListingWritePort["status"]>(async () => ({
        schemaVersion: 1, controlledAcceptance: null, writeQualified: true, writeEntitled: true, executionAvailable: true, plans: [], detail: null,
      })),
    } satisfies AfternicListingWritePort;
    const ports = { sellerhubBinPrice, afternicListingWrite };
    const plans = await previewReprice(ports, "alpha.test", [
      { marketplace: "afternic", connectionId: afternic }, { marketplace: "spaceship", connectionId: spaceship },
    ], 120_100);

    expect(afternicListingWrite.preview).toHaveBeenCalledWith({
      schemaVersion: 1, connectionId: afternic, action: "update", items: [{ domain: "alpha.test", patch: { buynowPriceMicroUsd: 1_201_000_000 } }],
    });
    expect(sellerhubBinPrice.preview).toHaveBeenCalledWith({ schemaVersion: 1, connectionId: spaceship, items: [{ domain: "alpha.test", priceCents: 120_100 }] });
    expect(plans.map((plan) => [plan.marketplace, plan.previousCents, plan.nextCents, plan.state])).toEqual([
      ["afternic", 100_000, 120_100, "preview"], ["spaceship", 120_000, 120_100, "preview"],
    ]);
    expect(sellerhubBinPrice.approve).not.toHaveBeenCalled();

    await approveReprice(ports, plans);
    expect(afternicListingWrite.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planRef, planHash: hash });
    expect(sellerhubBinPrice.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId, planHash: hash });

    // A status that does not name the plan keeps the last known state; a changed item settles it.
    sellerhubBinPrice.status.mockImplementation(async () => ({
      schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: (await sellerHub("changed").status({ schemaVersion: 1, planId })).plan,
    }));
    const read = await readReprice(ports, plans);
    expect(read.map((plan) => plan.state)).toEqual(["preview", "changed"]);
    expect(repriceSettled(read)).toBe(false);
  });

  it("attempts every approval and reports a failure instead of stopping at the first", async () => {
    const sellerhubBinPrice = sellerHub("preview");
    sellerhubBinPrice.approve.mockRejectedValueOnce(new Error("lost reply"));
    const afternicListingWrite = { preview: vi.fn(), approve: vi.fn(async () => { throw new Error("refused"); }), status: vi.fn() };
    const plans = [
      { marketplace: "spaceship" as const, connectionId: spaceship, ref: planId, hash, previousCents: 1, nextCents: 2, state: "preview" as const },
      { marketplace: "afternic" as const, connectionId: afternic, ref: planRef, hash, previousCents: 100, nextCents: 200, state: "preview" as const },
    ];
    await expect(approveReprice({ sellerhubBinPrice, afternicListingWrite }, plans)).rejects.toThrow();
    expect(sellerhubBinPrice.approve).toHaveBeenCalledOnce();
    expect(afternicListingWrite.approve).toHaveBeenCalledOnce();
  });

  it("checks whether a settled SellerHub BIN write still awaits follow-up inventory scan", async () => {
    const changedPlan = [{
      marketplace: "spaceship" as const, connectionId: spaceship, ref: planId, hash, previousCents: 100, nextCents: 200, state: "changed" as const,
    }];
    const refusedPlan = [{ ...changedPlan[0]!, state: "refused" as const }];
    const sellerhubPending: SellerHubPort = {
      status: vi.fn(async () => ({
        schemaVersion: 1 as const, observeQualified: true, observeEntitled: true, capturable: true,
        laneState: "ready" as const, lastOperation: null,
        connections: [{ connectionId: spaceship, displayLabel: "Spaceship", state: "active" as const, scanPending: true, lastScan: null }],
      })),
      submit: vi.fn(),
    };
    const sellerhubDone: SellerHubPort = {
      status: vi.fn(async () => ({
        schemaVersion: 1 as const, observeQualified: true, observeEntitled: true, capturable: true,
        laneState: "ready" as const, lastOperation: null,
        connections: [{ connectionId: spaceship, displayLabel: "Spaceship", state: "active" as const, scanPending: false, lastScan: null }],
      })),
      submit: vi.fn(),
    };
    const sellerhubFailing: SellerHubPort = { status: vi.fn(async () => { throw new Error("offline"); }), submit: vi.fn() };

    expect(await repriceSyncing({ sellerhub: sellerhubPending }, changedPlan)).toBe(true);
    expect(await repriceSyncing({ sellerhub: sellerhubDone }, changedPlan)).toBe(false);
    expect(await repriceSyncing({ sellerhub: sellerhubPending }, refusedPlan)).toBe(false);
    expect(await repriceSyncing({}, changedPlan)).toBe(false);
    expect(await repriceSyncing({ sellerhub: sellerhubFailing }, changedPlan)).toBe(false);
  });
});
