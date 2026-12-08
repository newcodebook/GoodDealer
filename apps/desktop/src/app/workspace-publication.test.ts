import { describe, expect, it, vi } from "vitest";

import type {
  AssetLibraryViewModel,
  ConflictCenterViewModel,
  SyncSnapshotViewModel,
} from "@gooddealer/client-core";

import {
  createSingleFlightWorkspaceSync,
  eligibleWorkspaceRouteIds,
  readAuthoritativeWorkspacePublication,
  resolveConflictAndReadWorkspace,
  selectAuthoritativeWorkspacePublication,
} from "./workspace-publication";

const HASH = "a".repeat(64);

function status(readGeneration: number) {
  return {
    schemaVersion: 2 as const,
    state: "active" as const,
    capabilities: ["local:read", "workspace:mutate"] as const,
    readGeneration,
  };
}

function portfolio(readGeneration: number): AssetLibraryViewModel {
  return {
    schemaVersion: 3,
    kind: "asset_library",
    readGeneration,
    freshness: { source: "active_local", readOnlyReason: null, serverRevision: 8, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
    totalRows: 0,
    totalValue: null,
    expiringWithin60Days: 0,
    conflictCount: 1,
    listingCount: 0,
    window: { startIndex: 0, size: 25, rows: [] },
  };
}

function conflicts(readGeneration: number): ConflictCenterViewModel {
  return {
    schemaVersion: 1,
    kind: "conflict_center",
    readGeneration,
    candidateSetVersion: 8,
    freshness: { source: "active_local", serverRevision: 8, observedAt: "2026-09-20T00:00:00Z" },
    conflicts: [{
      candidateId: "candidate-1",
      candidateKind: "field_conflict",
      entityDisplay: "example.test",
      fieldDisplay: "Note",
      group: "sales_status",
      risk: "normal",
      note: "Concurrent change",
      baseValue: "before",
      localValue: "local",
      remoteValue: "remote",
      comparisonServerRevision: 8,
      currentValueHash: HASH,
      status: "pending",
      resolutionAdmission: {
        state: "available",
        candidateId: "candidate-1",
        expectedRevision: 8,
        expectedCandidateVersion: 1,
        expectedCurrentValueHash: HASH,
        choices: ["keep_local", "accept_remote"],
      },
    }],
  };
}

function sync(readGeneration: number): SyncSnapshotViewModel {
  return {
    schemaVersion: 1,
    source: "active_local",
    readGeneration,
    transport: "reachable",
    blockedReason: null,
    activity: "idle",
    pendingMutationCount: 0,
    openConflictCount: 1,
    rejectedMutationCount: 0,
    recoveryRequired: false,
    appliedThroughServerRevision: 8,
    lastReplicationActivityAt: null,
    transportObservedAt: "2026-09-20T00:00:00Z",
  };
}

function ports(readGeneration: number) {
  return {
    business: {
      status: vi.fn(async () => status(readGeneration)),
      createDomainAsset: vi.fn(),
      editDomainAsset: vi.fn(),
      deleteDomainAsset: vi.fn(),
    },
    portfolio: {
      loadAssetLibrary: vi.fn(async () => portfolio(readGeneration)),
      loadDomainDetail: vi.fn(),
    },
    conflicts: {
      conflictCenter: vi.fn(async () => conflicts(readGeneration)),
      resolveConflict: vi.fn(async () => ({ schemaVersion: 1 as const, readGeneration: readGeneration, enqueuedForSync: true })),
    },
    sync: { status: vi.fn(async () => sync(readGeneration)) },
    dns: { loadDnsHealth: vi.fn() },
    settings: { loadSettings: vi.fn() },
    sales: { loadSales: vi.fn() },
    renewals: { loadRenewals: vi.fn() },
    batches: { loadBatchOperations: vi.fn() },
    history: { loadHistory: vi.fn() },
    manualTasks: { loadManualTasks: vi.fn() },
    afternicDelist: { status: vi.fn(async () => ({ schemaVersion: 1 as const, controlledAcceptance: null, writeQualified: false, writeEntitled: false, executionAvailable: false, plans: [], detail: null })), preview: vi.fn(), approve: vi.fn() },
    afternicListingWrite: { status: vi.fn(async () => ({ schemaVersion: 1 as const, controlledAcceptance: null, writeQualified: false, writeEntitled: false, executionAvailable: false, plans: [], detail: null })), preview: vi.fn(), approve: vi.fn() },
    afternic: { status: vi.fn(async () => ({ schemaVersion: 1 as const, connections: [], controlledAcceptance: null, observeQualified: false, observeEntitled: false, capturable: false, laneState: "ready" as const, lastOperation: null })), connect: vi.fn(), refresh: vi.fn(), revoke: vi.fn() },
    cloudflare: { status: vi.fn(), create: vi.fn(), activate: vi.fn(), refreshRegistrar: vi.fn(), retirementCandidates: vi.fn(async () => []), purge: vi.fn(), revoke: vi.fn() },
  };
}

describe("authoritative workspace publication", () => {
  it("restarts a torn read and publishes only one stable Host generation", async () => {
    const value = ports(2);
    value.business.status
      .mockResolvedValueOnce(status(1))
      .mockResolvedValueOnce(status(2))
      .mockResolvedValueOnce(status(2))
      .mockResolvedValueOnce(status(2));
    value.portfolio.loadAssetLibrary
      .mockResolvedValueOnce(portfolio(1))
      .mockResolvedValueOnce(portfolio(2));
    value.conflicts.conflictCenter
      .mockResolvedValueOnce(conflicts(1))
      .mockResolvedValueOnce(conflicts(2));
    value.sync.status
      .mockResolvedValueOnce(sync(1))
      .mockResolvedValueOnce(sync(2));

    const publication = await readAuthoritativeWorkspacePublication(value);

    expect(publication.status.readGeneration).toBe(2);
    expect(publication.portfolio?.readGeneration).toBe(2);
    expect(publication.conflicts?.readGeneration).toBe(2);
    expect(publication.sync?.readGeneration).toBe(2);
  });

  it("rejects a resolution receipt that is not exactly expected generation plus one", async () => {
    const value = ports(4);
    value.conflicts.resolveConflict.mockResolvedValue({ schemaVersion: 1, readGeneration: 5, enqueuedForSync: true });

    await expect(resolveConflictAndReadWorkspace(conflicts(3), "candidate-1", "keep_local", value))
      .rejects.toThrow("generation mismatch");
    expect(value.business.status).not.toHaveBeenCalled();
  });

  it("returns the complete stable reread after a valid local-only receipt", async () => {
    const value = ports(4);

    const publication = await resolveConflictAndReadWorkspace(
      conflicts(3),
      "candidate-1",
      "keep_local",
      value,
    );

    expect(value.conflicts.resolveConflict).toHaveBeenCalledOnce();
    expect(value.business.status).toHaveBeenCalledTimes(2);
    expect(value.portfolio.loadAssetLibrary).toHaveBeenCalledOnce();
    expect(value.conflicts.conflictCenter).toHaveBeenCalledOnce();
    expect(value.sync.status).toHaveBeenCalledOnce();
    expect(publication.status.readGeneration).toBe(4);
  });

  it("ignores older same-state publications while allowing newer generations and state transitions", () => {
    const gen5 = { status: status(5), portfolio: portfolio(5), conflicts: conflicts(5), sync: sync(5) };
    const gen4 = { status: status(4), portfolio: portfolio(4), conflicts: conflicts(4), sync: sync(4) };
    const gen6 = { status: status(6), portfolio: portfolio(6), conflicts: conflicts(6), sync: sync(6) };
    const locked = {
      status: { schemaVersion: 2 as const, state: "security_locked" as const, capabilities: [] as const, readGeneration: 4 },
      portfolio: null, conflicts: null, sync: null,
    };

    expect(selectAuthoritativeWorkspacePublication(null, gen5)).toBe(gen5);
    expect(selectAuthoritativeWorkspacePublication(gen5, gen4)).toBe(gen5);
    expect(selectAuthoritativeWorkspacePublication(gen5, gen6)).toBe(gen6);
    expect(selectAuthoritativeWorkspacePublication(gen5, locked)).toBe(locked);
  });
});

describe("workspace route eligibility", () => {
  it("offers Conflict Center for reachable and commercial read-only snapshots", () => {
    expect(eligibleWorkspaceRouteIds(sync(1))).toContain("sync.conflicts");
    expect(eligibleWorkspaceRouteIds({
      ...sync(1),
      source: "local_continuation",
      transport: "blocked",
      blockedReason: "authorization",
    })).toContain("sync.conflicts");
  });

  it("withholds Conflict Center while synchronization is unavailable or unsafe", () => {
    expect(eligibleWorkspaceRouteIds(null)).not.toContain("sync.conflicts");
    expect(eligibleWorkspaceRouteIds({
      ...sync(1),
      source: "local_continuation",
      transport: "blocked",
      blockedReason: "recovery_required",
      recoveryRequired: true,
    })).not.toContain("sync.conflicts");
    expect(eligibleWorkspaceRouteIds({
      ...sync(1),
      transport: "blocked",
      blockedReason: "security",
    })).not.toContain("sync.conflicts");
  });
});

function deferredVoid() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("single-flight workspace sync", () => {
  it("runs queued manual refresh when the first manual refresh fails and clears refreshing on settlement", async () => {
    const first = deferredVoid();
    const second = deferredVoid();
    const readPublication = vi.fn<() => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const refreshingCalls: boolean[] = [];
    const onFailure = vi.fn();
    const syncCoordinator = createSingleFlightWorkspaceSync({
      readPublication,
      onRefreshingChange: (next) => refreshingCalls.push(next),
      onFailure,
    });

    syncCoordinator.requestSync(true);
    syncCoordinator.requestSync(true);
    expect(readPublication).toHaveBeenCalledTimes(1);

    first.reject(new Error("first failed"));
    await Promise.resolve();
    await Promise.resolve();

    expect(readPublication).toHaveBeenCalledTimes(2);
    expect(onFailure).not.toHaveBeenCalled();
    expect(refreshingCalls.at(-1)).toBe(true);

    second.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshingCalls.at(-1)).toBe(false);
    expect(onFailure).not.toHaveBeenCalled();

    // If a trailing manual refresh itself fails, refreshing clears and failure is reported.
    const third = deferredVoid();
    const fourth = deferredVoid();
    readPublication.mockReturnValueOnce(third.promise).mockReturnValueOnce(fourth.promise);
    syncCoordinator.requestSync(true);
    syncCoordinator.requestSync(true);
    third.reject(new Error("third failed"));
    await Promise.resolve();
    await Promise.resolve();
    fourth.reject(new Error("fourth failed"));
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshingCalls.at(-1)).toBe(false);
    expect(onFailure).toHaveBeenCalledTimes(1);
    syncCoordinator.dispose();
  });

  it("runs queued manual refresh when a background sync fails with a non-stabilize error", async () => {
    vi.useFakeTimers();
    try {
      const bg = deferredVoid();
      const manual = deferredVoid();
      const readPublication = vi.fn<() => Promise<void>>()
        .mockReturnValueOnce(bg.promise)
        .mockReturnValueOnce(manual.promise);
      const refreshingCalls: boolean[] = [];
      const onFailure = vi.fn();
      const syncCoordinator = createSingleFlightWorkspaceSync({
        readPublication,
        onRefreshingChange: (next) => refreshingCalls.push(next),
        onFailure,
      });

      syncCoordinator.scheduleBackground();
      await vi.advanceTimersByTimeAsync(80);
      expect(readPublication).toHaveBeenCalledTimes(1);

      syncCoordinator.requestSync(true);
      expect(refreshingCalls.at(-1)).toBe(true);

      bg.reject(new Error("network failure"));
      await Promise.resolve();
      await Promise.resolve();
      expect(readPublication).toHaveBeenCalledTimes(2);
      expect(onFailure).not.toHaveBeenCalled();

      manual.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(refreshingCalls.at(-1)).toBe(false);
      syncCoordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears refreshing and reports failure when a single manual refresh rejects", async () => {
    const only = deferredVoid();
    const readPublication = vi.fn<() => Promise<void>>().mockReturnValueOnce(only.promise);
    const refreshingCalls: boolean[] = [];
    const onFailure = vi.fn();
    const syncCoordinator = createSingleFlightWorkspaceSync({
      readPublication,
      onRefreshingChange: (next) => refreshingCalls.push(next),
      onFailure,
    });

    syncCoordinator.requestSync(true);
    only.reject(new Error("host offline"));
    await Promise.resolve();
    await Promise.resolve();

    expect(refreshingCalls).toEqual([true, false]);
    expect(onFailure).toHaveBeenCalledTimes(1);
    syncCoordinator.dispose();
  });
});
