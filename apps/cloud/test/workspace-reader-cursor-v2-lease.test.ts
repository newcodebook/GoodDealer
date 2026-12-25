import { createHash, createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { encodeMutationPageDigestInput, type MutationPage } from "@gooddealer/protocol/workspace";

import type { TenantTransaction, TenantTransactionRunner } from "../src/db/index";
import type {
  PostgresPendingDeliverySnapshot,
  PostgresReaderCursorRepository,
  PostgresReaderCursorSnapshot,
} from "../src/modules/workspace/cursors/postgres-reader-cursor-repository";
import {
  PostgresReaderCursorService,
  type ReaderMutationPageQueryPort,
  type ReaderWorkspaceRevisionLockPort,
} from "../src/modules/workspace/cursors/postgres-reader-cursor-service";

const scope = { accountId: "acct-lease", workspaceId: "ws-lease" } as const;
const deviceId = "device-lease";
const tokenKey = Buffer.alloc(32, 0x2a);
const freshExpiry = "2099-01-01T00:15:00Z";
const expiredAt = "2026-01-01T00:00:00Z";

function sha256(value: string): Uint8Array {
  return createHash("sha256").update(value, "utf8").digest();
}

function hmacToken(purpose: "cursor" | "confirm", binding: Readonly<Record<string, unknown>>): string {
  return createHmac("sha256", tokenKey)
    .update("GOODDEALER-WORKSPACE-PULL-TOKEN-V2\0", "utf8")
    .update(JSON.stringify({
      purpose,
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
      deviceId,
      generation: 1,
      ...binding,
    }), "utf8")
    .digest("base64url");
}

function makeCursor(overrides: Partial<PostgresReaderCursorSnapshot> = {}): PostgresReaderCursorSnapshot {
  return {
    deviceId,
    generation: 1,
    rowVersion: 1,
    readThroughServerRevision: 0,
    leaseExpiresAt: expiredAt,
    status: "active",
    resumeRequirement: "none",
    retiredAt: null,
    retirementReason: null,
    pinnedPageTargetServerRevision: null,
    nextRevision: null,
    continuationTokenDigest: null,
    ...overrides,
  };
}

function makePage(from: number, through: number, target: number): MutationPage {
  const mutations = from >= target ? [] : [{
    schemaVersion: 3 as const,
    mutationId: `mutation-${through}`,
    workspaceId: scope.workspaceId,
    workspaceSchemaVersion: 1,
    entityType: "domain_asset" as const,
    entityId: "lease.example",
    entityGeneration: 1,
    operationKind: "upsert" as const,
    baseServerRevision: 0,
    changedFields: [{ fieldPath: "note" as const, value: `rev-${through}` }],
    sourceDeviceId: "writer-lease",
    activeLeaseEpoch: 1,
    deviceMutationSequence: through,
    serverRevision: through,
  }];
  const nextCursor = through < target ? hmacToken("cursor", { from, through, target, expiresAt: freshExpiry }) : null;
  const unsigned: MutationPage = {
    schemaVersion: 3,
    workspaceId: scope.workspaceId,
    fromServerRevisionExclusive: from,
    throughServerRevisionInclusive: target,
    mutations,
    returnedThroughServerRevision: mutations.length === 0 ? from : through,
    nextCursor,
    pageDigest: "A".repeat(43),
  };
  return {
    ...unsigned,
    pageDigest: createHash("sha256").update(encodeMutationPageDigestInput(unsigned)).digest("base64url"),
  };
}

function makeFixture(options: {
  readonly compactedThrough: number;
  readonly cursor: PostgresReaderCursorSnapshot;
  readonly pending: PostgresPendingDeliverySnapshot | null;
}) {
  const tx = { scope, query: vi.fn() } as unknown as TenantTransaction;
  const transactions = {
    withTenant: async <T>(_scope: unknown, fn: (transaction: TenantTransaction) => Promise<T>) => fn(tx),
  } as unknown as TenantTransactionRunner;
  const revisions: ReaderWorkspaceRevisionLockPort = {
    lock: vi.fn(async () => ({
      workspaceSchemaVersion: 1,
      serverRevision: 2,
      compactedThroughServerRevision: options.compactedThrough,
    })),
  };
  const refreshedCursor = makeCursor({ ...options.cursor, rowVersion: options.cursor.rowVersion + 1, leaseExpiresAt: freshExpiry });
  const advancedCursor = makeCursor({
    ...refreshedCursor,
    rowVersion: refreshedCursor.rowVersion + 1,
    readThroughServerRevision: options.pending?.throughServerRevisionInclusive ?? 0,
    pinnedPageTargetServerRevision: options.pending && options.pending.nextCursorDigest !== null ? options.pending.targetServerRevision : null,
    nextRevision: options.pending && options.pending.nextCursorDigest !== null ? options.pending.throughServerRevisionInclusive + 1 : null,
    continuationTokenDigest: options.pending?.nextCursorDigest ?? null,
  });
  const cursors = {
    lock: vi.fn(async () => options.cursor),
    refreshExpiredLease: vi.fn(async () => refreshedCursor),
    retireIfExpired: vi.fn(async () => {
      throw new Error("retireIfExpired must not be called in pullV2");
    }),
    retire: vi.fn(async () => ({ ...options.cursor, status: "retired" as const, retirementReason: "compaction_race" as const })),
    lockPendingDelivery: vi.fn(async () => options.pending),
    confirmPendingDelivery: vi.fn(async () => advancedCursor),
    deletePendingDelivery: vi.fn(async () => undefined),
    readDeliveryExpiry: vi.fn(async () => freshExpiry),
    insertPendingDelivery: vi.fn(async (_tx, _c, value) => ({
      generation: 1,
      ...value,
      expired: false,
    })),
  } as unknown as PostgresReaderCursorRepository;
  const pages: ReaderMutationPageQueryPort = {
    readPage: vi.fn(async (_tx, input) => {
      const next = Math.min(input.fromServerRevisionExclusive + 1, input.throughServerRevisionInclusive);
      return makePage(input.fromServerRevisionExclusive, next, input.throughServerRevisionInclusive);
    }),
  };
  const service = new PostgresReaderCursorService({
    transactions,
    revisions,
    cursors,
    pages,
    leaseTtlSeconds: 900,
    tokenKey,
  });
  return { service, cursors };
}

describe("PostgresReaderCursorService pullV2 lease expiry", () => {
  it("resumes an expired cursor and expired pending delivery on confirm when uncompacted", async () => {
    const page1 = makePage(0, 1, 2);
    const confirmToken = hmacToken("confirm", {
      from: 0,
      through: 1,
      target: 2,
      pageDigest: page1.pageDigest,
      nextCursorDigest: Buffer.from(sha256(page1.nextCursor!)).toString("base64url"),
      predecessorConfirmationDigest: null,
      expiresAt: expiredAt,
    });
    const pending: PostgresPendingDeliverySnapshot = {
      generation: 1,
      fromServerRevisionExclusive: 0,
      throughServerRevisionInclusive: 1,
      targetServerRevision: 2,
      pageLimit: 1,
      pageDigest: Buffer.from(page1.pageDigest, "base64url"),
      nextCursorDigest: sha256(page1.nextCursor!),
      predecessorConfirmationDigest: null,
      confirmationTokenDigest: sha256(confirmToken),
      expiresAt: expiredAt,
      expired: true,
    };
    const { service, cursors } = makeFixture({ compactedThrough: 0, cursor: makeCursor(), pending });
    const result = await service.pullV2(scope, deviceId, {
      schemaVersion: 3,
      afterServerRevision: 1,
      cursor: page1.nextCursor,
      confirm: confirmToken,
      pageLimit: 1,
    });
    expect(result).toMatchObject({ accepted: true, confirmedThrough: 1, pendingDelivery: { expiresAt: freshExpiry } });
    expect(cursors.refreshExpiredLease).toHaveBeenCalledTimes(1);
    expect(cursors.confirmPendingDelivery).toHaveBeenCalledTimes(1);
    expect(cursors.retire).not.toHaveBeenCalled();
  });

  it("re-issues an expired pending delivery on replay while preserving pinned target", async () => {
    const page1 = makePage(0, 1, 2);
    const confirmToken = hmacToken("confirm", {
      from: 0,
      through: 1,
      target: 2,
      pageDigest: page1.pageDigest,
      nextCursorDigest: Buffer.from(sha256(page1.nextCursor!)).toString("base64url"),
      predecessorConfirmationDigest: null,
      expiresAt: expiredAt,
    });
    const pending: PostgresPendingDeliverySnapshot = {
      generation: 1,
      fromServerRevisionExclusive: 0,
      throughServerRevisionInclusive: 1,
      targetServerRevision: 2,
      pageLimit: 1,
      pageDigest: Buffer.from(page1.pageDigest, "base64url"),
      nextCursorDigest: sha256(page1.nextCursor!),
      predecessorConfirmationDigest: null,
      confirmationTokenDigest: sha256(confirmToken),
      expiresAt: expiredAt,
      expired: true,
    };
    const { service, cursors } = makeFixture({ compactedThrough: 0, cursor: makeCursor(), pending });
    const result = await service.pullV2(scope, deviceId, {
      schemaVersion: 3,
      afterServerRevision: 0,
      cursor: null,
      confirm: null,
      pageLimit: 1,
    });
    expect(result).toMatchObject({
      accepted: true,
      confirmedThrough: 0,
      pendingDelivery: { targetServerRevision: 2, expiresAt: freshExpiry },
    });
    expect(cursors.deletePendingDelivery).toHaveBeenCalledTimes(1);
    expect(cursors.insertPendingDelivery).toHaveBeenCalledTimes(1);
  });

  it("retires the cursor with compaction_race when compaction crossed readThroughServerRevision", async () => {
    const { service, cursors } = makeFixture({ compactedThrough: 1, cursor: makeCursor({ readThroughServerRevision: 0 }), pending: null });
    const result = await service.pullV2(scope, deviceId, {
      schemaVersion: 3,
      afterServerRevision: 0,
      cursor: null,
      confirm: null,
      pageLimit: 1,
    });
    expect(result).toEqual({ accepted: false, code: "READER_CURSOR_COMPACTION_RACE" });
    expect(cursors.retire).toHaveBeenCalledTimes(1);
    expect(cursors.refreshExpiredLease).not.toHaveBeenCalled();
  });
});
