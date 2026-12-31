import { marketplaceCapabilityDescriptors } from "@gooddealer/client-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { createWorkflowsPort } from "./workflows";

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const STEP_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const OP_ID = "44444444-4444-4444-8444-444444444444";
const TASK_ID = "55555555-5555-4555-8555-555555555555";
const CONN_ID = "66666666-6666-4666-8666-666666666666";
const HASH = "c".repeat(64);
const NOW = "2026-12-12T05:00:00Z";

describe("Desktop Tauri V2 workflows adapter", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("invokes all 6 workflow commands with bounded raw JSON payloads and strict response validation", async () => {
    const port = createWorkflowsPort();

    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      marketplaces: [...marketplaceCapabilityDescriptors],
      dnsProviders: [],
      registrarNameservers: [],
    });
    const caps = await port.readCapabilities();
    expect(caps.marketplaces.length).toBeGreaterThanOrEqual(4);
    expect(invokeMock).toHaveBeenCalledWith("workflow_capabilities_read");

    const intent = {
      intentKind: "reactivate_ownership_review" as const,
      entityIds: ["biteyou.com"],
      targetPlatforms: ["afternic" as const],
    };
    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      preview: {
        planId: PLAN_ID,
        operationKind: "reactivate_ownership_review",
        intentKind: "reactivate_ownership_review",
        primaryPlatform: "afternic",
        workflowRiskLevel: "low",
        riskLevel: "standard",
        planHash: HASH,
        title: "Reactivate ownership review",
        expiresAt: NOW,
        requiredCapabilities: ["afternic:marketplace:write"],
        steps: [
          {
            stepId: STEP_ID,
            itemId: ITEM_ID,
            dependsOnStepId: null,
            ordinal: 0,
            entityId: "biteyou.com",
            connectionId: CONN_ID,
            credentialGeneration: 1,
            platform: "afternic",
            capability: "afternic:marketplace:write",
            actionKind: "reactivate_ownership_review",
            stepKind: "marketplace_ownership_review_reactivate",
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
      },
    });
    const preview = await port.previewPlan({ intent, expiresInSeconds: 600 });
    expect(preview.planId).toBe(PLAN_ID);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "workflow_plan_preview",
      new TextEncoder().encode(JSON.stringify({ schemaVersion: 2, expiresInSeconds: 600, intent })),
    );

    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      receipt: {
        planId: PLAN_ID,
        operationId: OP_ID,
        approvedOperationId: OP_ID,
        phase: "executing",
        manualTasksOpened: 0,
      },
    });
    const receipt = await port.approvePlan({
      planId: PLAN_ID,
      expectedPlanHash: HASH,
      highRiskAcknowledged: false,
    });
    expect(receipt.operationId).toBe(OP_ID);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "workflow_plan_approve",
      new TextEncoder().encode(
        JSON.stringify({
          schemaVersion: 2,
          planId: PLAN_ID,
          expectedPlanHash: HASH,
          highRiskAcknowledged: false,
        }),
      ),
    );

    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      plans: [],
      openManualTasks: [],
      readGeneration: 9,
    });
    const status = await port.readStatus({ planId: PLAN_ID, limit: 10 });
    expect(status.readGeneration).toBe(9);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "workflow_plan_status",
      new TextEncoder().encode(JSON.stringify({ schemaVersion: 2, planId: PLAN_ID, limit: 10 })),
    );

    invokeMock.mockResolvedValueOnce({ schemaVersion: 2, cancelled: true });
    await expect(port.cancelPlan(PLAN_ID)).resolves.toBe(true);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "workflow_plan_cancel",
      new TextEncoder().encode(JSON.stringify({ schemaVersion: 2, planId: PLAN_ID })),
    );

    invokeMock.mockResolvedValueOnce({ schemaVersion: 2, resolved: true });
    await expect(port.recheckManualTask(TASK_ID)).resolves.toBe(true);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "manual_task_recheck",
      new TextEncoder().encode(JSON.stringify({ schemaVersion: 2, taskId: TASK_ID })),
    );
  });

  it("refuses malformed requests before IPC and surfaces closed workflow rejections", async () => {
    const port = createWorkflowsPort();

    await expect(
      port.previewPlan({
        intent: {
          intentKind: "switch_dns_provider",
          targets: [],
        },
      }),
    ).rejects.toThrow(TypeError);
    await expect(port.cancelPlan("bad-uuid")).rejects.toThrow(TypeError);
    await expect(port.recheckManualTask("bad-uuid")).rejects.toThrow(TypeError);
    expect(invokeMock).not.toHaveBeenCalled();

    invokeMock.mockRejectedValueOnce("authority_stale");
    await expect(port.approvePlan({ planId: PLAN_ID, expectedPlanHash: HASH, highRiskAcknowledged: true })).rejects.toEqual(
      expect.objectContaining({ name: "ProviderCommandError", code: "authority_stale" }),
    );
  });
});
