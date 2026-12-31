import {
  compositePlanStepKindSchema,
  compositePlanStepModeSchema,
  dnsProviderCapabilityDescriptorSchema,
  dnsProviderCapabilityDescriptors,
  launchPlatformKindSchema,
  marketplaceCapabilityDescriptorSchema,
  marketplaceCapabilityDescriptors,
  marketplaceListingTermsSpecSchema,
  nameserverHostSchema,
  registrarNameserverCapabilityDescriptorSchema,
  registrarNameserverCapabilityDescriptors,
  validateMarketplaceTermsAgainstDescriptors,
  workflowIntentKindSchema,
  workflowPlanRiskLevelSchema,
  type DnsProviderCapabilityDescriptor,
  type MarketplaceActionKind,
  type MarketplaceCapabilityDescriptor,
  type MarketplaceCurrency,
  type MarketplaceListingTermsSpec,
  type RegistrarNameserverCapabilityDescriptor,
  type WorkflowIntentKind,
} from "@gooddealer/protocol/domain-providers";
import {
  canonicalUtcTimestamp,
  safePositiveInteger,
  safeUnsignedInteger,
} from "@gooddealer/protocol/wire";
import { z } from "zod";

import { connectionLabelSchema } from "../connections/connection-label";
import {
  implementedProviderPlatformSchema,
  providerCapabilityGrantSchema,
} from "../connections/provider-connections";
import { canonicalDomainNameSchema, copyPlainData } from "../portfolio/index";

const uuidV4Schema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const tokenSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u);
const controlCharPattern = /[\p{Cc}\p{Cf}]/u;
const safeText = (maxLength: number) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => !controlCharPattern.test(value), "rejects control characters");

export const providerActionKindSchema = z.enum([
  "create_listing",
  "reprice_listing",
  "update_terms",
  "delist_listing",
  "reactivate_ownership_review",
  "dns_zone_provision",
  "dns_record_import",
  "dns_verification_txt_publish",
  "dns_zone_delete",
  "registrar_nameserver_update",
]);

export const marketplaceTargetSpecSchema = z
  .object({
    entityId: canonicalDomainNameSchema,
    targetPlatforms: z.array(implementedProviderPlatformSchema).min(1).max(16),
    terms: marketplaceListingTermsSpecSchema,
  })
  .strict();

export const dnsSwitchTargetSpecSchema = z
  .object({
    entityId: canonicalDomainNameSchema,
    targetDnsPlatform: implementedProviderPlatformSchema,
    targetConnectionLabel: connectionLabelSchema.optional(),
    migrateObservedRecords: z.boolean(),
  })
  .strict();

/** Attribute- and intent-driven workflow specification serialized in `camelCase` over V2 IPC. */
export const workflowIntentSpecSchema = z.discriminatedUnion("intentKind", [
  z
    .object({
      intentKind: z.literal("publish_listings"),
      targets: z.array(marketplaceTargetSpecSchema).min(1).max(500),
    })
    .strict(),
  z
    .object({
      intentKind: z.literal("reprice_listings"),
      targets: z.array(marketplaceTargetSpecSchema).min(1).max(500),
    })
    .strict(),
  z
    .object({
      intentKind: z.literal("update_listing_terms"),
      targets: z.array(marketplaceTargetSpecSchema).min(1).max(500),
    })
    .strict(),
  z
    .object({
      intentKind: z.literal("delist_listings"),
      targets: z.array(marketplaceTargetSpecSchema).min(1).max(500),
    })
    .strict(),
  z
    .object({
      intentKind: z.literal("reactivate_ownership_review"),
      entityIds: z.array(canonicalDomainNameSchema).min(1).max(500),
      targetPlatforms: z.array(implementedProviderPlatformSchema).min(1).max(16),
    })
    .strict(),
  z
    .object({
      intentKind: z.literal("switch_dns_provider"),
      targets: z.array(dnsSwitchTargetSpecSchema).min(1).max(500),
    })
    .strict(),
]);

export type WorkflowIntentSpec = z.infer<typeof workflowIntentSpecSchema>;
export type MarketplaceTargetSpec = z.infer<typeof marketplaceTargetSpecSchema>;
export type DnsSwitchTargetSpec = z.infer<typeof dnsSwitchTargetSpecSchema>;

export const workflowCapabilitiesReadResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    marketplaces: z.array(marketplaceCapabilityDescriptorSchema).max(32).readonly(),
    dnsProviders: z.array(dnsProviderCapabilityDescriptorSchema).max(32).readonly(),
    registrarNameservers: z.array(registrarNameserverCapabilityDescriptorSchema).max(32).readonly(),
  })
  .strict();

export type WorkflowCapabilitiesCatalog = z.infer<typeof workflowCapabilitiesReadResponseSchema>;

export const workflowPlanPreviewStepSchema = z
  .object({
    stepId: uuidV4Schema,
    itemId: uuidV4Schema,
    dependsOnStepId: uuidV4Schema.nullable(),
    ordinal: safeUnsignedInteger,
    entityId: canonicalDomainNameSchema,
    connectionId: uuidV4Schema.nullable(),
    credentialGeneration: safePositiveInteger.nullable(),
    platform: launchPlatformKindSchema,
    capability: providerCapabilityGrantSchema,
    actionKind: providerActionKindSchema.nullable(),
    stepKind: compositePlanStepKindSchema,
    mode: compositePlanStepModeSchema,
    blockedReason: safeText(240).nullable(),
    manualInstructionSummary: safeText(500).nullable(),
    oldNameservers: z.array(nameserverHostSchema).max(13).readonly(),
    newNameservers: z.array(nameserverHostSchema).max(13).readonly(),
    migratedRecordCount: safeUnsignedInteger,
    unmigratedRecordCount: safeUnsignedInteger,
    sourceObservationMissing: z.boolean(),
    /** Distinct types of the skipped records; `TXT_VERIFICATION` is an ownership TXT record. */
    unmigratedRecordTypes: z.array(safeText(512)).max(64).readonly(),
    unmigratedRecordWarning: safeText(500).nullable(),
  })
  .strict();

export const workflowPlanPreviewSchema = z
  .object({
    planId: uuidV4Schema,
    operationKind: tokenSchema,
    intentKind: workflowIntentKindSchema,
    primaryPlatform: launchPlatformKindSchema,
    workflowRiskLevel: workflowPlanRiskLevelSchema,
    riskLevel: z.enum(["standard", "high"]),
    planHash: sha256HexSchema,
    title: safeText(500),
    expiresAt: canonicalUtcTimestamp,
    requiredCapabilities: z.array(providerCapabilityGrantSchema).max(64).readonly(),
    steps: z.array(workflowPlanPreviewStepSchema).min(1).max(2_000).readonly(),
  })
  .strict()
  .superRefine((preview, ctx) => {
    const ids = new Set(preview.steps.map((step) => step.stepId));
    if (ids.size !== preview.steps.length) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "stepId values must be unique" });
    }
    for (const [idx, step] of preview.steps.entries()) {
      const { unmigratedRecordCount: skipped, unmigratedRecordTypes: types } = step;
      if ((skipped === 0) !== (types.length === 0) || types.length > skipped || new Set(types).size !== types.length) {
        ctx.addIssue({ code: "custom", path: ["steps", idx, "unmigratedRecordTypes"], message: "skipped records and their distinct types must agree" });
      }
      if (step.dependsOnStepId !== null && (step.dependsOnStepId === step.stepId || !ids.has(step.dependsOnStepId))) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", idx, "dependsOnStepId"],
          message: "dependsOnStepId must reference another step in the same preview",
        });
      }
    }
  });

export type WorkflowPlanPreviewStep = z.infer<typeof workflowPlanPreviewStepSchema>;
export type WorkflowPlanPreview = z.infer<typeof workflowPlanPreviewSchema>;

export const workflowPlanPhaseSchema = z.enum([
  "planned",
  "awaiting_approval",
  "approved",
  "cancelled",
  "expired",
  "executing",
  "completed",
]);

export const workflowOperationPhaseSchema = z.enum([
  "queued",
  "running",
  "completed",
  "partially_failed",
  "cancelled",
  "rolled_back",
]);

export const workflowStepEffectiveStatusSchema = z.enum([
  "pending",
  "blocked",
  "queued",
  "running",
  "succeeded",
  "waiting_remote",
  "manual_action_required",
  "failed_retryable",
  "outcome_unknown",
  "failed_final",
  "cancelled",
  "rolled_back",
]);

export const workflowReconcileOutcomeSchema = z.enum([
  "matched",
  "pending",
  "verification_pending",
  "absent",
  "different",
  "rejected",
  "conflict",
  "read_failed",
]);

