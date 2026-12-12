// @vitest-environment happy-dom
import type {
  AfternicConnectionPort,
  AfternicConnectionsStatus,
  CloudflareRegistrarAccountPort,
  CloudflareRegistrarAccountStatus,
  PorkbunRegistrarPort,
  PorkbunRegistrarStatus,
  SellerHubPort,
  SellerHubStatus,
  SpaceshipRegistrarPort,
  SpaceshipRegistrarStatus,
} from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CloudflareConnectionStatus } from "../../adapters/tauri";
import type { CloudflareConnectionPort } from "./cloudflare-notice";
import { ConnectionsHub, type ConnectionsHubPorts } from "./connections-hub";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cid = "11111111-1111-4111-8111-111111111111";
const cid2 = "22222222-2222-4222-8222-222222222222";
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
  it("merges Spaceship Registrar and SellerHub into one account row under the unified Spaceship channel and requires confirmation to disconnect", async () => {
    const spStatus: SpaceshipRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      connectAvailable: true,
      capturable: true,
      laneState: "ready",
      connections: [{
        connectionId: cid,
        displayLabel: "Main Spaceship",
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
        displayLabel: "Main Spaceship",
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

    // Unified view keeps one channel list (12 platforms, zero separate connected/directory split)
    // and merges both Spaceship roles into a single account row displaying the custom label.
    expect(container.querySelectorAll(".platform-channel")).toHaveLength(12);
    expect(container.querySelectorAll(".platform-account-row")).toHaveLength(1);
    expect(container.textContent).toContain("Main Spaceship");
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
        displayLabel: "Registrar Only",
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
    expect(container.textContent).toContain("Registrar Only");
    expect(container.textContent).toContain("SellerHub · 密钥未授权");
  });

  it("renders multiple accounts inside a single platform channel with custom labels and independent actions", async () => {
    const porkbunStatus: PorkbunRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      dnsObserve: { qualified: true, entitled: true },
      capturable: true,
      laneState: "ready",
      connections: [
        {
          connectionId: cid,
          displayLabel: "Work Porkbun",
          state: "active",
          scanPending: false,
          lastScan: { observed: 4, imported: 4, skipped: 0, completedAt: "2026-11-25T10:00:00Z" },
        },
        {
          connectionId: cid2,
          displayLabel: "Personal Porkbun",
          state: "active",
          scanPending: false,
          lastScan: { observed: 2, imported: 2, skipped: 0, completedAt: "2026-11-25T11:00:00Z" },
        },
      ],
      lastOperation: null,
    };
    const porkbun: PorkbunRegistrarPort = {
      status: vi.fn(async () => porkbunStatus),
      submit: vi.fn(async () => undefined),
    };
    const ports = makePorts({ porkbun });

    await act(async () => {
      root.render(<ConnectionsHub locale="zh-CN" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    const rows = container.querySelectorAll(".platform-account-row");
    expect(rows).toHaveLength(2);
    expect(container.textContent).toContain("Work Porkbun");
    expect(container.textContent).toContain("Personal Porkbun");

    const refreshButtons = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
      (btn) => btn.textContent?.trim() === "刷新注册域名",
    );
    expect(refreshButtons).toHaveLength(2);
    await act(async () => {
      refreshButtons[1]!.click();
      await Promise.resolve();
    });
    expect(porkbun.submit).toHaveBeenCalledWith({ schemaVersion: 1, action: "refresh", connectionId: cid2 });
  });

  it("filters the 12-platform channels by role and connects Afternic and Cloudflare with custom labels", async () => {
    const cfRegStatus: CloudflareRegistrarAccountStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      dnsObserveQualified: true,
      dnsObserveEntitled: true,
      connectAvailable: true,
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
    const cfRegSubmit = vi.fn(async () => undefined);
    const ports = makePorts({
      cloudflareRegistrarAccount: { status: vi.fn(async () => cfRegStatus), submit: cfRegSubmit },
      afternic: { status: afStatusFn, connect: vi.fn(async () => undefined), refresh: vi.fn(async () => undefined), revoke: vi.fn(async () => undefined) },
    });

    await act(async () => {
      root.render(<ConnectionsHub locale="zh-CN" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    // All 12 launch platforms appear by default; DNS filter narrows appropriately.
    expect(container.querySelectorAll(".platform-channel")).toHaveLength(12);
    await act(async () => {
      findButton("DNS").click();
      await Promise.resolve();
    });
    const dnsCount = container.querySelectorAll(".platform-channel").length;
    expect(dnsCount).toBeLessThan(12);
    expect(container.textContent).toContain("Cloudflare");
    expect(container.textContent).not.toContain("Afternic");

    // Switch back to All and open Afternic preparation dialog.
    await act(async () => {
      findButton("全部平台").click();
      await Promise.resolve();
    });
    const afConnectBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="添加 Afternic 账号"]');
    expect(afConnectBtn).not.toBeNull();
    await act(async () => { afConnectBtn!.click(); await Promise.resolve(); });

    // Empty Afternic label fails validation before calling Host connect.
    await act(async () => { findButton("打开安全录入窗口").click(); await Promise.resolve(); });
    expect(ports.afternic.connect).not.toHaveBeenCalled();

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    const afInput = document.body.querySelector<HTMLInputElement>('input[name="displayLabel"]')!;
    await act(async () => {
      setter?.call(afInput, "Main Afternic");
      afInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    afStatusFn.mockResolvedValue(afAfterConnect);
    await act(async () => { findButton("打开安全录入窗口").click(); await Promise.resolve(); });
    await flush();

    expect(ports.afternic.connect).toHaveBeenCalledWith("Main Afternic");
    expect(document.body.textContent).toContain("连接已完成");
    expect(document.body.textContent).toContain("已观察 18 个域名");

    await act(async () => { findButton("完成").click(); await Promise.resolve(); });

    // Open Cloudflare preparation dialog: shows unified Registrar + DNS scopes without any Zone/Registrar mode selector,
    // and submits unified connect directly.
    const cfConnectBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="添加 Cloudflare 账号"]');
    await act(async () => { cfConnectBtn!.click(); await Promise.resolve(); });
    expect(document.body.textContent).toContain("Registrar Domains:Read");
    expect(document.body.textContent).toContain("Zone:Read");
    expect(document.body.textContent).toContain("DNS:Read");
    expect(document.body.textContent).toContain("DNS:Edit");
    expect(document.body.querySelector('[role="radiogroup"]')).toBeNull();
    const cfInput = document.body.querySelector<HTMLInputElement>('input[name="displayLabel"]')!;
    await act(async () => {
      setter?.call(cfInput, "CF Unified Account");
      cfInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { findButton("打开安全录入窗口").click(); await Promise.resolve(); });
    await flush();
    expect(cfRegSubmit).toHaveBeenCalledWith({ schemaVersion: 1, action: "connect", displayLabel: "CF Unified Account" });
  });

  it("renders unified Cloudflare accounts with Registrar and DNS roles, independent refreshes, and legacy retirement items", async () => {
    const cfZoneActive: CloudflareConnectionStatus = {
      schemaVersion: 1,
      state: "ready",
      connectionRef: "cf-zone-1",
      displayLabel: "Primary Zone",
      qualified: true,
      capturable: true,
      lastOperation: null,
      registrar: {
        lastScan: { observed: 7, imported: 7, skipped: 0, completedAt: "2026-11-26T00:00:00Z" },
        lastOutcome: "confirmed",
      },
      readGeneration: 1,
    };
    const cfRegStatus: CloudflareRegistrarAccountStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      dnsObserveQualified: true,
      dnsObserveEntitled: true,
      connectAvailable: true,
      capturable: true,
      laneState: "ready",
      connections: [
        {
          connectionId: cid,
          displayLabel: "Dual Cloudflare",
          state: "active",
          hasRegistrar: true,
          hasDns: true,
          scanPending: false,
          lastScan: { observed: 3, imported: 3, skipped: 0, completedAt: "2026-11-26T00:00:00Z" },
          dnsScanPending: false,
          lastDnsScan: { observed: 4, imported: 3, skipped: 1, completedAt: "2026-11-26T00:01:00Z" },
        },
        {
          connectionId: cid2,
          displayLabel: "DNS Only Cloudflare",
          state: "active",
          hasRegistrar: false,
          hasDns: true,
          scanPending: false,
          lastScan: null,
          dnsScanPending: false,
          lastDnsScan: { observed: 2, imported: 2, skipped: 0, completedAt: "2026-11-26T00:02:00Z" },
        },
      ],
      lastOperation: null,
    };
    const cfRegSubmit = vi.fn(async () => undefined);
    const ports = makePorts({
      cloudflare: {
        status: vi.fn(async () => cfZoneActive),
        create: vi.fn(async () => ({ schemaVersion: 1 as const, connectionRef: "cf-ref", displayLabel: "Cloudflare", created: true, readGeneration: 1 })),
        activate: vi.fn(async () => undefined),
        revoke: vi.fn(async () => undefined),
        retirementCandidates: vi.fn(async () => [{ connectionRef: "refused", displayLabel: "Refused Cloudflare", action: "retry_retirement" as const }]),
        purge: vi.fn(async () => undefined),
        refreshRegistrar: vi.fn(async () => undefined),
      },
      cloudflareRegistrarAccount: {
        status: vi.fn(async () => cfRegStatus),
        submit: cfRegSubmit,
      },
    });

    await act(async () => {
      root.render(<ConnectionsHub locale="en-US" writable ports={ports} onChanged={vi.fn()} />);
    });
    await flush();

    expect(container.textContent).toContain("Primary Zone");
    expect(container.textContent).toContain("Dual Cloudflare");
    expect(container.textContent).toContain("DNS Only Cloudflare");
    expect(container.textContent).toContain("Registrar · Missing scope");
    expect(container.textContent).toContain("Refused Cloudflare");
    expect(container.querySelector('button[aria-label="Disconnect Primary Zone"]')).not.toBeNull();
    const regRefreshBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh registered domains Dual Cloudflare"]');
    const dnsRefreshBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh DNS zones Dual Cloudflare"]');
    const dnsOnlyRegBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh registered domains DNS Only Cloudflare"]');
    const dnsOnlyDnsBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh DNS zones DNS Only Cloudflare"]');
    expect(regRefreshBtn).not.toBeNull();
    expect(dnsRefreshBtn).not.toBeNull();
    expect(dnsOnlyRegBtn).toBeNull();
    expect(dnsOnlyDnsBtn).not.toBeNull();
    await act(async () => { dnsOnlyDnsBtn!.click(); await Promise.resolve(); });
    expect(cfRegSubmit).toHaveBeenCalledWith({ schemaVersion: 1, action: "refresh-dns", connectionId: cid2 });
  });

  it("does not render Porkbun per-domain DNS inputs inside Platforms", async () => {
    const porkbunStatus: PorkbunRegistrarStatus = {
      schemaVersion: 1,
      observeQualified: true,
      observeEntitled: true,
      dnsObserve: { qualified: true, entitled: true },
      capturable: true,
      laneState: "ready",
      connections: [{
        connectionId: cid,
        displayLabel: "Work Porkbun",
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

    expect(container.textContent).toContain("Work Porkbun");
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
            displayLabel: "Readonly Spaceship",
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
    expect(container.textContent).toContain("Readonly Spaceship");
    expect(container.textContent).not.toContain("awaiting qualification");
    expect(container.textContent).toContain("Planned · 33 capabilities");
    const buttonTexts = [...container.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttonTexts).not.toContain("Add account");
    expect(buttonTexts).not.toContain("Connect");
    expect(buttonTexts).not.toContain("Disconnect");
    expect(buttonTexts).not.toContain("Refresh registered domains");
  });

  it("shows neutral loading status before initial snap arrives without flashing awaiting qualification warnings", async () => {
    const pendingPorts = makePorts({
      cloudflare: {
        status: vi.fn(() => new Promise<never>(() => undefined)),
        activate: vi.fn(async () => ({})),
        create: vi.fn(async () => ({})),
        revoke: vi.fn(async () => ({})),
        purge: vi.fn(async () => ({})),
        retirementCandidates: vi.fn(async () => ({ schemaVersion: 1, candidates: [] })),
      } as unknown as ConnectionsHubPorts["cloudflare"],
    });
    await act(async () => {
      root.render(<ConnectionsHub locale="en-US" writable ports={pendingPorts} onChanged={vi.fn()} />);
    });
    expect(container.textContent).toContain("Loading…");
    expect(container.textContent).not.toContain("awaiting qualification");
  });

  it("polls scanPending accounts every second until settled, keeps Afternic Scan mounted while busy, ignores Porkbun DNS outcomes, and preserves typed labels in ConnectPrepareDialog", async () => {
    vi.useFakeTimers();
    try {
      let pbScanPending = true;
      const onChanged = vi.fn();
      const porkbun: PorkbunRegistrarPort = {
        status: vi.fn(async () => ({
          schemaVersion: 1 as const,
          observeQualified: true,
          observeEntitled: true,
          dnsObserve: { qualified: true, entitled: true },
          capturable: true,
          laneState: "ready" as const,
          connections: [{
            connectionId: cid,
            displayLabel: "Work Porkbun",
            state: "active" as const,
            scanPending: pbScanPending,
            lastScan: pbScanPending ? null : { observed: 3, imported: 3, skipped: 0, completedAt: "2026-11-25T10:05:00Z" },
          }],
          // Porkbun DNS failures must not pollute the ConnectionsHub inventory banner.
          lastOperation: { kind: "porkbun_dns_observe" as const, outcome: "failed" as const },
        })),
        submit: vi.fn(async () => undefined),
      };
      const afBusy: AfternicConnectionsStatus = {
        ...afEmpty,
        observeQualified: true,
        observeEntitled: true,
        capturable: true,
        laneState: "busy",
        connections: [{
          connectionId: cid2,
          displayLabel: "Busy Afternic",
          state: "active",
          purgePending: false,
          lastScan: null,
        }],
      };
      let cfRegAvailable = false;
      const cfRegPort: CloudflareRegistrarAccountPort = {
        status: vi.fn(async () => ({
          schemaVersion: 1 as const,
          observeQualified: true,
          observeEntitled: true,
          dnsObserveQualified: true,
          dnsObserveEntitled: true,
          connectAvailable: true,
          capturable: cfRegAvailable,
          laneState: "ready" as const,
          connections: [],
          lastOperation: null,
        })),
        submit: vi.fn(async () => undefined),
      };
      const ports = makePorts({
        porkbun,
        cloudflareRegistrarAccount: cfRegPort,
        afternic: { status: vi.fn(async () => afBusy), connect: vi.fn(async () => undefined), refresh: vi.fn(async () => undefined), revoke: vi.fn(async () => undefined) },
      });

      await act(async () => {
        root.render(<ConnectionsHub locale="en-US" writable ports={ports} onChanged={onChanged} />);
      });
      for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });

      expect(container.textContent).toContain("Syncing…");
      expect(container.textContent).not.toContain("did not complete");
      const afScanBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh inventory Busy Afternic"]');
      expect(afScanBtn).not.toBeNull();
      expect(afScanBtn?.disabled).toBe(true);

      cfRegAvailable = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });

      // Open Cloudflare prepare dialog, type a custom label, and confirm background availability polling preserves it.
      await act(async () => {
        document.body.querySelector<HTMLButtonElement>('button[aria-label="Add Cloudflare account"]')!.click();
        await Promise.resolve();
      });
      const cfInput = document.body.querySelector<HTMLInputElement>('input[name="displayLabel"]')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(async () => {
        setter?.call(cfInput, "Preserved CF Label");
        cfInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      pbScanPending = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
      expect(onChanged).toHaveBeenCalled();
      expect(document.body.querySelector<HTMLInputElement>('input[name="displayLabel"]')?.value).toBe("Preserved CF Label");
    } finally {
      vi.useRealTimers();
    }
  });
});
