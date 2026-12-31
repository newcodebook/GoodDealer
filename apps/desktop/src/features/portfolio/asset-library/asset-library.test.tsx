// @vitest-environment happy-dom
import { parseAssetLibraryViewModel, type AssetLibraryRow, type AssetLibraryViewModel } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AssetLibrary, type AssetLibraryProps } from "./asset-library";
import { assetRowStatus, parseTargetPriceInput } from "./asset-library-contract";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function row(domain: string, overrides: Partial<AssetLibraryRow> = {}): AssetLibraryRow {
  return {
    id: domain, domain, tags: [], registrar: "Spaceship", lifecycleStatus: "active", syncStatus: "clean",
    targetPrice: { currency: "USD", amount: "3500" }, expiresOn: "2027-01-01", expiring: false, assetVersion: 1, registeredOn: null, listing: null, ...overrides,
  };
}

function library(readOnlyReason: "standby" | null, rows: readonly AssetLibraryRow[] = [row("goldrail.com"), row("kanban.ai")]): AssetLibraryViewModel {
  return parseAssetLibraryViewModel({
    schemaVersion: 3,
    kind: "asset_library",
    readGeneration: 4,
    freshness: {
      source: readOnlyReason === "standby" ? "standby_cloud" : "active_local",
      readOnlyReason,
      serverRevision: 12,
      lastReplicationActivityAt: null,
      lastSuccessfulProviderObservationAt: null,
      canEdit: readOnlyReason === null,
    },
    totalRows: rows.length,
    totalValue: { currency: "USD", amount: "284120" },
    expiringWithin60Days: 2,
    conflictCount: 1,
    listingCount: 1,
    window: { startIndex: 0, size: 25, rows },
  });
}

function render(props: Partial<AssetLibraryProps> & Pick<AssetLibraryProps, "presentation">): string {
  return renderToStaticMarkup(
    <AssetLibrary
      locale="zh-CN"
      query=""
      selectedIds={[]}
      onSelectionChange={() => undefined}
      onTargetPriceCommit={() => undefined}
      onCreatePlan={() => undefined}
      {...props}
    />,
  );
}

