// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { AtomMarketplacePort, AtomStandardListingPort, AtomStandardListingStatus } from "@gooddealer/client-core";
import { AtomStandardListingPanel } from "./atom-standard-listing-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AtomStandardListingPanel", () => {
  const connectionId = "aa000000-0000-4000-8000-000000000001";
  const planId = "aa000000-0000-4000-8000-000000000002";
  const planHash = "a".repeat(64);
  const createdAt = "2026-11-25T01:00:00Z";
  const expiresAt = "2026-11-25T01:15:00Z";

  it("previews, confirms, and renders Atom verification pending and listed outcomes without accepting decimals", async () => {
    let plan: AtomStandardListingStatus["plan"] = null;
    const port: AtomStandardListingPort = {
      preview: vi.fn<AtomStandardListingPort["preview"]>(async request => {
        plan = {
          planId,
          connectionId,
          planHash,
          expiresAt,
          state: "awaiting_approval",
          items: request.items.map(({ domain, priceWholeUsd }) => ({
            domain,
            priceWholeUsd,
            state: "awaiting_approval",
            reason: null,
            retryAt: null,
          })),
        };
        return {
          schemaVersion: 1,
          planId,
          connectionId,
          planHash,
          expiresAt,
          items: request.items.map(({ domain, priceWholeUsd }) => ({
            domain,
            action: "add_standard" as const,
            listingType: "standard" as const,
            currency: "USD" as const,
            priceWholeUsd,
          })),
        };
      }),
      approve: vi.fn(async () => {
        if (!plan) throw new Error("missing preview");
        plan = {
          ...plan,
          state: "executing",
          items: plan.items.map(({ domain, priceWholeUsd }) => ({
            domain,
            priceWholeUsd,
            state: "verification_pending",
            reason: "ownership_verifying",
            retryAt: expiresAt,
          })),
        };
        return "aa000000-0000-4000-8000-000000000003";
      }),
      status: vi.fn<AtomStandardListingPort["status"]>(async () => ({
        schemaVersion: 1,
        writeQualified: true,
        writeEntitled: true,
        executionAvailable: true,
        recent: plan === null ? [] : [{ planId, connectionLabel: "Atom Store", createdAt, phase: plan.state === "executing" ? "executing" : "awaiting_approval", count: 1 }],
        plan,
      })),
    };
    const connectionsPort: AtomMarketplacePort = {
      status: async () => ({
        schemaVersion: 1,
        laneState: "ready",
        capturable: true,
        observeEntitled: true,
        observeQualified: true,
        lastOperation: null,
        connections: [{
          connectionId,
          displayLabel: "Atom Store",
          state: "active",
          scanPending: false,
          lastScan: { observed: 0, imported: 0, skipped: 0, completedAt: createdAt, standardReview: null },
        }],
      }),
      submit: vi.fn(),
    };
    const onChanged = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <AtomStandardListingPanel locale="en-US" port={port} connectionsPort={connectionsPort} readOnly={false} onChanged={onChanged} />,
      ));
      const textarea = container.querySelector("textarea")!;
      // Decimal price is rejected locally without hitting host preview.
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "one.test,120.50");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => textarea.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(port.preview).not.toHaveBeenCalled();

      // Valid whole USD price previews & approves.
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "one.test,1250");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => textarea.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(port.preview).toHaveBeenCalledExactlyOnceWith({
        schemaVersion: 1,
        connectionId,
        items: [{ domain: "one.test", priceWholeUsd: 1250 }],
      });
      expect(container.textContent).toContain("Never spends Atom Premium coins");

      const confirm = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Confirm Atom batch listing"))!;
      await act(async () => { confirm.click(); });
      expect(port.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId, planHash });
      expect(onChanged).toHaveBeenCalled();
      expect(container.textContent).toContain("Awaiting Atom ownership verification");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
