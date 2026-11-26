// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarketListing, SellerHubBinPricePlan, SellerHubBinPricePort } from "@gooddealer/client-core";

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
