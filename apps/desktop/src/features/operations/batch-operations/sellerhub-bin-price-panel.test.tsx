// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SellerHubBinPricePlan, SellerHubBinPricePort, SellerHubPort } from "@gooddealer/client-core";
import { SellerHubBinPricePanel } from "./sellerhub-bin-price-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const connectionId = "aa000000-0000-4000-8000-000000000001";
const planId = "aa000000-0000-4000-8000-000000000002";
const planHash = "a".repeat(64);
const createdAt = "2026-11-20T01:00:00Z";
const expiresAt = "2026-11-20T01:15:00Z";
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function fixture() {
  let saved: SellerHubBinPricePlan | null = null;
  const port: SellerHubBinPricePort = {
    preview: vi.fn<SellerHubBinPricePort["preview"]>(async request => {
      saved = { schemaVersion: 1, connectionId, connectionLabel: "SellerHub", planId, planHash, expiresAt,
        state: "awaiting_approval",
        items: request.items.map(item => ({ ...item, previousPriceCents: 120_000, state: "preview", reason: null, retryAt: null })),
      };
      return saved;
    }),
    approve: vi.fn(async () => {
      if (!saved) throw new Error("invalid fixture");
      saved = { ...saved, state: "executing", items: saved.items.map(item => ({ ...item, state: "reconciling" })) };
      throw new Error("receipt lost");
    }),
    status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true,
      recent: saved ? [{ planId, state: saved.state, connectionLabel: "SellerHub", createdAt }] : [], plan: saved,
    })),
  };
  const connectionsPort: SellerHubPort = {
    status: vi.fn<SellerHubPort["status"]>(async () => ({ schemaVersion: 1, observeQualified: true, observeEntitled: true, capturable: true,
      laneState: "ready", lastOperation: null, connections: [{ connectionId, displayLabel: "SellerHub", state: "active", scanPending: false, lastScan: null }],
    })),
    submit: vi.fn(),
  };
  return { port, connectionsPort };
}

async function mount(ports: ReturnType<typeof fixture>, readOnly = false) {
  await act(async () => root.render(<SellerHubBinPricePanel locale="en-US" {...ports} readOnly={readOnly} onChanged={vi.fn()} />));
}

