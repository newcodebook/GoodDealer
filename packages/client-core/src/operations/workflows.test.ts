import { marketplaceCapabilityDescriptors } from "@gooddealer/protocol/domain-providers";
import { describe, expect, it } from "vitest";

import {
  manualTaskRecheckRequestSchema,
  parseManualTaskRecheckResponse,
  parseWorkflowCapabilitiesCatalog,
  parseWorkflowPlanApproveResponse,
  parseWorkflowPlanCancelResponse,
  parseWorkflowPlanPreviewResponse,
  parseWorkflowPlanStatusResponse,
  validateMarketplaceTermsAgainstDescriptors,
  workflowPlanApproveRequestSchema,
  workflowPlanPreviewRequestSchema,
  workflowPlanStatusRequestSchema,
} from "./workflows";

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const STEP_1 = "22222222-2222-4222-8222-222222222222";
const STEP_2 = "33333333-3333-4333-8333-333333333333";
const ITEM_1 = "44444444-4444-4444-8444-444444444444";
const ITEM_2 = "55555555-5555-4555-8555-555555555555";
const OP_ID = "66666666-6666-4666-8666-666666666666";
const TASK_ID = "77777777-7777-4777-8777-777777777777";
const CONN_ID = "88888888-8888-4888-8888-888888888888";
const HASH = "f".repeat(64);
const NOW = "2026-12-12T05:00:00Z";

function baseTerms() {
  return {
    currency: "USD" as const,
    buyNowCents: 199_900,
    floorPriceCents: null,
    minOfferCents: null,
    autoAcceptCents: null,
    hidden: null,
    leaseToOwn: null,
    leaseMaxMonths: null,
    forSale: true,
    disclosureAccepted: false,
  };
}

