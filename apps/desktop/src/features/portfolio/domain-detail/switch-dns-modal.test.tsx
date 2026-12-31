// @vitest-environment happy-dom
import type { WorkflowsPort } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SwitchDnsModal } from "./switch-dns-modal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const STEP_1 = "22222222-2222-4222-8222-222222222222";
const STEP_2 = "33333333-3333-4333-8333-333333333333";
const STEP_3 = "88888888-8888-4888-8888-888888888888";
const STEP_4 = "99999999-9999-4999-8999-999999999999";
const OP_ID = "66666666-6666-4666-8666-666666666666";
const CONN_CF = "77777777-7777-4777-8777-777777777777";
const HASH = "e".repeat(64);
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

type PlanStep = Awaited<ReturnType<WorkflowsPort["previewPlan"]>>["steps"][number];

/**
 * The four steps `resolve_dns_switch_intent` plans for one domain whose observed records can be
 * imported. It repeats the domain's record totals and warning on every step but the nameserver one.
 */
function planSteps(cloudflareOfficialAbsent: boolean): PlanStep[] {
  const cloudflareStep = {
    entityId: "aie.cc",
    connectionId: CONN_CF,
    credentialGeneration: 1,
    platform: "cloudflare",
    mode: "automatic",
    blockedReason: null,
    manualInstructionSummary: null,
    migratedRecordCount: 12,
    unmigratedRecordCount: 2,
    sourceObservationMissing: false,
    unmigratedRecordTypes: ["MX"],
    unmigratedRecordWarning: "2 source record(s) (MX) will not be migrated automatically and must be reconfigured after NS cutover.",
  } as const;
  const nameservers = {
    oldNameservers: ["ns1.old.com"],
    newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
  };
  return [
    {
      ...cloudflareStep,
      ...nameservers,
      stepId: STEP_1,
      itemId: STEP_1,
      dependsOnStepId: null,
      ordinal: 0,
      capability: "cloudflare:dns:write",
      actionKind: "dns_zone_provision",
      stepKind: "dns_zone_provision",
    },
    {
      ...cloudflareStep,
      stepId: STEP_2,
      itemId: STEP_2,
      dependsOnStepId: STEP_1,
      ordinal: 1,
      capability: "cloudflare:dns:write",
      actionKind: "dns_record_import",
      stepKind: "dns_record_import",
      oldNameservers: [],
      newNameservers: [],
    },
    {
      ...nameservers,
      stepId: STEP_3,
      itemId: STEP_3,
      dependsOnStepId: STEP_2,
      ordinal: 2,
      entityId: "aie.cc",
      connectionId: CONN_CF,
      credentialGeneration: cloudflareOfficialAbsent ? null : 1,
      platform: cloudflareOfficialAbsent ? "cloudflare" : "porkbun",
      capability: cloudflareOfficialAbsent ? "cloudflare:registrar:observe" : "porkbun:registrar:write",
      actionKind: cloudflareOfficialAbsent ? null : "registrar_nameserver_update",
      stepKind: cloudflareOfficialAbsent ? "manual_task" : "registrar_nameserver_update",
      mode: cloudflareOfficialAbsent ? "manual_fallback" : "automatic",
      blockedReason: cloudflareOfficialAbsent ? "official_api_absent" : null,
      manualInstructionSummary: cloudflareOfficialAbsent ? "cloudflare Registrar does not expose an official API for changing authoritative nameservers; update NS in the cloudflare portal or support channel for cloudflare and recheck." : null,
      migratedRecordCount: 0,
      unmigratedRecordCount: 0,
      sourceObservationMissing: false,
      unmigratedRecordTypes: [],
      unmigratedRecordWarning: null,
    },
    {
      ...cloudflareStep,
      ...nameservers,
      stepId: STEP_4,
      itemId: STEP_4,
      dependsOnStepId: STEP_3,
      ordinal: 3,
      capability: "cloudflare:dns:observe",
      actionKind: null,
      stepKind: "dns_zone_reconcile_and_succeed",
    },
  ];
}