async function enterRows(value: string) {
  const select = container.querySelector<HTMLSelectElement>('select[name="connection"]')!;
  const rows = container.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    select.value = connectionId; select.dispatchEvent(new Event("change", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(rows, value);
    rows.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => rows.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

it("previews exact cents, confirms the frozen batch once and recovers a lost reply from status", async () => {
  const ports = fixture();
  await mount(ports);
  await enterRows("first.test,1250.50\nsecond.test,1301");
  expect(ports.port.preview).toHaveBeenCalledWith({
    schemaVersion: 1, connectionId, items: [{ domain: "first.test", priceCents: 125_050 }, { domain: "second.test", priceCents: 130_100 }],
  });
  expect(ports.port.approve).not.toHaveBeenCalled();
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain("$1,250.50");
  await act(async () => {
    const approveBtn = [...dialog.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "Confirm all price changes")!;
    approveBtn.click();
  });
  expect(ports.port.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId, planHash });
  expect(container.textContent).toContain("Checking the account price");
  expect(container.textContent).toContain("The confirmation outcome is unknown");
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it("rejects duplicate targets and keeps the action out of the standby view", async () => {
  const ports = fixture();
  await mount(ports);
  await enterRows("first.test,10\nfirst.test,11");
  expect(ports.port.preview).not.toHaveBeenCalled();
  expect(container.querySelector("textarea")?.getAttribute("aria-invalid")).toBe("true");
  await mount(ports, true);
  expect(container.querySelector("textarea")).toBeNull();
  expect(ports.port.approve).not.toHaveBeenCalled();
});

it("renders 3-step Stepper, edits rows in Table mode, and applies fixed/percent pricing rules safely", async () => {
  const ports = fixture();
  await mount(ports);

  const stepper = container.querySelector('[aria-label="Batch workflow progress"]');
  expect(stepper?.textContent).toContain("Draft & Preview");
  expect(stepper?.textContent).toContain("Validate & Confirm");
  expect(stepper?.textContent).toContain("Submit & Track");
  expect(stepper?.textContent).not.toContain("1. Draft & Preview");

  const tableModeBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    .find((btn) => btn.textContent?.includes("Table editor"))!;
  await act(async () => { tableModeBtn.click(); });

  const domainInput = container.querySelector<HTMLInputElement>('input[aria-label="Domain 1"]')!;
  const priceInput = container.querySelector<HTMLInputElement>('input[aria-label="New BIN price 1"]')!;
  const setValue = (el: HTMLInputElement, val: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  await act(async () => {
    setValue(domainInput, "alpha.test");
    setValue(priceInput, "1000");
  });

  const addBtn = Array.from(container.querySelectorAll("button")).find((btn) => btn.textContent?.includes("Add domain"))!;
  await act(async () => { addBtn.click(); });
  const domain2 = container.querySelector<HTMLInputElement>('input[aria-label="Domain 2"]')!;
  const price2 = container.querySelector<HTMLInputElement>('input[aria-label="New BIN price 2"]')!;
  await act(async () => {
    setValue(domain2, "beta.test");
    setValue(price2, "2000");
  });

  const ruleSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Pricing rule"]')!;
  const applyBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) => btn.textContent?.includes("Apply rule to rows"))!;
  expect(applyBtn.disabled).toBe(true);

  await act(async () => {
    ruleSelect.value = "percent";
    ruleSelect.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const ruleInput = container.querySelector<HTMLInputElement>('input[aria-label="Delta % (e.g. +10 or -15)"]')!;
  await act(async () => { setValue(ruleInput, "95"); });
  expect(applyBtn.disabled).toBe(true);

  await act(async () => { setValue(ruleInput, "+10"); });
  expect(applyBtn.disabled).toBe(false);
  await act(async () => { applyBtn.click(); });
  expect(container.querySelector<HTMLInputElement>('input[aria-label="New BIN price 1"]')?.value).toBe("1100");
  expect(container.querySelector<HTMLInputElement>('input[aria-label="New BIN price 2"]')?.value).toBe("2200");

  const select = container.querySelector<HTMLSelectElement>('select[name="connection"]')!;
  await act(async () => {
    select.value = connectionId;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    domainInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  expect(ports.port.preview).toHaveBeenCalledWith({
    schemaVersion: 1,
    connectionId,
    items: [
      { domain: "alpha.test", priceCents: 110_000 },
      { domain: "beta.test", priceCents: 220_000 },
    ],
  });
});

it("distinguishes provider_rejected and reconciliation_expired outcomes in en-US and zh-CN", async () => {
  for (const [locale, reason, expected] of [
    ["en-US", "provider_rejected", "Rejected by SellerHub"],
    ["en-US", "reconciliation_expired", "Price change not confirmed by SellerHub"],
    ["zh-CN", "provider_rejected", "被 SellerHub 拒绝"],
    ["zh-CN", "reconciliation_expired", "SellerHub 未确认改价（已停止等待）"],
  ] as const) {
    const ports = fixture();
    ports.port.status = vi.fn<SellerHubBinPricePort["status"]>(async () => ({
      schemaVersion: 1,
      writeQualified: true,
      writeEntitled: true,
      executionAvailable: true,
      recent: [{ planId, state: "partially_failed", connectionLabel: "SellerHub", createdAt }],
      plan: {
        schemaVersion: 1,
        connectionId,
        connectionLabel: "SellerHub",
        planId,
        planHash,
        expiresAt,
        state: "partially_failed",
        items: [{
          domain: "first.test",
          previousPriceCents: 120_000,
          priceCents: 125_050,
          state: "refused",
          reason,
          retryAt: null,
        }],
      },
    }));
    await act(async () => root.render(
      <SellerHubBinPricePanel locale={locale} {...ports} readOnly={false} onChanged={vi.fn()} />,
    ));
    expect(container.textContent).toContain(expected);
  }
});

it("renders live execution progress and triggers onChanged when follow-up scan clears", async () => {
  vi.useFakeTimers();
  try {
    let scanPending = false;
    let plan: SellerHubBinPricePlan = {
      schemaVersion: 1,
      connectionId,
      connectionLabel: "SellerHub",
      planId,
      planHash,
      expiresAt,
      state: "executing",
      items: [{
        domain: "first.test",
        previousPriceCents: 120_000,
        priceCents: 125_000,
        state: "reconciling",
        reason: null,
        retryAt: null,
      }],
    };
    const port: SellerHubBinPricePort = {
      preview: vi.fn(),
      approve: vi.fn(),
      status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({
        schemaVersion: 1,
        writeQualified: true,
        writeEntitled: true,
        executionAvailable: true,
        recent: [{ planId, state: plan.state, connectionLabel: "SellerHub", createdAt }],
        plan,
      })),
    };
    const connectionsPort: SellerHubPort = {
      status: vi.fn<SellerHubPort["status"]>(async () => ({
        schemaVersion: 1,
        observeQualified: true,
        observeEntitled: true,
        capturable: true,
        laneState: "ready",
        lastOperation: null,
        connections: [{ connectionId, displayLabel: "SellerHub", state: "active", scanPending, lastScan: null }],
      })),
      submit: vi.fn(),
    };
    const onChanged = vi.fn();
    await act(async () => root.render(
      <SellerHubBinPricePanel locale="en-US" port={port} connectionsPort={connectionsPort} readOnly={false} onChanged={onChanged} />,
    ));
    const select = container.querySelector<HTMLSelectElement>('select[id$="-recent"]')!;
    await act(async () => {
      select.value = planId;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(container.querySelector("progress")?.hasAttribute("value")).toBe(false);
    expect(container.querySelector(".gd-spin-icon")).not.toBeNull();
    expect(container.querySelector('[data-brand-motion="ripple"]')).not.toBeNull();

    plan = {
      ...plan,
      state: "completed",
      items: [{ ...plan.items[0]!, state: "changed" }],
    };
    scanPending = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(container.textContent).toContain("Price changes confirmed; refreshing latest account listings");

    scanPending = false;
    onChanged.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onChanged).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("wakes immediately on onWorkspaceUpdated when follow-up scan clears without waiting 2500ms", async () => {
  vi.useFakeTimers();
  try {
    let scanPending = true;
    let listener: (() => void) | null = null;
    let plan: SellerHubBinPricePlan = {
      schemaVersion: 1,
      connectionId,
      connectionLabel: "SellerHub",
      planId,
      planHash,
      expiresAt,
      state: "executing",
      items: [{
        domain: "first.test",
        previousPriceCents: 120_000,
        priceCents: 125_000,
        state: "reconciling",
        reason: null,
        retryAt: null,
      }],
    };
    const port: SellerHubBinPricePort = {
      preview: vi.fn(),
      approve: vi.fn(),
      status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({
        schemaVersion: 1,
        writeQualified: true,
        writeEntitled: true,
        executionAvailable: true,
        recent: [{ planId, state: plan.state, connectionLabel: "SellerHub", createdAt }],
        plan,
      })),
    };
    const connectionsPort: SellerHubPort = {
      status: vi.fn<SellerHubPort["status"]>(async () => ({
        schemaVersion: 1,
        observeQualified: true,
        observeEntitled: true,
        capturable: true,
        laneState: "ready",
        lastOperation: null,
        connections: [{ connectionId, displayLabel: "SellerHub", state: "active", scanPending, lastScan: null }],
      })),
      submit: vi.fn(),
    };
    const onWorkspaceUpdated = vi.fn(async (cb: () => void) => {
      listener = cb;
      return () => { if (listener === cb) listener = null; };
    });
    const onChanged = vi.fn();
    await act(async () => root.render(
      <SellerHubBinPricePanel
        locale="en-US"
        port={port}
        connectionsPort={connectionsPort}
        readOnly={false}
        onChanged={onChanged}
        onWorkspaceUpdated={onWorkspaceUpdated}
      />,
    ));
    const select = container.querySelector<HTMLSelectElement>('select[id$="-recent"]')!;
    await act(async () => {
      select.value = planId;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    onChanged.mockClear();

    plan = {
      ...plan,
      state: "completed",
      items: [{ ...plan.items[0]!, state: "changed" }],
    };
    scanPending = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
      listener?.();
      await Promise.resolve();
    });
    expect(onChanged).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Confirmed by SellerHub");
  } finally {
    vi.useRealTimers();
  }
});
