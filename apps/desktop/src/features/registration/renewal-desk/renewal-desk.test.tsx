import { projectRenewalDeskViewModel, renewalDeskViewModelSchema } from "@gooddealer/client-core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RenewalDesk, renewalUrgency, type RenewalListView, type RenewalPlanView, type RenewalQuote } from "./index";

const freshness = (canEdit: boolean) => ({
  source: canEdit ? "active_local" : "standby_cloud",
  ...(canEdit ? {} : { readOnlyReason: "standby" }),
  serverRevision: 1,
  lastReplicationActivityAt: null,
  lastSuccessfulProviderObservationAt: null,
  canEdit,
});

function list(canEdit = true): RenewalListView {
  const view = renewalDeskViewModelSchema.parse({
    schemaVersion: 1, kind: "renewal_desk", state: "list", freshness: freshness(canEdit),
    planAvailability: "available",
    budget: { currency: "USD", amount: "100" },
    items: [
      { id: "vault.io", domain: "vault.io", registrar: "Spaceship", expiresOn: "2026-08-27", daysRemaining: 7, autoRenewEnabled: false, termYears: 2, annualPrice: { currency: "USD", amount: "32" }, selected: true, status: "due" },
      { id: "kanban.ai", domain: "kanban.ai", registrar: "Namecheap", expiresOn: "2026-09-05", daysRemaining: 16, autoRenewEnabled: true, termYears: 1, annualPrice: { currency: "USD", amount: "75" }, selected: false, status: "planned" },
    ],
    selectedCount: 1,
    selectedTotal: { currency: "USD", amount: "64" },
  });
  if (view.state !== "list") throw new Error("fixture");
  return view;
}

const plan = renewalDeskViewModelSchema.parse({
  schemaVersion: 1, kind: "renewal_desk", state: "confirm", freshness: freshness(true),
  budget: { currency: "USD", amount: "50" },
  items: [{ id: "vault.io", domain: "vault.io", registrar: "Spaceship", termYears: 2, annualPrice: { currency: "USD", amount: "32" } }],
  confirmationCount: 1,
  total: { currency: "USD", amount: "64" },
  overBudgetBy: { currency: "USD", amount: "14" },
  budgetRemaining: null,
}) as RenewalPlanView;

const quote = (state: RenewalQuote["state"]): RenewalQuote => ({
  itemId: "vault.io", domain: "vault.io", registrar: "Spaceship", termYears: 2,
  amount: { currency: "USD", amount: "64" }, validUntilLabel: "14:32", state,
});

