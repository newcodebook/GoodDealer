// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarketListing, SellerHubBinPricePlan, SellerHubBinPricePort, SellerHubPort } from "@gooddealer/client-core";

import { ListingRepriceDialog } from "./listing-reprice-dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const spaceship = "aa000000-0000-4000-8000-000000000001";
const afternic = "aa000000-0000-4000-8000-000000000003";
const planId = "aa000000-0000-4000-8000-000000000002";
const hash = "a".repeat(64);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const markets: MarketListing[] = [
  { marketplace: "afternic", connectionId: afternic, listingStatus: "active", askingPrice: { currency: "USD", amount: "1201" }, actions: ["change_price"] },
  { marketplace: "spaceship", connectionId: spaceship, listingStatus: "active", askingPrice: { currency: "USD", amount: "1200" }, actions: ["change_price", "delist_listing"] },
];

function sellerHubPort() {
  const plan = (state: "preview" | "changed"): SellerHubBinPricePlan => ({
    schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
    state: state === "preview" ? "awaiting_approval" : "completed", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
    items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state, reason: null, retryAt: null }],
  });
  return {
    preview: vi.fn<SellerHubBinPricePort["preview"]>(async () => plan("preview")),
    approve: vi.fn<SellerHubBinPricePort["approve"]>(async () => ({ schemaVersion: 1, operationId: planId })),
    status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: plan("changed") })),
  } satisfies SellerHubBinPricePort;
}

const button = (text: string) => [...container.ownerDocument.querySelectorAll("button")].find((node) => node.textContent === text)!;

it("previews only the markets whose price changes, approves once and rereads detail when settled", async () => {
  const sellerhubBinPrice = sellerHubPort();
  const afternicListingWrite = { preview: vi.fn(), approve: vi.fn(), status: vi.fn() };
  const onSettled = vi.fn();
  await act(async () => root.render(
    <ListingRepriceDialog locale="en-US" domain="alpha.test" markets={markets} scope="all"
      ports={{ sellerhubBinPrice, afternicListingWrite }} onClose={vi.fn()} onSettled={onSettled} />,
  ));
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  input.focus();
  // Typing re-renders the dialog with a fresh close handler; focus must stay in the price field.
  for (const typed of ["1", "12", "120", "1201"]) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, typed);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.ownerDocument.activeElement).toBe(input);
  }
  await act(async () => button("Preview").click());

  // Afternic is already at $1,201, so only Spaceship gets a plan; nothing is approved yet.
  expect(afternicListingWrite.preview).not.toHaveBeenCalled();
  expect(sellerhubBinPrice.preview).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, connectionId: spaceship, items: [{ domain: "alpha.test", priceCents: 120_100 }] });
  expect(sellerhubBinPrice.approve).not.toHaveBeenCalled();

  await act(async () => button("Confirm price change").click());
  expect(sellerhubBinPrice.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId, planHash: hash });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(onSettled).toHaveBeenCalledOnce();
  expect(container.ownerDocument.body.textContent).toContain("Changed");
});

it("refuses cents when an Afternic listing is a target and sends nothing", async () => {
  const sellerhubBinPrice = sellerHubPort();
  await act(async () => root.render(
    <ListingRepriceDialog locale="en-US" domain="alpha.test" markets={markets} scope="all"
      ports={{ sellerhubBinPrice, afternicListingWrite: { preview: vi.fn(), approve: vi.fn(), status: vi.fn() } }} onClose={vi.fn()} onSettled={vi.fn()} />,
  ));
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1205.50");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  expect(sellerhubBinPrice.preview).not.toHaveBeenCalled();
  expect(container.ownerDocument.body.textContent).toContain("Afternic takes whole-dollar prices only");
});

