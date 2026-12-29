import { createHash, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  decodeProviderActionItemApprovalJson,
  deviceAuditIngestRequestSchema,
  encodeDeviceAuditEventHashInput,
  encodeDeviceAuditEventSignatureTranscript,
  encodeDrainStreamEnvelope,
  encodeExecutionFactSignatureTranscript,
  encodeProviderActionItemApprovalEnvelope,
  encodeProviderActionItemApprovalJson,
  encodeProviderActionItemApprovalSignatureTranscript,
  encodeProviderActionLocalDispatchKeyDigestInput,
  encodeProviderActionTargetSetDigestInput,
  executionFactIngestRequestSchema,
  providerActionItemApprovalSchema,
  providerActionReconciledAuditPayloadSchema,
  providerActionTargetSetSchema,
} from "../src/execution-events/index";

const v = JSON.parse(
  readFileSync(new URL("../test-vectors/provider-action-evidence/valid.json", import.meta.url), "utf8"),
);
const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
const devicePublicKey = Buffer.concat([spkiPrefix, Buffer.from(v.devicePublicKey, "base64url")]);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64url");
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("ProviderExecutionEvidenceV2 unified contracts", () => {
  it("matches generated target set, approval, audit chain, and execution fact byte digests", () => {
    expect(providerActionItemApprovalSchema.parse(v.approval)).toEqual(v.approval);
    expect(providerActionTargetSetSchema.parse(v.targetSet)).toEqual(v.targetSet);
    expect(hex(encodeProviderActionItemApprovalSignatureTranscript(v.approval))).toBe(v.bytes.approvalTranscript);
    expect(hex(encodeProviderActionItemApprovalEnvelope(v.approval))).toBe(v.bytes.approvalEnvelope);
    expect(hex(encodeProviderActionTargetSetDigestInput(v.targetSet))).toBe(v.bytes.targetSet);
    expect(hex(encodeProviderActionLocalDispatchKeyDigestInput(v.dispatchKey))).toBe(v.bytes.dispatchKey);
    expect(hash(encodeProviderActionItemApprovalEnvelope(v.approval))).toBe(v.approvalEnvelopeDigest);
    expect(decodeProviderActionItemApprovalJson(encodeProviderActionItemApprovalJson(v.approval))).toEqual(v.approval);

    const key = { key: devicePublicKey, format: "der" as const, type: "spki" as const };
    expect(verify(null, encodeProviderActionItemApprovalSignatureTranscript(v.approval), key, Buffer.from(v.approval.deviceSignature, "base64url"))).toBe(true);
    expect(verify(null, encodeExecutionFactSignatureTranscript(v.fact), key, Buffer.from(v.fact.deviceSignature, "base64url"))).toBe(true);
    for (const audit of [v.approvalAudit, v.claimAudit, v.preflightRefusedAudit, v.preflightSatisfiedAudit, v.reconciledAudit]) {
      expect(hash(encodeDeviceAuditEventHashInput(audit))).toBe(audit.eventHash);
      expect(verify(null, encodeDeviceAuditEventSignatureTranscript(audit), key, Buffer.from(audit.deviceSignature, "base64url"))).toBe(true);
    }
    expect(hash(encodeDrainStreamEnvelope("execution_fact", v.fact))).toBe(
      v.reconciledAudit.payloadRedacted.originalExecutionFactDigest,
    );
  });

  it("supports heterogeneous composite DNS switch and publish->DNS challenge DAG linkage", () => {
    const composite = v.dnsSwitchComposite;
    expect(providerActionTargetSetSchema.parse(composite.targetSet)).toEqual(composite.targetSet);
    expect(hash(encodeProviderActionTargetSetDigestInput(composite.targetSet))).toBe(composite.targetSetDigest);
    expect(providerActionItemApprovalSchema.parse(composite.step1Approval)).toEqual(composite.step1Approval);
    expect(providerActionItemApprovalSchema.parse(composite.step2Approval)).toEqual(composite.step2Approval);
    expect(
      deviceAuditIngestRequestSchema.safeParse({
        schemaVersion: 1,
        event: {
          ...v.approvalAudit,
          targetRef: composite.approvalAuditPayload.approvedOperationId,
          payloadRedacted: composite.approvalAuditPayload,
        },
      }).success,
    ).toBe(true);

    const pub = v.publishWithDnsComposite;
    expect(providerActionTargetSetSchema.parse(pub.targetSet)).toEqual(pub.targetSet);
    expect(hash(encodeProviderActionTargetSetDigestInput(pub.targetSet))).toBe(pub.targetSetDigest);
    expect(providerActionItemApprovalSchema.parse(pub.dnsApproval)).toEqual(pub.dnsApproval);
    expect(pub.dnsClaimAuditPayload.preflightObservationDigest).not.toBeNull();
  });

  it("rejects cross-platform capability substitution and cross-role replay", () => {
    // Spaceship platform cannot pair with cloudflare:dns:write or afternic:marketplace:write
    expect(
      providerActionItemApprovalSchema.safeParse({
        ...v.approval,
        platform: "spaceship",
        capability: "afternic:marketplace:write",
      }).success,
    ).toBe(false);
    // dns_zone_provision requires dns role, never registrar role
    expect(
      providerActionItemApprovalSchema.safeParse({
        ...v.approval,
        platform: "cloudflare",
        actionKind: "dns_zone_provision",
        capability: "cloudflare:registrar:observe",
      }).success,
    ).toBe(false);
    // Reconciled must use observe capability matching (platform, role)
    expect(
      providerActionReconciledAuditPayloadSchema.safeParse({
        ...v.reconciledAudit.payloadRedacted,
        capability: "afternic:marketplace:write",
      }).success,
    ).toBe(false);
    expect(
      providerActionReconciledAuditPayloadSchema.safeParse({
        ...v.reconciledAudit.payloadRedacted,
        outcome: "matched",
        reason: "postcondition_pending",
      }).success,
    ).toBe(false);
    // Unknown eventType or mismatched targetType fail ingest
    expect(
      executionFactIngestRequestSchema.safeParse({
        schemaVersion: 1,
        fact: { ...v.fact, eventType: "afternic_delist_dispatch_claimed" },
      }).success,
    ).toBe(false);
    expect(
      deviceAuditIngestRequestSchema.safeParse({
        schemaVersion: 1,
        event: { ...v.approvalAudit, targetType: "provider_action_attempt" },
      }).success,
    ).toBe(false);
  });

  it("rejects target set parent mismatches, cycles, unsorted items, and duplicate JSON keys", () => {
    const composite = v.dnsSwitchComposite;
    const [step1, step2] = composite.targetSet.items;
    expect(
      providerActionTargetSetSchema.safeParse({
        ...composite.targetSet,
        items: [step2, step1],
      }).success,
    ).toBe(false);
    expect(
      providerActionTargetSetSchema.safeParse({
        ...composite.targetSet,
        items: [step1, { ...step2, parentTermsDigest: step2.termsDigest }],
      }).success,
    ).toBe(false);
    expect(
      providerActionTargetSetSchema.safeParse({
        ...composite.targetSet,
        items: [
          { ...step1, parentItemId: step2.operationItemId, parentTermsDigest: step2.termsDigest },
          step2,
        ],
      }).success,
    ).toBe(false);

    const duplicatedKeyJson = new TextEncoder().encode(
      `{"schemaVersion":2,"schemaVersion":2,${JSON.stringify(v.approval).slice(1)}`,
    );
    expect(() => decodeProviderActionItemApprovalJson(duplicatedKeyJson)).toThrow("duplicate");
  });
});
