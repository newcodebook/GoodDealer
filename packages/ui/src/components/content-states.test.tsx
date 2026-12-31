// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CellStack, Dialog, DomainName, EmptyState, Kbd, KpiStat, MetricStrip, NavigationRail, Table, TableSkeleton } from "../index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Content and state components", () => {
  it("dims a domain's extension while its full name stays whole for hover", () => {
    const html = renderToStaticMarkup(<DomainName domain="例子.中国" />);
    expect(html).toContain('title="例子.中国"');
    expect(html).toContain('translate="no"');
    expect(html).toContain('例子<span class="gd-domain-ext">.中国</span>');
    expect(renderToStaticMarkup(<DomainName domain="localhost" />)).not.toContain("gd-domain-ext");
  });

  it("announces an empty state only when asked, and leaves out the parts it was not given", () => {
    const quiet = renderToStaticMarkup(<EmptyState title="Nothing yet" />);
    expect(quiet).not.toContain("role=");
    expect(quiet).not.toContain("gd-empty-icon");
    expect(quiet).not.toContain("gd-empty-actions");
    const failed = renderToStaticMarkup(<EmptyState role="alert" tone="danger" title="Could not be read" actions={<button>Retry</button>} />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("gd-empty--danger");
    expect(failed).toContain("Retry");
  });

  it("keeps one line in a cell without a detail", () => {
    expect(renderToStaticMarkup(<CellStack>Atom</CellStack>)).not.toContain("gd-cell-stack-detail");
    expect(renderToStaticMarkup(<CellStack detail="Main account">Atom</CellStack>)).toContain("Main account");
  });

  it("reads a key sequence one cap at a time", () => {
    expect(renderToStaticMarkup(<Kbd keys={["G", "D"]} />).match(/<kbd/gu)).toHaveLength(2);
    expect(renderToStaticMarkup(<Kbd keys="⌘K" />).match(/<kbd/gu)).toHaveLength(1);
  });

  it("holds the table's shape while loading and names what is loading", () => {
    const html = renderToStaticMarkup(<TableSkeleton label="Loading domains" columns={[{ key: "a", label: "Domain" }, { key: "b", label: "Price", numeric: true }]} rows={3} />);
    expect(html).toContain("Loading domains");
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Price");
  });

  it("names each row by its pinned first column", () => {
    const rows = [{ id: "1", domain: "vault.io", price: "10" }];
    const pinned = renderToStaticMarkup(<Table rows={rows} columns={[{ key: "domain", label: "Domain", pinned: true }, { key: "price", label: "Price" }]} />);
    expect(pinned.match(/role="rowheader"/gu)).toHaveLength(1);
    expect(pinned).toMatch(/role="rowheader"[^>]*>vault\.io/u);
    // A later column cannot be pinned: it would cover the columns before it.
    expect(renderToStaticMarkup(<Table rows={rows} columns={[{ key: "price", label: "Price" }, { key: "domain", label: "Domain", pinned: true }]} />)).not.toContain("rowheader");
  });

  it("reserves the note line of a metric strip only when one metric has a note", () => {
    const metrics = [{ label: "Total", value: 1 }, { label: "Due", value: 2 }];
    expect(renderToStaticMarkup(<MetricStrip metrics={metrics} />)).not.toContain("gd-metricstrip-meta");
    expect(renderToStaticMarkup(<MetricStrip metrics={[metrics[0]!, { ...metrics[1]!, meta: "Renew" }]} />).match(/gd-metricstrip-meta/gu)).toHaveLength(2);
  });

  it("sets a value made of words in the text face", () => {
    expect(renderToStaticMarkup(<KpiStat label="Duration" value="about 6 minutes" mono={false} />)).toContain("gd-kpi-value--sans");
    expect(renderToStaticMarkup(<KpiStat label="Items" value={6} />)).not.toContain("gd-kpi-value--sans");
  });

  it("keeps a destination's key hint out of its button, so the button is named by its label", () => {
    const html = renderToStaticMarkup(<NavigationRail sections={[{ key: "s", items: [{ key: "d", label: "Domains", textLabel: "Domains", icon: null, shortcut: ["G", "D"] }] }]} />);
    const button = /<button.*?<\/button>/u.exec(html)?.[0] ?? "";
    expect(button.replace(/<[^>]+>/gu, "")).toBe("Domains");
    expect(html).toMatch(/<\/button><span class="gd-navrail-keys" aria-hidden="true">/u);
  });
});

describe("Dialog starting point", () => {
  async function focusedIn(children: ReactNode): Promise<string | null | undefined> {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => { root.render(<Dialog open title="Price" onClose={() => undefined} closeLabel="Close">{children}</Dialog>); });
    const label = document.activeElement?.getAttribute("aria-label");
    await act(async () => { root.unmount(); });
    container.remove();
    return label;
  }

  it("starts in the first text field, and on the close button when nothing is asked for", async () => {
    expect(await focusedIn(<><input type="checkbox" aria-label="Agree" /><input aria-label="New price" /></>)).toBe("New price");
    expect(await focusedIn(<><input type="checkbox" aria-label="Agree" /><input readOnly aria-label="Fingerprint" /></>)).toBe("Close");
  });
});
