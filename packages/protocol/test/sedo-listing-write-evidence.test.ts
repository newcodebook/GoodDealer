import { describe, expect, it } from "vitest";
import {
  sedoListingWriteItemApprovalSchema,
  sedoListingWriteReconciledAuditPayloadSchema,
  encodeSedoListingWriteItemApprovalSignatureTranscript,
  encodeSedoListingWriteTargetSetDigestInput,
} from "../src/execution-events/sedo-listing-write-evidence";
import { deviceAuditIngestRequestSchema } from "../src/execution-events/ingest";
import { encodeAtomStandardListingItemApprovalSignatureTranscript } from "../src/execution-events/atom-standard-listing-evidence";

const id = "11111111-1111-4111-a111-111111111111";
const digest = "A".repeat(43);
const approval = {
  schemaVersion: 1,
  typ: "gd.sedo-listing-write-item-approval.v1",
  aud: "gooddealer-cloud/execution-evidence",
  approvedOperationId: id,
  operationId: id,
  planId: id,
  planHash: digest,
  targetCount: 1,
  targetSetDigest: digest,
  operationItemId: id,
  capability: "sedo:marketplace:write",
  action: "domain_insert" as const,
  requestDigest: digest,
  accountId: "account-a",
  workspaceId: "workspace-a",
  sourceDeviceId: "device-a",
  activeLeaseEpoch: 1,
  credentialEpoch: 1,
  signingKeyId: "key-a",
  signingKeyVersion: 1,
  authorizationHash: digest,
  trustedTimeAnchorId: digest,
  monotonicDeltaMs: 0,
  approvedAt: "2026-12-06T00:00:00Z",
  signatureTranscriptVersion: 1,
  deviceSignature: "A".repeat(86),
};

