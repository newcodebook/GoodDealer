import { describe, expect, it } from "vitest";
import {
  atomStandardListingPreviewRequestSchema,
  MAX_ATOM_STANDARD_WHOLE_USD,
  parseAtomStandardListingPreview,
  parseAtomStandardListingStatus,
} from "./atom-standard-listing";

const CONNECTION_ID = "aa000000-0000-4000-8000-000000000001";
const PLAN_ID = "aa000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const NOW = "2026-11-25T00:00:00Z";
const LATER = "2026-11-25T00:15:00Z";

describe("atom-standard-listing boundary", () => {
  it("accepts whole-USD Standard requests up to the Atom limit and rejects extras or fractions", () => {
    expect(atomStandardListingPreviewRequestSchema.parse({
      schemaVersion: 1,
      connectionId: CONNECTION_ID,
      items: [{ domain: "example.com", priceWholeUsd: MAX_ATOM_STANDARD_WHOLE_USD }],
    }).items[0]!.priceWholeUsd).toBe(MAX_ATOM_STANDARD_WHOLE_USD);

    for (const invalid of [
      { schemaVersion: 1, connectionId: CONNECTION_ID, items: [{ domain: "example.com", priceWholeUsd: 0 }] },
      { schemaVersion: 1, connectionId: CONNECTION_ID, items: [{ domain: "example.com", priceWholeUsd: MAX_ATOM_STANDARD_WHOLE_USD + 1 }] },
      { schemaVersion: 1, connectionId: CONNECTION_ID, items: [{ domain: "example.com", priceWholeUsd: 12.5 }] },
      { schemaVersion: 1, connectionId: CONNECTION_ID, items: [{ domain: "example.com", priceWholeUsd: 100, listingType: "premium" }] },
    ]) {
      expect(() => atomStandardListingPreviewRequestSchema.parse(invalid)).toThrow();
    }
  });

  it("validates strict ordering and closed state combinations for preview and status", () => {
    const preview = parseAtomStandardListingPreview({
      schemaVersion: 1,
      connectionId: CONNECTION_ID,
      planId: PLAN_ID,
      planHash: HASH,
      expiresAt: LATER,
      items: [{ domain: "alpha.test", action: "add_standard", listingType: "standard", currency: "USD", priceWholeUsd: 1200 }],
    });
    expect(preview.items[0]!.priceWholeUsd).toBe(1200);

    const status = parseAtomStandardListingStatus({
      schemaVersion: 1,
      writeQualified: true,
      writeEntitled: true,
      executionAvailable: true,
      recent: [{ planId: PLAN_ID, connectionLabel: "Atom", createdAt: NOW, phase: "executing", count: 1 }],
      plan: {
        planId: PLAN_ID,
        connectionId: CONNECTION_ID,
        planHash: HASH,
        expiresAt: LATER,
        state: "executing",
        items: [{
          domain: "alpha.test",
          priceWholeUsd: 1200,
          state: "verification_pending",
          reason: "ownership_verifying",
          retryAt: LATER,
        }],
      },
    });
    expect(status.plan?.items[0]!.state).toBe("verification_pending");
  });
});
