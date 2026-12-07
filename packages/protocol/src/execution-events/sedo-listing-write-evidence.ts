/**
 * Execution evidence for Sedo Basic API v1 listing writes (`DomainInsert`, `DomainEdit`,
 * `DomainDelete`). Each plan targets 1..=50 domains under one action. Because Sedo documents no
 * write idempotency and runs asynchronous post-insert background validation on `DomainInsert`,
 * dispatch claims stay local and outcomes reconcile against a fresh `DomainListExtended` read.
 */
import { decodeClosedItemApprovalJson } from "./closed-item-approval-json";
import { z } from "zod";
import {
  canonicalUtcTimestamp,
  encodeDomainSeparatedWireValue,
  identifier,
  safePositiveInteger,
  safeUnsignedInteger,
} from "../wire/index";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const digest = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u);
const signature = z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/u);
const SEDO_LISTING_WRITE_ACTIONS = ["domain_insert", "domain_edit", "domain_delete"] as const;
const actionSchema = z.enum(SEDO_LISTING_WRITE_ACTIONS);

const auditPurpose = {
  schemaVersion: z.literal(1),
  provider: z.literal("sedo"),
  action: actionSchema,
};
const approvalIdentity = {
  approvedOperationId: uuid,
  operationId: uuid,
  planId: uuid,
  planHash: digest,
  targetCount: z.number().int().min(1).max(50),
  targetSetDigest: digest,
};
const attemptIdentity = {
  operationId: uuid,
  operationItemId: uuid,
  attemptId: uuid,
};
const approvedAttemptIdentity = {
  ...attemptIdentity,
  approvedOperationId: uuid,
  planHash: digest,
  requestDigest: digest,
  approvalEnvelopeDigest: digest,
};

export const sedoListingWriteApprovalAuditPayloadSchema = z.object({
  ...auditPurpose,
  ...approvalIdentity,
  stage: z.literal("approved"),
}).strict();

export const sedoListingWriteClaimAuditPayloadSchema = z.object({
  ...auditPurpose,
  ...approvedAttemptIdentity,
  stage: z.literal("dispatch_claimed"),
  attemptNo: z.literal(1),
}).strict();

export const sedoListingWritePreflightRefusedAuditPayloadSchema = z.object({
  ...auditPurpose,
  ...approvedAttemptIdentity,
  stage: z.literal("preflight_refused"),
  reason: z.enum(["precondition_changed", "connection_changed", "provider_state_blocked"]),
}).strict();

const reconciliation = {
  ...auditPurpose,
  ...attemptIdentity,
  stage: z.literal("reconciled"),
  originalExecutionFactId: uuid,
  originalExecutionFactDigest: digest,
  originalSourceDeviceId: identifier,
  originalActiveLeaseEpoch: safePositiveInteger,
};
export const sedoListingWriteReconciledAuditPayloadSchema = z.discriminatedUnion("outcome", [
  z.object({ ...reconciliation, outcome: z.literal("matched"), reason: z.null() }).strict(),
  z.object({
    ...reconciliation,
    action: z.literal("domain_insert"),
    outcome: z.literal("pending_review"),
    reason: z.literal("postcondition_pending"),
  }).strict(),
  z.object({ ...reconciliation, outcome: z.literal("different"), reason: z.literal("postcondition_pending") }).strict(),
  z.object({ ...reconciliation, outcome: z.literal("read_failed"), reason: z.literal("read_failed") }).strict(),
  z.object({ ...reconciliation, outcome: z.literal("rejected"), reason: z.literal("provider_rejected") }).strict(),
]);

export const sedoListingWriteClaimPayloadSchema = z.object({
  ...auditPurpose,
  stage: z.literal("dispatch_claimed"),
  dispatchSemantics: z.literal("local_claim_only"),
  deduplicationScope: z.literal("local_only"),
  requestDigest: digest,
  approvalEnvelopeDigest: digest,
}).strict();

export const sedoListingWriteItemApprovalSchema = z.object({
  schemaVersion: z.literal(1),
  typ: z.literal("gd.sedo-listing-write-item-approval.v1"),
  aud: z.literal("gooddealer-cloud/execution-evidence"),
  ...approvalIdentity,
  operationItemId: uuid,
  capability: z.literal("sedo:marketplace:write"),
  action: actionSchema,
  requestDigest: digest,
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
}).strict();
export type SedoListingWriteItemApproval = z.infer<typeof sedoListingWriteItemApprovalSchema>;

export const sedoListingWriteAuditPayloadSchema = z.union([
  sedoListingWriteApprovalAuditPayloadSchema,
  sedoListingWriteClaimAuditPayloadSchema,
  sedoListingWritePreflightRefusedAuditPayloadSchema,
  sedoListingWriteReconciledAuditPayloadSchema,
]);

const targetSetSchema = z.object({
  schemaVersion: z.literal(1),
  planId: uuid,
  action: actionSchema,
  items: z.array(z.object({ operationItemId: uuid, requestDigest: digest }).strict()).min(1).max(50),
}).strict().refine(({ items }) => items.every(
  ({ operationItemId }, index) => index === 0 || items[index - 1]!.operationItemId < operationItemId,
), { path: ["items"], message: "target items must be strictly ordered and unique" });

export function encodeSedoListingWriteItemApprovalSignatureTranscript(value: unknown): Uint8Array {
  const { deviceSignature: _signature, ...claims } = sedoListingWriteItemApprovalSchema.parse(value);
  return encodeDomainSeparatedWireValue("GOODDEALER-SEDO-LISTING-WRITE-ITEM-APPROVAL-V1", claims);
}

export function encodeSedoListingWriteItemApprovalEnvelope(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-SEDO-LISTING-WRITE-ITEM-APPROVAL-ENVELOPE-V1",
    sedoListingWriteItemApprovalSchema.parse(value),
  );
}

export function encodeSedoListingWriteTargetSetDigestInput(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue("GOODDEALER-SEDO-LISTING-WRITE-TARGET-SET-V1", targetSetSchema.parse(value));
}

export function decodeSedoListingWriteItemApprovalJson(bytes: Uint8Array): SedoListingWriteItemApproval {
  return sedoListingWriteItemApprovalSchema.parse(decodeClosedItemApprovalJson(bytes));
}

const sedoListingWriteLocalDispatchKeySchema = z.object({
  schemaVersion: z.literal(1),
  operationId: uuid,
  operationItemId: uuid,
  attemptNo: z.literal(1),
  localOperationKey: uuid,
}).strict();

export function encodeSedoListingWriteLocalDispatchKeyDigestInput(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-SEDO-LISTING-WRITE-LOCAL-DISPATCH-KEY-V1",
    sedoListingWriteLocalDispatchKeySchema.parse(value),
  );
}
