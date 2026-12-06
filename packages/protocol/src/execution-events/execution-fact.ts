import { sellerHubDnsVerificationClaimPayloadSchema } from "./sellerhub-dns-verification-evidence";
import { atomStandardListingClaimPayloadSchema } from "./atom-standard-listing-evidence";
import { sedoListingWriteClaimPayloadSchema } from "./sedo-listing-write-evidence";
import { sellerHubDelistClaimPayloadSchema } from "./sellerhub-delist-evidence";
import { sellerHubCreateListingClaimPayloadSchema } from "./sellerhub-create-listing-evidence";
import { atomStandardDelistClaimPayloadSchema } from "./atom-standard-delist-evidence";
import { sellerHubBinPriceClaimPayloadSchema } from "./sellerhub-bin-price-evidence";
import { afternicListingPlanClaimPayloadSchema, afternicOwnershipReviewClaimPayloadSchema } from "./afternic-listing-plan-evidence";
import { afternicListingWriteClaimPayloadSchema } from "./afternic-listing-write-evidence";
import { afternicDelistClaimPayloadSchema } from "./afternic-delist-evidence";
import { z } from "zod";

import { sha256DigestSchema } from "../workspace/index";
import {
  base64Url,
  canonicalUtcTimestamp,
  encodeDomainSeparatedWireValue,
  identifier,
  safePositiveInteger,
  safeUnsignedInteger,
} from "../wire/index";
import { redactedWireValueSchema } from "./redacted-wire-value";

export const EXECUTION_FACT_SCHEMA_VERSION = 1 as const;

export const executionAuthorizationEvidenceSchema = z
  .object({
    approvedOperationDigest: sha256DigestSchema,
    approvedOperationEnvelope: base64Url.max(8192),
    signingKeyId: identifier,
    signingKeyVersion: safePositiveInteger,
    credentialEpoch: safePositiveInteger,
    signatureTranscriptVersion: safePositiveInteger,
  })
  .strict();

export const executionFactSchema = z
  .object({
    schemaVersion: z.literal(EXECUTION_FACT_SCHEMA_VERSION),
    executionFactId: identifier,
    operationId: identifier,
    operationItemId: identifier,
    workflowNodeId: identifier,
    attemptId: identifier,
    attemptNo: safePositiveInteger,
    approvedOperationId: identifier,
    planHash: sha256DigestSchema,
    idempotencyKeyHash: sha256DigestSchema,
    sourceDeviceId: identifier,
    workspaceId: identifier,
    activeLeaseEpoch: safePositiveInteger,
    executionFactSequence: safePositiveInteger,
    eventType: identifier,
    evidenceLevel: identifier,
    occurredAt: canonicalUtcTimestamp,
    signingKeyId: identifier,
    signingKeyVersion: safePositiveInteger,
    credentialEpoch: safePositiveInteger,
    trustedTimeAnchorId: identifier,
    monotonicDeltaMs: safeUnsignedInteger,
    requestStartBoundary: canonicalUtcTimestamp,
    authorizationHash: sha256DigestSchema,
    executionAuthorizationEvidence: executionAuthorizationEvidenceSchema,
    signatureTranscriptVersion: safePositiveInteger,
    payloadRedacted: redactedWireValueSchema,
    auditEventRef: identifier,
    auditEventHash: sha256DigestSchema,
    deviceSignature: base64Url.max(1024),
  })
  .strict();

export function encodeExecutionFactSignatureTranscript(value: unknown): Uint8Array {
  const parsed = executionFactSchema.parse(value);
  const { deviceSignature: _deviceSignature, ...factWithoutSignature } = parsed;
  return encodeDomainSeparatedWireValue("GOODDEALER-EXECUTION-FACT-V1", factWithoutSignature);
}

export type ExecutionAuthorizationEvidence = z.infer<typeof executionAuthorizationEvidenceSchema>;
export type ExecutionFact = z.infer<typeof executionFactSchema>;

/** Concrete transport schema for the currently supported producer, preserving the execution_fact v1 fields. */
export const executionFactTransportSchema = executionFactSchema.extend({payloadRedacted:z.union([afternicDelistClaimPayloadSchema,afternicListingWriteClaimPayloadSchema,afternicListingPlanClaimPayloadSchema,afternicOwnershipReviewClaimPayloadSchema,sellerHubBinPriceClaimPayloadSchema, sellerHubCreateListingClaimPayloadSchema, sellerHubDnsVerificationClaimPayloadSchema, atomStandardDelistClaimPayloadSchema,atomStandardListingClaimPayloadSchema,sedoListingWriteClaimPayloadSchema,sellerHubDelistClaimPayloadSchema])});
