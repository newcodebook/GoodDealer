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

  it("localizes terms summaries, history actions, and provider_rejected outcomes in zh-CN", async () => {
    const deletePlanId = "aa000000-0000-4000-8000-000000000004";
    const port: SedoListingWritePort = {
      preview: vi.fn(),
      approve: vi.fn(),
      status: vi.fn<SedoListingWritePort["status"]>(async () => ({
        schemaVersion: 1,
        writeQualified: true,
        writeEntitled: true,
        executionAvailable: true,
        recent: [
          { planId, connectionLabel: "Sedo 账户", action: "domain_insert", createdAt, phase: "completed", count: 3 },
          { planId: deletePlanId, connectionLabel: "Sedo 账户", action: "domain_delete", createdAt, phase: "awaiting_approval", count: 1 },
        ],
        plan: {
          planId,
          connectionId,
          action: "domain_insert",
          planHash,
          expiresAt,
          state: "partially_failed",
          items: [
            {
              terms: {
                action: "domain_insert",
                domain: "bin.test",
                forSale: true,
                fixedPrice: true,
                priceCents: 20_000,
                minimumPriceCents: 5_000,
                currency: "EUR",
                domainLanguage: "en",
                parkingDisclosureAcknowledged: true,
              },
              state: "matched",
              reason: null,
              retryAt: null,
            },
            {
              terms: {
                action: "domain_insert",
                domain: "offer.test",
                forSale: true,
                fixedPrice: false,
                priceCents: null,
                minimumPriceCents: 1_000,
                currency: "EUR",
                domainLanguage: "en",
                parkingDisclosureAcknowledged: true,
              },
              state: "failed_final",
              reason: "provider_rejected",
              retryAt: null,
            },
            {
              terms: {
                action: "domain_insert",
                domain: "park.test",
                forSale: false,
                fixedPrice: false,
                priceCents: null,
                minimumPriceCents: null,
                currency: "EUR",
                domainLanguage: "en",
                parkingDisclosureAcknowledged: true,
              },
              state: "pending_review",
              reason: "postcondition_pending",
              retryAt: expiresAt,
            },
          ],
        },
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
        connections: [],
      }),
      submit: vi.fn(),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <SedoListingWritePanel locale="zh-CN" port={port} connectionsPort={connectionsPort} readOnly />,
      ));
      const historyOptions = [...container.querySelectorAll("option")].map(o => o.textContent ?? "");
      expect(historyOptions.some(text => text.includes("新增挂牌 (DomainInsert)"))).toBe(true);
      expect(historyOptions.some(text => text.includes("移除挂牌 (DomainDelete)"))).toBe(true);
      expect(historyOptions.some(text => text.includes("· domain_insert ·") || text.includes("· domain_delete ·"))).toBe(false);

      const tableText = container.querySelector("table")?.textContent ?? "";
      expect(tableText).toContain("一口价");
      expect(tableText).toContain("接受报价");
      expect(tableText).toContain("最低价");
      expect(tableText).toContain("暂不出售");
      expect(tableText).toContain("被 Sedo 拒绝");
      expect(tableText).not.toContain("Not for sale");
      expect(tableText).not.toContain("BIN");
      expect(tableText).not.toContain("Offer");
      expect(tableText).not.toContain("min ");
      expect(tableText).not.toContain("DomainDelete");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
