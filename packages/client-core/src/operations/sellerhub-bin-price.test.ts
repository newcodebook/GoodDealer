import { describe, expect, it } from "vitest";
import { parseSellerHubBinPriceStatus } from "./sellerhub-bin-price";

const connectionId = "bb000000-0000-4000-8000-000000000001";
const planId = "bb000000-0000-4000-8000-000000000002";
const planHash = "b".repeat(64);
const createdAt = "2026-12-07T00:00:00Z";
const expiresAt = "2026-12-07T00:15:00Z";

function statusPayload(itemState: string, reason: string | null, planState = "partially_failed") {
  return {
    schemaVersion: 1,
    writeQualified: true,
    writeEntitled: true,
    executionAvailable: true,
    recent: [{ planId, state: planState, connectionLabel: "SellerHub", createdAt }],
    plan: {
      schemaVersion: 1,
      planId,
      connectionId,
      connectionLabel: "SellerHub",
      state: planState,
      planHash,
      expiresAt,
      items: [{
        domain: "example.test",
        previousPriceCents: 12_000,
        priceCents: 12_500,
        state: itemState,
        reason,
        retryAt: null,
      }],
    },
  };
}

describe("SellerHub BIN price status contract", () => {
  it("admits provider_rejected and reconciliation_expired as closed refused reasons", () => {
    for (const reason of ["provider_rejected", "reconciliation_expired"] as const) {
      const status = parseSellerHubBinPriceStatus(statusPayload("refused", reason));
      expect(status.plan?.items[0]).toMatchObject({ state: "refused", reason, retryAt: null });
    }
  });

  it("rejects mismatched reason-state pairs and unknown reason codes", () => {
    expect(() => parseSellerHubBinPriceStatus(statusPayload("changed", "provider_rejected", "completed"))).toThrow();
    expect(() => parseSellerHubBinPriceStatus(statusPayload("refused", null))).toThrow();
    expect(() => parseSellerHubBinPriceStatus(statusPayload("refused", "unknown_reason"))).toThrow();
  });
});
