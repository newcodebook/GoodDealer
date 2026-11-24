import { describe, expect, it } from "vitest";
import {
  encodeSellerHubDelistItemApprovalEnvelope,
  encodeSellerHubDelistItemApprovalSignatureTranscript,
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
});
