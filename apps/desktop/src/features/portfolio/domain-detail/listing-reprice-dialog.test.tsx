// @vitest-environment happy-dom
import type { MarketListing, WorkflowPlanPreview, WorkflowPlanStatus, WorkflowsPort } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ListingRepriceDialog } from "./listing-reprice-dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CONN_SH = "aa000000-0000-4000-8000-000000000001";
const CONN_AF = "aa000000-0000-4000-8000-000000000003";
const PLAN_ID = "aa000000-0000-4000-8000-000000000002";
const STEP_SH = "aa000000-0000-4000-8000-000000000004";
const ITEM_SH = "aa000000-0000-4000-8000-000000000005";
const OP_ID = "aa000000-0000-4000-8000-000000000006";
const HASH = "a".repeat(64);
const NOW = "2026-12-12T05:00:00Z";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const markets: MarketListing[] = [
  { marketplace: "afternic", connectionId: CONN_AF, listingStatus: "active", askingPrice: { currency: "USD", amount: "1201" }, actions: ["change_price"] },
  { marketplace: "spaceship", connectionId: CONN_SH, listingStatus: "active", askingPrice: { currency: "USD", amount: "1200" }, actions: ["change_price", "delist_listing"] },
];

function preview(): WorkflowPlanPreview {
  return {
    planId: PLAN_ID,
    operationKind: "reprice_listings",
    intentKind: "reprice_listings",
    primaryPlatform: "spaceship",
    workflowRiskLevel: "medium",
    riskLevel: "standard",
    planHash: HASH,
    title: "Reprice",
    expiresAt: NOW,
    requiredCapabilities: ["spaceship:marketplace:write"],
    steps: [
      {
        stepId: STEP_SH,
        itemId: ITEM_SH,
        dependsOnStepId: null,
        ordinal: 0,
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

function statusOf(
  effectiveStatus: WorkflowPlanStatus["steps"][number]["effectiveStatus"],
  reconcileOutcome: WorkflowPlanStatus["steps"][number]["reconcileOutcome"] = null,
): WorkflowPlanStatus {
  return {
    planId: PLAN_ID,
    operationId: OP_ID,
    intentKind: "reprice_listings",
    operationKind: "reprice_listings",
    primaryPlatform: "spaceship",
    workflowRiskLevel: "medium",
    planPhase: effectiveStatus === "succeeded" || effectiveStatus === "failed_final" ? "completed" : "executing",
    operationPhase: effectiveStatus === "succeeded" ? "completed" : effectiveStatus === "failed_final" ? "partially_failed" : "running",
    highRiskAcknowledged: false,
    title: "Reprice",
    expiresAt: NOW,
    createdAt: NOW,
    approvedAt: NOW,
    completedAt: null,
    steps: [
      {
        stepId: STEP_SH,
        itemId: ITEM_SH,
        dependsOnStepId: null,
        ordinal: 0,
        entityId: "alpha.test",
        connectionId: CONN_SH,
        platform: "spaceship",
        capability: "spaceship:marketplace:write",
        stepKind: "marketplace_listing_reprice",
        mode: "automatic",
        effectiveStatus,
        reconcileOutcome,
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
}

function makeWorkflowsPort(statusImpl?: () => Promise<WorkflowPlanStatus>): WorkflowsPort {
  return {
    readCapabilities: vi.fn(),
    previewPlan: vi.fn(async () => preview()),
    approvePlan: vi.fn(async () => ({
      planId: PLAN_ID,
      operationId: OP_ID,
      approvedOperationId: OP_ID,
      phase: "running" as const,
      manualTasksOpened: 0,
    })),
    readStatus: vi.fn(async () => ({
      schemaVersion: 2 as const,
      plans: [statusImpl ? await statusImpl() : statusOf("succeeded", "matched")],
      openManualTasks: [],
      readGeneration: 11,
    })),
    cancelPlan: vi.fn(async () => true),
    recheckManualTask: vi.fn(async () => true),
  };
}

const button = (text: string) =>
  [...container.ownerDocument.querySelectorAll("button")].find((node) => node.textContent === text)!;

it("previews only changing markets, approves once, and calls onSettled once done", async () => {
  const workflows = makeWorkflowsPort();
  const onSettled = vi.fn();
  await act(async () =>
    root.render(
      <ListingRepriceDialog
        locale="en-US"
        domain="alpha.test"
        markets={markets}
        scope="all"
        ports={{ workflows }}
        onClose={vi.fn()}
        onSettled={onSettled}
      />,
    ),
  );
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  input.focus();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1201");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());

  expect(workflows.previewPlan).toHaveBeenCalledExactlyOnceWith({
    intent: {
      intentKind: "reprice_listings",
      targets: [
        {
          entityId: "alpha.test",
          targetPlatforms: ["spaceship"],
          terms: expect.objectContaining({ currency: "USD", buyNowCents: 120_100 }),
        },
      ],
    },
  });
  expect(workflows.approvePlan).not.toHaveBeenCalled();

  await act(async () => button("Confirm price change").click());
  expect(workflows.approvePlan).toHaveBeenCalledExactlyOnceWith({
    planId: PLAN_ID,
    expectedPlanHash: HASH,
    highRiskAcknowledged: false,
  });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(900);
  });
  expect(onSettled).toHaveBeenCalledOnce();
  expect(container.ownerDocument.body.textContent).toContain("Changed");
});

it("refuses fractional cents when an Afternic listing is targeted", async () => {
  const workflows = makeWorkflowsPort();
  await act(async () =>
    root.render(
      <ListingRepriceDialog
        locale="en-US"
        domain="alpha.test"
        markets={markets}
        scope="all"
        ports={{ workflows }}
        onClose={vi.fn()}
        onSettled={vi.fn()}
      />,
    ),
  );
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1205.50");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  expect(workflows.previewPlan).not.toHaveBeenCalled();
  expect(container.ownerDocument.body.textContent).toContain("Afternic takes whole-dollar prices only");
});

it("updates immediately and coalesces bursts on onWorkspaceUpdated", async () => {
  let stepStatus: "running" | "succeeded" = "running";
  let listener: (() => void) | null = null;
  let resolveSlowRead: (() => void) | null = null;
  let holdNextRead = false;

  const workflows = makeWorkflowsPort(async () => {
    const capturedStatus = stepStatus;
    if (holdNextRead) {
      holdNextRead = false;
      await new Promise<void>((resolve) => {
        resolveSlowRead = resolve;
      });
    }
    return statusOf(capturedStatus, capturedStatus === "succeeded" ? "matched" : null);
  });

  const onWorkspaceUpdated = vi.fn(async (cb: () => void) => {
    listener = cb;
    return () => {
      if (listener === cb) listener = null;
    };
  });
  const onSettled = vi.fn();

  await act(async () =>
    root.render(
      <ListingRepriceDialog
        locale="en-US"
        domain="alpha.test"
        markets={[markets[1]!]}
        scope="all"
        ports={{ workflows, onWorkspaceUpdated }}
        onClose={vi.fn()}
        onSettled={onSettled}
      />,
    ),
  );
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1201");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  await act(async () => button("Confirm price change").click());

  holdNextRead = true;
  await act(async () => {
    listener?.();
    await Promise.resolve();
    stepStatus = "succeeded";
    listener?.();
    listener?.();
    await Promise.resolve();
  });
  expect(workflows.readStatus).toHaveBeenCalledTimes(1);

  await act(async () => {
    resolveSlowRead?.();
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  });
  expect(workflows.readStatus).toHaveBeenCalledTimes(2);
  expect(onSettled).toHaveBeenCalledOnce();
  expect(container.ownerDocument.body.textContent).toContain("Every market has a final result");
});

it("preserves Sedo EUR currency with € prefix and previews EUR terms", async () => {
  const sedoEur: MarketListing = {
    marketplace: "sedo",
    connectionId: "aa000000-0000-4000-8000-000000000009",
    listingStatus: "active",
    askingPrice: { currency: "EUR", amount: "1100.50" },
    actions: ["change_price"],
  };
  const workflows = makeWorkflowsPort();
  await act(async () =>
    root.render(
      <ListingRepriceDialog
        locale="en-US"
        domain="alpha.test"
        markets={[sedoEur]}
        scope={`sedo:${sedoEur.connectionId}`}
        ports={{ workflows }}
        onClose={vi.fn()}
        onSettled={vi.fn()}
      />,
    ),
  );
  expect(container.ownerDocument.body.textContent).toContain("€");
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1250");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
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
