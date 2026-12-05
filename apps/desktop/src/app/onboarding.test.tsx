// @vitest-environment happy-dom
import type { AssetLibraryViewModel, LocalDomainAssetMutationReceipt, SpaceshipRegistrarStatus, SyncSnapshotViewModel } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocalWriteError, type CloudflareConnectionStatus, type LocalBusinessStatus } from "../adapters/tauri";
import { cloudflareNotice } from "../features/connections";
import { Onboarding, onboardingOffer, onboardingView } from "./onboarding";
import type { AuthoritativeWorkspacePorts, AuthoritativeWorkspacePublication } from "./workspace-publication";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lease = { schemaVersion: 1 as const, deviceId: "device-01HZX", leaseEpoch: 3 };
const frame = { platform: "windows" as const, framed: false, onMinimize: vi.fn(), onToggleMaximize: vi.fn(), onClose: vi.fn() };

function status(readGeneration: number, state: LocalBusinessStatus["state"] = "active"): LocalBusinessStatus {
  return {
    schemaVersion: 2,
    state,
    capabilities: state === "active" ? ["local:read", "workspace:mutate"] : ["local:read"],
    readGeneration,
  };
}

function portfolio(readGeneration: number, totalRows: number): AssetLibraryViewModel {
  return {
    schemaVersion: 3,
    kind: "asset_library",
    readGeneration,
    freshness: { source: "active_local", readOnlyReason: null, serverRevision: 8, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
    totalRows,
    totalValue: null,
    expiringWithin60Days: 0,
    conflictCount: 0,
    listingCount: 0,
    window: { startIndex: 0, size: 25, rows: [] },
  };
}

function sync(readGeneration: number, transport: SyncSnapshotViewModel["transport"] = "reachable"): SyncSnapshotViewModel {
  return {
    schemaVersion: 1,
    source: "active_local",
    readGeneration,
    transport,
    blockedReason: null,
    activity: "idle",
    pendingMutationCount: 0,
    openConflictCount: 0,
    rejectedMutationCount: 0,
    recoveryRequired: false,
    appliedThroughServerRevision: 8,
    lastReplicationActivityAt: null,
    transportObservedAt: null,
  };
}

function publication(readGeneration: number, totalRows = 0): AuthoritativeWorkspacePublication {
  return {
    status: status(readGeneration),
    portfolio: portfolio(readGeneration, totalRows),
    conflicts: { schemaVersion: 1, kind: "conflict_center", readGeneration, candidateSetVersion: 0, freshness: { source: "active_local", serverRevision: 8, observedAt: "2026-11-06T00:00:00Z" }, conflicts: [] },
    sync: sync(readGeneration),
  };
}

function receipt(entityId: string, readGeneration: number): LocalDomainAssetMutationReceipt {
  return {
    schemaVersion: 1,
    disposition: "committed",
    operation: "create",
    mutationId: "mutation-create",
    entityId,
    localCommitSequence: 1,
    deviceMutationSequence: 1,
    baseServerRevision: 8,
    activeLeaseEpoch: 3,
    committedAt: "2026-11-06T00:00:00Z",
    readGeneration,
    enqueuedForSync: true,
  } as LocalDomainAssetMutationReceipt;
}

const unqualified: CloudflareConnectionStatus = { schemaVersion: 1, state: "not-configured", connectionRef: "opaque", displayLabel: "Cloudflare", qualified: false, capturable: true, lastOperation: null, registrar: null, readGeneration: 1 };

/** A Host with one generation counter: each committed add advances it and adds a row. */
function host(cloudflare: CloudflareConnectionStatus = unqualified) {
  let generation = 1;
  let rows = 0;
  const held = new Set<string>();
  const createDomainAsset = vi.fn(async ({ asset }: { readonly asset: { readonly entityId: string } }) => {
    if (held.has(asset.entityId)) throw new LocalWriteError("DESKTOP_LOCAL_ASSET_EXISTS");
    held.add(asset.entityId);
    generation += 1;
    rows += 1;
    return receipt(asset.entityId, generation);
  });
  const ports = {
    business: { status: vi.fn(async () => status(generation)), createDomainAsset, editDomainAsset: vi.fn(), deleteDomainAsset: vi.fn() },
    portfolio: { loadAssetLibrary: vi.fn(async () => portfolio(generation, rows)), loadDomainDetail: vi.fn() },
    conflicts: { conflictCenter: vi.fn(async () => publication(generation).conflicts!), resolveConflict: vi.fn() },
    sync: { status: vi.fn(async () => sync(generation)) },
    dns: { loadDnsHealth: vi.fn() },
    settings: { loadSettings: vi.fn() },
    sales: { loadSales: vi.fn() },
    renewals: { loadRenewals: vi.fn() },
    batches: { loadBatchOperations: vi.fn() },
    history: { loadHistory: vi.fn() },
    manualTasks: { loadManualTasks: vi.fn() },
    cloudflare: {
      status: vi.fn(async () => cloudflare),
      create: vi.fn(async () => ({ schemaVersion: 1, connectionRef: "fresh-ref", displayLabel: "Cloudflare", created: true, readGeneration: 1 })),
      activate: vi.fn(async () => undefined),
      revoke: vi.fn(async () => undefined),
    },
  } as unknown as AuthoritativeWorkspacePorts;
  return { ports, createDomainAsset };
}

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function button(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

async function click(label: string) {
  await act(async () => { button(label).click(); await Promise.resolve(); });
}

function type(text: string) {
  const input = document.body.querySelector("input");
  if (input === null) throw new Error("no input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function settle() {
  for (let index = 0; index < 10; index += 1) await act(async () => { await Promise.resolve(); });
}

describe("first-run onboarding", () => {
  it("is offered only to an Active, writable workspace that holds no domain once sync has settled", () => {
    expect(onboardingOffer(publication(1))).toBe("offer");
    expect(onboardingOffer(publication(1, 4))).toBe("decline");
    expect(onboardingOffer({ ...publication(1), status: status(1, "standby_read_only") })).toBe("decline");
    expect(onboardingOffer({ status: status(1, "security_locked"), portfolio: null, conflicts: null, sync: null })).toBe("decline");
    // A returning person's first pull has not landed yet, so the empty workspace proves nothing.
    expect(onboardingOffer({ ...publication(1), sync: sync(1, "checking") })).toBe("wait");
    expect(onboardingOffer({ ...publication(1), sync: { ...sync(1), activity: "syncing" } })).toBe("wait");
    expect(onboardingOffer({ ...publication(1), sync: sync(1, "offline") })).toBe("decline");
  });

  it("builds every step from Host facts and shows Cloudflare and observation import as unavailable", () => {
    const device = onboardingView("device", lease, publication(1), "zh-CN");
    expect(device).toMatchObject({ step: "device", deviceName: null, activationState: "active", activeLease: { leaseEpoch: 3, deviceId: "device-01HZX" } });
    const connections = onboardingView("connections", lease, publication(1), "zh-CN");
    expect(connections).toMatchObject({ connectedCount: 0, providers: [{ providerId: "cloudflare", connectionState: "unavailable" }] });
    expect(connections?.availableActions).not.toContain("connect_provider");
    expect(onboardingView("initial_import", lease, publication(1), "zh-CN")?.availableActions).not.toContain("start_import");
    expect(onboardingView("complete", lease, publication(5, 2), "zh-CN")).toMatchObject({ importedDomains: 2, baselineServerRevision: 8, syncReady: true });
    const offline = { ...publication(5, 2), sync: sync(5, "offline") };
    expect(onboardingView("complete", lease, offline, "zh-CN")).toMatchObject({ syncReady: false });
    // A lease the Host could not have issued does not form a step, so onboarding is left.
    expect(onboardingView("device", { ...lease, leaseEpoch: 0 }, publication(1), "zh-CN")).toBeNull();
  });

  it("walks to completion, adds a domain through the create path once, and leaves on enter", async () => {
    const { ports, createDomainAsset } = host();
    const onFinish = vi.fn();
    let current = publication(1);
    const onPublication = vi.fn((next: AuthoritativeWorkspacePublication) => { current = next; rerender(); });
    const rerender = () => act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={current} ports={ports} onPublication={onPublication} onFinish={onFinish} />,
    ));
    rerender();

    await click("开始接入");
    expect(document.body.textContent).toContain("ACTIVE");
    expect(document.body.textContent).toContain("Epoch 3");
    expect(document.body.querySelector("input")).toBeNull();
    await click("继续");
    const cloudflare = [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("Cloudflare"));
    expect(cloudflare?.disabled).toBe(true);
    expect(document.body.textContent).toContain("Cloudflare 能力取得资格前暂不可连接");
    await settle();
    expect(document.body.textContent).toContain("Cloudflare DNS 尚未通过资格认证，连接、观察与撤销暂不可用。");
    expect(cloudflare?.disabled).toBe(true);
    await click("继续");
    expect(document.body.textContent).toContain("从观察结果导入不可用");

    await click("添加域名");
    type("Example.COM");
    await click("添加");
    await settle();
    expect(createDomainAsset).toHaveBeenCalledOnce();
    expect(createDomainAsset.mock.calls[0]?.[0]).toMatchObject({ expectedReadGeneration: 1, asset: { entityId: "example.com" } });
    expect(document.body.textContent).toContain("本次已添加 1 个域名");
    expect(onPublication).toHaveBeenCalled();
    expect(current.portfolio?.totalRows).toBe(1);

    // The same domain again is refused by the Host and reported, not added twice.
    await click("添加域名");
    type("example.com");
    await click("添加");
    await settle();
    expect(document.body.textContent).toContain("该域名已在工作区中，没有重复添加");
    expect(current.portfolio?.totalRows).toBe(1);
    await click("取消");

    await click("继续");
    expect(document.body.textContent).toContain("共 1 个域名");
    expect(onFinish).not.toHaveBeenCalled();
    await click("进入 GoodDealer");
    expect(onFinish).toHaveBeenCalledOnce();
  });

  it.each([
    [{ ...unqualified, qualified: true }, "Cloudflare 尚未连接。", true],
    [{ ...unqualified, qualified: true, state: "ready" as const }, "Cloudflare 已连接。", true],
    [{ ...unqualified, lastOperation: { kind: "revoke" as const, outcome: "confirmed" as const } }, "请同时到 Cloudflare 删除或轮换该 API Token。", false],
    [{ ...unqualified, qualified: true, capturable: true, lastOperation: { kind: "activate" as const, outcome: "unconfirmed" as const } }, "上一次 Cloudflare 操作未能确认。", true],
    [{ ...unqualified, qualified: true, state: "busy" as const }, "Cloudflare 操作正在进行。", false],
    [{ ...unqualified, qualified: true, capturable: true, lastOperation: { kind: "activate" as const, outcome: "credential_rejected" as const } }, "请在 Cloudflare 确认该 Token 处于有效状态并具备所需权限", true],
    [{ ...unqualified, qualified: true, state: "ready" as const, lastOperation: { kind: "observe" as const, outcome: "unreachable" as const } }, "无法连接 Cloudflare，未做任何更改。", true],
    [{ ...unqualified, qualified: true, capturable: true, lastOperation: { kind: "activate" as const, outcome: "zone_unimportable" as const } }, "该 Zone 的名称不能作为域名添加", true],
    // Qualified and writable, but this Host cannot capture a token: nothing to connect with.
    [{ ...unqualified, qualified: true, capturable: false }, "目前仅 macOS 支持连接", false],
  ])("shows the Host's Cloudflare reason and offers the card only when qualified and idle (%#)", async (cloudflareStatus, reason, offered) => {
    const { ports } = host(cloudflareStatus);
    act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={publication(1)} ports={ports} onPublication={vi.fn()} onFinish={vi.fn()} />,
    ));
    await click("开始接入");
    await click("继续");
    await settle();
    expect(document.body.textContent).toContain(reason);
    const card = [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("Cloudflare"));
    expect(card?.disabled).toBe(!offered);
  });

  it.each([
    [{ ...unqualified, qualified: true, state: "ready" as const, lastOperation: { kind: "observe" as const, outcome: "failed" as const } }, "connected", ["disconnect"]],
    [{ ...unqualified, qualified: true, capturable: true, lastOperation: { kind: "activate" as const, outcome: "failed" as const } }, "failed", ["connect"]],
    [{ ...unqualified, qualified: true, state: "busy" as const }, "unavailable", []],
    [{ ...unqualified, qualified: true, state: "recovering" as const }, "unavailable", []],
    [{ ...unqualified, qualified: true, state: "blocked" as const }, "unavailable", []],
    [{ ...unqualified, state: "ready" as const }, "unavailable", []],
    [{ ...unqualified, lastOperation: { kind: "revoke" as const, outcome: "confirmed" as const } }, "disconnected", []],
    [{ ...unqualified, qualified: true, capturable: true, lastOperation: { kind: "revoke" as const, outcome: "confirmed" as const } }, "disconnected", ["connect"]],
    [{ ...unqualified, qualified: true, capturable: false }, "unavailable", []],
    [{ ...unqualified, qualified: true, capturable: false, lastOperation: { kind: "activate" as const, outcome: "failed" as const } }, "unavailable", []],
  ] as const)("claims only the credential state on the card and admits only what the Host allows (%#)", (cloudflareStatus, connectionState, admitted) => {
    const admittedActions: readonly string[] = admitted;
    const view = onboardingView("connections", lease, publication(1), "zh-CN", { status: cloudflareStatus, notice: cloudflareNotice(cloudflareStatus) });
    expect(view).toMatchObject({ providers: [{ providerId: "cloudflare", connectionState, admittedActions }] });
    expect(view?.availableActions.includes("connect_provider")).toBe(admittedActions.includes("connect"));
    expect(view?.availableActions.includes("disconnect_provider")).toBe(admittedActions.includes("disconnect"));
  });

  it("admits nothing on a workspace that cannot take writes, or while an operation it started runs", () => {
    const qualified = { ...unqualified, qualified: true };
    const read = { status: qualified, notice: cloudflareNotice(qualified) };
    const standby = { ...publication(1), status: status(1, "standby_read_only") };
    expect(onboardingView("connections", lease, standby, "zh-CN", read)).toMatchObject({ providers: [{ admittedActions: [] }] });
    expect(onboardingView("connections", lease, publication(1), "zh-CN", read, true)).toMatchObject({ providers: [{ connectionState: "connecting", admittedActions: [] }] });
  });

  it("connects through create and activate, then shows what the Host reports", async () => {
    const { ports } = host({ ...unqualified, qualified: true, connectionRef: null });
    const ready: CloudflareConnectionStatus = { ...unqualified, qualified: true, state: "ready", connectionRef: "fresh-ref" };
    const statusRead = ports.cloudflare.status as ReturnType<typeof vi.fn>;
    act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={publication(1)} ports={ports} onPublication={vi.fn()} onFinish={vi.fn()} />,
    ));
    await click("开始接入");
    await click("继续");
    await settle();
    statusRead.mockResolvedValue(ready);
    await act(async () => { [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("Cloudflare"))!.click(); await Promise.resolve(); });
    await settle();
    expect(ports.cloudflare.create).toHaveBeenCalledWith("Cloudflare");
    expect(ports.cloudflare.activate).toHaveBeenCalledWith("fresh-ref");
    expect(ports.cloudflare.revoke).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Cloudflare 已连接。");
    await click("继续 · 已连接 1");
    // The zone was imported when it connected, so the import step says so instead of "none connected".
    expect(document.body.textContent).toContain("Cloudflare 区域在连接时导入");
    expect(document.body.textContent).not.toContain("从观察结果导入不可用");
  });

  it("revokes the ready credential it read, and a refused call still shows the Host's reason", async () => {
    const ready: CloudflareConnectionStatus = { ...unqualified, qualified: true, state: "ready", connectionRef: "ready-ref" };
    const { ports } = host(ready);
    (ports.cloudflare.revoke as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("DESKTOP_CAPABILITY_UNQUALIFIED"));
    const statusRead = ports.cloudflare.status as ReturnType<typeof vi.fn>;
    act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={publication(1)} ports={ports} onPublication={vi.fn()} onFinish={vi.fn()} />,
    ));
    await click("开始接入");
    await click("继续");
    await settle();
    statusRead.mockResolvedValue({ ...ready, qualified: false });
    await act(async () => { [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("Cloudflare"))!.click(); await Promise.resolve(); });
    await settle();
    expect(ports.cloudflare.revoke).toHaveBeenCalledWith("ready-ref");
    expect(ports.cloudflare.create).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Cloudflare DNS 尚未通过资格认证");
    const card = [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("Cloudflare"));
    expect(card?.disabled).toBe(true);
  });

  it("says only that the status is unreadable when the Host read fails", async () => {
    const { ports } = host();
    (ports.cloudflare.status as ReturnType<typeof vi.fn>).mockRejectedValue(new TypeError("invalid Cloudflare status"));
    act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={publication(1)} ports={ports} onPublication={vi.fn()} onFinish={vi.fn()} />,
    ));
    await click("开始接入");
    await click("继续");
    await settle();
    expect(document.body.textContent).toContain("暂时无法读取 Cloudflare 状态。");
    expect(document.body.textContent).not.toContain("尚未通过资格认证");
  });

  it("can be skipped from the welcome step without writing anything", async () => {
    const { ports, createDomainAsset } = host();
    const onFinish = vi.fn();
    act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={publication(1)} ports={ports} onPublication={vi.fn()} onFinish={onFinish} />,
    ));
    await click("跳过接入");
    expect(onFinish).toHaveBeenCalledOnce();
    expect(createDomainAsset).not.toHaveBeenCalled();
  });

  it("shows additional qualified providers grouped by role, opens ConnectPrepareDialog, and refreshes publication", async () => {
    const { ports } = host();
    const spaceshipReady: SpaceshipRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      connectAvailable: true,
      capturable: true,
      laneState: "ready",
      connections: [],
      lastOperation: null,
    };
    const spaceshipConnected: SpaceshipRegistrarStatus = {
      ...spaceshipReady,
      connections: [{
        connectionId: "11111111-1111-4111-8111-111111111111",
        displayLabel: "Main Spaceship",
        state: "active",
        scanPending: false,
        lastScan: { observed: 3, imported: 3, skipped: 0, completedAt: "2026-11-26T00:00:00Z" },
      }],
      lastOperation: { kind: "spaceship_connect", outcome: "confirmed" },
    };
    const spStatus = vi.fn<() => Promise<SpaceshipRegistrarStatus>>(async () => spaceshipReady);
    const spSubmit = vi.fn(async () => undefined);
    const loadAssetLibrary = vi.mocked(ports.portfolio.loadAssetLibrary);
    loadAssetLibrary.mockResolvedValue(portfolio(1, 3));

    const multiPorts: AuthoritativeWorkspacePorts = {
      ...ports,
      spaceship: { status: spStatus, submit: spSubmit },
      afternic: {
        status: vi.fn(async () => ({
          schemaVersion: 1 as const,
          connections: [],
          observeQualified: false,
          controlledAcceptance: null,
          capturable: true,
          observeEntitled: false,
          laneState: "ready" as const,
          lastOperation: null,
        })),
        connect: vi.fn(),
        refresh: vi.fn(),
        revoke: vi.fn(),
      },
    };
    let current = publication(1);
    const onPublication = vi.fn((next: AuthoritativeWorkspacePublication) => { current = next; rerender(); });
    const rerender = () => act(() => root.render(
      <Onboarding locale="zh-CN" windowFrame={frame} lease={lease} publication={current} ports={multiPorts} onPublication={onPublication} onFinish={vi.fn()} />,
    ));
    rerender();

    await click("开始接入");
    await click("继续");
    await settle();

    const spCard = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Spaceship"));
    const afCard = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Afternic"));
    expect(spCard?.disabled).toBe(false);
    expect(afCard?.disabled).toBe(true);

    spStatus.mockResolvedValue(spaceshipConnected);
    await act(async () => { spCard!.click(); await Promise.resolve(); });
    expect(document.body.textContent).toContain("准备连接 Spaceship");
    expect(document.body.textContent).toContain("domains:read");

    await click("打开安全录入窗口");
    await settle();

    expect(spSubmit).toHaveBeenCalledWith({ schemaVersion: 1, action: "connect", displayLabel: "Spaceship" });
    expect(document.body.textContent).toContain("连接已完成");
    await click("完成");
    await settle();

    expect(onPublication).toHaveBeenCalled();
    expect(current.portfolio?.totalRows).toBe(3);
    await click("继续 · 已连接 1");
    expect(document.body.textContent).toContain("连接平台时已同步归集工作区域名（共 3 个）");
    expect(document.body.textContent).toContain("已连接平台账户 · 当前工作区共 3 个域名");
    expect(document.body.textContent).not.toContain("Cloudflare 区域");
  });
});
