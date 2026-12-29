import { z } from "zod";

import { desktopCommercialCapabilitySchema } from "../devices/authorization-grant";
import { launchPlatformKindSchema, type LaunchPlatformKind } from "../domain-providers/launch-platforms";
import { workflowIntentKindSchema } from "../domain-providers/workflow-contracts";
import {
  canonicalUtcTimestamp,
  encodeDomainSeparatedWireValue,
  identifier,
  safePositiveInteger,
  safeUnsignedInteger,
} from "../wire/index";
import { decodeClosedItemApprovalJson, maximumApprovalBytes } from "./closed-item-approval-json";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const digest = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u);
const signature = z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/u);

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

export type ProviderActionKind = z.infer<typeof providerActionKindSchema>;

export function expectedRoleForProviderAction(
  actionKind: ProviderActionKind,
): "marketplace" | "dns" | "registrar" {
  switch (actionKind) {
    case "create_listing":
    case "reprice_listing":
    case "update_terms":
    case "delist_listing":
    case "reactivate_ownership_review":
      return "marketplace";
    case "dns_zone_provision":
    case "dns_record_import":
    case "dns_verification_txt_publish":
    case "dns_zone_delete":
      return "dns";
    case "registrar_nameserver_update":
      return "registrar";
  }
}

function expectedCapabilityForAction(
  platform: LaunchPlatformKind,
  actionKind: ProviderActionKind,
  effect: "write" | "observe",
): string {
  return `${platform}:${expectedRoleForProviderAction(actionKind)}:${effect}`;
}

const targetBindingFields = {
  platform: launchPlatformKindSchema,
  capability: desktopCommercialCapabilitySchema,
  actionKind: providerActionKindSchema,
  connectionDigest: digest,
  targetDigest: digest,
  termsDigest: digest,
};

const itemParentFields = {
  parentItemId: uuid.nullable(),
  parentTermsDigest: digest.nullable(),
};

function enforceWriteBinding(
  value: { platform: LaunchPlatformKind; capability: string; actionKind: ProviderActionKind },
  ctx: z.RefinementCtx,
): void {
  const expected = expectedCapabilityForAction(value.platform, value.actionKind, "write");
  if (value.capability !== expected) {
    ctx.addIssue({
      code: "custom",
      path: ["capability"],
      message: `capability must equal ${expected}`,
    });
  }
}

function enforceObserveBinding(
  value: { platform: LaunchPlatformKind; capability: string; actionKind: ProviderActionKind },
  ctx: z.RefinementCtx,
): void {
  const expected = expectedCapabilityForAction(value.platform, value.actionKind, "observe");
  if (value.capability !== expected) {
    ctx.addIssue({
      code: "custom",
      path: ["capability"],
      message: `capability must equal ${expected}`,
    });
  }
}

function enforceParentPair(
  value: { operationItemId: string; parentItemId: string | null; parentTermsDigest: string | null },
  ctx: z.RefinementCtx,
): void {
  if (
    (value.parentItemId === null) !== (value.parentTermsDigest === null) ||
    value.parentItemId === value.operationItemId
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["parentItemId"],
      message: "parentItemId and parentTermsDigest must be paired and non-self-referential",
    });
  }
}

export const providerActionTargetItemSchema = z
  .object({
    operationItemId: uuid,
    ...targetBindingFields,
    ...itemParentFields,
  })
  .strict()
  .superRefine((value, ctx) => {
    enforceWriteBinding(value, ctx);
    enforceParentPair(value, ctx);
  });

export const providerActionTargetSetSchema = z
  .object({
    schemaVersion: z.literal(2),
    planId: uuid,
    intentKind: workflowIntentKindSchema,
    items: z.array(providerActionTargetItemSchema).min(1).max(1000),
  })
  .strict()
  .superRefine((value, ctx) => {
    const byId = new Map(value.items.map((item) => [item.operationItemId, item]));
    for (const [index, item] of value.items.entries()) {
      if (index > 0 && value.items[index - 1]!.operationItemId >= item.operationItemId) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "operationItemId"],
          message: "target items must be strictly ordered and unique",
        });
      }
      if (item.parentItemId !== null) {
        const parent = byId.get(item.parentItemId);
        if (parent === undefined || parent.termsDigest !== item.parentTermsDigest) {
          ctx.addIssue({
            code: "custom",
            path: ["items", index, "parentItemId"],
            message: "parentItemId must resolve to an item with matching termsDigest in this target set",
          });
          continue;
        }
        const seen = new Set<string>([item.operationItemId]);
        let cursor = parent;
        while (cursor.parentItemId !== null) {
          if (seen.has(cursor.operationItemId)) {
            ctx.addIssue({
              code: "custom",
              path: ["items", index, "parentItemId"],
              message: "target set dependency graph must be acyclic",
            });
            break;
          }
          seen.add(cursor.operationItemId);
          const next = byId.get(cursor.parentItemId);
          if (next === undefined) break;
          cursor = next;
        }
      }
    }
  });

