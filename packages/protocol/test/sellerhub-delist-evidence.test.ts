import { describe, expect, it } from "vitest";
import {
  encodeSellerHubDelistItemApprovalEnvelope,
  encodeSellerHubDelistItemApprovalSignatureTranscript,
  sellerHubDelistAuditPayloadSchema,
} from "../src/execution-events";

const digest = "A".repeat(42) + "A";
const signature = "A".repeat(85) + "A";
const approval = {
  schemaVersion: 1,
  typ: "gd.sellerhub-delist-item-approval.v1",
  aud: "gooddealer-cloud/execution-evidence",
  approvedOperationId: "11111111-1111-4111-a111-111111111111",
  operationId: "22222222-2222-4222-a222-222222222222",
  planId: "33333333-3333-4333-a333-333333333333",
  planHash: digest,
  targetCount: 1,
  targetSetDigest: digest,
  operationItemId: "44444444-4444-4444-a444-444444444444",
  capability: "spaceship:marketplace:write",
  action: "remove_listing",
  requestDigest: digest,
  accountId: "account-local",
  workspaceId: "workspace-local",
  sourceDeviceId: "device-local",
  activeLeaseEpoch: 1,
  credentialEpoch: 1,
  signingKeyId: "key-local",
  signingKeyVersion: 1,
  authorizationHash: digest,
  trustedTimeAnchorId: digest,
  monotonicDeltaMs: 0,
  approvedAt: "2026-11-20T00:00:00Z",
  signatureTranscriptVersion: 1,
  deviceSignature: signature,
};

describe("SellerHub delist evidence", () => {
  it("separates removal approval from other SellerHub write purposes", () => {
    expect(encodeSellerHubDelistItemApprovalSignatureTranscript(approval)).not.toEqual(
      encodeSellerHubDelistItemApprovalEnvelope(approval),
    );
    expect(() => encodeSellerHubDelistItemApprovalSignatureTranscript({ ...approval, action: "set_bin_price" })).toThrow();
  });

  it("accepts only a null-reason matched reconciliation", () => {
    const parsed = sellerHubDelistAuditPayloadSchema.parse({
      schemaVersion: 1,
      provider: "spaceship",
      action: "remove_listing",
      stage: "reconciled",
      operationId: "22222222-2222-4222-a222-222222222222",
      operationItemId: "44444444-4444-4444-a444-444444444444",
      attemptId: "55555555-5555-4555-a555-555555555555",
      originalExecutionFactId: "66666666-6666-4666-a666-666666666666",
      originalExecutionFactDigest: digest,
      originalSourceDeviceId: "device-local",
      originalActiveLeaseEpoch: 1,
      outcome: "matched",
      reason: null,
    });
    expect("outcome" in parsed && parsed.outcome).toBe("matched");
    expect(() => sellerHubDelistAuditPayloadSchema.parse({ ...parsed, reason: "postcondition_pending" })).toThrow();
  });
});