describe("V2 attribute-driven workflow contracts", () => {
  it("parses capabilities, DAG switch preview, approval receipt, status, cancel, and manual recheck", () => {
    const catalog = parseWorkflowCapabilitiesCatalog({
      schemaVersion: 2,
      marketplaces: [...marketplaceCapabilityDescriptors],
      dnsProviders: [
        {
          platform: "cloudflare",
          supportsZoneProvision: true,
          supportsRecordImport: true,
          supportsVerificationTxtWrite: true,
          supportsDnssecManage: true,
          authoritativeNameserverPatternHint: "*.ns.cloudflare.com",
        },
      ],
      registrarNameservers: [
        {
          platform: "cloudflare",
          mode: "official_api_absent",
          minNameservers: 2,
          maxNameservers: 2,
          pollingIntervalSeconds: 30,
        },
      ],
    });
    expect(catalog.marketplaces.length).toBeGreaterThanOrEqual(4);

    const previewReq = workflowPlanPreviewRequestSchema.parse({
      schemaVersion: 2,
      intent: {
        intentKind: "switch_dns_provider",
        targets: [
          {
            entityId: "aie.cc",
            targetDnsPlatform: "cloudflare",
            targetConnectionLabel: "Main CF",
            migrateObservedRecords: true,
          },
        ],
      },
    });
    expect(previewReq.intent.intentKind).toBe("switch_dns_provider");

    const preview = parseWorkflowPlanPreviewResponse({
      schemaVersion: 2,
      preview: {
        planId: PLAN_ID,
        operationKind: "switch_dns_provider",
        intentKind: "switch_dns_provider",
        primaryPlatform: "cloudflare",
        workflowRiskLevel: "high",
        riskLevel: "high",
        planHash: HASH,
        title: "Switch DNS to Cloudflare (aie.cc)",
        expiresAt: NOW,
        requiredCapabilities: ["cloudflare:dns:write", "porkbun:registrar:write"],
        steps: [
          {
            stepId: STEP_1,
            itemId: ITEM_1,
            dependsOnStepId: null,
            ordinal: 0,
            entityId: "aie.cc",
            connectionId: CONN_ID,
            credentialGeneration: 1,
            platform: "cloudflare",
            capability: "cloudflare:dns:write",
            actionKind: "dns_zone_provision",
            stepKind: "dns_zone_provision",
            mode: "automatic",
            blockedReason: null,
            manualInstructionSummary: null,
            oldNameservers: ["curitiba.ns.porkbun.com"],
            newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
            migratedRecordCount: 4,
            unmigratedRecordCount: 1,
            sourceObservationMissing: false,
            unmigratedRecordTypes: ["MX"],
            unmigratedRecordWarning: "1 SOA/NS record skipped during safe import.",
          },
          {
            stepId: STEP_2,
            itemId: ITEM_2,
            dependsOnStepId: STEP_1,
            ordinal: 1,
            entityId: "aie.cc",
            connectionId: null,
            credentialGeneration: null,
            platform: "cloudflare",
            capability: "cloudflare:registrar:observe",
            actionKind: null,
            stepKind: "manual_task",
            mode: "manual_fallback",
            blockedReason: "official_api_absent",
            manualInstructionSummary: "Update NS in Cloudflare Registrar dashboard, then recheck.",
            oldNameservers: ["curitiba.ns.porkbun.com"],
            newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
            migratedRecordCount: 0,
            unmigratedRecordCount: 0,
            sourceObservationMissing: false,
            unmigratedRecordTypes: [],
            unmigratedRecordWarning: null,
          },
        ],
      },
    });
    expect(preview.steps[1]?.dependsOnStepId).toBe(STEP_1);
    const withSkipped = (unmigratedRecordCount: number, unmigratedRecordTypes: unknown) => () =>
      parseWorkflowPlanPreviewResponse({
        schemaVersion: 2,
        preview: { ...preview, steps: preview.steps.map((step, index) => (index === 0 ? { ...step, unmigratedRecordCount, unmigratedRecordTypes } : step)) },
      });
    expect(withSkipped(3, ["MX", "TXT_VERIFICATION"])).not.toThrow();
    expect(withSkipped(0, [])).not.toThrow();
    for (const [count, types] of [[1, []], [0, ["MX"]], [1, ["CAA", "MX"]], [2, ["MX", "MX"]], [1, ["MX\u0007"]], [1, undefined]] as const) {
      expect(withSkipped(count, types), JSON.stringify([count, types])).toThrow();
    }

    const approveReq = workflowPlanApproveRequestSchema.parse({
      schemaVersion: 2,
      planId: PLAN_ID,
      expectedPlanHash: HASH,
      highRiskAcknowledged: true,
    });
    expect(approveReq.highRiskAcknowledged).toBe(true);

    const receipt = parseWorkflowPlanApproveResponse({
      schemaVersion: 2,
      receipt: {
        planId: PLAN_ID,
        operationId: OP_ID,
        approvedOperationId: OP_ID,
        phase: "executing",
        manualTasksOpened: 1,
      },
    });
    expect(receipt.manualTasksOpened).toBe(1);

    const status = parseWorkflowPlanStatusResponse({
      schemaVersion: 2,
      plans: [
        {
          planId: PLAN_ID,
          operationId: OP_ID,
          intentKind: "switch_dns_provider",
          operationKind: "switch_dns_provider",
          primaryPlatform: "cloudflare",
          workflowRiskLevel: "high",
          planPhase: "executing",
          operationPhase: "running",
          highRiskAcknowledged: true,
          title: "Switch DNS to Cloudflare (aie.cc)",
          expiresAt: NOW,
          createdAt: NOW,
          approvedAt: NOW,
          completedAt: null,
          steps: [
            {
              stepId: STEP_1,
              itemId: ITEM_1,
              dependsOnStepId: null,
              ordinal: 0,
              entityId: "aie.cc",
              connectionId: CONN_ID,
              platform: "cloudflare",
              capability: "cloudflare:dns:write",
              stepKind: "dns_zone_provision",
              mode: "automatic",
              effectiveStatus: "succeeded",
              reconcileOutcome: "matched",
              reconcileReason: null,
              blockedReason: null,
              manualInstructionSummary: null,
              oldNameservers: [],
              newNameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
              migratedRecordCount: 4,
              unmigratedRecordCount: 1,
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
          itemId: ITEM_2,
          stepId: STEP_2,
          entityId: "aie.cc",
          platform: "afternic",
          connectionId: null,
          taskKind: "dns_verification_txt",
          status: "open",
          instructionSummary: "Publish verification TXT record and click Recheck.",
          targetNameservers: [],
          verificationRecord: { name: "_verify.aie.cc", value: "token-123" },
          createdAt: NOW,
        },
      ],
      readGeneration: 42,
    });
    expect(status.openManualTasks[0]?.verificationRecord?.name).toBe("_verify.aie.cc");

    expect(parseWorkflowPlanCancelResponse({ schemaVersion: 2, cancelled: true })).toBe(true);
    expect(parseManualTaskRecheckResponse({ schemaVersion: 2, resolved: false })).toBe(false);
    expect(
      workflowPlanStatusRequestSchema.parse({ schemaVersion: 2, limit: 20 }).limit,
    ).toBe(20);
    expect(
      manualTaskRecheckRequestSchema.parse({ schemaVersion: 2, taskId: TASK_ID }).taskId,
    ).toBe(TASK_ID);
  });

  it("rejects malformed workflow payloads, cyclic step references, and whole-dollar cent violations", () => {
    expect(() =>
      workflowPlanPreviewRequestSchema.parse({
        schemaVersion: 2,
        intent: {
          intentKind: "reactivate_ownership_review",
          entity_ids: ["biteyou.com"],
          targetPlatforms: ["spaceship"],
        },
      }),
    ).toThrow();

    expect(() =>
      workflowPlanApproveRequestSchema.parse({
        schemaVersion: 2,
        planId: PLAN_ID,
        expectedPlanHash: "A".repeat(64),
        highRiskAcknowledged: true,
      }),
    ).toThrow();

    expect(() =>
      workflowPlanStatusRequestSchema.parse({ schemaVersion: 2, limit: 51 }),
    ).toThrow();

    expect(() =>
      parseWorkflowPlanPreviewResponse({
        schemaVersion: 2,
        preview: {
          planId: PLAN_ID,
          operationKind: "publish_listings",
          intentKind: "publish_listings",
          primaryPlatform: "afternic",
          workflowRiskLevel: "medium",
          riskLevel: "standard",
          planHash: HASH,
          title: "Publish",
          expiresAt: NOW,
          requiredCapabilities: ["afternic:marketplace:write"],
          steps: [
            {
              stepId: STEP_1,
              itemId: ITEM_1,
              dependsOnStepId: STEP_1,
              ordinal: 0,
              entityId: "biteyou.com",
              connectionId: CONN_ID,
              credentialGeneration: 1,
              platform: "afternic",
              capability: "afternic:marketplace:write",
              actionKind: "create_listing",
              stepKind: "marketplace_listing_create",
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
      }),
    ).toThrow();

    const afternicDescriptor = marketplaceCapabilityDescriptors.find((d) => d.platform === "afternic")!;
    const centErrors = validateMarketplaceTermsAgainstDescriptors(
      { ...baseTerms(), buyNowCents: 199_950 },
      [afternicDescriptor],
      "reprice_listing",
    );
    expect(centErrors.some((msg) => msg.includes("whole dollars"))).toBe(true);
  });
});