describe("Asset Library presentation", () => {
  it("renders the KPI ribbon from the Host projection with narrow currency symbols", () => {
    const html = render({ presentation: { state: "ready", data: library(null) } });

    expect(html).toContain("域名总数");
    expect(html).toContain("$284,120.00");
    expect(html).not.toContain("US$");
    expect(html).toContain("goldrail.com");
  });

  it("hides DNS and platform columns until the Host supplies listing summaries", () => {
    const withoutListings = render({ presentation: { state: "ready", data: library(null) } });
    const withListings = render({
      presentation: { state: "ready", data: library(null) },
      listingSummaries: new Map([["goldrail.com", { dnsProvider: "Cloudflare", platforms: ["Atom"] }]]),
    });

    expect(withoutListings).not.toContain("Cloudflare");
    expect(withListings).toContain("Cloudflare");
    expect(withListings).toContain("Atom");
  });

  it("removes selection and inline editing from read-only views and disables write entry points", () => {
    const html = render({ presentation: { state: "ready", data: library("standby") } });

    expect(html).toContain("当前为只读视图");
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("gd-editable-value");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*生成批量计划/su);
    expect(html).not.toContain("CSV");
  });

  it("offers inline BIN editing only for editable Active views", () => {
    expect(render({ presentation: { state: "ready", data: library(null) } })).toContain("gd-editable-value");
  });

  it("labels the expiring count as workspace-wide only while a search filters the other metrics", () => {
    const onRenew = () => undefined;
    const plain = render({ presentation: { state: "ready", data: library(null) }, onRenew });
    const searched = render({ presentation: { state: "ready", data: library(null) }, onRenew, query: "gold" });
    expect(plain).not.toContain("全工作区");
    expect(plain).toContain("去续费 →");
    expect(searched).toContain("全工作区 · 去续费 →");
    expect(searched).toContain('aria-label="60 天内到期 · 全工作区 · 去续费 →"');
    // Without the renewals link the note still shows, as plain text.
    expect(render({ presentation: { state: "ready", data: library(null) }, query: "gold" })).toContain("全工作区");
    expect(render({ presentation: { state: "ready", data: library(null) }, query: "  " })).not.toContain("全工作区");
  });

  it("shows prices and the page value exactly, and no page value for mixed currencies", () => {
    const exact = render({ presentation: { state: "ready", data: library(null, [
      row("big.com", { targetPrice: { currency: "USD", amount: "9007199254740993" } }),
      row("cent.com", { targetPrice: { currency: "USD", amount: "0.1" } }),
      row("dime.com", { targetPrice: { currency: "USD", amount: "0.2" } }),
    ]) } });
    expect(exact).toContain("9,007,199,254,740,993.00");
    expect(exact).toContain("$9,007,199,254,740,993.30");
    const mixed = render({ presentation: { state: "ready", data: library(null, [
      row("usd.com", { targetPrice: { currency: "USD", amount: "10" } }),
      row("eur.com", { targetPrice: { currency: "EUR", amount: "10" } }),
    ]) } });
    expect(mixed).toMatch(/<span class="asset-library-gold">—<\/span>/u);
  });

  it("marks only the assets the Host reports as expiring, whatever the Renderer's date", () => {
    // Same expiry date: the sold asset is no longer the workspace's to renew, so the Host leaves it unmarked.
    const html = render({
      presentation: { state: "ready", data: library(null, [
        row("kept.com", { expiresOn: "2026-12-20", expiring: true }),
        row("sold.com", { expiresOn: "2026-12-20", lifecycleStatus: "sold" }),
        row("later.com", { expiresOn: "2027-06-01" }),
      ]) },
    });

    expect(html.match(/asset-library-expiring/gu)).toHaveLength(1);
    expect(html).toMatch(/<span class="asset-library-expiring">2026-12-20<\/span>/u);
  });

  it("renders a toolbar renewals button with expiring count when onRenew is provided in active and standby views", () => {
    const onRenew = () => undefined;
    expect(render({ presentation: { state: "ready", data: library(null) } })).not.toMatch(/<button[^>]*>.*续费 · 2/u);
    expect(render({ presentation: { state: "ready", data: library(null) }, onRenew })).toContain("续费 · 2");
    expect(render({ presentation: { state: "ready", data: library("standby") }, onRenew })).toContain("续费 · 2");
    expect(renderToStaticMarkup(
      <AssetLibrary locale="zh-CN" presentation={{ state: "ready", data: library(null) }} query="" selectedIds={[]} onSelectionChange={() => undefined} onTargetPriceCommit={() => undefined} />,
    )).not.toContain('type="checkbox"');
  });

  it("offers adding a domain only where the caller allows it, also in an empty workspace, and never on a read-only view", () => {
    const onAddDomain = async () => "added" as const;
    expect(render({ presentation: { state: "ready", data: library(null) } })).not.toContain("添加域名");
    expect(render({ presentation: { state: "ready", data: library(null) }, onAddDomain })).toMatch(/<button[^>]*>添加域名<\/button>/u);
    expect(render({ presentation: { state: "empty" }, onAddDomain })).toMatch(/<button[^>]*>添加域名<\/button>/u);
    expect(render({ presentation: { state: "ready", data: library("standby") }, onAddDomain })).toMatch(/<button[^>]*disabled=""[^>]*>添加域名<\/button>/u);
    // The kit's import slot holds manual add only: there is no CSV import.
    expect(render({ presentation: { state: "empty" }, onAddDomain })).not.toContain("CSV");
  });

  it("renders explicit empty, loading, and unavailable states instead of an empty table", () => {
    expect(render({ presentation: { state: "empty" } })).toContain("还没有域名资产");
    const loadingHtml = render({ presentation: { state: "loading" } });
    expect(loadingHtml).toContain("正在读取本地资产");
    expect(loadingHtml).toContain("gd-skeleton");
    expect(render({ presentation: { state: "error", code: "LOCAL_STORAGE_REJECTED" } })).toContain("本地资产暂不可读取");
  });

  it("omits sortable headers without onSortChange and mutes target valuation for sold domains", () => {
    const unsortedHtml = render({
      presentation: {
        state: "ready",
        data: library(null, [
          row("sold.com", { lifecycleStatus: "sold", targetPrice: { currency: "USD", amount: "4500" } }),
          row("keep.com", { lifecycleStatus: "active", targetPrice: { currency: "USD", amount: "3500" } }),
        ]),
      },
    });
    expect(unsortedHtml).toContain("目标估值");
    expect(unsortedHtml).not.toContain("gd-th-sort");
    expect(unsortedHtml).toContain("gd-money--muted");
    expect(unsortedHtml).toContain("gd-money--gold");

    const sortedHtml = render({
      presentation: { state: "ready", data: library(null) },
      onSortChange: () => undefined,
    });
    expect(sortedHtml).toContain("gd-th-sort");
  });
});

describe("Asset row status", () => {
  it("ranks sold and conflict above sync progress and treats a listing-free row as unlisted", () => {
    expect(assetRowStatus(row("a.com", { lifecycleStatus: "sold", syncStatus: "conflicted" }), undefined)).toBe("sold");
    expect(assetRowStatus(row("a.com", { syncStatus: "conflicted" }), undefined)).toBe("conflict");
    expect(assetRowStatus(row("a.com", { syncStatus: "pending" }), undefined)).toBe("pending");
    expect(assetRowStatus(row("a.com", { syncStatus: "local_only" }), undefined)).toBe("local");
    expect(assetRowStatus(row("a.com"), { dnsProvider: null, platforms: [] })).toBe("unlisted");
    expect(assetRowStatus(row("a.com"), undefined)).toBe("synced");
  });
});