it("settles with market-specific refusal or unconfirmed status instead of staying pending", async () => {
  for (const [reason, expected] of [
    ["provider_rejected", "Refused by the market"],
    ["reconciliation_expired", "Not confirmed by the market"],
  ] as const) {
    const sellerhubBinPrice = {
      preview: vi.fn<SellerHubBinPricePort["preview"]>(async () => ({
        schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
        state: "awaiting_approval", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
        items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: "preview", reason: null, retryAt: null }],
      })),
      approve: vi.fn<SellerHubBinPricePort["approve"]>(async () => ({ schemaVersion: 1, operationId: planId })),
      status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({
        schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [],
        plan: {
          schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
          state: "partially_failed", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
          items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: "refused", reason, retryAt: null }],
        },
      })),
    } satisfies SellerHubBinPricePort;
    const onSettled = vi.fn();
    await act(async () => root.render(
      <ListingRepriceDialog key={reason} locale="en-US" domain="alpha.test" markets={[markets[1]!]} scope="all"
        ports={{ sellerhubBinPrice }} onClose={vi.fn()} onSettled={onSettled} />,
    ));
    const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1201");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Preview").click());
    await act(async () => button("Confirm price change").click());
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(onSettled).toHaveBeenCalledOnce();
    expect(container.ownerDocument.body.textContent).toContain(expected);
  }
});

it("shows live ripple, native progress, spinning badge, elapsed timer, and waits for follow-up scan before settling", async () => {
  let itemState: "queued" | "changed" = "queued";
  let scanPending = true;
  const sellerhubBinPrice: SellerHubBinPricePort = {
    preview: vi.fn<SellerHubBinPricePort["preview"]>(async () => ({
      schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
      state: "awaiting_approval", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
      items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: "preview", reason: null, retryAt: null }],
    })),
    approve: vi.fn<SellerHubBinPricePort["approve"]>(async () => ({ schemaVersion: 1, operationId: planId })),
    status: vi.fn<SellerHubBinPricePort["status"]>(async () => ({
      schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [],
      plan: {
        schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
        state: itemState === "queued" ? "executing" : "completed", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
        items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: itemState, reason: null, retryAt: null }],
      },
    })),
  };
  const sellerhub: SellerHubPort = {
    status: vi.fn<SellerHubPort["status"]>(async () => ({
      schemaVersion: 1, observeQualified: true, observeEntitled: true, capturable: true,
      laneState: "ready", lastOperation: null,
      connections: [{ connectionId: spaceship, displayLabel: "Spaceship", state: "active", scanPending, lastScan: null }],
    })),
    submit: vi.fn(),
  };
  const onSettled = vi.fn();
  const onClose = vi.fn();
  await act(async () => root.render(
    <ListingRepriceDialog locale="en-US" domain="alpha.test" markets={[markets[1]!]} scope="all"
      ports={{ sellerhub, sellerhubBinPrice }} onClose={onClose} onSettled={onSettled} />,
  ));
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1201");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  await act(async () => button("Confirm price change").click());

  expect(container.ownerDocument.querySelector('[data-brand-motion="ripple"]')).not.toBeNull();
  const progress = container.ownerDocument.querySelector("progress");
  expect(progress).not.toBeNull();
  expect(progress?.hasAttribute("value")).toBe(false);
  expect(container.ownerDocument.querySelector(".gd-spin-icon")).not.toBeNull();
  expect(container.ownerDocument.body.textContent).toContain("Confirmed 0/1 markets · Elapsed 0s");

  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(container.ownerDocument.body.textContent).toContain("Confirmed 0/1 markets · Elapsed 1s");
  expect(onSettled).not.toHaveBeenCalled();

  itemState = "changed";
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(onSettled).not.toHaveBeenCalled();
  expect(container.ownerDocument.body.textContent).toContain("Markets confirmed; syncing latest listing prices");

  scanPending = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
  expect(onSettled).toHaveBeenCalledOnce();
  expect(container.ownerDocument.body.textContent).toContain("Every market has a final result");
});

it("closes without calling onSettled when continuing in background", async () => {
  const sellerhubBinPrice = sellerHubPort();
  sellerhubBinPrice.status.mockResolvedValue({
    schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [],
    plan: {
      schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
      state: "executing", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
      items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: "queued", reason: null, retryAt: null }],
    },
  });
  const onSettled = vi.fn();
  const onClose = vi.fn();
  await act(async () => root.render(
    <ListingRepriceDialog locale="en-US" domain="alpha.test" markets={[markets[1]!]} scope="all"
      ports={{ sellerhubBinPrice }} onClose={onClose} onSettled={onSettled} />,
  ));
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1201");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  await act(async () => button("Confirm price change").click());
  await act(async () => button("Continue in background").click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(onSettled).not.toHaveBeenCalled();
});

