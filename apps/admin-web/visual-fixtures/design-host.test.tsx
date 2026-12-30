import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AdminAnnouncements } from "../src/features/announcements/admin-announcements";
import { AdminAudit } from "../src/features/audit/admin-audit";
import { AdminConfig } from "../src/features/config/admin-config";
import { AdminCustomers } from "../src/features/customers/admin-customers";
import { AdminDashboard } from "../src/features/dashboard/admin-dashboard";
import { AdminFleet } from "../src/features/fleet/admin-fleet";
import { AdminInfra } from "../src/features/infra/admin-infra";
import { AdminLicenses } from "../src/features/licenses/admin-licenses";
import { AdminRevenue } from "../src/features/revenue/admin-revenue";
import { AdminSupport } from "../src/features/support/admin-support";
import { DesignHost, parseDesignHash } from "./design-host";
import { designScreens } from "./design-screens";

const forbiddenTruthClaims = [
  "web_execution",
  "SIEM",
  "me-south-1",
  "Reset 2FA",
  "RETAINED",
  "Impersonate",
] as const;

describe("Admin Web design host", () => {
  it("lists all 12 screens once, marks all designed, and labels mock data", () => {
    const ids = designScreens().map((screen) => screen.id);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
    for (const id of [
      "access",
      "shell",
      "dashboard",
      "customers",
      "licenses",
      "revenue",
      "fleet",
      "infra",
      "audit",
      "support",
      "announcements",
      "config",
    ]) {
      expect(ids).toContain(id);
    }
    const markup = renderToStaticMarkup(<DesignHost initialScreenId="access" />);
    expect(markup).toContain("MOCK DATA · NOT PRODUCTION");
    expect(markup).not.toContain('type="password"');
    expect(markup).not.toContain("<form");
  });

  it("renders every screen variant in zh-CN and en-US without undefined or forbidden claims", () => {
    for (const screen of designScreens()) {
      expect(screen.status, screen.id).toBe("designed");
      if (screen.render === undefined) continue;
      for (const variant of screen.variants ?? [{ id: "default", label: "default" }]) {
        for (const locale of ["zh-CN", "en-US"] as const) {
          const markup = renderToStaticMarkup(
            <>
              {screen.render({
                variant: variant.id,
                locale,
                navigate: () => undefined,
                maintenance: false,
                onMaintenanceChange: () => undefined,
              })}
            </>,
          );
          expect(markup.length, `${screen.id}/${variant.id}/${locale}`).toBeGreaterThan(0);
          expect(markup, `${screen.id}/${variant.id}/${locale}`).not.toContain("undefined");
          for (const claim of forbiddenTruthClaims) {
            expect(markup, `${screen.id}/${variant.id}/${locale} forbidden:${claim}`).not.toContain(claim);
          }
        }
      }
    }
  });

  it("keeps Tier-3 danger actions disabled until acknowledged", () => {
    const renderVariant = (id: string, variant: string) => {
      const screen = designScreens().find((item) => item.id === id);
      return renderToStaticMarkup(
        <>
          {screen?.render?.({
            variant,
            locale: "en-US",
            navigate: () => undefined,
            maintenance: false,
            onMaintenanceChange: () => undefined,
          })}
        </>,
      );
    };
    expect(renderVariant("fleet", "revoke")).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*D-8794/u);
    expect(renderVariant("revenue", "refund")).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*TX-88211/u);
    expect(renderVariant("config", "confirm")).toMatch(/<button[^>]*disabled=""[^>]*>Enable maintenance mode/u);
  });

  it("decodes valid hashes and returns empty array for malformed percent-encoding", () => {
    expect(parseDesignHash("#fleet/revoke")).toEqual(["fleet", "revoke"]);
    expect(parseDesignHash("#%E0%A4%A")).toEqual([]);
  });

  it("renders unbacked admin features purely from props with disabled controls when handlers are absent", () => {
    const announcements = renderToStaticMarkup(
      <AdminAnnouncements
        locale="en-US"
        items={[
          { id: "A-1", title: "Scheduled item", body: "Body", audience: "all", audienceCount: 12, status: "scheduled", dateLabel: "2027-02-01", readRatePct: null },
          { id: "A-2", title: "Published item", body: "Body", audience: "active", audienceCount: 9, status: "published", dateLabel: "2027-01-01", readRatePct: 50 },
        ]}
        audienceCounts={{ all: 12, active: 9, monthly: 4, annual: 3, ten_year: 2 }}
      />,
    );
    expect(announcements).toContain(">12<");
    expect(announcements).not.toContain("2,847");
    expect(announcements).toContain('aria-label="Filter by status"');
    expect(announcements).toContain('aria-live="polite"');
    expect(announcements).toMatch(/<button[^>]*disabled=""[^>]*>Reschedule<\/button>/u);
    expect(announcements).toMatch(/<button[^>]*disabled=""[^>]*>View<\/button>/u);

    const infra = renderToStaticMarkup(
      <AdminInfra
        locale="en-US"
        metrics={{ uptimePct: 98.5, latencyMs: 120, errorRatePct: 1.25 }}
        services={[]}
        incidents={[]}
        queues={[
          { id: "q-warn", label: "Warn queue", depth: 80, capacity: 100 },
          { id: "q-danger", label: "Danger queue", depth: 95, capacity: 100 },
        ]}
        signingPurposes={[]}
      />,
    );
    expect(infra).toContain("98.50%");
    expect(infra).toContain("120ms");
    expect(infra).toContain("1.25%");
    expect(infra).not.toContain("99.97%");
    expect(infra).toContain("gd-metricstrip-value--danger");
    expect(infra).toContain("gd-progress-segment--warning");
    expect(infra).toContain("gd-progress-segment--danger");

    const fleet = renderToStaticMarkup(
      <AdminFleet
        locale="en-US"
        initialHealthFilter="stale"
        devices={[
          { id: "D-OK", customer: "Healthy Org", name: "Mac", os: "macOS", osVersion: "15", state: "active", epoch: 1, health: "ok", lastSeen: "1m" },
          { id: "D-STALE", customer: "Stale Org", name: "Win", os: "Windows", osVersion: "11", state: "waiting_expiry", epoch: 2, health: "stale", lastSeen: "5d" },
        ]}
        metrics={{ bound: 2, customerCount: 2, active: 1, standby: 0, switching: 0, waitingExpiry: 1, alerts: 1 }}
      />,
    );
    expect(fleet).toContain("D-STALE");
    expect(fleet).not.toContain("D-OK");
    expect(fleet).not.toContain("4,106");
    expect(fleet).toContain(">All health</option>");
    expect(fleet).toContain('aria-live="polite"');
    expect(fleet).toMatch(/<button[^>]*disabled=""[^>]*>.*Export/u);

    const audit = renderToStaticMarkup(<AdminAudit locale="en-US" events={[]} />);
    expect(audit).toContain('aria-live="polite"');
    expect(audit).toMatch(/<button[^>]*disabled=""[^>]*>.*Export log/u);

    const config = renderToStaticMarkup(
      <AdminConfig locale="zh-CN" flags={[]} environmentLabel="Staging" maintenance={false} />,
    );
    expect(config).toContain("待命");
    expect(config).not.toContain(">standby<");
    expect(config).toContain('aria-live="polite"');

    const customers = renderToStaticMarkup(
      <AdminCustomers
        locale="en-US"
        customers={[]}
        metrics={{
          total: 10,
          active: 8,
          refundWindow: 3,
          pastDue: 1,
          newThisMonth: 4,
          netNewThisMonth: 2,
          churnedThisMonth: 2,
          churnRatePct: 2.5,
          footerMrrK: 4.2,
        }}
      />,
    );
    expect(customers).toContain("Net +2");
    expect(customers).toContain("Churn rate 2.5%");
    expect(customers).not.toContain("2,847");
    expect(customers).toMatch(/<button[^>]*disabled=""[^>]*>.*Export summary/u);

    const licenses = renderToStaticMarkup(
      <AdminLicenses
        locale="en-US"
        metrics={{ active: 7, refundWindow: 3, renewalsThisMonth: 5, pastDue: 1, fixedExpiring90d: 2 }}
        termMix={[{ key: "monthly", label: "Monthly", count: 7, mrrUsd: 70, swatch: "gold" }]}
        licenses={[]}
      />,
    );
    expect(licenses).toContain(">7<");
    expect(licenses).not.toContain("2,413");

    const revenue = renderToStaticMarkup(
      <AdminRevenue
        locale="en-US"
        metrics={{ netNewMrrUsd: 100, refundsUsd: 1234.5, refundCount: 4, pastDueUsd: 50, todayNetUsd: 1234.5 }}
        termMix={[]}
        transactions={[{
          id: "TX-CUSTOM",
          customer: "Fixture Org",
          type: "charge",
          method: "Card",
          amount: 1234.5,
          status: "succeeded",
          date: "2026-12-01",
          refundEligible: true,
        }]}
        retryQueue={[]}
        initialRefundId="TX-CUSTOM"
      />,
    );
    expect(revenue).toContain("4 · 14-day window");
    expect(revenue).toContain("USD 1,234.50");
    expect(revenue).not.toContain("1234.50");
    expect(revenue).toMatch(/<button[^>]*disabled=""[^>]*>Refund USD 1,234\.50 · TX-CUSTOM<\/button>/u);

    const support = renderToStaticMarkup(
      <AdminSupport
        locale="en-US"
        tickets={[]}
        metrics={{ avgFirstResponseLabel: "15m", closureRatePct: 84 }}
        staffOptions={["Operator A"]}
        currentOperator="Operator A"
      />,
    );
    expect(support).toContain("15m");
    expect(support).toContain("84%");
    expect(support).not.toContain("91%");
  });

  it("parameterizes AdminDashboard attention counts purely from props in both locales", () => {
    const baseProps = {
      activeCustomers: 500,
      refundEligible: 1234,
      churnRate: 0.9,
      mrr: 9000,
      arr: 108000,
      devicesOnline: 320,
      devicesBound: 410,
      uptimePct: 99.95,
      queueDepth: 11,
      latencyMs: 38,
      openTickets: 19,
      highPriorityTickets: 13,
      activeAlerts: 3,
      degradedServices: 2,
      mrrSeries: [{ month: "2026-12", valueK: 9 }],
      termMix: [],
      recentTransactions: [],
      fleetStates: { active: 320, standby: 90, draining: 7, bootstrapping: 4, waitingExpiry: 5 },
      attentionMeta: {
        webhookQueueCount: 22,
        webhookIncidentId: "INC-900",
        pastDueCount: 17,
        pastDueCustomer: "Test Customer",
        pastDueOrg: "Test Org",
        switchCustomer: "Switch Customer",
        switchDeviceId: "D-7777",
        switchEpoch: 88,
      },
      onNavigate: () => undefined,
    } as const;

    const enMarkup = renderToStaticMarkup(<AdminDashboard locale="en-US" {...baseProps} />);
    expect(enMarkup).toContain("17 subscription charges failed");
    expect(enMarkup).toContain("13 high-priority tickets waiting");
    expect(enMarkup).toContain("7 device handoff draining");
    expect(enMarkup).toContain("1,234 first purchases in refund window");
    expect(enMarkup).not.toContain("2 subscription charges failed");
    expect(enMarkup).not.toContain("2 high-priority tickets waiting");
    expect(enMarkup).not.toContain("1 device handoff draining");
    expect(enMarkup).not.toContain("92 first purchases in refund window");

    const zhMarkup = renderToStaticMarkup(<AdminDashboard locale="zh-CN" {...baseProps} />);
    expect(zhMarkup).toContain("17 笔订阅扣款失败");
    expect(zhMarkup).toContain("13 个高优先级工单待处理");
    expect(zhMarkup).toContain("7 次设备切换处于排空阶段");
    expect(zhMarkup).toContain("1,234 笔首次购买仍在退款期内");
    expect(zhMarkup).not.toContain("2 笔订阅扣款失败");
    expect(zhMarkup).not.toContain("2 个高优先级工单待处理");
    expect(zhMarkup).not.toContain("1 次设备切换处于排空阶段");
    expect(zhMarkup).not.toContain("92 笔首次购买仍在退款期内");
  });
});