function makeWorkflows(cloudflareOfficialAbsent = false): WorkflowsPort {
  return {
    readCapabilities: vi.fn(async () => ({
      schemaVersion: 2 as const,
      marketplaces: [],
      dnsProviders: [
        {
          platform: "cloudflare" as const,
          supportsZoneProvision: true,
          supportsRecordImport: true,
          supportsVerificationTxtWrite: true,
          supportsDnssecManage: true,
          authoritativeNameserverPatternHint: "*.ns.cloudflare.com",
        },
      ],
      registrarNameservers: [],
    })),
    previewPlan: vi.fn(async () => ({
      planId: PLAN_ID,
      operationKind: "switch_dns_provider",
      intentKind: "switch_dns_provider" as const,
      primaryPlatform: "cloudflare" as const,
      workflowRiskLevel: "high" as const,
      riskLevel: "high" as const,
      planHash: HASH,
      title: "Switch DNS to Cloudflare (aie.cc)",
      expiresAt: NOW,
      requiredCapabilities: ["cloudflare:dns:write"],
      steps: planSteps(cloudflareOfficialAbsent),
    })),
    approvePlan: vi.fn(async () => ({
      planId: PLAN_ID,
      operationId: OP_ID,
      approvedOperationId: OP_ID,
      phase: "running" as const,
      manualTasksOpened: cloudflareOfficialAbsent ? 1 : 0,
    })),
    readStatus: vi.fn(),
    cancelPlan: vi.fn(),
    recheckManualTask: vi.fn(),
  };
}

describe("SwitchDnsModal", () => {
  it("previews DNS switch with Cloudflare manual fallback note and requires high-risk ack before approving", async () => {
    const workflows = makeWorkflows(true);
    const onApproved = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <SwitchDnsModal
          locale="en-US"
          domain="aie.cc"
          workflows={workflows}
          onClose={onClose}
          onApproved={onApproved}
        />,
      );
    });
    await settle();

    const previewBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Preview switch plan"),
    )!;
    await act(async () => {
      previewBtn.click();
    });
    await settle();

    expect(document.body.textContent).toContain("ada.ns.cloudflare.com");
    expect(document.body.textContent).toContain("12 records will be migrated");
    expect(document.body.textContent).toContain("Cloudflare Registrar has no official nameserver-update API");

    const approveBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Approve & execute switch"),
    )!;
    expect(approveBtn.disabled).toBe(true);

    const ackInput = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.labels?.[0]?.textContent?.includes("high-risk change"),
    )!;
    await act(async () => {
      ackInput.click();
    });
    await settle();
    expect(approveBtn.disabled).toBe(false);

    await act(async () => {
      approveBtn.click();
    });
    await settle();
    expect(workflows.approvePlan).toHaveBeenCalledWith({
      planId: PLAN_ID,
      expectedPlanHash: HASH,
      highRiskAcknowledged: true,
    });
    expect(onApproved).toHaveBeenCalledWith(PLAN_ID);
    expect(onClose).toHaveBeenCalled();
  });

  const preview = async (locale: "en-US" | "zh-CN", workflows: WorkflowsPort, button: string) => {
    await act(async () => {
      root.render(
        <SwitchDnsModal locale={locale} domain="aie.cc" workflows={workflows} onClose={vi.fn()} onApproved={vi.fn()} />,
      );
    });
    await settle();
    const previewBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes(button),
    )!;
    await act(async () => previewBtn.click());
    await settle();
    return document.body.textContent ?? "";
  };
  const stepTitles = () =>
    [...document.body.querySelectorAll(".switch-dns-step-title")].map((title) => title.textContent);

  it("counts a domain's records and warning once although the Host repeats them on three steps", async () => {
    const text = await preview("en-US", makeWorkflows(), "Preview switch plan");

    expect(text).toContain("12 records will be migrated · 2 records skipped");
    expect(text).not.toContain("36 records");
    expect(text.split("Source records left behind: 2 (MX)")).toHaveLength(2);
  });

  it("names every step and manual reason in English and Simplified Chinese", async () => {
    const english = await preview("en-US", makeWorkflows(), "Preview switch plan");
    expect(stepTitles()).toEqual([
      "1. Cloudflare · Create the target zone",
      "2. Cloudflare · Import DNS records",
      "3. Porkbun · Update nameservers at the registrar",
      "4. Cloudflare · Confirm delegation and finish the switch",
    ]);

    act(() => root.unmount());
    root = createRoot(container);
    const chinese = await preview("zh-CN", makeWorkflows(true), "生成迁移方案");
    expect(stepTitles()).toEqual([
      "1. Cloudflare · 创建目标 Zone",
      "2. Cloudflare · 导入 DNS 记录",
      "3. Cloudflare · 手动更新 Nameserver",
      "4. Cloudflare · 确认委派并完成切换",
    ]);
    expect(chinese).toContain("Cloudflare 没有修改 Nameserver 的官方 API");
    expect(chinese).toContain("请在 Cloudflare 将 aie.cc 的 Nameserver 改为新 Zone 的 Nameserver");
    expect(chinese).toContain("未迁移的源记录：2 条（MX）");

    for (const text of [english, chinese]) {
      expect(text).not.toMatch(/[a-z]+_[a-z]+/u);
      expect(text).not.toMatch(/source record\(s\)|does not expose an official API/u);
    }
  });
});
