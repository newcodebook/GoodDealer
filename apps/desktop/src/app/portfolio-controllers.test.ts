import { describe, expect, it, vi } from "vitest";

import type { AssetLibraryViewModel, DomainDetailViewModel, LocalDomainAssetMutationReceipt } from "@gooddealer/client-core";

import { LocalReadError, LocalWriteError } from "../adapters/tauri";
import {
  addDomainAsset,
  createPortfolioMutationController,
  createPortfolioReadController,
  createPortfolioReadCoordinator,
  presentAssetLibraryRead,
  presentPortfolioReadError,
} from "./portfolio-controllers";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function emptyLibrary(readGeneration: number, startIndex = 0, size = 25): AssetLibraryViewModel {
  return {
    schemaVersion: 3,
    kind: "asset_library",
    readGeneration,
    freshness: { source: "active_local", readOnlyReason: null, serverRevision: 0, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
    totalRows: 0,
    totalValue: null,
    expiringWithin60Days: 0,
    conflictCount: 0,
    listingCount: 0,
    window: { startIndex, size, rows: [] },
  };
}

function detail(domain: string, readGeneration: number): DomainDetailViewModel {
  return {
    schemaVersion: 3,
    kind: "domain_detail",
    readGeneration,
    freshness: { source: "active_local", readOnlyReason: null, serverRevision: 0, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
    state: "normal",
    asset: { id: domain, domain, tags: [], registrar: null, lifecycleStatus: "active", syncStatus: "clean", targetPrice: null, expiresOn: null, expiring: false, assetVersion: 1, registeredOn: null, listing: null, portfolioId: null, acquiredOn: null, acquisitionCost: null, autoRenew: null, registrarLock: null, note: null },
    conflictFields: [],
    marketListings: [],
  };
}

function receipt(operation: "create" | "re_add" | "edit" | "delete", entityId: string, readGeneration: number): LocalDomainAssetMutationReceipt {
  return {
    schemaVersion: 1,
    disposition: "committed",
    operation,
    mutationId: `mutation-${operation}`,
    entityId,
    localCommitSequence: 2,
    deviceMutationSequence: 2,
    baseServerRevision: 0,
    activeLeaseEpoch: 7,
    committedAt: "2026-08-29T18:00:00Z",
    readGeneration,
  };
}

describe("Desktop portfolio read and mutation fences", () => {
  it("rejects stale detail and query responses after navigation, lock, or unmount", () => {
    const coordinator = createPortfolioReadCoordinator();
    coordinator.acceptHostGeneration(4);
    const first = coordinator.begin("detail:alpha.test");
    const second = coordinator.begin("detail:beta.test");
    const accepted: string[] = [];
    expect(coordinator.commit(first, "detail:alpha.test", 4, "alpha", (value) => accepted.push(value))).toBe(false);
    expect(coordinator.commit(second, "detail:beta.test", 4, "beta", (value) => accepted.push(value))).toBe(true);
    coordinator.invalidate();
    expect(coordinator.commit(second, "detail:beta.test", 4, "late", (value) => accepted.push(value))).toBe(false);
    coordinator.unmount();
    expect(coordinator.commit(coordinator.begin("list:query-n+1"), "list:query-n+1", 4, "gamma", (value) => accepted.push(value))).toBe(false);
    expect(accepted).toEqual(["beta"]);
  });

  it("accepts a detail read after a StrictMode unmount and remount of the same controller", async () => {
    const pending = deferred<DomainDetailViewModel>();
    const port = { loadAssetLibrary: vi.fn(), loadDomainDetail: vi.fn()
      .mockImplementationOnce(async () => pending.promise)
      .mockImplementationOnce(async () => detail("alpha.test", 1)) };
    const controller = createPortfolioReadController(port);
    const accepted = vi.fn();
    controller.mount();
    controller.acceptHostGeneration(1);
    const firstRun = controller.loadDomainDetail("alpha.test", accepted, vi.fn());
    controller.unmount();
    controller.mount();
    controller.acceptHostGeneration(1);
    await controller.loadDomainDetail("alpha.test", accepted, vi.fn());
    // The read begun before the simulated unmount stays fenced; only the remounted one lands.
    pending.resolve(detail("alpha.test", 1));
    await firstRun;
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it("accepts only the newest query/window response", async () => {
    const first = deferred<AssetLibraryViewModel>();
    const second = deferred<AssetLibraryViewModel>();
    const port = {
      loadAssetLibrary: vi.fn(async (request: { query: string }) => request.query === "alpha" ? first.promise : second.promise),
      loadDomainDetail: vi.fn(),
    };
    const controller = createPortfolioReadController(port);
    controller.acceptHostGeneration(7);
    const accepted: AssetLibraryViewModel[] = [];

    const firstRun = controller.loadAssetLibrary({ startIndex: 0, size: 25, query: "alpha" }, (value) => accepted.push(value), vi.fn());
    const secondRun = controller.loadAssetLibrary({ startIndex: 25, size: 25, query: "beta" }, (value) => accepted.push(value), vi.fn());
    second.resolve(emptyLibrary(7, 25));
    await secondRun;
    first.resolve(emptyLibrary(7));
    await firstRun;

    expect(accepted).toEqual([emptyLibrary(7, 25)]);
  });

  it("maps a Host-returned zero-row snapshot to the explicit empty presentation state", async () => {
    const snapshot = emptyLibrary(7);
    const controller = createPortfolioReadController({
      loadAssetLibrary: vi.fn(async () => snapshot),
      loadDomainDetail: vi.fn(),
    });
    controller.acceptHostGeneration(7);
    const presentations: unknown[] = [];

    await controller.loadAssetLibrary(
      { startIndex: 0, size: 25, query: "" },
      (value) => presentations.push(presentAssetLibraryRead(value)),
      vi.fn(),
    );

    expect(presentations).toEqual([{ state: "empty" }]);
    expect(presentAssetLibraryRead(snapshot, true)).toEqual({ state: "ready", data: snapshot });
    expect(presentAssetLibraryRead({ ...emptyLibrary(7), totalRows: 1, window: { startIndex: 0, size: 25, rows: [] } })).toEqual({
      state: "ready",
      data: { ...emptyLibrary(7), totalRows: 1, window: { startIndex: 0, size: 25, rows: [] } },
    });
  });

  it("retains the last valid library only for invalid-query presentation", () => {
    const previous = { ...emptyLibrary(7), totalRows: 1 };
    expect(presentPortfolioReadError(new LocalReadError("LOCAL_QUERY_REJECTED"), previous)).toEqual({
      state: "invalid-query",
      data: previous,
    });
    expect(presentPortfolioReadError(new LocalReadError("LOCAL_WINDOW_REJECTED"), previous)).toEqual({ state: "invalid-window" });
  });

  it("rejects detail A after navigation to detail B", async () => {
    const alpha = deferred<DomainDetailViewModel>();
    const beta = deferred<DomainDetailViewModel>();
    const port = {
      loadAssetLibrary: vi.fn(),
      loadDomainDetail: vi.fn(async (domain: string) => domain === "alpha.test" ? alpha.promise : beta.promise),
    };
    const controller = createPortfolioReadController(port);
    controller.acceptHostGeneration(8);
    const accepted: string[] = [];

    const alphaRun = controller.loadDomainDetail("alpha.test", (value) => accepted.push(value.asset.domain), vi.fn());
    const betaRun = controller.loadDomainDetail("beta.test", (value) => accepted.push(value.asset.domain), vi.fn());
    beta.resolve(detail("beta.test", 8));
    await betaRun;
    alpha.resolve(detail("alpha.test", 8));
    await alphaRun;

    expect(accepted).toEqual(["beta.test"]);
  });

  it("rejects deferred reads after an authorization lock or unmount", async () => {
    const locked = deferred<AssetLibraryViewModel>();
    const unmounted = deferred<AssetLibraryViewModel>();
    const port = { loadAssetLibrary: vi.fn()
      .mockImplementationOnce(async () => locked.promise)
      .mockImplementationOnce(async () => unmounted.promise), loadDomainDetail: vi.fn() };
    const controller = createPortfolioReadController(port);
    controller.acceptHostGeneration(9);
    const accepted = vi.fn();

    const lockedRun = controller.loadAssetLibrary({ startIndex: 0, size: 25, query: "" }, accepted, vi.fn());
    controller.invalidate();
    locked.resolve(emptyLibrary(9));
    await lockedRun;
    const unmountedRun = controller.loadAssetLibrary({ startIndex: 0, size: 25, query: "next" }, accepted, vi.fn());
    controller.unmount();
    unmounted.resolve(emptyLibrary(9));
    await unmountedRun;

    expect(accepted).not.toHaveBeenCalled();
  });

  it("signals onStale instead of silently hanging when Host readGeneration has advanced", async () => {
    const port = {
      loadAssetLibrary: vi.fn(async () => emptyLibrary(9)),
      loadDomainDetail: vi.fn(async () => detail("alpha.test", 9)),
    };
    const controller = createPortfolioReadController(port);
    controller.mount();
    controller.acceptHostGeneration(4);
    const accepted = vi.fn();
    const rejected = vi.fn();
    const onStale = vi.fn();

    await controller.loadDomainDetail("alpha.test", accepted, rejected, onStale);
    expect(accepted).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(onStale).toHaveBeenCalledTimes(1);

    await controller.loadAssetLibrary({ startIndex: 0, size: 25, query: "alpha" }, accepted, rejected, onStale);
    expect(accepted).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(onStale).toHaveBeenCalledTimes(2);

    // After the root republishes at Host generation 9, the detail read succeeds cleanly.
    controller.acceptHostGeneration(9);
    await controller.loadDomainDetail("alpha.test", accepted, rejected, onStale);
    expect(accepted).toHaveBeenCalledOnce();
    expect(accepted.mock.calls[0]?.[0].asset.domain).toBe("alpha.test");
  });

  it("does not fire onStale for a superseded or unmounted read whose Host generation differed", async () => {
    const staleDetail = deferred<DomainDetailViewModel>();
    const unmountedDetail = deferred<DomainDetailViewModel>();
    const port = {
      loadAssetLibrary: vi.fn(),
      loadDomainDetail: vi.fn()
        .mockImplementationOnce(async () => staleDetail.promise)
        .mockImplementationOnce(async () => detail("beta.test", 4))
        .mockImplementationOnce(async () => unmountedDetail.promise),
    };
    const controller = createPortfolioReadController(port);
    controller.mount();
    controller.acceptHostGeneration(4);
    const onStale = vi.fn();
    const accepted = vi.fn();
    const first = controller.loadDomainDetail("alpha.test", accepted, vi.fn(), onStale);
    await controller.loadDomainDetail("beta.test", accepted, vi.fn(), onStale);
    expect(accepted).toHaveBeenCalledOnce();
    staleDetail.resolve(detail("alpha.test", 9));
    await first;
    expect(onStale).not.toHaveBeenCalled();

    const third = controller.loadDomainDetail("alpha.test", accepted, vi.fn(), onStale);
    controller.unmount();
    unmountedDetail.resolve(detail("alpha.test", 9));
    await third;
    expect(onStale).not.toHaveBeenCalled();
  });

  it("rejects a deferred mutation receipt after an authorization lock", async () => {
    const mutation = deferred<LocalDomainAssetMutationReceipt>();
    const status = vi.fn(async () => ({
      schemaVersion: 2 as const,
      state: "active" as const,
      capabilities: ["local:read", "workspace:mutate"] as const,
      readGeneration: 8,
    }));
    const controller = createPortfolioMutationController({
      status,
      createDomainAsset: vi.fn(),
      editDomainAsset: vi.fn(),
      deleteDomainAsset: vi.fn(),
    });
    const accept = vi.fn();
    const reject = vi.fn();

    const run = controller.execute("edit:alpha.test", 7, async () => mutation.promise, accept, reject);
    controller.invalidate();
    mutation.resolve(receipt("edit", "alpha.test", 8));
    await run;

    expect(status).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
  });

  it("fences edit and delete completion across entity changes, routes, and unmount", async () => {
    const edit = deferred<LocalDomainAssetMutationReceipt>();
    const deletion = deferred<LocalDomainAssetMutationReceipt>();
    const status = vi.fn(async () => ({
      schemaVersion: 2 as const,
      state: "active" as const,
      capabilities: ["local:read", "workspace:mutate"] as const,
      readGeneration: 8,
    }));
    const controller = createPortfolioMutationController({
      status,
      createDomainAsset: vi.fn(),
      editDomainAsset: vi.fn(),
      deleteDomainAsset: vi.fn(),
    });
    const accept = vi.fn();

    const editRun = controller.execute("edit:alpha.test", 7, async () => edit.promise, accept, vi.fn());
    const deleteRun = controller.execute("delete:beta.test", 7, async () => deletion.promise, accept, vi.fn());
    edit.resolve(receipt("edit", "alpha.test", 8));
    await editRun;
    controller.unmount();
    deletion.resolve(receipt("delete", "beta.test", 8));
    await deleteRun;

    expect(status).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it("requires a fresh matching Active Host status before accepting a mutation", async () => {
    const status = vi.fn(async () => ({
      schemaVersion: 2 as const,
      state: "security_locked" as const,
      capabilities: [] as const,
      readGeneration: 8,
    }));
    const controller = createPortfolioMutationController({
      status,
      createDomainAsset: vi.fn(),
      editDomainAsset: vi.fn(),
      deleteDomainAsset: vi.fn(),
    });
    const accept = vi.fn();

    await controller.execute(
      "delete:alpha.test",
      7,
      async () => receipt("delete", "alpha.test", 8),
      accept,
      vi.fn(),
    );

    expect(status).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
  });
});

describe("Adding a domain", () => {
  const active = vi.fn(async () => ({
    schemaVersion: 2 as const,
    state: "active" as const,
    capabilities: ["local:read", "workspace:mutate"] as const,
    readGeneration: 8,
  }));
  const port = (createDomainAsset: () => Promise<LocalDomainAssetMutationReceipt>) => ({
    status: active, createDomainAsset: vi.fn(createDomainAsset), editDomainAsset: vi.fn(), deleteDomainAsset: vi.fn(),
  });

  it("reports added only for a receipt accepted at a fresh Active generation, and sends the canonical domain", async () => {
    const business = port(async () => receipt("create", "added.test", 8));
    const result = await addDomainAsset(business, createPortfolioMutationController(business), "added.test", 7);
    expect(result.outcome).toBe("added");
    expect(business.createDomainAsset).toHaveBeenCalledWith(expect.objectContaining({
      expectedReadGeneration: 7,
      asset: { entityId: "added.test", note: null, portfolioId: null, tags: [], targetPrice: null },
    }));
  });

  it("names a duplicate and a still-tombstoned deletion, and treats every other failure or an unaccepted receipt as failed", async () => {
    const duplicate = port(async () => { throw new LocalWriteError("DESKTOP_LOCAL_ASSET_EXISTS"); });
    expect((await addDomainAsset(duplicate, createPortfolioMutationController(duplicate), "held.test", 7)).outcome).toBe("exists");
    const tombstoned = port(async () => { throw new LocalWriteError("DESKTOP_LOCAL_ASSET_DELETED"); });
    expect((await addDomainAsset(tombstoned, createPortfolioMutationController(tombstoned), "gone.test", 7)).outcome).toBe("deleted");
    const blocked = port(async () => { throw new LocalWriteError("DESKTOP_LOCAL_ASSET_RE_ADD_BLOCKED"); });
    expect((await addDomainAsset(blocked, createPortfolioMutationController(blocked), "blocked.test", 7)).outcome).toBe("blocked");
    const pending = port(async () => { throw new LocalWriteError("DESKTOP_LOCAL_ASSET_RE_ADD_PENDING"); });
    expect((await addDomainAsset(pending, createPortfolioMutationController(pending), "pending.test", 7)).outcome).toBe("pending");
    const readding = port(async () => receipt("re_add", "gone.test", 8));
    expect((await addDomainAsset(readding, createPortfolioMutationController(readding), "gone.test", 7)).outcome).toBe("re-adding");
    const broken = port(async () => { throw "DESKTOP_LOCAL_HOST_STORAGE_REJECTED"; });
    expect((await addDomainAsset(broken, createPortfolioMutationController(broken), "x.test", 7)).outcome).toBe("failed");
    // The status no longer matches the receipt's generation, so the add is not published as done.
    const stale = port(async () => receipt("create", "late.test", 9));
    expect((await addDomainAsset(stale, createPortfolioMutationController(stale), "late.test", 7)).outcome).toBe("failed");

    // A background sync advancing readGeneration past receipt.readGeneration still completes the mutation.
    const advanced = port(async () => receipt("create", "advanced.test", 7));
    expect((await addDomainAsset(advanced, createPortfolioMutationController(advanced), "advanced.test", 7)).outcome).toBe("added");
  });
});