export const providerActionItemApprovalSchema = z
  .object({
    schemaVersion: z.literal(2),
    typ: z.literal("gd.provider-action-approval.v2"),
    aud: z.literal("gooddealer-cloud/execution-evidence"),
    approvedOperationId: uuid,
    operationId: uuid,
    planId: uuid,
    planHash: digest,
    targetCount: z.number().int().min(1).max(1000),
    targetSetDigest: digest,
    operationItemId: uuid,
    ...targetBindingFields,
    ...itemParentFields,
    accountId: identifier,
    workspaceId: identifier,
    sourceDeviceId: identifier,
    activeLeaseEpoch: safePositiveInteger,
    credentialEpoch: safePositiveInteger,
    signingKeyId: identifier,
    signingKeyVersion: safePositiveInteger,
    authorizationHash: digest,
    trustedTimeAnchorId: digest,
    monotonicDeltaMs: safeUnsignedInteger,
    approvedAt: canonicalUtcTimestamp,
    signatureTranscriptVersion: z.literal(1),
    deviceSignature: signature,
  })
  .strict()
  .superRefine((value, ctx) => {
    enforceWriteBinding(value, ctx);
    enforceParentPair(value, ctx);
  });

export const providerActionLocalDispatchKeySchema = z
  .object({
    schemaVersion: z.literal(2),
    operationId: uuid,
    operationItemId: uuid,
    attemptNo: z.literal(1),
    localOperationKey: uuid,
  })
  .strict();

export const providerActionPreflightRefusalReasonSchema = z.enum([
  "precondition_changed",
  "connection_changed",
  "already_present",
  "already_absent",
  "listing_absent",
  "delegation_mismatch",
  "provider_state_blocked",
  "cooldown",
  "prior_outcome_unknown",
  "parent_step_failed",
  "official_api_absent",
]);

export const providerActionReconciledOutcomeSchema = z.enum([
  "matched",
  "pending",
  "verification_pending",
  "absent",
  "different",
  "rejected",
  "conflict",
  "read_failed",
]);

export const providerActionReconciledReasonSchema = z.enum([
  "postcondition_pending",
  "ownership_verifying",
  "provider_rejected",
  "precondition_changed",
  "connection_changed",
  "provider_state_blocked",
  "still_present",
  "read_failed",
]);

export const providerActionApprovalAuditPayloadSchema = z
  .object({
    schemaVersion: z.literal(2),
    stage: z.literal("approved"),
    intentKind: workflowIntentKindSchema,
    primaryPlatform: launchPlatformKindSchema,
    requiredCapabilities: z.array(desktopCommercialCapabilitySchema).min(1).max(8),
    approvedOperationId: uuid,
    operationId: uuid,
    planId: uuid,
    planHash: digest,
    targetCount: z.number().int().min(1).max(1000),
    targetSetDigest: digest,
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const [index, cap] of value.requiredCapabilities.entries()) {
      if (!cap.endsWith(":write")) {
        ctx.addIssue({
          code: "custom",
          path: ["requiredCapabilities", index],
          message: "requiredCapabilities may list write capabilities only",
        });
      }
      if (index > 0 && value.requiredCapabilities[index - 1]! >= cap) {
        ctx.addIssue({
          code: "custom",
          path: ["requiredCapabilities", index],
          message: "requiredCapabilities must be strictly ascending and unique",
        });
      }
    }
  });

const attemptAuditBindingFields = {
  schemaVersion: z.literal(2),
  ...targetBindingFields,
  approvedOperationId: uuid,
  operationId: uuid,
  operationItemId: uuid,
  attemptId: uuid,
  planHash: digest,
  approvalEnvelopeDigest: digest,
};

export const providerActionClaimAuditPayloadSchema = z
  .object({
    ...attemptAuditBindingFields,
    stage: z.literal("dispatch_claimed"),
    attemptNo: z.literal(1),
    preflightObservationDigest: digest.nullable(),
  })
  .strict()
  .superRefine(enforceWriteBinding);

export const providerActionPreflightRefusedAuditPayloadSchema = z
  .object({
    ...attemptAuditBindingFields,
    stage: z.literal("preflight_refused"),
    reason: providerActionPreflightRefusalReasonSchema,
  })
  .strict()
  .superRefine(enforceWriteBinding);

export const providerActionPreflightSatisfiedAuditPayloadSchema = z
  .object({
    ...attemptAuditBindingFields,
    stage: z.literal("preflight_satisfied"),
  })
  .strict()
  .superRefine(enforceWriteBinding);

