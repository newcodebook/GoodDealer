// @vitest-environment happy-dom
import type { WorkflowsPort } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowProgressDrawer } from "./workflow-progress-drawer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const STEP_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const OP_ID = "44444444-4444-4444-8444-444444444444";
const TASK_ID = "55555555-5555-4555-8555-555555555555";
const CONN_ID = "66666666-6666-4666-8666-666666666666";
const NOW = "2026-12-12T05:00:00Z";

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** One running DNS switch with an open manual task, worded as the Host words them. */
function dnsSwitchWorkflows(): WorkflowsPort {
  return {
    readCapabilities: vi.fn(),
    previewPlan: vi.fn(),
    approvePlan: vi.fn(),
    readStatus: vi.fn(async () => ({
      schemaVersion: 2 as const,
      plans: [
        {
          planId: PLAN_ID,
          operationId: OP_ID,
          intentKind: "switch_dns_provider" as const,
          operationKind: "switch_dns_provider",
          primaryPlatform: "cloudflare" as const,
          workflowRiskLevel: "high" as const,
          planPhase: "executing" as const,
          operationPhase: "running" as const,
          highRiskAcknowledged: true,
          title: "switch_dns_provider (1 domains)",
          expiresAt: NOW,
          createdAt: NOW,
          approvedAt: NOW,
          completedAt: null,
          steps: [
            {
              stepId: STEP_ID,
              itemId: ITEM_ID,
              dependsOnStepId: null,
              ordinal: 0,
              entityId: "aie.cc",
              connectionId: CONN_ID,
              platform: "cloudflare" as const,
              capability: "cloudflare:dns:write",
              stepKind: "dns_zone_provision" as const,
              mode: "automatic" as const,
              effectiveStatus: "succeeded" as const,
              reconcileOutcome: "matched" as const,
              reconcileReason: null,
              blockedReason: null,
              manualInstructionSummary: null,
              oldNameservers: [],
              newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
              migratedRecordCount: 2,
              unmigratedRecordCount: 0,
              sourceObservationMissing: false,
              unmigratedRecordWarning: null,
            },
          ],
        },
      ],
      openManualTasks: [
        {
          taskId: TASK_ID,
          planId: PLAN_ID,
          operationId: OP_ID,
          itemId: ITEM_ID,
          stepId: STEP_ID,
          entityId: "aie.cc",
          platform: "cloudflare" as const,
          connectionId: null,
          taskKind: "nameserver_switch" as const,
          status: "open" as const,
          instructionSummary:
            "Domain aie.cc uses an external registrar; point its nameservers to the cloudflare nameservers provisioned in Step 1, then recheck.",
          targetNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
          verificationRecord: { name: "_verify.aie.cc", value: "tok-123" },
          createdAt: NOW,
        },
      ],
      readGeneration: 15,
    })),
    cancelPlan: vi.fn(async () => true),
    recheckManualTask: vi.fn(async () => true),
  };
}

describe("WorkflowProgressDrawer", () => {
  it("shows a translated title and instruction in zh-CN and keeps the values to enter unchanged", async () => {
    await act(async () => {
      root.render(<WorkflowProgressDrawer locale="zh-CN" writable workflows={dnsSwitchWorkflows()} />);
    });
    await settle();

    const text = container.textContent ?? "";
    expect(text).toContain("批量切换 DNS 服务商 · 1 个域名");
    expect(text).not.toContain("switch_dns_provider");
    expect(text).toContain("请在 aie.cc 的注册商处将 Nameserver 改为新 Zone 的 Nameserver");
    expect(text).not.toContain("external registrar");
    expect(text).toContain("TXT _verify.aie.cc = tok-123");
    expect(text).toContain("NS: ada.ns.cloudflare.com, bob.ns.cloudflare.com");
  });

  it("renders live workflow steps, open TXT/NS manual task cards, and supports recheck & cancel", async () => {
    const workflows = dnsSwitchWorkflows();
    const onChanged = vi.fn();

    await act(async () => {
      root.render(
        <WorkflowProgressDrawer
          locale="en-US"
          writable
          workflows={workflows}
          activePlanId={PLAN_ID}
          onChanged={onChanged}
        />,
      );
    });
    await settle();

    expect(container.textContent).toContain("Switch DNS provider · 1 domain");
    expect(container.textContent).toContain("At the registrar of aie.cc, change its nameservers");
    expect(container.textContent).not.toMatch(/switch_dns_provider|uses an external registrar/u);
    expect(container.textContent).toContain("_verify.aie.cc = tok-123");
    expect(container.textContent).toContain("ada.ns.cloudflare.com, bob.ns.cloudflare.com");

    const recheckBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Recheck & advance"),
    )!;
    await act(async () => {
      recheckBtn.click();
    });
    await settle();
    expect(workflows.recheckManualTask).toHaveBeenCalledWith(TASK_ID);
    expect(container.textContent).toContain("Verified! Manual step resolved");

    const cancelBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Cancel workflow"),
    )!;
    await act(async () => {
      cancelBtn.click();
    });
    await settle();
    expect(workflows.cancelPlan).toHaveBeenCalledWith(PLAN_ID);
    expect(onChanged).toHaveBeenCalled();

    await act(async () => {
      root.render(<WorkflowProgressDrawer locale="zh-CN" writable workflows={workflows} activePlanId={PLAN_ID} onChanged={onChanged} />);
    });
    await settle();
    expect(container.textContent).toContain("批量切换 DNS 服务商 · 1 个域名");
    expect(container.textContent).toContain("请在 aie.cc 的注册商处将 Nameserver 改为新 Zone 的 Nameserver");
    expect(container.textContent).not.toMatch(/switch_dns_provider|uses an external registrar/u);
  });
});
