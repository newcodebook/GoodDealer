import { describe, expect, it } from "vitest";
import {
  MAX_SEDO_BATCH_ITEMS,
  parseSedoListingWritePreview,
  parseSedoListingWriteStatus,
  sedoListingWritePreviewRequestSchema,
} from "./sedo-listing-write";

const CONNECTION_ID = "aa000000-0000-4000-8000-000000000001";
const PLAN_ID = "aa000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const NOW = "2026-12-06T00:00:00Z";
const LATER = "2026-12-06T00:15:00Z";

describe("sedo-listing-write boundary", () => {
  it("enforces DomainInsert parking disclosure, 50-item ceiling, EUR/USD/GBP currencies, and delete hygiene", () => {
    const validInsert = sedoListingWritePreviewRequestSchema.parse({
      schemaVersion: 1,
      connectionId: CONNECTION_ID,
      action: "domain_insert",
      parkingDisclosureAcknowledged: true,
      items: [{
        domain: "example.com",
        forSale: true,
        fixedPrice: true,
        priceCents: 15_000,
        minimumPriceCents: 5_000,
        currency: "EUR",
        domainLanguage: "en",
      }],
    });
    expect(validInsert.items[0]!.currency).toBe("EUR");

    for (const invalid of [
      {
        schemaVersion: 1,
        connectionId: CONNECTION_ID,
        action: "domain_insert",
        parkingDisclosureAcknowledged: false,
        items: [{ domain: "example.com", forSale: true, fixedPrice: true, priceCents: 15_000, currency: "USD", domainLanguage: "en" }],
      },
      {
        schemaVersion: 1,
        connectionId: CONNECTION_ID,
        action: "domain_insert",
        parkingDisclosureAcknowledged: true,
        items: Array.from({ length: MAX_SEDO_BATCH_ITEMS + 1 }, (_, i) => ({
          domain: `d${i}.test`,
          forSale: false,
          fixedPrice: false,
          currency: "GBP",
          domainLanguage: "en",
        })),
      },
      {
        schemaVersion: 1,
        connectionId: CONNECTION_ID,
        action: "domain_edit",
        parkingDisclosureAcknowledged: false,
        items: [{ domain: "example.com", forSale: true, fixedPrice: false, priceCents: 5_000, minimumPriceCents: 6_000, currency: "USD" }],
      },
      {
        schemaVersion: 1,
        connectionId: CONNECTION_ID,
        action: "domain_delete",
        parkingDisclosureAcknowledged: false,
        items: [{ domain: "example.com", priceCents: 100 }],
      },
      {
        schemaVersion: 1,
        connectionId: CONNECTION_ID,
        action: "domain_insert",
        parkingDisclosureAcknowledged: true,
        items: [{ domain: "example.com", forSale: true, fixedPrice: true, priceCents: 100, currency: "CAD", domainLanguage: "en" }],
      },
    ]) {
      expect(() => sedoListingWritePreviewRequestSchema.parse(invalid)).toThrow();
    }
  });

  it("validates ordered preview items and restricts pending_review to domain_insert", () => {
    const preview = parseSedoListingWritePreview({
      schemaVersion: 1,
      connectionId: CONNECTION_ID,
      action: "domain_insert",
      planId: PLAN_ID,
      planHash: HASH,
      expiresAt: LATER,
      items: [{
        action: "domain_insert",
        domain: "alpha.test",
        forSale: true,
        fixedPrice: true,
        priceCents: 25_000,
        minimumPriceCents: null,
        currency: "GBP",
        domainLanguage: "de",
        parkingDisclosureAcknowledged: true,
      }],
    });
    expect(preview.action).toBe("domain_insert");

    const status = parseSedoListingWriteStatus({
      schemaVersion: 1,
      writeQualified: true,
      writeEntitled: true,
      executionAvailable: true,
      recent: [{ planId: PLAN_ID, connectionLabel: "Sedo", action: "domain_insert", createdAt: NOW, phase: "executing", count: 1 }],
      plan: {
        planId: PLAN_ID,
        connectionId: CONNECTION_ID,
        action: "domain_insert",
        planHash: HASH,
        expiresAt: LATER,
        state: "executing",
        items: [{
          terms: preview.items[0]!,
          state: "pending_review",
          reason: "postcondition_pending",
          retryAt: LATER,
        }],
      },
    });
    expect(status.plan?.items[0]!.state).toBe("pending_review");

    const rejectedStatus = parseSedoListingWriteStatus({
      schemaVersion: 1,
      writeQualified: true,
      writeEntitled: true,
      executionAvailable: true,
      recent: [{ planId: PLAN_ID, connectionLabel: "Sedo", action: "domain_insert", createdAt: NOW, phase: "completed", count: 1 }],
      plan: {
        planId: PLAN_ID,
        connectionId: CONNECTION_ID,
        action: "domain_insert",
        planHash: HASH,
        expiresAt: LATER,
        state: "partially_failed",
        items: [{
          terms: preview.items[0]!,
          state: "failed_final",
          reason: "provider_rejected",
          retryAt: null,
        }],
      },
    });
    expect(rejectedStatus.plan?.items[0]).toMatchObject({
      state: "failed_final",
      reason: "provider_rejected",
      retryAt: null,
    });

    expect(() => parseSedoListingWriteStatus({
      schemaVersion: 1,
      writeQualified: true,
      writeEntitled: true,
      executionAvailable: true,
      recent: [{ planId: PLAN_ID, connectionLabel: "Sedo", action: "domain_edit", createdAt: NOW, phase: "executing", count: 1 }],
      plan: {
        planId: PLAN_ID,
        connectionId: CONNECTION_ID,
        action: "domain_edit",
        planHash: HASH,
        expiresAt: LATER,
        state: "executing",
        items: [{
          terms: {
            action: "domain_edit",
            domain: "alpha.test",
            forSale: true,
            fixedPrice: false,
            priceCents: null,
            minimumPriceCents: null,
            currency: "USD",
            domainLanguage: null,
          },
          state: "pending_review",
          reason: "postcondition_pending",
          retryAt: LATER,
        }],
      },
    })).toThrow();
  });
});
