import { describe, expect, it } from "vitest";
import { parseSellerHubDelistStatus } from "./sellerhub-delist";

const connectionId = "bb000000-0000-4000-8000-000000000001";
const planId = "bb000000-0000-4000-8000-000000000002";
const planHash = "b".repeat(64);

describe("SellerHub delist status contract", () => {
  it("admits a completed absence proof with removed items", () => {
    const status = parseSellerHubDelistStatus({
      schemaVersion: 1,
      executionAvailable: true,
      recent: [{ planId, connectionLabel: "SellerHub", createdAt: "2026-11-24T00:00:00Z" }],
      plan: {
        planId, planHash, connectionId, expiresAt: "2026-11-24T00:15:00Z", state: "completed",
        items: [{ domain: "example.test", state: "removed", reason: null, retryAt: null }],
      },
    });
    expect(status.plan?.items[0]?.state).toBe("removed");
  });

  it("rejects a removed item without a completed parent state", () => {
    expect(() => parseSellerHubDelistStatus({
      schemaVersion: 1,
      executionAvailable: true,
      recent: [],
      plan: {
        planId, planHash, connectionId, expiresAt: "2026-11-24T00:15:00Z", state: "executing",
        items: [{ domain: "example.test", state: "removed", reason: null, retryAt: null }],
      },
    })).toThrow();
  });
});