export const workflowReconcileReasonSchema = z.enum([
  "postcondition_pending",
  "ownership_verifying",
  "provider_rejected",
  "precondition_changed",
  "connection_changed",
  "provider_state_blocked",
  "still_present",
  "read_failed",
]);

export const workflowApprovalReceiptSchema = z
  .object({
    planId: uuidV4Schema,
    operationId: uuidV4Schema,
    approvedOperationId: uuidV4Schema.nullable(),
    phase: z.union([workflowPlanPhaseSchema, workflowOperationPhaseSchema]),
    manualTasksOpened: safeUnsignedInteger,
  })
  .strict();

export type WorkflowApprovalReceipt = z.infer<typeof workflowApprovalReceiptSchema>;

export const workflowStepStatusSchema = z
  .object({
    stepId: uuidV4Schema,
    itemId: uuidV4Schema,
    dependsOnStepId: uuidV4Schema.nullable(),
    ordinal: safeUnsignedInteger,
    entityId: canonicalDomainNameSchema,
    connectionId: uuidV4Schema.nullable(),
    platform: launchPlatformKindSchema,
    capability: providerCapabilityGrantSchema,
    stepKind: compositePlanStepKindSchema,
    mode: compositePlanStepModeSchema,
    effectiveStatus: workflowStepEffectiveStatusSchema,
    reconcileOutcome: workflowReconcileOutcomeSchema.nullable(),
    reconcileReason: workflowReconcileReasonSchema.nullable(),
    blockedReason: safeText(240).nullable(),
    manualInstructionSummary: safeText(500).nullable(),
    oldNameservers: z.array(nameserverHostSchema).max(13).readonly(),
    newNameservers: z.array(nameserverHostSchema).max(13).readonly(),
    migratedRecordCount: safeUnsignedInteger,
    unmigratedRecordCount: safeUnsignedInteger,
    sourceObservationMissing: z.boolean(),
    unmigratedRecordWarning: safeText(500).nullable(),
  })
  .strict();

export const workflowPlanStatusSchema = z
  .object({
    planId: uuidV4Schema,
    operationId: uuidV4Schema.nullable(),
    intentKind: workflowIntentKindSchema,
    operationKind: tokenSchema,
    primaryPlatform: launchPlatformKindSchema,
    workflowRiskLevel: workflowPlanRiskLevelSchema,
    planPhase: workflowPlanPhaseSchema,
    operationPhase: workflowOperationPhaseSchema.nullable(),
    highRiskAcknowledged: z.boolean(),
    title: safeText(500),
    expiresAt: canonicalUtcTimestamp.nullable(),
    createdAt: canonicalUtcTimestamp,
    approvedAt: canonicalUtcTimestamp.nullable(),
    completedAt: canonicalUtcTimestamp.nullable(),
    steps: z.array(workflowStepStatusSchema).max(2_000).readonly(),
  })
  .strict();

export const manualTaskVerificationRecordSchema = z
  .object({
    name: safeText(255),
    value: safeText(1_024),
  })
  .strict();

export const openManualTaskRecordSchema = z
  .object({
    taskId: uuidV4Schema,
    planId: uuidV4Schema,
    operationId: uuidV4Schema,
    itemId: uuidV4Schema,
    stepId: uuidV4Schema,
    entityId: canonicalDomainNameSchema,
    platform: launchPlatformKindSchema,
    connectionId: uuidV4Schema.nullable(),
    taskKind: z.enum(["dns_verification_txt", "nameserver_switch", "registrar_action"]),
    status: z.enum(["open", "resolved", "cancelled"]),
    instructionSummary: safeText(500),
    targetNameservers: z.array(nameserverHostSchema).max(13).readonly(),
    verificationRecord: manualTaskVerificationRecordSchema.nullable(),
    createdAt: canonicalUtcTimestamp,
  })
  .strict();

export type WorkflowStepStatus = z.infer<typeof workflowStepStatusSchema>;
export type WorkflowPlanStatus = z.infer<typeof workflowPlanStatusSchema>;
export type OpenManualTaskRecord = z.infer<typeof openManualTaskRecordSchema>;

export const workflowPlanPreviewRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    expiresInSeconds: z.number().int().min(1).max(7 * 24 * 60 * 60).optional(),
    intent: workflowIntentSpecSchema,
  })
  .strict();

export const workflowPlanApproveRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    planId: uuidV4Schema,
    expectedPlanHash: sha256HexSchema,
    highRiskAcknowledged: z.boolean(),
  })
  .strict();

