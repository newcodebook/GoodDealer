import { describe, expect, it } from "vitest";

import {
  normalizeProviderRuntimeErrorCode,
  parseProviderConnectionMutationResponse,
  parseProviderConnectionRefreshResponse,
  parseProviderConnectionStatusResponse,
  parseProviderDomainObserveResponse,
  providerConnectionConnectRequestSchema,
  providerConnectionRefreshRequestSchema,
  providerConnectionRevokeRequestSchema,
  providerConnectionRotateRequestSchema,
  providerDomainObserveRequestSchema,
} from "./provider-connections";

const CONNECTION_ID = "11111111-1111-4111-8111-111111111111";
const INCARNATION_ID = "22222222-2222-4222-8222-222222222222";
const FINGERPRINT = "a".repeat(64);
const PROOF = "proof_token_0123456789abcdefghijklmnopqrstuvwxyz";

function sampleConnection(overrides: Record<string, unknown> = {}) {
  return {
    connectionId: CONNECTION_ID,
    connectionIncarnationId: INCARNATION_ID,
    platform: "cloudflare",
    displayLabel: "Main Cloudflare",
    roles: ["registrar", "dns"],
    grantedCapabilities: ["cloudflare:registrar:observe", "cloudflare:dns:write"],
    credentialGeneration: 2,
    credentialUseState: "active",
    lifecycleStatus: "active",
    validationStatus: "valid",
    accountFingerprint: FINGERPRINT,
    credentialProof: PROOF,
    lastValidatedAt: "2026-12-12T05:00:00Z",
    activeCredentialChangedAt: "2026-12-12T05:00:00Z",
    purgedAt: null,
    ...overrides,
  };
}

describe("V2 unified provider connections contract", () => {
  it("parses valid request and response envelopes with unified roles and rotation generations", () => {
    expect(
      providerConnectionConnectRequestSchema.parse({
        schemaVersion: 2,
        platform: "cloudflare",
        displayLabel: "Work Cloudflare",
      }),
    ).toEqual({ schemaVersion: 2, platform: "cloudflare", displayLabel: "Work Cloudflare" });

    expect(
      providerConnectionRotateRequestSchema.parse({
        schemaVersion: 2,
        connectionId: CONNECTION_ID,
      }),
    ).toEqual({ schemaVersion: 2, connectionId: CONNECTION_ID });

    expect(
      providerConnectionRefreshRequestSchema.parse({ schemaVersion: 2, platform: "spaceship" }),
    ).toEqual({ schemaVersion: 2, platform: "spaceship" });
    expect(
      providerConnectionConnectRequestSchema.parse({
        schemaVersion: 2,
        platform: "ename",
        displayLabel: "Main eName",
      }),
    ).toEqual({ schemaVersion: 2, platform: "ename", displayLabel: "Main eName" });
    expect(
      providerConnectionConnectRequestSchema.parse({
        schemaVersion: 2,
        platform: "22cn",
        displayLabel: "Main 22.cn",
      }),
    ).toEqual({ schemaVersion: 2, platform: "22cn", displayLabel: "Main 22.cn" });

    expect(
      providerConnectionRevokeRequestSchema.parse({
        schemaVersion: 2,
        connectionId: CONNECTION_ID,
        purgeSecret: true,
      }),
    ).toEqual({ schemaVersion: 2, connectionId: CONNECTION_ID, purgeSecret: true });

    expect(
      providerDomainObserveRequestSchema.parse({
        schemaVersion: 2,
        entityId: "aie.cc",
        platform: "cloudflare",
      }),
    ).toEqual({ schemaVersion: 2, entityId: "aie.cc", platform: "cloudflare" });

    const status = parseProviderConnectionStatusResponse({
      schemaVersion: 2,
      laneState: "ready",
      connections: [sampleConnection()],
      lastOperation: { kind: "rotate", outcome: "confirmed" },
      captureSupported: true,
      readGeneration: 7,
    });
    expect(status.connections[0]?.credentialGeneration).toBe(2);
    expect(status.lastOperation?.outcome).toBe("confirmed");

    expect(
      parseProviderConnectionMutationResponse({
        schemaVersion: 2,
        connection: sampleConnection(),
      }).connection.connectionId,
    ).toBe(CONNECTION_ID);
    expect(parseProviderConnectionRefreshResponse({ schemaVersion: 2, refreshedCount: 3 }).refreshedCount).toBe(3);
    expect(parseProviderDomainObserveResponse({ schemaVersion: 2, observed: true }).observed).toBe(true);
  });

  it("rejects schema drift, secret leakage fields, invalid identifiers, and duplicate connections", () => {
    expect(() =>
      providerConnectionConnectRequestSchema.parse({ schemaVersion: 1, platform: "cloudflare" }),
    ).toThrow();
    expect(
      providerConnectionConnectRequestSchema.parse({ schemaVersion: 2, platform: "namecheap" }).platform,
    ).toBe("namecheap");
    expect(() =>
      providerConnectionConnectRequestSchema.parse({ schemaVersion: 2, platform: "dynadot" }),
    ).toThrow();
    expect(() =>
      providerConnectionConnectRequestSchema.parse({ schemaVersion: 2, platform: "cloudflare", secret: "sk" }),
    ).toThrow();
    expect(() =>
      providerConnectionRotateRequestSchema.parse({ schemaVersion: 2, connectionId: "not-a-uuid", displayLabel: null }),
    ).toThrow();
    expect(() =>
      providerDomainObserveRequestSchema.parse({ schemaVersion: 2, entityId: "BAD.COM" }),
    ).toThrow();

    expect(() =>
      parseProviderConnectionStatusResponse({
        schemaVersion: 2,
        laneState: "ready",
        connections: [sampleConnection({ secretToken: "leak" })],
        lastOperation: null,
        captureSupported: true,
        readGeneration: 1,
      }),
    ).toThrow();
    expect(() =>
      parseProviderConnectionStatusResponse({
        schemaVersion: 2,
        laneState: "ready",
        connections: [sampleConnection({ roles: ["dns", "dns"] })],
        lastOperation: null,
        captureSupported: true,
        readGeneration: 1,
      }),
    ).toThrow();
    expect(() =>
      parseProviderConnectionStatusResponse({
        schemaVersion: 2,
        laneState: "ready",
        connections: [sampleConnection(), sampleConnection()],
        lastOperation: null,
        captureSupported: true,
        readGeneration: 1,
      }),
    ).toThrow();
    expect(() =>
      parseProviderConnectionStatusResponse({
        schemaVersion: 2,
        laneState: "ready",
        connections: [],
        lastOperation: { kind: "rotate", outcome: "raw secret leaked" },
        captureSupported: false,
        readGeneration: 0,
      }),
    ).toThrow();
  });

  it("maps known closed runtime error codes and rejects unknown error strings", () => {
    expect(normalizeProviderRuntimeErrorCode("credential_account_mismatch")).toBe("credential_account_mismatch");
    expect(normalizeProviderRuntimeErrorCode(new Error("insufficient_scope"))).toBe("insufficient_scope");
    expect(normalizeProviderRuntimeErrorCode("Token expired for user foo@bar")).toBeNull();
  });
});
