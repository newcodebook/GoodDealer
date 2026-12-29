import { createHash } from "node:crypto";
import { cloudflareDnsProjectionDigestInput, parseCloudflareDnsProjectionRequest } from "@gooddealer/protocol/workspace-observations/cloudflare-dns";
import { describe, expect, it, vi } from "vitest";

import { PostgresCloudflareDnsObservationIngress } from "../src/modules/workspace/sync/cloudflare-observation";

const principal = {
  accountId: "account-a",
  sessionId: "session-a",
  clientKind: "desktop" as const,
  transactionCredential: new TextEncoder().encode("credential-a"),
};
const request = {
  schemaVersion: 1 as const,
  providerKind: "cloudflare" as const,
  observationCapability: "dns" as const,
  observationId: "11111111-1111-4111-8111-111111111111",
  entityId: "example.com",
  leaseEpoch: 1,
  sourceSequence: 1,
  observedAt: "2026-09-15T00:00:00Z",
  availability: "available" as const,
  zoneStatus: "active" as const,
  counts: { a: 1, aaaa: 0, cname: 0, txt: 0, proxied: 1 },
};

function transaction(options: {
  readonly receipt?: Record<string, unknown>;
  readonly latest?: Record<string, unknown>;
  readonly security?: Record<string, unknown>;
  readonly device?: Record<string, unknown>;
  readonly lease?: Record<string, unknown>;
  readonly authority?: Record<string, unknown>;
  /** The replica holds the asset only as a soft-deleted row (ADR-0029 decision 2). */
  readonly assetDeleted?: boolean;
  /** Simulates a `desktop_login` allocation against the default-owner binding check. */
  readonly desktopLoginDefaultWorkspace?: boolean;
} = {}) {
  const digest = createHash("sha256").update("unused").digest();
  const queries: string[] = [];
  const calls: Array<{ readonly text: string; readonly values: readonly unknown[] }> = [];
  return {
    scope: { accountId: "account-a", workspaceId: "workspace-a" },
    queries,
    calls,
    async query(text: string, values: readonly unknown[] = []): Promise<any> {
      for (const value of values) {
        if (typeof value === "string" && value.includes("\u0000")) {
          throw new Error('invalid byte sequence for encoding "UTF8": 0x00');
        }
      }
      queries.push(text);
      calls.push({ text, values });
      if (text.includes("cloudflare_dns_observation_receipts") && text.includes("SELECT")) {
        return { rows: options.receipt === undefined ? [] : [options.receipt] };
      }
      if (text.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (text.includes("identity_account_security_states")) {
        return { rows: [options.security ?? { account_security_epoch: 1, status: "normal" }] };
      }
      if (text.includes("identity_auth_sessions")) return { rows: [options.device ?? { device_id: "device-a" }] };
      if (text.includes("device_account_states")) return { rows: [{ status: "bound" }] };
      if (text.includes("licensing_api.read_authoritative_entitlement_snapshot")) return { rows: [options.authority ?? {
        source_revision: 1,
        plan: "pro",
        state: "active",
        commercial_expires_at: new Date("2026-09-15T01:00:00Z"),
        feature_entitlements: ["cloudflare:dns:observe"],
        trusted_now: new Date("2026-09-15T00:00:00Z"),
      }] };
      if (text.includes("device_active_leases")) {
        if (options.desktopLoginDefaultWorkspace !== undefined) {
          const hasDesktopLoginClause = text.includes("allocation.allocation_source = 'desktop_login'")
            && text.includes("allocation.workspace_id IS NULL")
            && text.includes("allocation.workflow_id IS NULL")
            && text.includes("workspace_account_bindings")
            && text.includes("owner_kind = 'account'")
            && text.includes("role = 'default_owner'")
            && text.includes("is_default");
          if (!hasDesktopLoginClause || !options.desktopLoginDefaultWorkspace) {
            return { rows: [] };
          }
        }
        return { rows: [options.lease ?? { lease_epoch: 1, device_id: "device-a" }] };
      }
      if (text.includes("clock_timestamp() AS now")) return { rows: [{ now: new Date("2026-09-15T00:00:00Z") }] };
      if (text.includes("workspace_replica_domain_assets")) {
        // Only a live row admits an observation; the soft-deleted row is still there for receipts.
        const live = options.assetDeleted !== true || !text.includes("deleted_at IS NULL");
        return live ? { rowCount: 1, rows: [{}] } : { rowCount: 0, rows: [] };
      }
      if (text.includes("cloudflare_dns_observation_projections") && text.includes("SELECT")) {
        return { rows: options.latest === undefined ? [] : [options.latest] };
      }
      if (text.includes("workspace_revisions")) return { rowCount: 1, rows: [{}] };
      if (text.includes("observation_sequence_heads")) return { rows: [{ observation_sequence: 1 }] };
      if (text.includes("INSERT INTO cloudflare_dns_observation_receipts")) return { rows: [] };
      if (text.includes("INSERT INTO cloudflare_dns_observation_projections")) return { rows: [] };
      return { rows: [], rowCount: 1, digest };
    },
  };
}

describe("Cloudflare observation ingress", () => {
  it("rejects non-desktop, malformed, and selector-bearing projections before transaction", async () => {
    const withAccountCredential = vi.fn();
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(service.submit(request, { ...principal, clientKind: "account_web" })).resolves.toBeNull();
    await expect(service.submit({ ...request, workspaceId: "foreign" }, principal)).resolves.toBeNull();
    expect(withAccountCredential).not.toHaveBeenCalled();
  });

  it("derives device/tenant, persists receipt and latest head, and returns echoed digest", async () => {
    const tx = transaction();
    const resolveLocked = vi.fn(async (received) => {
      expect(received).toBe(tx);
      return { accountId: "account-a", workspaceId: "workspace-a" };
    });
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(tx as any) },
      workspaces: { resolveLocked },
    });
    const ack = await service.submit(request, principal);
    expect(ack).toMatchObject({
      schemaVersion: 1,
      accepted: true,
      observationId: request.observationId,
      leaseEpoch: 1,
      sourceSequence: 1,
      observationSequence: 1,
      disposition: "current",
    });
    expect(ack?.canonicalRequestDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(resolveLocked).toHaveBeenCalledOnce();
    expect(tx.queries.findIndex((query) => query.includes("set_config('gooddealer.workspace_id'")))
      .toBeLessThan(tx.queries.findIndex((query) => query.includes("cloudflare_dns_observation_receipts")));
    expect(tx.queries.some((query) => query.includes("pg_advisory_xact_lock"))).toBe(true);
    const lockCall = tx.calls.find((call) => call.text.includes("pg_advisory_xact_lock"));
    expect(lockCall?.values[0]).toBe(JSON.stringify(["account-a", "workspace-a", request.observationId]));
    expect(String(lockCall?.values[0])).not.toContain("\u0000");
    expect(tx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(true);
    expect(tx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_projections"))).toBe(true);
  });

  it("admits no observation of a deleted domain asset", async () => {
    const tx = transaction({ assetDeleted: true });
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(tx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(service.submit(request, principal)).resolves.toBeNull();
    expect(tx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);
    expect(tx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_projections"))).toBe(false);
  });

  it("returns a frozen old-epoch receipt before skew, current-Lease, or latest-head checks", async () => {
    const replayRequest = { ...request, observedAt: "2025-01-01T00:00:00Z" };
    const digest = createHash("sha256")
      .update(cloudflareDnsProjectionDigestInput(parseCloudflareDnsProjectionRequest(replayRequest)))
      .digest();
    const tx = transaction({ receipt: {
      observation_id: request.observationId,
      device_id: "device-a",
      lease_epoch: "1",
      source_sequence: "1",
      entity_id: request.entityId,
      canonical_request_digest: digest,
      observation_sequence: "41",
      disposition: "current",
    } });
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(tx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    const replay = await service.submit(replayRequest, principal);
    expect(replay).toMatchObject({ observationSequence: 41, leaseEpoch: 1, sourceSequence: 1, disposition: "current" });
    expect(tx.queries.some((query) => query.includes("device_active_leases"))).toBe(false);
    expect(tx.queries.some((query) => query.includes("cloudflare_dns_observation_projections"))).toBe(false);
  });

  it("requires a new epoch to start at source sequence one", async () => {
    const tx = transaction({ latest: {
      lease_epoch: 1,
      source_sequence: 9,
      canonical_request_digest: Buffer.alloc(32),
    } });
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(tx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(service.submit({ ...request, leaseEpoch: 2, sourceSequence: 2 }, principal)).resolves.toBeNull();
    expect(tx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);
  });

  it.each([
    ["receipt digest", { receipt: {
      observation_id: request.observationId, device_id: "device-a", lease_epoch: 1, source_sequence: 1,
      entity_id: request.entityId, canonical_request_digest: Buffer.alloc(31), observation_sequence: 1, disposition: "current",
    } }],
    ["latest unsafe integer", { latest: {
      lease_epoch: 1, source_sequence: "9007199254740992", canonical_request_digest: Buffer.alloc(32),
    } }],
    ["security locked status", { security: { account_security_epoch: 1, status: "locked" } }],
    ["security extra column", { security: { account_security_epoch: 1, status: "normal", extra: true } }],
    ["session extra column", { device: { device_id: "device-a", token: "forbidden" } }],
    ["lease malformed epoch", { lease: { lease_epoch: "01", device_id: "device-a" } }],
    ["commercial invalid date", { authority: {
      source_revision: 1, plan: "pro", state: "active", commercial_expires_at: "not-a-time",
      feature_entitlements: ["cloudflare:dns:observe"], trusted_now: new Date("2026-09-15T00:00:00Z"),
    } }],
    ["commercial invalid plan", { authority: {
      source_revision: 1, plan: "INVALID PLAN", state: "active", commercial_expires_at: new Date("2026-09-15T01:00:00Z"),
      feature_entitlements: ["cloudflare:dns:observe"], trusted_now: new Date("2026-09-15T00:00:00Z"),
    } }],
  ])("fails closed on corrupt %s database row", async (_name, options) => {
    const tx = transaction(options);
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(tx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(service.submit(request, principal)).resolves.toBeNull();
    expect(tx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);
  });

  it("evaluates cloudflare:dns:observe against the controlled capability policy and honors kill-switches", async () => {
    const { createCommercialCapabilityPolicy } = await import("../src/modules/licensing/index");
    const enabledTx = transaction({
      authority: {
        source_revision: 1,
        plan: "pro",
        state: "active",
        commercial_expires_at: new Date("2026-09-15T01:00:00Z"),
        feature_entitlements: ["bundle:pro-providers", "feature:portfolio"],
        trusted_now: new Date("2026-09-15T00:00:00Z"),
      },
    });
    const allowedService = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(enabledTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
      capabilityPolicy: createCommercialCapabilityPolicy({
        planCapabilities: { pro: ["cloudflare:dns:observe"] },
      }),
    });
    await expect(allowedService.submit(request, principal)).resolves.toMatchObject({ accepted: true });

    const blockedTx = transaction();
    const blockedService = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(blockedTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
      capabilityPolicy: createCommercialCapabilityPolicy({
        planCapabilities: { pro: ["cloudflare:dns:observe"] },
        disabledCapabilities: ["cloudflare:dns:observe"],
      }),
    });
    await expect(blockedService.submit(request, principal)).resolves.toBeNull();
    expect(blockedTx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);
  });

  it("admits desktop_login active leases only for the account default workspace binding", async () => {
    const allowedTx = transaction({ desktopLoginDefaultWorkspace: true });
    const allowedService = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(allowedTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(allowedService.submit(request, principal)).resolves.toMatchObject({ accepted: true });

    const nonDefaultTx = transaction({ desktopLoginDefaultWorkspace: false });
    const rejectedService = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(nonDefaultTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(rejectedService.submit(request, principal)).resolves.toBeNull();
    expect(nonDefaultTx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);
  });

  it("admits delayed offline observations under active leases and rejects future-dated or pre-product clocks", async () => {
    const delayedRequest = { ...request, observedAt: "2026-09-14T12:00:00Z" };
    const delayedTx = transaction();
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(delayedTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(service.submit(delayedRequest, principal)).resolves.toMatchObject({
      accepted: true,
      disposition: "current",
    });

    const futureTx = transaction();
    const futureService = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(futureTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(futureService.submit({ ...request, observedAt: "2026-09-15T00:05:01Z" }, principal)).resolves.toBeNull();
    expect(futureTx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);

    const epochTx = transaction();
    const epochService = new PostgresCloudflareDnsObservationIngress({
      transactions: { withAccountCredential: async (_credential, _purpose, operation) => operation(epochTx as any) },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });
    await expect(epochService.submit({ ...request, observedAt: "1970-01-01T00:00:00Z" }, principal)).resolves.toBeNull();
    expect(epochTx.queries.some((query) => query.includes("INSERT INTO cloudflare_dns_observation_receipts"))).toBe(false);
  });

  it("uses shared canonical authorization locks and retries transient 40P01 deadlocks", async () => {
    const tx = transaction();
    let attempts = 0;
    const service = new PostgresCloudflareDnsObservationIngress({
      transactions: {
        withAccountCredential: async (_credential, _purpose, operation) => {
          attempts += 1;
          if (attempts === 1) {
            throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
          }
          return operation(tx as any);
        },
      },
      workspaces: { resolveLocked: async () => ({ accountId: "account-a", workspaceId: "workspace-a" }) },
    });

    await expect(service.submit(request, principal)).resolves.toMatchObject({
      accepted: true,
      observationSequence: 1,
    });
    expect(attempts).toBe(2);

    const securityIndex = tx.queries.findIndex((q) => q.includes("FROM identity_account_security_states"));
    const sessionIndex = tx.queries.findIndex((q) => q.includes("FROM identity_auth_sessions session"));
    expect(securityIndex).toBeGreaterThan(-1);
    expect(sessionIndex).toBeGreaterThan(securityIndex);
    expect(tx.queries[securityIndex]).toContain("FOR SHARE");
    expect(tx.queries[sessionIndex]).toContain("FOR SHARE OF session, family");

    const deviceAuthorityQuery = tx.queries.find((q) => q.includes("FROM device_account_states"));
    expect(deviceAuthorityQuery).toContain("FOR SHARE OF device_state, binding");
    expect(deviceAuthorityQuery).not.toContain("FOR UPDATE");

    const leaseQuery = tx.queries.find((q) => q.includes("FROM device_active_leases lease"));
    expect(leaseQuery).toContain("FOR SHARE OF lease");
    expect(leaseQuery).not.toContain("FOR UPDATE");

    const revisionQuery = tx.queries.find((q) => q.includes("FROM workspace_revisions"));
    expect(revisionQuery).toContain("FOR KEY SHARE");
    expect(revisionQuery).not.toContain("FOR UPDATE");
  });
});
