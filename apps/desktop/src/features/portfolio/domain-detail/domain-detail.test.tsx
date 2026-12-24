// @vitest-environment happy-dom
import { parseDomainDetailViewModel, type DomainDetailViewModel } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DomainDetail, ListingRepriceDialog, type DomainDetailProps } from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function detail(overrides: { readonly state?: "normal" | "conflict" | "sold"; readonly readOnly?: boolean; readonly expiring?: boolean; readonly registeredOn?: string; readonly listing?: unknown; readonly marketListings?: unknown } = {}): DomainDetailViewModel {
  const state = overrides.state ?? "normal";
  return parseDomainDetailViewModel({
    schemaVersion: 3,
    kind: "domain_detail",
    readGeneration: 3,
    freshness: {
      source: overrides.readOnly ? "standby_cloud" : "active_local",
      readOnlyReason: overrides.readOnly ? "standby" : null,
      serverRevision: 9,
      lastReplicationActivityAt: null,
      lastSuccessfulProviderObservationAt: null,
      canEdit: !overrides.readOnly,
    },
    state,
    asset: {
      id: "kanban.ai", domain: "kanban.ai", tags: ["AI"], registrar: "Namecheap",
      lifecycleStatus: state === "sold" ? "sold" : "active",
      syncStatus: state === "conflict" ? "conflicted" : "clean",
      targetPrice: { currency: "USD", amount: "45000" }, expiresOn: "2027-01-28", expiring: overrides.expiring ?? false, assetVersion: 2, registeredOn: overrides.registeredOn ?? null, listing: overrides.listing ?? null,
      acquiredOn: "2025-01-28", acquisitionCost: { currency: "USD", amount: "8100" },
      autoRenew: true, registrarLock: true, note: null, portfolioId: null,
    },
    conflictFields: state === "conflict" ? ["BIN"] : [],
    marketListings: overrides.marketListings ?? [],
  });
}

function render(props: Partial<DomainDetailProps> & Pick<DomainDetailProps, "presentation">): string {
  return renderToStaticMarkup(
    <DomainDetail locale="zh-CN" onBack={() => undefined} onTargetPriceCommit={() => undefined} onDelist={() => undefined} {...props} />,
  );
}

