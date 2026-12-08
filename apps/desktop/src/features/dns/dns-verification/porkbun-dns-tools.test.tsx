// @vitest-environment happy-dom
import type { PorkbunRegistrarPort, PorkbunRegistrarStatus } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PorkbunDnsTools } from "./porkbun-dns-tools";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cid = "11111111-1111-4111-8111-111111111111";

function status(overrides: Partial<PorkbunRegistrarStatus> = {}): PorkbunRegistrarStatus {
  return {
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
      lastScan: { observed: 5, imported: 5, skipped: 0, completedAt: "2026-11-25T10:00:00Z" },
    }],
    lastOperation: null,
    ...overrides,
  };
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
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`missing button ${label}`);
  return found;
}

describe("PorkbunDnsTools", () => {
  it("submits canonical observe-dns and observe-delegation intents and refreshes DNS health on completion", async () => {
    const statusFn = vi.fn(async () => status());
    const submitFn = vi.fn(async () => undefined);
    const port: PorkbunRegistrarPort = { status: statusFn, submit: submitFn };
    const onObserved = vi.fn();

    await act(async () => {
      root.render(<PorkbunDnsTools locale="zh-CN" port={port} writable onObserved={onObserved} />);
    });
    await flush();

    const input = container.querySelector<HTMLInputElement>("input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "EXAMPLE.COM");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    statusFn.mockResolvedValue(status({ lastOperation: { kind: "porkbun_dns_observe", outcome: "confirmed" } }));
    await act(async () => { button("读取 DNS 记录").click(); await Promise.resolve(); });
    await flush();

    expect(submitFn).toHaveBeenCalledWith({
      schemaVersion: 1,
      action: "observe-dns",
      connectionId: cid,
      domain: "example.com",
    });
    expect(onObserved).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("DNS 记录已保存");

    statusFn.mockResolvedValue(status({ lastOperation: { kind: "porkbun_delegation_observe", outcome: "confirmed" } }));
    await act(async () => { button("读取委派").click(); await Promise.resolve(); });
    await flush();

    expect(submitFn).toHaveBeenCalledWith({
      schemaVersion: 1,
      action: "observe-delegation",
      connectionId: cid,
      domain: "example.com",
    });
    expect(onObserved).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("注册局委派已保存");
  });

  it("renders nothing when read-only or when no active Porkbun connection exists", async () => {
    const port: PorkbunRegistrarPort = {
      status: vi.fn(async () => status({ connections: [] })),
      submit: vi.fn(async () => undefined),
    };
    await act(async () => {
      root.render(<PorkbunDnsTools locale="zh-CN" port={port} writable onObserved={vi.fn()} />);
    });
    await flush();
    expect(container.textContent).toBe("");

    const activePort: PorkbunRegistrarPort = { status: vi.fn(async () => status()), submit: vi.fn(async () => undefined) };
    await act(async () => {
      root.render(<PorkbunDnsTools locale="zh-CN" port={activePort} writable={false} onObserved={vi.fn()} />);
    });
    await flush();
    expect(container.textContent).toBe("");
  });

  it("renders collapsed at the top when defaultCollapsed is set and toggles open on click", async () => {
    const port: PorkbunRegistrarPort = { status: vi.fn(async () => status()), submit: vi.fn(async () => undefined) };
    await act(async () => {
      root.render(<PorkbunDnsTools locale="zh-CN" port={port} writable defaultCollapsed onObserved={vi.fn()} />);
    });
    await flush();

    expect(container.textContent).toContain("Porkbun 按域名读取 DNS 与委派");
    expect(container.querySelector("input")).toBeNull();
    await act(async () => { button("展开核对").click(); });
    expect(container.querySelector("input")).not.toBeNull();
    expect(container.textContent).toContain("读取 DNS 记录");
    await act(async () => { button("收起").click(); });
    expect(container.querySelector("input")).toBeNull();
  });

  it("renders a warning banner instead of success when a submit fails after an earlier confirmed operation", async () => {
    const statusFn = vi.fn(async () => status({ lastOperation: { kind: "porkbun_dns_observe", outcome: "confirmed" } }));
    const submitFn = vi.fn(async () => { throw new Error("submit failed"); });
    const port: PorkbunRegistrarPort = { status: statusFn, submit: submitFn };

    await act(async () => {
      root.render(<PorkbunDnsTools locale="zh-CN" port={port} writable onObserved={vi.fn()} />);
    });
    await flush();

    const input = container.querySelector<HTMLInputElement>("input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "example.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();

    expect(submitFn).toHaveBeenCalledOnce();
    expect(container.querySelector(".gd-banner--warning")).not.toBeNull();
    expect(container.querySelector(".gd-banner--success")).toBeNull();
  });
});