it("updates immediately and coalesces bursts on onWorkspaceUpdated without waiting for poll timers", async () => {
  let itemState: "queued" | "changed" = "queued";
  let scanPending = true;
  let listener: (() => void) | null = null;
  let resolveSlowRead: (() => void) | null = null;
  let holdNextRead = false;
  const sellerhubBinPrice: SellerHubBinPricePort = {
    preview: vi.fn<SellerHubBinPricePort["preview"]>(async () => ({
      schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
      state: "awaiting_approval", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
      items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: "preview", reason: null, retryAt: null }],
    })),
    approve: vi.fn<SellerHubBinPricePort["approve"]>(async () => ({ schemaVersion: 1, operationId: planId })),
    status: vi.fn<SellerHubBinPricePort["status"]>(async () => {
      if (holdNextRead) {
        holdNextRead = false;
        await new Promise<void>((resolve) => { resolveSlowRead = resolve; });
      }
      return {
        schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [],
        plan: {
          schemaVersion: 1, planId, connectionId: spaceship, connectionLabel: "Spaceship",
          state: itemState === "queued" ? "executing" : "completed", planHash: hash, expiresAt: "2026-11-26T00:00:00Z",
          items: [{ domain: "alpha.test", priceCents: 120_100, previousPriceCents: 120_000, state: itemState, reason: null, retryAt: null }],
        },
      };
    }),
  };
  const sellerhub: SellerHubPort = {
    status: vi.fn<SellerHubPort["status"]>(async () => ({
      schemaVersion: 1, observeQualified: true, observeEntitled: true, capturable: true,
      laneState: "ready", lastOperation: null,
      connections: [{ connectionId: spaceship, displayLabel: "Spaceship", state: "active", scanPending, lastScan: null }],
    })),
    submit: vi.fn(),
  };
  const onWorkspaceUpdated = vi.fn(async (cb: () => void) => {
    listener = cb;
    return () => { if (listener === cb) listener = null; };
  });
  const onSettled = vi.fn();
  await act(async () => root.render(
    <ListingRepriceDialog locale="en-US" domain="alpha.test" markets={[markets[1]!]} scope="all"
      ports={{ sellerhub, sellerhubBinPrice, onWorkspaceUpdated }} onClose={vi.fn()} onSettled={onSettled} />,
  ));
  const input = container.ownerDocument.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1201");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Preview").click());
  await act(async () => button("Confirm price change").click());

  expect(onWorkspaceUpdated).toHaveBeenCalledOnce();
  expect(listener).not.toBeNull();
  expect(sellerhubBinPrice.status).not.toHaveBeenCalled();

  // Hold the first push-triggered read in flight, then emit a burst of events while still queued/changed.
  holdNextRead = true;
  await act(async () => {
    listener?.();
    await Promise.resolve();
    itemState = "changed";
    listener?.();
    listener?.();
    await Promise.resolve();
  });
  expect(sellerhubBinPrice.status).toHaveBeenCalledTimes(1);

  await act(async () => {
    resolveSlowRead?.();
    await Promise.resolve();
  });
  // Coalesced trailing read ran once immediately without waiting for 1000ms/2500ms/1200ms timers.
  expect(sellerhubBinPrice.status).toHaveBeenCalledTimes(2);
  expect(container.ownerDocument.body.textContent).toContain("Markets confirmed; syncing latest listing prices");
  expect(onSettled).not.toHaveBeenCalled();

  // Clearing scanPending and emitting desktop-workspace-updated settles immediately with 0ms timer advance.
  scanPending = false;
  await act(async () => {
    listener?.();
    await Promise.resolve();
  });
  expect(onSettled).toHaveBeenCalledOnce();
  expect(container.ownerDocument.body.textContent).toContain("Every market has a final result");
});
