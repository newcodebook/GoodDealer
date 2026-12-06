// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { SedoListingWritePort, SedoListingWriteStatus, SedoMarketplacePort } from "@gooddealer/client-core";
import { SedoListingWritePanel } from "./sedo-listing-write-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("SedoListingWritePanel", () => {
  const connectionId = "aa000000-0000-4000-8000-000000000001";
  const planId = "aa000000-0000-4000-8000-000000000002";
  const planHash = "a".repeat(64);
  const createdAt = "2026-12-06T01:00:00Z";
  const expiresAt = "2026-12-06T01:15:00Z";

  it("gates DomainInsert behind mandatory Sedo parking acknowledgement and displays pending_review outcome", async () => {
    let plan: SedoListingWriteStatus["plan"] = null;
    const port: SedoListingWritePort = {
      preview: vi.fn<SedoListingWritePort["preview"]>(async request => {
        const items = request.items.map(item => ({
          action: "domain_insert" as const,
          domain: item.domain,
          forSale: item.forSale!,
          fixedPrice: item.fixedPrice!,
          priceCents: item.priceCents ?? null,
          minimumPriceCents: item.minimumPriceCents ?? null,
          currency: item.currency!,
          domainLanguage: item.domainLanguage!,
          parkingDisclosureAcknowledged: true as const,
        }));
        plan = {
          planId,
          connectionId,
          action: "domain_insert",
          planHash,
          expiresAt,
          state: "awaiting_approval",
          items: items.map(terms => ({
            terms,
            state: "awaiting_approval",
            reason: null,
            retryAt: null,
          })),
        };
        return {
          schemaVersion: 1,
          planId,
          connectionId,
          action: "domain_insert",
          planHash,
          expiresAt,
          items,
        };
      }),
      approve: vi.fn(async () => {
        if (!plan) throw new Error("missing preview");
        plan = {
          ...plan,
          state: "executing",
          items: plan.items.map(entry => ({
            terms: entry.terms,
            state: "pending_review",
            reason: "postcondition_pending",
            retryAt: expiresAt,
          })),
        };
        return "aa000000-0000-4000-8000-000000000003";
      }),
      status: vi.fn<SedoListingWritePort["status"]>(async () => ({
        schemaVersion: 1,
        writeQualified: true,
        writeEntitled: true,
        executionAvailable: true,
        recent: plan === null ? [] : [{ planId, connectionLabel: "Sedo Account", action: "domain_insert", createdAt, phase: plan.state === "executing" ? "executing" : "awaiting_approval", count: 1 }],
        plan,
      })),
    };
    const connectionsPort: SedoMarketplacePort = {
      status: async () => ({
        schemaVersion: 1,
        laneState: "ready",
        capturable: true,
        observeEntitled: true,
        observeQualified: true,
        lastOperation: null,
        connections: [{
          connectionId,
          displayLabel: "Sedo Account",
          state: "active",
          scanPending: false,
          lastScan: { observed: 0, imported: 0, skipped: 0, completedAt: createdAt },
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
        <SedoListingWritePanel locale="en-US" port={port} connectionsPort={connectionsPort} readOnly={false} onChanged={onChanged} />,
      ));
      expect(container.textContent).toContain("automatically enables Sedo parking");
      const previewBtn = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Preview Sedo write"))!;
      expect(previewBtn.disabled).toBe(true);

      const textarea = container.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "one.test,150.50,50");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => textarea.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(port.preview).not.toHaveBeenCalled();

      const ackBox = [...container.querySelectorAll<HTMLInputElement>("input[type='checkbox']")].find(box => box.id.endsWith("-parking-ack"))!;
      await act(async () => { ackBox.click(); });
      expect(previewBtn.disabled).toBe(false);

      await act(async () => textarea.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(port.preview).toHaveBeenCalledExactlyOnceWith({
        schemaVersion: 1,
        connectionId,
        action: "domain_insert",
        parkingDisclosureAcknowledged: true,
        items: [{
          domain: "one.test",
          forSale: true,
          fixedPrice: true,
          priceCents: 15_050,
          minimumPriceCents: 5_000,
          currency: "EUR",
          domainLanguage: "en",
        }],
      });

      const confirm = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Confirm Sedo batch write"))!;
      await act(async () => { confirm.click(); });
      expect(port.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId, planHash });
      expect(onChanged).toHaveBeenCalled();
      expect(container.textContent).toContain("Awaiting Sedo background check");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
