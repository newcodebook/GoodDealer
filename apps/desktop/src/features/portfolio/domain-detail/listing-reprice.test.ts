import type { MarketListing, WorkflowPlanPreview, WorkflowPlanStatus, WorkflowsPort } from "@gooddealer/client-core";
import { describe, expect, it, vi } from "vitest";

import {
  approveReprice,
  currencyForRepriceTargets,
  marketPriceCents,
  parseRepriceCents,
  previewReprice,
  readReprice,
  repriceSettled,
  repriceTargets,
} from "./listing-reprice";

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const STEP_AF = "22222222-2222-4222-8222-222222222222";
const STEP_SH = "33333333-3333-4333-8333-333333333333";
const ITEM_AF = "44444444-4444-4444-8444-444444444444";
const ITEM_SH = "55555555-5555-4555-8555-555555555555";
const OP_ID = "66666666-6666-4666-8666-666666666666";
const CONN_AF = "77777777-7777-4777-8777-777777777777";
const CONN_SH = "88888888-8888-4888-8888-888888888888";
const HASH = "a".repeat(64);
const NOW = "2026-12-12T05:00:00Z";

const market = (
  marketplace: MarketListing["marketplace"],
  connectionId: string,
  amount: string | null,
  actions: MarketListing["actions"],
): MarketListing => ({
  marketplace,
  connectionId,
  listingStatus: "active",
  askingPrice: amount === null ? null : { currency: "USD", amount },
  actions,
});

function samplePreview(): WorkflowPlanPreview {
  return {
    planId: PLAN_ID,
    operationKind: "reprice_listings",
    intentKind: "reprice_listings",
    primaryPlatform: "afternic",
    workflowRiskLevel: "medium",
    riskLevel: "standard",
    planHash: HASH,
    title: "Reprice listings",
    expiresAt: NOW,
    requiredCapabilities: ["afternic:marketplace:write", "spaceship:marketplace:write"],
    steps: [
      {
        stepId: STEP_AF,
        itemId: ITEM_AF,
        dependsOnStepId: null,
        ordinal: 0,
        entityId: "alpha.test",
        connectionId: CONN_AF,
        credentialGeneration: 1,
        platform: "afternic",
        capability: "afternic:marketplace:write",
        actionKind: "reprice_listing",
        stepKind: "marketplace_listing_reprice",
        mode: "automatic",
        blockedReason: null,
        manualInstructionSummary: null,
        oldNameservers: [],
        newNameservers: [],
        migratedRecordCount: 0,
        unmigratedRecordCount: 0,
        sourceObservationMissing: false,
        unmigratedRecordTypes: [],
        unmigratedRecordWarning: null,
      },
      {
        stepId: STEP_SH,
        itemId: ITEM_SH,
        dependsOnStepId: null,
        ordinal: 1,
        entityId: "alpha.test",
        connectionId: CONN_SH,
        credentialGeneration: 1,
        platform: "spaceship",
        capability: "spaceship:marketplace:write",
        actionKind: "reprice_listing",
        stepKind: "marketplace_listing_reprice",
        mode: "automatic",
        blockedReason: null,
        manualInstructionSummary: null,
        oldNameservers: [],
        newNameservers: [],
        migratedRecordCount: 0,
        unmigratedRecordCount: 0,
        sourceObservationMissing: false,
        unmigratedRecordTypes: [],
        unmigratedRecordWarning: null,
      },
    ],
  };
}

function makeWorkflows(planStatus?: WorkflowPlanStatus): WorkflowsPort {
  return {
    readCapabilities: vi.fn(),
    previewPlan: vi.fn(async () => samplePreview()),
    approvePlan: vi.fn(async () => ({
      planId: PLAN_ID,
      operationId: OP_ID,
      approvedOperationId: OP_ID,
      phase: "running" as const,
      manualTasksOpened: 0,
    })),
    readStatus: vi.fn(async () => ({
      schemaVersion: 2 as const,
      plans: planStatus ? [planStatus] : [],
      openManualTasks: [],
      readGeneration: 5,
    })),
    cancelPlan: vi.fn(async () => true),
    recheckManualTask: vi.fn(async () => true),
  };
}

