// @vitest-environment happy-dom
import type {
  AfternicConnectionPort,
  AfternicConnectionsStatus,
  PorkbunRegistrarPort,
  PorkbunRegistrarStatus,
  SellerHubPort,
  SellerHubStatus,
  SpaceshipRegistrarPort,
  SpaceshipRegistrarStatus,
  CloudflareRegistrarAccountPort,
  CloudflareRegistrarAccountStatus,
} from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CloudflareConnectionStatus } from "../../adapters/tauri";
import type { CloudflareConnectionPort } from "./cloudflare-notice";
import { ConnectionsHub, type ConnectionsHubPorts } from "./connections-hub";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cid = "11111111-1111-4111-8111-111111111111";
const cfUnqualified: CloudflareConnectionStatus = {
  schemaVersion: 1,
  state: "not-configured",
  connectionRef: null,
  displayLabel: "Cloudflare",
  qualified: false,
  capturable: true,
  lastOperation: null,
  registrar: null,
  readGeneration: 1,
};
const afEmpty: AfternicConnectionsStatus = {
  schemaVersion: 1,
  connections: [],
  observeQualified: false,
  controlledAcceptance: null,
  capturable: true,
  observeEntitled: false,
  laneState: "ready",
  lastOperation: null,
};

function makePorts(overrides: Partial<ConnectionsHubPorts> = {}): ConnectionsHubPorts {
  const cloudflare: CloudflareConnectionPort = {
    status: vi.fn(async () => cfUnqualified),
    create: vi.fn(async () => ({ schemaVersion: 1 as const, connectionRef: "cf-ref", displayLabel: "Cloudflare", created: true, readGeneration: 1 })),
    activate: vi.fn(async () => undefined),
    revoke: vi.fn(async () => undefined),
    retirementCandidates: vi.fn(async () => []),
    purge: vi.fn(async () => undefined),
    refreshRegistrar: vi.fn(async () => undefined),
  };
  const afternic: AfternicConnectionPort = {
    status: vi.fn(async () => afEmpty),
    connect: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    revoke: vi.fn(async () => undefined),
  };
  return { cloudflare, afternic, ...overrides };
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

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

function findButton(label: string, exact = true): HTMLButtonElement {
  const match = [...document.body.querySelectorAll("button")].find((btn) =>
    exact ? btn.textContent?.trim() === label : btn.textContent?.includes(label),
  );
  if (!match) throw new Error(`missing button: ${label}`);
  return match;
}

describe("ConnectionsHub", () => {
  it("merges Spaceship Registrar and SellerHub into one card and requires confirmation to disconnect", async () => {
    const spStatus: SpaceshipRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      connectAvailable: true,
      capturable: true,
      laneState: "ready",
      connections: [{
        connectionId: cid,
        state: "active",
        scanPending: false,
        lastScan: { observed: 12, imported: 10, skipped: 2, completedAt: "2026-11-25T10:00:00Z" },
      }],
      lastOperation: null,
    };
    const shStatus: SellerHubStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      capturable: true,
      laneState: "ready",
      connections: [{
        connectionId: cid,
        state: "active",
        scanPending: false,
        lastScan: { observed: 5, imported: 5, skipped: 0, completedAt: "2026-11-25T10:01:00Z" },
      }],
      lastOperation: null,
    };
    const spaceship: SpaceshipRegistrarPort = { status: vi.fn(async () => spStatus), submit: vi.fn(async () => undefined) };
    const sellerhub: SellerHubPort = { status: vi.fn(async () => shStatus), submit: vi.fn(async () => undefined) };
    const ports = makePorts({ spaceship, sellerhub });

    await act(async () => {
      root.render(<ConnectionsHub locale="zh-CN" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    // Only one Spaceship card in Connected Accounts, holding both roles and two refresh actions.
    expect(container.querySelectorAll(".conn-hub-card")).toHaveLength(1);
    expect(container.textContent).toContain("读取 12 个，新增 10 个，跳过 2 个。");
    expect(container.textContent).toContain("读取 5 个，新增 5 个，跳过 0 个。");

    await act(async () => {
      findButton("刷新注册域名").click();
      await Promise.resolve();
    });
    expect(spaceship.submit).toHaveBeenCalledWith({ schemaVersion: 1, action: "refresh", connectionId: cid });

    await act(async () => {
      findButton("刷新 SellerHub 挂牌").click();
      await Promise.resolve();
    });
    expect(sellerhub.submit).toHaveBeenCalledWith({ schemaVersion: 1, action: "refresh", connectionId: cid });

    // Disconnect opens the confirmation dialog and does not call revoke until confirmed.
    await act(async () => {
      findButton("断开连接").click();
      await Promise.resolve();
    });
    expect(spaceship.submit).not.toHaveBeenCalledWith(expect.objectContaining({ action: "revoke" }));
    expect(document.body.textContent).toContain("同时停用注册域名与 SellerHub 两个角色");

    await act(async () => {
      findButton("确认断开").click();
      await Promise.resolve();
    });
    expect(spaceship.submit).toHaveBeenCalledWith({ schemaVersion: 1, action: "revoke", connectionId: cid });
  });

  it("shows missing-scope role badge on a single-role Spaceship connection", async () => {
    const spStatus: SpaceshipRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      connectAvailable: true,
      capturable: true,
      laneState: "ready",
      connections: [{
        connectionId: cid,
        state: "active",
        scanPending: false,
        lastScan: { observed: 3, imported: 3, skipped: 0, completedAt: "2026-11-25T10:00:00Z" },
      }],
      lastOperation: null,
    };
    const shStatus: SellerHubStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      capturable: true,
      laneState: "ready",
      connections: [],
      lastOperation: null,
    };
    const ports = makePorts({
      spaceship: { status: vi.fn(async () => spStatus), submit: vi.fn(async () => undefined) },
      sellerhub: { status: vi.fn(async () => shStatus), submit: vi.fn(async () => undefined) },
    });
    await act(async () => {
      root.render(<ConnectionsHub locale="zh-CN" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();
    expect(container.textContent).toContain("SellerHub · 密钥未授权");
  });

  it("filters the 12-platform directory by role and runs the 4-step preparation flow for Afternic and Cloudflare", async () => {
    const cfRegStatus: CloudflareRegistrarAccountStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      capturable: true,
      laneState: "ready",
      connections: [],
      lastOperation: null,
    };
    const afReady: AfternicConnectionsStatus = {
      ...afEmpty,
      observeQualified: true,
      observeEntitled: true,
      capturable: true,
    };
    const afAfterConnect: AfternicConnectionsStatus = {
      ...afReady,
      connections: [{
        connectionId: cid,
        displayLabel: "Main Afternic",
        state: "active",
        purgePending: false,
        lastScan: { observed: 18, imported: 18, skippedDeleted: 0, completedAt: "2026-11-26T00:00:00Z" },
      }],
      lastOperation: { kind: "afternic_connect", outcome: "confirmed" },
    };
    const afStatusFn = vi.fn(async () => afReady);
    const ports = makePorts({
      cloudflareRegistrarAccount: { status: vi.fn(async () => cfRegStatus), submit: vi.fn(async () => undefined) },
      afternic: { status: afStatusFn, connect: vi.fn(async () => undefined), refresh: vi.fn(async () => undefined), revoke: vi.fn(async () => undefined) },
    });

    await act(async () => {
      root.render(<ConnectionsHub locale="zh-CN" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    // All 12 launch platforms appear by default; DNS filter narrows appropriately.
    expect(container.querySelectorAll(".conn-hub-platform")).toHaveLength(12);
    await act(async () => {
      findButton("DNS").click();
      await Promise.resolve();
    });
    const dnsCount = container.querySelectorAll(".conn-hub-platform").length;
    expect(dnsCount).toBeLessThan(12);
    expect(container.textContent).toContain("Cloudflare");
    expect(container.textContent).not.toContain("Afternic");

    // Switch back to All and open Afternic preparation dialog.
    await act(async () => {
      findButton("全部平台").click();
      await Promise.resolve();
    });
    const afConnectBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="去连接 Afternic"]');
    expect(afConnectBtn).not.toBeNull();
    await act(async () => { afConnectBtn!.click(); await Promise.resolve(); });

    // Empty Afternic label fails validation before calling Host connect.
    await act(async () => { findButton("打开安全录入窗口").click(); await Promise.resolve(); });
    expect(ports.afternic.connect).not.toHaveBeenCalled();

    const input = document.body.querySelector<HTMLInputElement>('input[name="displayLabel"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "Main Afternic");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    afStatusFn.mockResolvedValue(afAfterConnect);
    await act(async () => { findButton("打开安全录入窗口").click(); await Promise.resolve(); });
    await flush();

    expect(ports.afternic.connect).toHaveBeenCalledWith("Main Afternic");
    expect(document.body.textContent).toContain("连接已完成");
    expect(document.body.textContent).toContain("已观察 18 个域名");

    await act(async () => { findButton("完成").click(); await Promise.resolve(); });

    // Open Cloudflare preparation dialog and choose Registrar account mode.
    const cfConnectBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="去连接 Cloudflare"]');
    await act(async () => { cfConnectBtn!.click(); await Promise.resolve(); });
    expect(document.body.textContent).toContain("Zone:Read");
    await act(async () => {
      findButton("Registrar 账户", false).click();
      await Promise.resolve();
    });
    await act(async () => { findButton("打开安全录入窗口").click(); await Promise.resolve(); });
    await flush();
    expect(ports.cloudflareRegistrarAccount?.submit).toHaveBeenCalledWith({ schemaVersion: 1, action: "connect" });
  });

  it("does not render Porkbun per-domain DNS inputs inside Settings ConnectionsHub", async () => {
    const porkbunStatus: PorkbunRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      dnsObserve: { qualified: true, entitled: true },
      capturable: true,
      laneState: "ready",
      connections: [{
        connectionId: cid,
        state: "active",
        scanPending: false,
        lastScan: { observed: 4, imported: 4, skipped: 0, completedAt: "2026-11-25T10:00:00Z" },
      }],
      lastOperation: null,
    };
    const porkbun: PorkbunRegistrarPort = { status: vi.fn(async () => porkbunStatus), submit: vi.fn(async () => undefined) };
    const ports = makePorts({ porkbun });

    await act(async () => {
      root.render(<ConnectionsHub locale="zh-CN" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    expect(container.textContent).toContain("Porkbun");
    expect(container.textContent).not.toContain("读取 DNS 记录");
    expect(container.textContent).not.toContain("读取委派");
  });

  it("hides all write actions and skips retirementCandidates when read-only", async () => {
    const ports = makePorts({
      spaceship: {
        status: vi.fn(async () => ({
          schemaVersion: 1 as const,
          observeQualified: true,
          observeEntitled: true,
          connectAvailable: true,
          capturable: true,
          laneState: "ready" as const,
          connections: [{
            connectionId: cid,
            state: "active" as const,
            scanPending: false,
            lastScan: { observed: 2, imported: 2, skipped: 0, completedAt: "2026-11-25T10:00:00Z" },
          }],
          lastOperation: null,
        })),
        submit: vi.fn(async () => undefined),
      },
    });
    await act(async () => {
      root.render(<ConnectionsHub locale="en-US" writable={false} ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    expect(ports.cloudflare.retirementCandidates).not.toHaveBeenCalled();
    const buttonTexts = [...container.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttonTexts).not.toContain("Connect");
    expect(buttonTexts).not.toContain("Disconnect");
    expect(buttonTexts).not.toContain("Refresh registered domains");
  });
});