describe("Target price input", () => {
  it("normalizes plain decimal amounts to canonical money strings", () => {
    expect(parseTargetPriceInput("42,500")).toBe("42500");
    expect(parseTargetPriceInput("$980.50")).toBe("980.5");
    expect(parseTargetPriceInput("12800.00")).toBe("12800");
    expect(parseTargetPriceInput("0")).toBe("0");
  });

  it("rejects negative, exponent, over-precise, leading-zero, and non-numeric input", () => {
    for (const input of ["-5", "1e5", "10.123", "007", "abc", "", "1.", "12345678901234567"]) {
      expect(parseTargetPriceInput(input), input).toBeNull();
    }
  });
});

describe("Asset Library Quick Inspector", () => {
  it("preserves direct row click by default and supports Quick Inspector + J/K/Enter/Escape navigation", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onOpenAsset = vi.fn();
    try {
      await act(async () => {
        root.render(
          <AssetLibrary
            locale="zh-CN"
            presentation={{ state: "ready", data: library(null) }}
            query=""
            selectedIds={[]}
            onSelectionChange={vi.fn()}
            onOpenAsset={onOpenAsset}
          />,
        );
      });

      const firstRow = container.querySelector<HTMLTableRowElement>("tbody tr")!;
      await act(async () => { firstRow.click(); });
      expect(onOpenAsset).toHaveBeenCalledTimes(1);
      expect(onOpenAsset).toHaveBeenLastCalledWith("goldrail.com");
      expect(container.querySelector('aside[aria-label="资产快速检视"]')).toBeNull();

      const searchInput = container.querySelector<HTMLInputElement>("#asset-library-search")!;
      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true }));
      });
      expect(container.querySelector('aside[aria-label="资产快速检视"]')).toBeNull();

      const toggleBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("快速检视"))!;
      await act(async () => { toggleBtn.click(); });
      const inspector = container.querySelector('aside[aria-label="资产快速检视"]');
      expect(inspector).not.toBeNull();
      expect(inspector?.textContent).toContain("goldrail.com");
      expect(container.querySelector('tr[data-active="true"]')?.textContent).toContain("goldrail.com");

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
      });
      expect(container.querySelector('aside[aria-label="资产快速检视"]')?.textContent).toContain("kanban.ai");
      expect(container.querySelector('tr[data-active="true"]')?.textContent).toContain("kanban.ai");

      await act(async () => {
        const secondRow = container.querySelectorAll<HTMLTableRowElement>("tbody tr")[1]!;
        secondRow.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(onOpenAsset).toHaveBeenLastCalledWith("kanban.ai");

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(onOpenAsset).toHaveBeenLastCalledWith("kanban.ai");

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
      });
      expect(container.querySelector('aside[aria-label="资产快速检视"]')?.textContent).toContain("goldrail.com");

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(container.querySelector('aside[aria-label="资产快速检视"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("displays non-USD currency indicator and renders noMatches instead of empty onboarding when query returns zero rows", () => {
    const eurHtml = render({
      presentation: {
        state: "ready",
        data: library(null, [row("euro.de", { targetPrice: { currency: "EUR", amount: "2000" } })]),
      },
    });
    expect(eurHtml).toContain("EUR");
    expect(eurHtml).toContain("2,000.00");

    const zeroMatchHtml = render({
      query: "nomatch",
      presentation: {
        state: "ready",
        data: { ...library(null, []), totalRows: 0 },
      },
    });
    expect(zeroMatchHtml).toContain("没有匹配的域名");
    expect(zeroMatchHtml).not.toContain("还没有域名资产");
  });
});

describe("Asset Library keyboard and filters", () => {
  async function mount(props: Partial<AssetLibraryProps> & Pick<AssetLibraryProps, "presentation">) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<AssetLibrary locale="en-US" query="" selectedIds={[]} onSelectionChange={() => undefined} onTargetPriceCommit={() => undefined} onCreatePlan={() => undefined} {...props} />);
    });
    return { container, unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
  }

  it("moves between rows with the arrow, Home and End keys and stops at the ends", async () => {
    const view = await mount({ presentation: { state: "ready", data: library(null, [row("a.com"), row("b.com"), row("c.com")]) }, onOpenAsset: vi.fn() });
    const rows = [...view.container.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    const press = async (key: string) => {
      await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
      return rows.indexOf(document.activeElement as HTMLTableRowElement);
    };
    rows[0]!.focus();
    expect(await press("ArrowDown")).toBe(1);
    expect(await press("End")).toBe(2);
    expect(await press("ArrowDown")).toBe(2);
    expect(await press("Home")).toBe(0);
    expect(await press("ArrowUp")).toBe(0);
    await view.unmount();
  });

  it("offers a way back from a search with no result", async () => {
    const onQueryChange = vi.fn();
    const view = await mount({ presentation: { state: "ready", data: library(null, []) }, query: "nothing", onQueryChange });
    const clear = [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Clear filters")!;
    await act(async () => { clear.click(); });
    expect(onQueryChange).toHaveBeenCalledWith("");
    await view.unmount();
  });
});
