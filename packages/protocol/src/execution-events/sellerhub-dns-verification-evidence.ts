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
const purpose = z.literal("publish_verification_txt");

const auditPurpose = {
  schemaVersion: z.literal(1),
  provider: z.literal("cloudflare"),
  action: purpose,
};
const approvalIdentity = {
  approvedOperationId: uuid,
  operationId: uuid,
  planId: uuid,
  planHash: digest,
  targetCount: z.number().int().min(1).max(10),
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

export const sellerHubDnsVerificationApprovalAuditPayloadSchema = z.object({
  ...auditPurpose,
  ...approvalIdentity,
  stage: z.literal("approved"),
}).strict();

export const sellerHubDnsVerificationClaimAuditPayloadSchema = z.object({
  ...auditPurpose,
  ...approvedAttemptIdentity,
  stage: z.literal("dispatch_claimed"),
  attemptNo: z.literal(1),
}).strict();

export const sellerHubDnsVerificationPreflightRefusedAuditPayloadSchema = z.object({
  ...auditPurpose,
  ...approvedAttemptIdentity,
  stage: z.literal("preflight_refused"),
  reason: z.enum(["delegation_mismatch", "precondition_changed", "connection_changed", "already_present"]),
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
export const sellerHubDnsVerificationReconciledAuditPayloadSchema = z.discriminatedUnion("outcome", [
  z.object({ ...reconciliation, outcome: z.literal("matched"), reason: z.null() }).strict(),
  z.object({ ...reconciliation, outcome: z.literal("different"), reason: z.literal("postcondition_pending") }).strict(),
  z.object({ ...reconciliation, outcome: z.literal("read_failed"), reason: z.literal("read_failed") }).strict(),
]);

export const sellerHubDnsVerificationClaimPayloadSchema = z.object({
  ...auditPurpose,
  stage: z.literal("dispatch_claimed"),
  dispatchSemantics: z.literal("local_claim_only"),
  deduplicationScope: z.literal("local_only"),
  requestDigest: digest,
  approvalEnvelopeDigest: digest,
}).strict();

export const sellerHubDnsVerificationItemApprovalSchema = z.object({
  schemaVersion: z.literal(1),
  typ: z.literal("gd.sellerhub-dns-verification-item-approval.v1"),
  aud: z.literal("gooddealer-cloud/execution-evidence"),
  ...approvalIdentity,
  operationItemId: uuid,
  capability: z.literal("cloudflare:dns:write"),
  action: purpose,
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
export type SellerHubDnsVerificationItemApproval = z.infer<typeof sellerHubDnsVerificationItemApprovalSchema>;

export const sellerHubDnsVerificationAuditPayloadSchema = z.union([
  sellerHubDnsVerificationApprovalAuditPayloadSchema,
  sellerHubDnsVerificationClaimAuditPayloadSchema,
  sellerHubDnsVerificationPreflightRefusedAuditPayloadSchema,
  sellerHubDnsVerificationReconciledAuditPayloadSchema,
]);

const targetSetSchema = z.object({
  schemaVersion: z.literal(1),
  planId: uuid,
  action: purpose,
  items: z.array(z.object({ operationItemId: uuid, requestDigest: digest }).strict()).min(1).max(10),
}).strict().refine(({ items }) => items.every(
  ({ operationItemId }, index) => index === 0 || items[index - 1]!.operationItemId < operationItemId,
), { path: ["items"], message: "target items must be strictly ordered and unique" });

export function encodeSellerHubDnsVerificationItemApprovalSignatureTranscript(value: unknown): Uint8Array {
  const { deviceSignature: _signature, ...claims } = sellerHubDnsVerificationItemApprovalSchema.parse(value);
  return encodeDomainSeparatedWireValue("GOODDEALER-SELLERHUB-DNS-VERIFICATION-ITEM-APPROVAL-V1", claims);
}

export function encodeSellerHubDnsVerificationItemApprovalEnvelope(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-SELLERHUB-DNS-VERIFICATION-ITEM-APPROVAL-ENVELOPE-V1",
    sellerHubDnsVerificationItemApprovalSchema.parse(value),
  );
}

export function encodeSellerHubDnsVerificationTargetSetDigestInput(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue("GOODDEALER-SELLERHUB-DNS-VERIFICATION-TARGET-SET-V1", targetSetSchema.parse(value));
}


export function decodeSellerHubDnsVerificationItemApprovalJson(bytes: Uint8Array): SellerHubDnsVerificationItemApproval {
  return sellerHubDnsVerificationItemApprovalSchema.parse(decodeClosedItemApprovalJson(bytes));
}

const sellerHubDnsVerificationLocalDispatchKeySchema = z.object({
  schemaVersion: z.literal(1),
  operationId: uuid,
  operationItemId: uuid,
  attemptNo: z.literal(1),
  localOperationKey: uuid,
}).strict();

export function encodeSellerHubDnsVerificationLocalDispatchKeyDigestInput(value: unknown): Uint8Array {
  return encodeDomainSeparatedWireValue(
    "GOODDEALER-SELLERHUB-DNS-VERIFICATION-LOCAL-DISPATCH-KEY-V1",
    sellerHubDnsVerificationLocalDispatchKeySchema.parse(value),
  );
}