describe("Renewal desk", () => {
  it("shows planned rows as planned and computes the budget remainder from the Host total", () => {
    const html = renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={list()} onReviewPlan={() => undefined} />);

    expect(html).toContain("已计划");
    expect(html).toContain("$36.00");
    expect(html).toContain("续费所选 · 1");
  });

  it("multiplies a price by its term and subtracts the budget exactly", () => {
    const base = list();
    const view = renewalDeskViewModelSchema.parse({
      ...base,
      budget: { currency: "USD", amount: "0.3" },
      items: [{ ...base.items[0], termYears: 3, annualPrice: { currency: "USD", amount: "0.1" } }],
      selectedTotal: { currency: "USD", amount: "0.3" },
    }) as RenewalListView;
    const html = renderToStaticMarkup(<RenewalDesk locale="en-US" view={view} onReviewPlan={() => undefined} />);
    // 0.1 × 3 and 0.3 − 0.3 are exact; in doubles they are 0.30000000000000004 and −5.5e-17.
    expect(html).toContain(">0.30<");
    expect(html).toContain("$0.00");
    expect(html).not.toContain("−$0.00");
  });

  it("states that creating a plan charges nothing and flags an over-budget plan", () => {
    const html = renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={list()} plan={plan} />);

    expect(html).toContain("生成计划不会扣费");
    expect(html).toContain("超出续费预算 $14.00");
  });

  it("confirms one renewal at a time with its currency, term, and quote validity", () => {
    const html = renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={list()} quotes={[quote("pending")]} />);

    expect(html).toContain("第 1 / 1 项");
    expect(html).toContain("确认续费 · $64.00");
    expect(html).toContain("2 年");
    expect(html).toContain("14:32");
    expect(renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={list()} quotes={[quote("confirmed")]} />)).toContain("全部处理完毕");
  });

  it("removes selection and term editing from a read-only view", () => {
    const html = renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={list(false)} onSelectionChange={() => undefined} onTermChange={() => undefined} onReviewPlan={() => undefined} />);

    expect(html).toContain("当前为只读视图");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>续费所选/u);
  });

  it("renders a Host projection with no plan as unavailable instead of priced or selectable", () => {
    const view = projectRenewalDeskViewModel([{
      schemaVersion: 1, kind: "renewals", readGeneration: 1,
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      asOfDate: "2026-08-20", totalRows: 3, autoRenewEnabledCount: 1, autoRenewDisabledCount: 1,
      window: { startIndex: 0, size: 200, rows: [
        { entityId: "vault.io", expiresOn: "2026-08-27", autoRenew: true, registrarName: "Spaceship" },
        { entityId: "kanban.ai", expiresOn: "2026-09-05", autoRenew: null, registrarName: null },
        { entityId: "zeta.io", expiresOn: "2026-09-06", autoRenew: false, registrarName: null },
      ] },
    }], 200);
    if (view.state !== "list") throw new Error("fixture");
    const html = renderToStaticMarkup(
      <RenewalDesk locale="zh-CN" view={view} onSelectionChange={() => undefined} onTermChange={() => undefined} onAutoRenewChange={() => undefined} onReviewPlan={() => undefined} />,
    );

    expect(html).toContain("续费价格、预算与计划尚未接入");
    expect(html).toContain("暂不可用");
    expect(html).toContain("Spaceship");
    expect(html).toContain(">7d<");
    expect(html).not.toContain("续费所选");
    // No renewal term can be chosen; the only select is the pager's page size.
    expect(html).not.toContain('aria-label="续费年限');
    expect(html.match(/<select/gu)).toHaveLength(1);
    // Only recorded settings get a disabled switch; no row selection is offered.
    expect(html.match(/type="checkbox"/gu)).toHaveLength(2);
    // An unrecorded auto-renew setting is counted apart from one that is switched off.
    expect(html).toContain("1 / 3");
    expect(html).toContain("已关闭 1 · 未记录 1");
    expect(html).not.toContain("$");
    expect(html).toContain("gd-switch--disabled");
  });

  it("reports whole-desk metrics on a Host page and pages through the rest", () => {
    const view = projectRenewalDeskViewModel([{
      schemaVersion: 1, kind: "renewals", readGeneration: 1,
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      asOfDate: "2026-08-20", totalRows: 1_234, autoRenewEnabledCount: 600, autoRenewDisabledCount: 34,
      window: { startIndex: 50, size: 50, rows: Array.from({ length: 50 }, (_, index) => ({ entityId: `page-${String(index).padStart(2, "0")}.io`, expiresOn: "2026-09-01", autoRenew: null, registrarName: null })) },
    }], 50);
    if (view.state !== "list") throw new Error("fixture");
    const html = renderToStaticMarkup(<RenewalDesk locale="en-US" view={view} onPageChange={() => undefined} />);

    // Metrics describe every expiring asset, not the one row on this page.
    expect(html).toContain("1,234");
    expect(html).toContain("600 / 1,234");
    expect(html).toContain("Off 34 · Not recorded 600");
    expect(html).toContain("51–100");
    expect(html).toContain('aria-current="page">2<');
    expect(html).not.toContain("aria-busy");
    // While another page loads, this one stays mounted and is marked busy.
    expect(renderToStaticMarkup(<RenewalDesk locale="en-US" view={view} busy onPageChange={() => undefined} />)).toContain('aria-busy="true"');
  });

  it("escalates urgency under 30 and 14 days", () => {
    expect(renewalUrgency(7)).toBe("danger");
    expect(renewalUrgency(20)).toBe("warning");
    expect(renewalUrgency(45)).toBeNull();
  });

  it("localizes empty state, mutes zero selected total, and hides unready price columns when plan is unavailable", () => {
    const emptyView = renewalDeskViewModelSchema.parse({
      schemaVersion: 1,
      kind: "renewal_desk",
      state: "list",
      freshness: freshness(true),
      planAvailability: "available",
      budget: { currency: "USD", amount: "100" },
      items: [],
      selectedCount: 0,
      selectedTotal: { currency: "USD", amount: "0" },
    });
    if (emptyView.state !== "list") throw new Error("fixture");
    const emptyHtml = renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={emptyView} />);
    expect(emptyHtml).toContain("暂无到期域名");
    expect(emptyHtml).not.toContain("No matching items");
    expect(emptyHtml).toContain("gd-metricstrip-value--muted");

    const unavailableView = projectRenewalDeskViewModel([{
      schemaVersion: 1, kind: "renewals", readGeneration: 1,
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      asOfDate: "2026-08-20", totalRows: 1, autoRenewEnabledCount: 1, autoRenewDisabledCount: 0,
      window: { startIndex: 0, size: 200, rows: [{ entityId: "vault.io", expiresOn: "2026-08-27", autoRenew: true, registrarName: "Spaceship" }] },
    }], 200);
    if (unavailableView.state !== "list") throw new Error("fixture");
    const unavailableHtml = renderToStaticMarkup(<RenewalDesk locale="zh-CN" view={unavailableView} />);
    expect(unavailableHtml).not.toContain(">单价/年<");
    expect(unavailableHtml).not.toContain(">小计<");
    expect(unavailableHtml.match(/暂不可用/gu)).toHaveLength(2);
  });
});
