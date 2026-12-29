import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { createProviderConnectionsPort, ProviderCommandError } from "./provider-connections";

const CONNECTION_ID = "11111111-1111-4111-8111-111111111111";
const INCARNATION_ID = "22222222-2222-4222-8222-222222222222";
const FINGERPRINT = "b".repeat(64);

function sampleConnection(overrides: Record<string, unknown> = {}) {
  return {
    connectionId: CONNECTION_ID,
    connectionIncarnationId: INCARNATION_ID,
    platform: "cloudflare",
    displayLabel: "Cloudflare Unified",
    roles: ["registrar", "dns"],
    grantedCapabilities: ["cloudflare:registrar:observe", "cloudflare:dns:write"],
    credentialGeneration: 1,
    credentialUseState: "active",
    lifecycleStatus: "active",
    validationStatus: "valid",
    accountFingerprint: FINGERPRINT,
    credentialProof: null,
    lastValidatedAt: "2026-12-12T05:00:00Z",
    activeCredentialChangedAt: "2026-12-12T05:00:00Z",
    purgedAt: null,
    ...overrides,
  };
}

describe("Desktop Tauri V2 provider connections adapter", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("encodes bounded raw JSON bodies for connect, rotate, refresh, revoke, observe and parses responses", async () => {
    const port = createProviderConnectionsPort();

    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      laneState: "ready",
      connections: [sampleConnection()],
      lastOperation: null,
      captureSupported: true,
      readGeneration: 4,
    });
    const status = await port.status();
    expect(status.connections).toHaveLength(1);
    expect(invokeMock).toHaveBeenCalledWith("provider_connection_status");

    invokeMock.mockResolvedValueOnce({ schemaVersion: 2, connection: sampleConnection() });
    await port.connect({ platform: "cloudflare", displayLabel: "Cloudflare Unified" });
    expect(invokeMock).toHaveBeenLastCalledWith(
      "provider_connection_connect",
      new TextEncoder().encode(
        JSON.stringify({ schemaVersion: 2, platform: "cloudflare", displayLabel: "Cloudflare Unified" }),
      ),
    );

    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      connection: sampleConnection({ credentialGeneration: 2 }),
    });
    const rotated = await port.rotate({ connectionId: CONNECTION_ID, displayLabel: "Upgraded CF" });
    expect(rotated.credentialGeneration).toBe(2);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "provider_connection_rotate",
      new TextEncoder().encode(
        JSON.stringify({ schemaVersion: 2, connectionId: CONNECTION_ID, displayLabel: "Upgraded CF" }),
      ),
    );

    invokeMock.mockResolvedValueOnce({ schemaVersion: 2, refreshedCount: 2 });
    await expect(port.refresh({ platform: "spaceship" })).resolves.toBe(2);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "provider_connection_refresh",
      new TextEncoder().encode(JSON.stringify({ schemaVersion: 2, platform: "spaceship" })),
    );

    invokeMock.mockResolvedValueOnce({
      schemaVersion: 2,
      connection: sampleConnection({ lifecycleStatus: "revoked", credentialUseState: "revoked", purgedAt: "2026-12-12T05:10:00Z" }),
    });
    await port.revoke({ connectionId: CONNECTION_ID, purgeSecret: true });
    expect(invokeMock).toHaveBeenLastCalledWith(
      "provider_connection_revoke",
      new TextEncoder().encode(
        JSON.stringify({ schemaVersion: 2, connectionId: CONNECTION_ID, purgeSecret: true }),
      ),
    );

    invokeMock.mockResolvedValueOnce({ schemaVersion: 2, observed: true });
    await expect(port.observeDomain({ entityId: "aie.cc", platform: "cloudflare" })).resolves.toBe(true);
    expect(invokeMock).toHaveBeenLastCalledWith(
      "provider_domain_observe",
      new TextEncoder().encode(
        JSON.stringify({ schemaVersion: 2, entityId: "aie.cc", platform: "cloudflare" }),
      ),
    );
  });

  it("refuses malformed inputs before IPC and maps closed errors without leaking untrusted text", async () => {
    const port = createProviderConnectionsPort();

    await expect(port.connect({ platform: "cloudflare", displayLabel: "Bad\u0007Label" })).rejects.toThrow(TypeError);
    await expect(port.rotate({ connectionId: "not-uuid" })).rejects.toThrow(TypeError);
    await expect(port.observeDomain({ entityId: "UpperCase.com" })).rejects.toThrow(TypeError);
    expect(invokeMock).not.toHaveBeenCalled();

    invokeMock.mockRejectedValueOnce("credential_account_mismatch");
    await expect(port.rotate({ connectionId: CONNECTION_ID })).rejects.toEqual(
      expect.objectContaining({ name: "ProviderCommandError", code: "credential_account_mismatch" }),
    );

    invokeMock.mockRejectedValueOnce("unexpected raw token dump");
    await expect(port.status()).rejects.not.toBeInstanceOf(ProviderCommandError);

    invokeMock.mockResolvedValueOnce({ schemaVersion: 2, laneState: "ready", connections: [], lastOperation: null, captureSupported: true, readGeneration: -1 });
    await expect(port.status()).rejects.toThrow(TypeError);
  });
});