export const workflowPlanStatusRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    planId: uuidV4Schema.optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const workflowPlanCancelRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    planId: uuidV4Schema,
  })
  .strict();

export const manualTaskRecheckRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    taskId: uuidV4Schema,
  })
  .strict();

export const workflowPlanPreviewResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    preview: workflowPlanPreviewSchema,
  })
  .strict();

export const workflowPlanApproveResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    receipt: workflowApprovalReceiptSchema,
  })
  .strict();

export const workflowPlanStatusResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    plans: z.array(workflowPlanStatusSchema).max(50).readonly(),
    openManualTasks: z.array(openManualTaskRecordSchema).max(50).readonly(),
    readGeneration: safeUnsignedInteger,
  })
  .strict();

export const workflowPlanCancelResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    cancelled: z.literal(true),
  })
  .strict();

export const manualTaskRecheckResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    resolved: z.boolean(),
  })
  .strict();

export type WorkflowPlanPreviewRequest = z.infer<typeof workflowPlanPreviewRequestSchema>;
export type WorkflowPlanApproveRequest = z.infer<typeof workflowPlanApproveRequestSchema>;
export type WorkflowPlanStatusRequest = z.infer<typeof workflowPlanStatusRequestSchema>;
export type WorkflowPlanCancelRequest = z.infer<typeof workflowPlanCancelRequestSchema>;
export type ManualTaskRecheckRequest = z.infer<typeof manualTaskRecheckRequestSchema>;
export type WorkflowPlanStatusResponse = z.infer<typeof workflowPlanStatusResponseSchema>;

/** Narrow V2 attribute- and DAG-driven workflow port (ADR-0036). */
export interface WorkflowsPort {
  readCapabilities(): Promise<WorkflowCapabilitiesCatalog>;
  previewPlan(request: Omit<WorkflowPlanPreviewRequest, "schemaVersion">): Promise<WorkflowPlanPreview>;
  approvePlan(request: Omit<WorkflowPlanApproveRequest, "schemaVersion">): Promise<WorkflowApprovalReceipt>;
  readStatus(request?: Omit<WorkflowPlanStatusRequest, "schemaVersion">): Promise<WorkflowPlanStatusResponse>;
  cancelPlan(planId: string): Promise<boolean>;
  recheckManualTask(taskId: string): Promise<boolean>;
}

/** Fail-closed parser for `workflow_capabilities_read` Host responses. */
export function parseWorkflowCapabilitiesCatalog(wire: unknown): WorkflowCapabilitiesCatalog {
  const parsed = workflowCapabilitiesReadResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid workflow capabilities response");
  return parsed.data;
}

/** Fail-closed parser for `workflow_plan_preview` Host responses. */
export function parseWorkflowPlanPreviewResponse(wire: unknown): WorkflowPlanPreview {
  const parsed = workflowPlanPreviewResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid workflow plan preview response");
  return parsed.data.preview;
}

/** Fail-closed parser for `workflow_plan_approve` Host responses. */
export function parseWorkflowPlanApproveResponse(wire: unknown): WorkflowApprovalReceipt {
  const parsed = workflowPlanApproveResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid workflow plan approve response");
  return parsed.data.receipt;
}

/** Fail-closed parser for `workflow_plan_status` Host responses. */
export function parseWorkflowPlanStatusResponse(wire: unknown): WorkflowPlanStatusResponse {
  const parsed = workflowPlanStatusResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid workflow plan status response");
  return parsed.data;
}

/** Fail-closed parser for `workflow_plan_cancel` Host responses. */
export function parseWorkflowPlanCancelResponse(wire: unknown): boolean {
  const parsed = workflowPlanCancelResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid workflow plan cancel response");
  return parsed.data.cancelled;
}

/** Fail-closed parser for `manual_task_recheck` Host responses. */
export function parseManualTaskRecheckResponse(wire: unknown): boolean {
  const parsed = manualTaskRecheckResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid manual task recheck response");
  return parsed.data.resolved;
}

export {
  dnsProviderCapabilityDescriptors,
  marketplaceCapabilityDescriptors,
  registrarNameserverCapabilityDescriptors,
  validateMarketplaceTermsAgainstDescriptors,
  type DnsProviderCapabilityDescriptor,
  type MarketplaceActionKind,
  type MarketplaceCapabilityDescriptor,
  type MarketplaceCurrency,
  type MarketplaceListingTermsSpec,
  type RegistrarNameserverCapabilityDescriptor,
  type WorkflowIntentKind,
};