export const providerActionReconciledAuditPayloadSchema = z
  .object({
    schemaVersion: z.literal(2),
    stage: z.literal("reconciled"),
    platform: launchPlatformKindSchema,
    capability: desktopCommercialCapabilitySchema,
    actionKind: providerActionKindSchema,
    operationId: uuid,
    operationItemId: uuid,
    attemptId: uuid,
    originalExecutionFactId: uuid,
    originalExecutionFactDigest: digest,
    originalSourceDeviceId: identifier,
    originalActiveLeaseEpoch: safePositiveInteger,
    outcome: providerActionReconciledOutcomeSchema,
    reason: providerActionReconciledReasonSchema.nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    enforceObserveBinding(value, ctx);
    const isDeleteLike =
      value.actionKind === "delist_listing" || value.actionKind === "dns_zone_delete";
    const valid =
      value.outcome === "matched"
        ? value.reason === null
        : value.outcome === "pending"
          ? value.reason === "postcondition_pending"
          : value.outcome === "verification_pending"
            ? value.reason === "ownership_verifying"
            : value.outcome === "absent"
              ? isDeleteLike
                ? value.reason === null
                : value.reason === "postcondition_pending"
              : value.outcome === "different"
                ? value.reason === "postcondition_pending" ||
                  (isDeleteLike && value.reason === "still_present")
                : value.outcome === "rejected"
                  ? value.reason === "provider_rejected"
                  : value.outcome === "read_failed"
                    ? value.reason === "read_failed"
                    : value.reason === "precondition_changed" ||
                      value.reason === "connection_changed" ||
                      value.reason === "provider_state_blocked";
    if (!valid) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "reason must match outcome and actionKind",
      });
    }
  });

export const providerActionAuditPayloadSchema = z.discriminatedUnion("stage", [
  providerActionApprovalAuditPayloadSchema,
  providerActionClaimAuditPayloadSchema,
  providerActionPreflightRefusedAuditPayloadSchema,
  providerActionPreflightSatisfiedAuditPayloadSchema,
  providerActionReconciledAuditPayloadSchema,
]);

export const providerActionClaimPayloadSchema = z
  .object({
    schemaVersion: z.literal(2),
    stage: z.literal("dispatch_claimed"),
    ...targetBindingFields,
    dispatchSemantics: z.literal("local_claim_only"),
    deduplicationScope: z.literal("local_only"),
    approvalEnvelopeDigest: digest,
    preflightObservationDigest: digest.nullable(),
  })
  .strict()
  .superRefine(enforceWriteBinding);

export function encodeProviderActionItemApprovalSignatureTranscript(value: unknown): Uint8Array {
  const { deviceSignature: _signature, ...claims } = providerActionItemApprovalSchema.parse(value);
  return encodeDomainSeparatedWireValue("GOODDEALER-PROVIDER-ACTION-APPROVAL-V2", claims);
}

export function encodeProviderActionItemApprovalEnvelope(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-PROVIDER-ACTION-APPROVAL-ENVELOPE-V2",
    providerActionItemApprovalSchema.parse(value),
  );
}

export function encodeProviderActionTargetSetDigestInput(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-PROVIDER-ACTION-TARGET-SET-V2",
    providerActionTargetSetSchema.parse(value),
  );
}

export function encodeProviderActionLocalDispatchKeyDigestInput(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-PROVIDER-ACTION-DISPATCH-KEY-V2",
    providerActionLocalDispatchKeySchema.parse(value),
  );
}

export function encodeProviderActionItemApprovalJson(value: unknown): Uint8Array {
  const bytes = new TextEncoder().encode(JSON.stringify(providerActionItemApprovalSchema.parse(value)));
  if (bytes.byteLength > maximumApprovalBytes) {
    throw new TypeError("item approval is too large");
  }
  return bytes;
}

export function decodeProviderActionItemApprovalJson(bytes: Uint8Array): ProviderActionItemApproval {
  return providerActionItemApprovalSchema.parse(decodeClosedItemApprovalJson(bytes));
}

export type ProviderActionTargetSet = z.infer<typeof providerActionTargetSetSchema>;
export type ProviderActionItemApproval = z.infer<typeof providerActionItemApprovalSchema>;
export type ProviderActionApprovalAuditPayload = z.infer<typeof providerActionApprovalAuditPayloadSchema>;
export type ProviderActionClaimAuditPayload = z.infer<typeof providerActionClaimAuditPayloadSchema>;
export type ProviderActionPreflightRefusedAuditPayload = z.infer<
  typeof providerActionPreflightRefusedAuditPayloadSchema
>;
export type ProviderActionPreflightSatisfiedAuditPayload = z.infer<
  typeof providerActionPreflightSatisfiedAuditPayloadSchema
>;
export type ProviderActionReconciledAuditPayload = z.infer<typeof providerActionReconciledAuditPayloadSchema>;
export type ProviderActionAuditPayload = z.infer<typeof providerActionAuditPayloadSchema>;
export type ProviderActionClaimPayload = z.infer<typeof providerActionClaimPayloadSchema>;