describe("Domain detail presentation", () => {
  it("marks the expiry only when the Host reports the asset as expiring", () => {
    expect(render({ presentation: { state: "ready", data: detail({ expiring: true }) } })).toContain("domain-detail-expiring");
    // The expiry is the same date in both: the Renderer no longer judges it from its own clock.
    expect(render({ presentation: { state: "ready", data: detail() } })).not.toContain("domain-detail-expiring");
  });

  it("renders the value ribbon with the unrealized gain against acquisition cost", () => {
    const html = render({ presentation: { state: "ready", data: detail() } });

    expect(html).toContain("kanban.ai");
    expect(html).toContain("$45,000.00");
    expect(html).toContain("浮盈 +$36,900.00");
    expect(html).toContain("编辑价格");
  });

  it("shows the Host's registration date and merged listing, one row per market", () => {
    const html = render({ presentation: { state: "ready", data: detail({
      registeredOn: "2019-04-02",
      listing: { marketplaces: ["afternic", "spaceship"], listingStatus: "active", askingPrice: { currency: "USD", amount: "45000" } },
      marketListings: [
        { marketplace: "afternic", connectionId: "afternic-1", listingStatus: "active", askingPrice: { currency: "USD", amount: "45000" }, actions: [] },
        { marketplace: "spaceship", connectionId: "spaceship-1", listingStatus: "active", askingPrice: { currency: "USD", amount: "45000" }, actions: [] },
      ],
    }) } });

    expect(html).toContain("2019-04-02");
    expect(html).not.toContain("2025-01-28");
    expect(html).toContain("Afternic");
    expect(html).toContain("Spaceship");
    expect(html).not.toContain("未在任何平台上架");
    // Markets that disagree are shown as unconfirmed, never as listed.
    const conflict = render({ presentation: { state: "ready", data: detail({
      listing: { marketplaces: ["afternic", "spaceship"], listingStatus: "conflict", askingPrice: null },
      marketListings: [
        { marketplace: "afternic", connectionId: "afternic-1", listingStatus: "unknown", askingPrice: null, actions: [] },
        { marketplace: "spaceship", connectionId: "spaceship-1", listingStatus: "unknown", askingPrice: null, actions: [] },
      ],
    }) } });
    expect(conflict).toContain("待确认");
    expect(conflict).not.toContain(">在售<");
  });

  it("shows each market's own price when the markets disagree and offers reprice only where admitted", () => {
    const data = detail({
      listing: { marketplaces: ["afternic", "spaceship"], listingStatus: "active", askingPrice: null },
      marketListings: [
        { marketplace: "afternic", connectionId: "afternic-1", listingStatus: "active", askingPrice: { currency: "USD", amount: "1000" }, actions: [] },
        { marketplace: "spaceship", connectionId: "spaceship-1", listingStatus: "active", askingPrice: { currency: "USD", amount: "1200" }, actions: ["change_price", "delist_listing"] },
      ],
    });
    const html = render({ presentation: { state: "ready", data }, onRepriceListing: () => undefined });
    expect(html).toContain("1,000");
    expect(html).toContain("1,200");
    expect(html).toContain("统一改价");
    // One per-row action: only Spaceship admits a price change here.
    expect(html.match(/>改价</gu)?.length).toBe(1);
    // A read-only view or a route without the editor offers no listing price change.
    expect(render({ presentation: { state: "ready", data } })).not.toContain("统一改价");
  });

  it("shows an empty listing panel from the Host and hides DNS, ownership, and history until supplied", () => {
    const bare = render({ presentation: { state: "ready", data: detail() } });
    const full = render({
      presentation: { state: "ready", data: detail() },
      sections: {
        listings: [{ platform: "Afternic", status: "active", price: { currency: "USD", amount: "45000" }, updatedLabel: "14:02" }],
        dns: { provider: "Cloudflare", nameservers: ["ada.ns.cloudflare.com"], records: [{ type: "A", host: "@", value: "185.199.108.153", ttl: "Auto" }] },
        ownership: { verified: true, txtHost: "_atomverify", lastVerifiedLabel: "07-30 09:11" },
        history: [{ revision: "8,241", whenLabel: "今日 14:02", label: "批量改价", field: "BIN" }],
      },
    });

    expect(bare).toContain("销售 Listing");
    expect(bare).toContain("未在任何平台上架");
    expect(bare).not.toContain("DNS 记录");
    expect(full).toContain("销售 Listing");
    expect(full).toContain("ada.ns.cloudflare.com");
    expect(full).toContain("_atomverify");
    expect(full).not.toContain("本地密钥签发 License");
    expect(full).not.toContain("凭据永不上云");
    expect(full).toContain("rev 8,241");
  });

  it("removes every write entry point from a read-only view", () => {
    const html = render({ presentation: { state: "ready", data: detail({ readOnly: true }) } });

    expect(html).toContain("当前为只读视图");
    expect(html).not.toContain("编辑价格");
    expect(html).not.toContain(">下架<");
    expect(html).toMatch(/<input[^>]*disabled=""/u);
  });

  it("offers no price editing for a sold domain and flags conflicts", () => {
    expect(render({ presentation: { state: "ready", data: detail({ state: "sold" }) } })).not.toContain("编辑价格");
    expect(render({ presentation: { state: "ready", data: detail({ state: "conflict" }) } })).toContain("存在同步冲突");
  });

  it("renders explicit loading, not-found, and unavailable states", () => {
    expect(render({ presentation: { state: "loading" } })).toContain("正在读取域名详情");
    expect(render({ presentation: { state: "asset-not-found" } })).toContain("该域名不在本地资产中");
    expect(render({ presentation: { state: "unavailable" } })).toContain("域名详情暂不可读取");
  });

  it("localizes sold badges, honors backLabel override, and gates Notes & Tags editing", async () => {
    const soldHtml = render({
      backLabel: "销售管理",
      presentation: {
        state: "ready",
        data: detail({
          state: "sold",
          listing: { marketplaces: ["afternic"], listingStatus: "sold", askingPrice: { currency: "USD", amount: "45000" } },
          marketListings: [{ marketplace: "afternic", connectionId: "afternic-1", listingStatus: "sold", askingPrice: { currency: "USD", amount: "45000" }, actions: [] }],
        }),
      },
      onDetailsCommit: () => undefined,
    });
    expect(soldHtml).toContain("销售管理");
    expect(soldHtml).toContain("已售");
    expect(soldHtml).not.toContain(">SOLD<");
    expect(soldHtml).toContain("编辑");

    const readOnlyHtml = render({
      presentation: { state: "ready", data: detail({ readOnly: true }) },
      onDetailsCommit: () => undefined,
    });
    expect(readOnlyHtml).not.toContain(">编辑<");

    const commit = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <DomainDetail
            locale="zh-CN"
            presentation={{ state: "ready", data: detail() }}
            onBack={() => undefined}
            onDetailsCommit={commit}
          />,
        );
      });
      const editBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "编辑");
      expect(editBtn).toBeDefined();
      await act(async () => { editBtn!.click(); });

      const textarea = container.querySelector("textarea")!;
      const tagInput = [...container.querySelectorAll("input")].find((el) => el.getAttribute("placeholder")?.includes("portfolio:core"))!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "  核心资产备注  ");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(tagInput, " ai, portfolio:core， AI, ai ");
        tagInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const saveBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "保存备注与标签")!;
      await act(async () => { saveBtn.click(); });
      expect(commit).toHaveBeenCalledExactlyOnceWith({
        note: "核心资产备注",
        tags: ["ai", "portfolio:core", "AI"],
      });
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("allows setting an initial target valuation on an unpriced asset with currency choice and requires ack before deleting", async () => {
    const commitPrice = vi.fn();
    const deleteAsset = vi.fn();
    const unpriced = parseDomainDetailViewModel({
      schemaVersion: 3,
      kind: "domain_detail",
      readGeneration: 3,
      freshness: {
        source: "active_local",
        readOnlyReason: null,
        serverRevision: 9,
        lastReplicationActivityAt: null,
        lastSuccessfulProviderObservationAt: null,
        canEdit: true,
      },
      state: "normal",
      asset: {
        id: "unpriced.ai",
        domain: "unpriced.ai",
        tags: [],
        registrar: "Namecheap",
        lifecycleStatus: "active",
        syncStatus: "clean",
        targetPrice: null,
        expiresOn: "2027-01-28",
        expiring: false,
        assetVersion: 1,
        registeredOn: null,
        listing: null,
        acquiredOn: null,
        acquisitionCost: null,
        autoRenew: true,
        registrarLock: true,
        note: null,
        portfolioId: null,
      },
      conflictFields: [],
      marketListings: [],
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <DomainDetail
            locale="zh-CN"
            presentation={{ state: "ready", data: unpriced }}
            onBack={() => undefined}
            onTargetPriceCommit={commitPrice}
            onDeleteAsset={deleteAsset}
          />,
        );
      });

      const editPriceBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "编辑价格");
      expect(editPriceBtn).toBeDefined();
      await act(async () => { editPriceBtn!.click(); });

      const currencySelect = container.querySelector<HTMLSelectElement>('select[aria-label="货币"]')!;
      const priceInput = container.querySelector<HTMLInputElement>('input[aria-label="新价格"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(currencySelect, "CNY");
        currencySelect.dispatchEvent(new Event("change", { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(priceInput, "12800");
        priceInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const savePriceBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "保存并同步")!;
      await act(async () => { savePriceBtn.click(); });
      expect(commitPrice).toHaveBeenCalledExactlyOnceWith("12800", "CNY");

      const deleteBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "删除资产");
      expect(deleteBtn).toBeDefined();
      await act(async () => { deleteBtn!.click(); });
      expect(container.textContent).toContain("删除本地资产 · unpriced.ai");

      const confirmDeleteBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "确认删除资产")!;
      expect(confirmDeleteBtn.disabled).toBe(true);
      const ackBox = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((el) =>
        el.labels?.[0]?.textContent?.includes("我确认从工作区删除 unpriced.ai"),
      )!;
      await act(async () => { ackBox.click(); });
      expect(confirmDeleteBtn.disabled).toBe(false);
      await act(async () => { confirmDeleteBtn.click(); });
      expect(deleteAsset).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("keeps Notes & Tags editor and draft open when onDetailsCommit rejects, and distinguishes duplicate marketplace accounts in ListingRepriceDialog", async () => {
    const failingCommit = vi.fn(async () => {
      throw new Error("save failed");
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <DomainDetail
            locale="zh-CN"
            presentation={{ state: "ready", data: detail() }}
            onBack={() => undefined}
            onDetailsCommit={failingCommit}
          />,
        );
      });
      const editBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "编辑")!;
      await act(async () => { editBtn.click(); });
      const textarea = container.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "未保存草稿");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const saveBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "保存备注与标签")!;
      await act(async () => {
        saveBtn.click();
        await Promise.resolve();
      });
      expect(failingCommit).toHaveBeenCalledOnce();
      expect(container.querySelector("textarea")?.value).toBe("未保存草稿");

      const workflowsStub = {
        readCapabilities: vi.fn(),
        previewPlan: vi.fn(),
        approvePlan: vi.fn(),
        readStatus: vi.fn(),
        cancelPlan: vi.fn(),
        recheckManualTask: vi.fn(),
      };
      const repriceHtml = renderToStaticMarkup(
        <ListingRepriceDialog
          locale="zh-CN"
          domain="kanban.ai"
          markets={[
            {
              marketplace: "afternic",
              connectionId: "aaaa1111-0000-4000-8000-000000000001",
              listingStatus: "active",
              askingPrice: { currency: "USD", amount: "4500" },
              actions: ["change_price"],
            },
            {
              marketplace: "afternic",
              connectionId: "bbbb2222-0000-4000-8000-000000000002",
              listingStatus: "active",
              askingPrice: { currency: "USD", amount: "4600" },
              actions: ["change_price"],
            },
          ]}
          scope="all"
          ports={{ workflows: workflowsStub }}
          onClose={() => undefined}
          onSettled={() => undefined}
        />,
      );
      expect(repriceHtml).toContain("Afternic · aaaa1111");
      expect(repriceHtml).toContain("Afternic · bbbb2222");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("keeps Target Price and Delete dialogs open with spinner while async commits settle and displays non-USD listing currency", async () => {
    let resolvePrice!: () => void;
    let resolveDelete!: () => void;
    const commitPrice = vi.fn(() => new Promise<void>((res) => { resolvePrice = res; }));
    const deleteAsset = vi.fn(() => new Promise<void>((res) => { resolveDelete = res; }));
    const eurData = detail({
      listing: { marketplaces: ["sedo"], listingStatus: "active", askingPrice: { currency: "EUR", amount: "45000" } },
      marketListings: [{
        marketplace: "sedo",
        connectionId: "sedo-1",
        listingStatus: "active",
        askingPrice: { currency: "EUR", amount: "45000" },
        actions: [],
      }],
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <DomainDetail
            locale="zh-CN"
            presentation={{ state: "ready", data: eurData }}
            onBack={() => undefined}
            onTargetPriceCommit={commitPrice}
            onDeleteAsset={deleteAsset}
          />,
        );
      });
      expect(container.textContent).toContain("EUR");

      const editPriceBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "编辑价格")!;
      await act(async () => { editPriceBtn.click(); });
      const priceInput = container.querySelector<HTMLInputElement>('input[aria-label="新价格"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(priceInput, "46000");
        priceInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const savePriceBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "保存并同步") as HTMLButtonElement;
      await act(async () => { savePriceBtn.click(); });
      expect(savePriceBtn.disabled).toBe(true);
      expect(container.querySelector('[role="dialog"] .gd-spin-icon')).not.toBeNull();
      await act(async () => { resolvePrice(); await Promise.resolve(); });
      expect(container.querySelector('[role="dialog"]')).toBeNull();

      const deleteBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "删除资产")!;
      await act(async () => { deleteBtn.click(); });
      const ackBox = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((el) =>
        el.labels?.[0]?.textContent?.includes("我确认从工作区删除 kanban.ai"),
      )!;
      await act(async () => { ackBox.click(); });
      const confirmDeleteBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "确认删除资产") as HTMLButtonElement;
      await act(async () => { confirmDeleteBtn.click(); });
      expect(confirmDeleteBtn.disabled).toBe(true);
      expect(container.querySelector('[role="dialog"] .gd-spin-icon')).not.toBeNull();
      await act(async () => { resolveDelete(); await Promise.resolve(); });
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
