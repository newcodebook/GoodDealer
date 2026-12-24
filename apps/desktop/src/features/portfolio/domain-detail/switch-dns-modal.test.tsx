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
const ITEM_1 = "44444444-4444-4444-8444-444444444444";
const ITEM_2 = "55555555-5555-4555-8555-555555555555";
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
      steps: [
        {
          stepId: STEP_1,
          itemId: ITEM_1,
          dependsOnStepId: null,
          ordinal: 0,
          entityId: "aie.cc",
          connectionId: CONN_CF,
          credentialGeneration: 1,
          platform: "cloudflare" as const,
          capability: "cloudflare:dns:write",
          actionKind: "dns_zone_provision" as const,
          stepKind: "dns_zone_provision" as const,
          mode: "automatic" as const,
          blockedReason: null,
          manualInstructionSummary: null,
          oldNameservers: ["ns1.old.com"],
          newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
          migratedRecordCount: 3,
          unmigratedRecordCount: 1,
          sourceObservationMissing: false,
          unmigratedRecordWarning: "1 SOA record skipped",
        },
        {
          stepId: STEP_2,
          itemId: ITEM_2,
          dependsOnStepId: STEP_1,
          ordinal: 1,
          entityId: "aie.cc",
          connectionId: null,
          credentialGeneration: null,
          platform: (cloudflareOfficialAbsent ? "cloudflare" : "porkbun") as "cloudflare" | "porkbun",
          capability: "cloudflare:registrar:observe",
          actionKind: cloudflareOfficialAbsent ? null : ("registrar_nameserver_update" as const),
          stepKind: cloudflareOfficialAbsent ? ("manual_task" as const) : ("registrar_nameserver_update" as const),
          mode: cloudflareOfficialAbsent ? ("manual_fallback" as const) : ("automatic" as const),
          blockedReason: cloudflareOfficialAbsent ? "official_api_absent" : null,
          manualInstructionSummary: cloudflareOfficialAbsent
            ? "Update NS in Cloudflare Registrar dashboard"
            : null,
          oldNameservers: ["ns1.old.com"],
          newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
          migratedRecordCount: 0,
          unmigratedRecordCount: 0,
          sourceObservationMissing: false,
          unmigratedRecordWarning: null,
        },
      ],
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
    expect(document.body.textContent).toContain("3 records will be migrated");
    expect(document.body.textContent).toContain("1 SOA record skipped");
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
});