describe("Sedo listing write evidence", () => {
  it("signs domain_insert, domain_edit, and domain_delete distinctly from Atom", () => {
    for (const action of ["domain_insert", "domain_edit", "domain_delete"] as const) {
      const entry = { ...approval, action };
      expect(sedoListingWriteItemApprovalSchema.parse(entry)).toEqual(entry);
    }
    const atom = {
      ...approval,
      action: "add_standard",
      typ: "gd.atom-standard-listing-item-approval.v1",
      capability: "atom:marketplace:write",
    };
    expect(encodeSedoListingWriteItemApprovalSignatureTranscript(approval))
      .not.toEqual(encodeAtomStandardListingItemApprovalSignatureTranscript(atom));
    expect(() => encodeSedoListingWriteItemApprovalSignatureTranscript(atom)).toThrow();
    expect(() => encodeAtomStandardListingItemApprovalSignatureTranscript(approval)).toThrow();
  });

  it("enforces the 50-item Sedo ceiling and rejects foreign capabilities or extra fields", () => {
    for (const change of [
      { action: "domain_status" },
      { capability: "sedo:marketplace:observe" },
      { capability: "atom:marketplace:write" },
      { signkey: "refuse" },
      { password: "refuse" },
      { targetCount: 51 },
      { targetCount: 0 },
    ]) {
      expect(sedoListingWriteItemApprovalSchema.safeParse({ ...approval, ...change }).success, JSON.stringify(change)).toBe(false);
    }
    const targetItems51 = Array.from({ length: 51 }, (_, i) => ({
      operationItemId: `11111111-1111-4111-a111-${String(i).padStart(12, "0")}`,
      requestDigest: digest,
    }));
    expect(() => encodeSedoListingWriteTargetSetDigestInput({
      schemaVersion: 1,
      planId: id,
      action: "domain_insert",
      items: targetItems51,
    })).toThrow();
  });

  it("allows pending_review only for domain_insert reconciliation", () => {
    const base = {
      schemaVersion: 1,
      provider: "sedo",
      stage: "reconciled",
      operationId: id,
      operationItemId: id,
      attemptId: id,
      originalExecutionFactId: id,
      originalExecutionFactDigest: digest,
      originalSourceDeviceId: "device-a",
      originalActiveLeaseEpoch: 1,
    };
    expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
      ...base, action: "domain_insert", outcome: "pending_review", reason: "postcondition_pending",
    }).success).toBe(true);
    for (const action of ["domain_edit", "domain_delete"] as const) {
      expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
        ...base, action, outcome: "pending_review", reason: "postcondition_pending",
      }).success).toBe(false);
      expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
        ...base, action, outcome: "matched", reason: null,
      }).success).toBe(true);
    }
    for (const action of ["domain_insert", "domain_edit", "domain_delete"] as const) {
      expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
        ...base, action, outcome: "rejected", reason: "provider_rejected",
      }).success).toBe(true);
      expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
        ...base, action, outcome: "rejected", reason: "postcondition_pending",
      }).success).toBe(false);
      expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
        ...base, action, outcome: "rejected", reason: null,
      }).success).toBe(false);
    }
    expect(sedoListingWriteReconciledAuditPayloadSchema.safeParse({
      ...base, action: "domain_insert", outcome: "matched", reason: "postcondition_pending",
    }).success).toBe(false);
  });

  it("admits Sedo approval and pending_review reconciliation through deviceAuditIngestRequestSchema", () => {
    const baseEvent = {
      schemaVersion: 1,
      auditEventId: id,
      auditEventKind: "device" as const,
      eventType: "approved_operation_execution" as const,
      accountId: "account-a",
      actorKind: "user" as const,
      authorizationSource: "approved_operation" as const,
      targetType: "sedo_listing_write_approval",
      targetRef: id,
      sourceDeviceId: "device-a",
      credentialEpoch: 1,
      chainId: digest,
      auditSequence: 1,
      previousHash: "qNhif0AJWgKL2IWy5ylAUyTNimMebPbmmrUrz0U-NA8",
      eventHash: digest,
      occurredAt: "2026-12-06T00:00:00Z",
      signingKeyId: "key-a",
      signingKeyVersion: 1,
      signingKeyPurpose: "device_identity_audit" as const,
      trustedTimeAnchorId: digest,
      monotonicDeltaMs: 1000,
      authorizationContextHash: digest,
      signatureTranscriptVersion: 1,
      deviceSignature: "A".repeat(86),
      scopeKind: "workspace" as const,
      workspaceId: "workspace-a",
      activeLeaseEpoch: 1,
      payloadRedacted: {
        schemaVersion: 1,
        provider: "sedo" as const,
        action: "domain_insert" as const,
        approvedOperationId: id,
        operationId: id,
        planId: id,
        planHash: digest,
        targetCount: 1,
        targetSetDigest: digest,
        stage: "approved" as const,
      },
    };
    expect(deviceAuditIngestRequestSchema.safeParse({ schemaVersion: 1, event: baseEvent }).success).toBe(true);
    expect(deviceAuditIngestRequestSchema.safeParse({
      schemaVersion: 1,
      event: {
        ...baseEvent,
        payloadRedacted: { ...baseEvent.payloadRedacted, targetCount: 51 },
      },
    }).success).toBe(false);

    const reconciledEvent = {
      ...baseEvent,
      actorKind: "device_service" as const,
      eventType: "runtime_security_lifecycle" as const,
      authorizationSource: "runtime_security_context" as const,
      targetType: "sedo_listing_write_attempt",
      targetRef: id,
      payloadRedacted: {
        schemaVersion: 1,
        provider: "sedo" as const,
        action: "domain_insert" as const,
        stage: "reconciled" as const,
        operationId: id,
        operationItemId: id,
        attemptId: id,
        originalExecutionFactId: id,
        originalExecutionFactDigest: digest,
        originalSourceDeviceId: "device-a",
        originalActiveLeaseEpoch: 1,
        outcome: "pending_review" as const,
        reason: "postcondition_pending" as const,
      },
    };
    expect(deviceAuditIngestRequestSchema.safeParse({ schemaVersion: 1, event: reconciledEvent }).success).toBe(true);
    expect(deviceAuditIngestRequestSchema.safeParse({
      schemaVersion: 1,
      event: {
        ...reconciledEvent,
        payloadRedacted: { ...reconciledEvent.payloadRedacted, action: "domain_edit" as const },
      },
    }).success).toBe(false);
  });
});
