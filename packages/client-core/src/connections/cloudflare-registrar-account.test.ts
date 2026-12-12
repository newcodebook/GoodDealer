import { expect, it } from "vitest";
import { cloudflareRegistrarAccountIntentSchema, parseCloudflareRegistrarAccountStatus } from "./cloudflare-registrar-account";

const id = "11111111-1111-4111-a111-111111111111";

it("admits only bounded revision-one Cloudflare account intents", () => {
  expect(cloudflareRegistrarAccountIntentSchema.parse({ schemaVersion: 1, action: "connect" })).toEqual({
    schemaVersion: 1, action: "connect",
  });
  expect(cloudflareRegistrarAccountIntentSchema.parse({ schemaVersion: 1, action: "refresh", connectionId: id })).toEqual({
    schemaVersion: 1, action: "refresh", connectionId: id,
  });
  expect(cloudflareRegistrarAccountIntentSchema.parse({ schemaVersion: 1, action: "refresh-dns", connectionId: id })).toEqual({
    schemaVersion: 1, action: "refresh-dns", connectionId: id,
  });
  for (const input of [
    { schemaVersion: 1, action: "connect", zoneId: "0".repeat(32) },
    { schemaVersion: 1, action: "connect", secret: "refuse" },
    { schemaVersion: 1, action: "refresh-dns", connectionId: id.toUpperCase() },
    { schemaVersion: 2, action: "connect" },
  ]) {
    expect(cloudflareRegistrarAccountIntentSchema.safeParse(input).success).toBe(false);
  }
});

it("enforces role-level scan invariants on unified Cloudflare account projections", () => {
  const dnsScan = { observed: 2, imported: 1, skipped: 1, completedAt: "2026-11-20T00:00:00Z" };
  const dualRow = {
    connectionId: id,
    displayLabel: "Cloudflare",
    state: "active",
    hasRegistrar: true,
    hasDns: true,
    scanPending: false,
    lastScan: { observed: 1, imported: 1, skipped: 0, completedAt: "2026-11-20T00:00:00Z" },
    dnsScanPending: false,
    lastDnsScan: dnsScan,
  };
  const dnsOnlyRow = {
    connectionId: "22222222-2222-4222-a222-222222222222",
    displayLabel: "Cloudflare DNS",
    state: "active",
    hasRegistrar: false,
    hasDns: true,
    scanPending: false,
    lastScan: null,
    dnsScanPending: false,
    lastDnsScan: dnsScan,
  };
  const baseStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    dnsObserveQualified: true,
    dnsObserveEntitled: true,
    connectAvailable: true,
    capturable: true,
    laneState: "ready",
    lastOperation: { kind: "cloudflare_registrar_account_refresh_dns", outcome: "confirmed" },
    connections: [dualRow, dnsOnlyRow],
  };
  expect(parseCloudflareRegistrarAccountStatus(baseStatus).connections).toHaveLength(2);
  for (const badRow of [
    { ...dualRow, hasRegistrar: false, hasDns: false, scanPending: false, lastScan: null, dnsScanPending: false, lastDnsScan: null },
    { ...dnsOnlyRow, lastScan: dnsScan },
    { ...dnsOnlyRow, dnsScanPending: true, state: "revoked" },
    { ...dnsOnlyRow, lastDnsScan: null },
  ]) {
    expect(() => parseCloudflareRegistrarAccountStatus({ ...baseStatus, connections: [badRow] })).toThrow(TypeError);
  }
});
