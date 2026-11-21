import { createHash, createPrivateKey, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decodeSellerHubDnsVerificationItemApprovalJson,
  deviceAuditIngestRequestSchema, executionFactIngestRequestSchema,
  encodeSellerHubDnsVerificationItemApprovalSignatureTranscript,
  encodeSellerHubDnsVerificationItemApprovalEnvelope,
  encodeSellerHubDnsVerificationTargetSetDigestInput,
  encodeSellerHubCreateListingItemApprovalSignatureTranscript,
  sellerHubDnsVerificationItemApprovalSchema,
  sellerHubDnsVerificationPreflightRefusedAuditPayloadSchema,
  sellerHubDnsVerificationReconciledAuditPayloadSchema,
} from "../src/execution-events/index";
const approvalVector = JSON.parse(readFileSync(new URL("../test-vectors/sellerhub-dns-verification/approval.json", import.meta.url), "utf8"));
const dispatch = JSON.parse(readFileSync(new URL("../test-vectors/sellerhub-dns-verification/dispatch.json", import.meta.url), "utf8"));
const { approval } = approvalVector;
const hash = (input: Uint8Array) => createHash("sha256").update(input).digest("base64url");

describe("SellerHub DNS verification closed evidence", () => {
  it("pins the purpose-separated deterministic signature, target set, and envelope", () => {
    const transcript = encodeSellerHubDnsVerificationItemApprovalSignatureTranscript(approval);
    expect(Buffer.from(transcript).toString("hex")).toBe(approvalVector.approvalTranscript);
    expect(hash(encodeSellerHubDnsVerificationItemApprovalEnvelope(approval))).toBe(approvalVector.approvalEnvelopeDigest);
    expect(hash(encodeSellerHubDnsVerificationTargetSetDigestInput(approvalVector.targetSet))).toBe(approval.targetSetDigest);
    const publicKey = createPublicKey(createPrivateKey({ format: "der", type: "pkcs8", key:
      Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 85)]) }));
    expect(verify(null, transcript, publicKey, Buffer.from(approval.deviceSignature, "base64url"))).toBe(true);
  });
  it("accepts only the bounded Cloudflare TXT purpose", () => {
    expect(sellerHubDnsVerificationItemApprovalSchema.parse(approval)).toEqual(approval);
    for (const patch of [{ capability: "spaceship:marketplace:write" }, { action: "create_listing" },
      { typ: "gd.sellerhub-create-listing-item-approval.v1" }, { targetCount: 11 }, { targetCount: 0 }, { txt: "private" }])
      expect(sellerHubDnsVerificationItemApprovalSchema.safeParse({ ...approval, ...patch }).success).toBe(false);
    expect(() => encodeSellerHubCreateListingItemApprovalSignatureTranscript(approval)).toThrow();
    const duplicate = '{"\\u0061ction":"publish_verification_txt",' + JSON.stringify(approval).slice(1);
    expect(() => decodeSellerHubDnsVerificationItemApprovalJson(Buffer.from(duplicate))).toThrow();
  });
  it("rejects unordered, duplicate, and expanded TXT target sets", () => {
    const { targetSet } = approvalVector;
    expect(() => encodeSellerHubDnsVerificationTargetSetDigestInput({ ...targetSet, items: Array(11).fill(targetSet.items[0]) })).toThrow();
    expect(() => encodeSellerHubDnsVerificationTargetSetDigestInput({ ...targetSet, items: [targetSet.items[0], targetSet.items[0]] })).toThrow();
    expect(() => encodeSellerHubDnsVerificationTargetSetDigestInput({ ...targetSet, action: "create_listing" })).toThrow();
  });
  it("strictly binds all transport stages to their DNS targets and provider", () => {
    for (const event of [dispatch.approveAudit, dispatch.claimAudit, dispatch.preflightAudit, dispatch.reconciledAudit]) {
      expect(deviceAuditIngestRequestSchema.safeParse({ schemaVersion: 1, event }).success).toBe(true);
      for (const patch of [{ targetType: "sellerhub_create_listing_attempt" },
        { payloadRedacted: { ...event.payloadRedacted, provider: "spaceship" } },
        { payloadRedacted: { ...event.payloadRedacted, zoneId: "private" } }])
        expect(deviceAuditIngestRequestSchema.safeParse({ schemaVersion: 1, event: { ...event, ...patch } }).success).toBe(false);
    }
    expect(executionFactIngestRequestSchema.safeParse({ schemaVersion: 1, fact: dispatch.fact }).success).toBe(true);
    expect(executionFactIngestRequestSchema.safeParse({ schemaVersion: 1, fact: { ...dispatch.fact, eventType: "sellerhub_create_listing_dispatch_claimed" } }).success).toBe(false);
  });
  it.each(["delegation_mismatch", "precondition_changed", "connection_changed", "already_present"])("records %s without a dispatch fact", (reason) => {
    expect(sellerHubDnsVerificationPreflightRefusedAuditPayloadSchema.safeParse({ ...dispatch.preflightAudit.payloadRedacted, reason }).success).toBe(true);
  });
  it("reconciles only exact original-source evidence with closed outcomes", () => {
    const original = dispatch.reconciledAudit.payloadRedacted;
    for (const pair of [{ outcome: "matched", reason: null }, { outcome: "different", reason: "postcondition_pending" }, { outcome: "read_failed", reason: "read_failed" }])
      expect(sellerHubDnsVerificationReconciledAuditPayloadSchema.safeParse({ ...original, ...pair }).success).toBe(true);
    for (const patch of [{ outcome: "matched", reason: "postcondition_pending" }, { outcome: "published" }, { originalActiveLeaseEpoch: 0 }, { originalSourceDeviceId: undefined }, { txtValue: "private" }])
      expect(sellerHubDnsVerificationReconciledAuditPayloadSchema.safeParse({ ...original, ...patch }).success).toBe(false);
  });
});