describe("V2 domain detail listing reprice", () => {
  it("targets only markets whose descriptor supports reprice_listing and Host admits change_price", () => {
    const markets = [
      market("afternic", CONN_AF, "1000", ["change_price", "delist_listing"]),
      market("atom", "atom-1", "1000", ["change_price", "delist_listing"]),
      market("sedo", "sedo-1", "1100", ["change_price"]),
      market("spaceship", CONN_SH, "1200", []),
    ];
    expect(repriceTargets(markets)).toEqual([
      { marketplace: "afternic", connectionId: CONN_AF },
      { marketplace: "sedo", connectionId: "sedo-1" },
    ]);
  });

  it("enforces descriptor cent vs whole-dollar granularity", () => {
    const spaceshipOnly = [{ marketplace: "spaceship" as const, connectionId: CONN_SH }];
    const withAfternic = [...spaceshipOnly, { marketplace: "afternic" as const, connectionId: CONN_AF }];
    expect(parseRepriceCents("1,201.5", spaceshipOnly)).toBe(120_150);
    expect(parseRepriceCents("1201.50", withAfternic)).toBeNull();
    expect(parseRepriceCents("1201", withAfternic)).toBe(120_100);
    for (const bad of ["", "0", "-5", "1.234", "abc", "1e3"]) {
      expect(parseRepriceCents(bad, spaceshipOnly)).toBeNull();
    }
    expect(marketPriceCents(market("spaceship", CONN_SH, "1200.5", []))).toBe(120_050);
  });

  it("previews one composite workflow plan, approves once, and maps step reconciliation states", async () => {
    const statusPlan: WorkflowPlanStatus = {
      planId: PLAN_ID,
      operationId: OP_ID,
      intentKind: "reprice_listings",
      operationKind: "reprice_listings",
      primaryPlatform: "afternic",
      workflowRiskLevel: "medium",
      planPhase: "executing",
      operationPhase: "running",
      highRiskAcknowledged: false,
      title: "Reprice listings",
      expiresAt: NOW,
      createdAt: NOW,
      approvedAt: NOW,
      completedAt: null,
      steps: [
        {
          stepId: STEP_AF,
          itemId: ITEM_AF,
          dependsOnStepId: null,
          ordinal: 0,
          entityId: "alpha.test",
          connectionId: CONN_AF,
          platform: "afternic",
          capability: "afternic:marketplace:write",
          stepKind: "marketplace_listing_reprice",
          mode: "automatic",
          effectiveStatus: "waiting_remote",
          reconcileOutcome: null,
          reconcileReason: null,
          blockedReason: null,
          manualInstructionSummary: null,
          oldNameservers: [],
          newNameservers: [],
          migratedRecordCount: 0,
          unmigratedRecordCount: 0,
          sourceObservationMissing: false,
          unmigratedRecordWarning: null,
        },
        {
          stepId: STEP_SH,
          itemId: ITEM_SH,
          dependsOnStepId: null,
          ordinal: 1,
          entityId: "alpha.test",
          connectionId: CONN_SH,
          platform: "spaceship",
          capability: "spaceship:marketplace:write",
          stepKind: "marketplace_listing_reprice",
          mode: "automatic",
          effectiveStatus: "succeeded",
          reconcileOutcome: "matched",
          reconcileReason: null,
          blockedReason: null,
          manualInstructionSummary: null,
          oldNameservers: [],
          newNameservers: [],
          migratedRecordCount: 0,
          unmigratedRecordCount: 0,
          sourceObservationMissing: false,
          unmigratedRecordWarning: null,
        },
      ],
    };
    const workflows = makeWorkflows(statusPlan);
    const ports = { workflows };
    const markets = [
      market("afternic", CONN_AF, "1000", ["change_price"]),
      market("spaceship", CONN_SH, "1200", ["change_price"]),
    ];

    const plans = await previewReprice(
      ports,
      "alpha.test",
      [
        { marketplace: "afternic", connectionId: CONN_AF },
        { marketplace: "spaceship", connectionId: CONN_SH },
      ],
      120_100,
      markets,
    );
    expect(plans.map((p) => [p.marketplace, p.previousCents, p.nextCents, p.state])).toEqual([
      ["afternic", 100_000, 120_100, "preview"],
      ["spaceship", 120_000, 120_100, "preview"],
    ]);

    await approveReprice(ports, plans);
    expect(workflows.approvePlan).toHaveBeenCalledExactlyOnceWith({
      planId: PLAN_ID,
      expectedPlanHash: HASH,
      highRiskAcknowledged: false,
    });

    const read = await readReprice(ports, plans);
    expect(read.map((p) => p.state)).toEqual(["pending", "changed"]);
    expect(repriceSettled(read)).toBe(false);
  });

  it("preserves non-USD currency on single-market Sedo reprice and intersects to USD on multi-market", async () => {
    const sedoEur: MarketListing = {
      marketplace: "sedo",
      connectionId: "sedo-1",
      listingStatus: "active",
      askingPrice: { currency: "EUR", amount: "1100.50" },
      actions: ["change_price"],
    };
    const afUsd = market("afternic", CONN_AF, "1200", ["change_price"]);

    expect(marketPriceCents(sedoEur, "EUR")).toBe(110_050);
    expect(marketPriceCents(sedoEur, "USD")).toBeNull();
    expect(
      currencyForRepriceTargets([{ marketplace: "sedo", connectionId: "sedo-1" }], [sedoEur, afUsd]),
    ).toBe("EUR");
    expect(
      currencyForRepriceTargets(
        [
          { marketplace: "afternic", connectionId: CONN_AF },
          { marketplace: "sedo", connectionId: "sedo-1" },
        ],
        [sedoEur, afUsd],
      ),
    ).toBe("USD");

    const workflows = makeWorkflows();
    const plans = await previewReprice(
      { workflows },
      "alpha.test",
      [{ marketplace: "sedo", connectionId: "sedo-1" }],
      125_000,
      [sedoEur],
    );
    expect(plans[0]?.currency).toBe("EUR");
    expect(plans[0]?.previousCents).toBe(110_050);
    expect(workflows.previewPlan).toHaveBeenCalledWith({
      intent: {
        intentKind: "reprice_listings",
        targets: [
          {
            entityId: "alpha.test",
            targetPlatforms: ["sedo"],
            terms: expect.objectContaining({ currency: "EUR", buyNowCents: 125_000 }),
          },
        ],
      },
    });
  });
});
