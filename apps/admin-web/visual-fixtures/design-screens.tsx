import { getAdminCopy } from "@gooddealer/i18n/admin-console";

import { productionAdminRouteIds } from "../src/app-shell/admin-route";
import { AdminAccess } from "../src/features/access/admin-access";
import { AdminAnnouncements } from "../src/features/announcements/admin-announcements";
import { AdminAudit } from "../src/features/audit/admin-audit";
import { AdminBoundaryOverview } from "../src/features/boundary/admin-boundary-overview";
import { AdminConfig } from "../src/features/config/admin-config";
import { AdminCustomers } from "../src/features/customers/admin-customers";
import { AdminDashboard } from "../src/features/dashboard/admin-dashboard";
import { AdminFleet } from "../src/features/fleet/admin-fleet";
import { AdminInfra } from "../src/features/infra/admin-infra";
import { AdminLicenses } from "../src/features/licenses/admin-licenses";
import { AdminRevenue } from "../src/features/revenue/admin-revenue";
import { AdminSupport } from "../src/features/support/admin-support";
import { AdminFixtureShell } from "./fixture-shell";
import {
  mockAnnouncements,
  mockAuditEvents,
  mockCustomers,
  mockDashboardAttentionMeta,
  mockFlags,
  mockFleetDevices,
  mockIncidents,
  mockInfraServices,
  mockLicenses,
  mockMrrSeries,
  mockMrrTotal,
  mockQueues,
  mockRecentTransactions,
  mockRetryQueue,
  mockSigningPurposes,
  mockTermMix,
  mockTickets,
  mockTransactions,
} from "./mock-data";
import { plannedScreens, type DesignScreen } from "./screen-registry";

export function designScreens(): readonly DesignScreen[] {
  const specs = new Map(plannedScreens().map((screen) => [screen.id, screen]));
  const screen = (id: string, patch: Pick<DesignScreen, "variants" | "render">): DesignScreen => {
    const spec = specs.get(id);
    if (spec === undefined) throw new Error(`Unknown admin screen id: ${id}`);
    return { ...spec, status: "designed", ...patch };
  };

  return [
    screen("access", {
      variants: [
        { id: "denied", label: "404 拒绝" },
        { id: "unavailable", label: "不可用" },
        { id: "invalid", label: "协议异常" },
        { id: "checking", label: "校验中" },
      ],
      render: ({ variant, locale, navigate }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminAccess
            locale={locale}
            phase={variant === "unavailable" ? "unavailable" : variant === "invalid" ? "invalid" : "denied"}
            checking={variant === "checking"}
            environmentLabel={shellCopy.envStaging}
            environmentTone="warning"
            onRecheck={() => navigate("shell")}
          />
        );
      },
    }),
    screen("shell", {
      variants: [
        { id: "boundary", label: "生产边界" },
        { id: "probe-ok", label: "探针通过" },
        { id: "console", label: "控制台壳层" },
        { id: "maintenance", label: "维护告警" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        const isBoundary = variant === "boundary" || variant === "probe-ok";
        return (
          <AdminFixtureShell
            locale={locale}
            activeRouteId={isBoundary ? "boundary" : "dashboard"}
            title={isBoundary ? shellCopy.boundary : shellCopy.dashboard}
            navigate={navigate}
            maintenance={variant === "maintenance" ? true : maintenance}
            onMaintenanceChange={onMaintenanceChange}
            {...(isBoundary ? { availableRouteIds: productionAdminRouteIds } : {})}
          >
            {isBoundary ? (
              <AdminBoundaryOverview
                locale={locale}
                surface="admin"
                protocolVersion={1}
                environmentLabel={shellCopy.envStaging}
                checking={false}
                probeState={variant === "probe-ok" ? "accepted" : "idle"}
                onRunProbe={() => navigate("dashboard")}
              />
            ) : (
              <div className="design-shell-placeholder">{shellCopy.opsSection}</div>
            )}
          </AdminFixtureShell>
        );
      },
    }),
    screen("dashboard", {
      render: ({ locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="dashboard" title={shellCopy.dashboard} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminDashboard
              locale={locale}
              activeCustomers={2413}
              refundEligible={92}
              churnRate={1.8}
              mrr={mockMrrTotal}
              arr={mockMrrTotal * 12}
              devicesOnline={1842}
              devicesBound={4106}
              uptimePct={99.97}
              queueDepth={34}
              latencyMs={41}
              openTickets={2}
              highPriorityTickets={1}
              activeAlerts={1}
              degradedServices={1}
              mrrSeries={mockMrrSeries}
              termMix={mockTermMix(locale)}
              recentTransactions={mockRecentTransactions}
              fleetStates={{ active: 1842, standby: 1903, draining: 59, bootstrapping: 12, waitingExpiry: 302 }}
              attentionMeta={mockDashboardAttentionMeta}
              onNavigate={(routeId) => navigate(routeId === "boundary" ? "shell" : routeId)}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("customers", {
      variants: [
        { id: "list", label: "目录" },
        { id: "inspect", label: "目的抽屉" },
        { id: "refund", label: "退款窗口" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="customers" title={shellCopy.customers} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminCustomers
              locale={locale}
              customers={mockCustomers(locale)}
              initialStatusFilter={variant === "refund" ? "refund" : "all"}
              initialSelectedId={variant === "inspect" ? "C-10428" : null}
              onInspectSlot={() => navigate("licenses")}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("licenses", {
      variants: [
        { id: "list", label: "清单" },
        { id: "inspect", label: "槽位详情" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="licenses" title={shellCopy.licenses} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminLicenses
              locale={locale}
              termMix={mockTermMix(locale)}
              licenses={mockLicenses}
              initialSelectedId={variant === "inspect" ? "LIC-4408" : null}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("revenue", {
      variants: [
        { id: "overview", label: "流水" },
        { id: "refund", label: "退款确认" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="revenue" title={shellCopy.revenue} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminRevenue
              locale={locale}
              termMix={mockTermMix(locale)}
              transactions={mockTransactions}
              retryQueue={mockRetryQueue(locale)}
              initialRefundId={variant === "refund" ? "TX-88211" : null}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("fleet", {
      variants: [
        { id: "list", label: "集群" },
        { id: "revoke", label: "强制撤销" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="fleet" title={shellCopy.fleet} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminFleet
              locale={locale}
              initialDevices={mockFleetDevices(locale)}
              initialRevokeId={variant === "revoke" ? "D-8794" : null}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("infra", {
      render: ({ locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="infra" title={shellCopy.infra} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminInfra
              locale={locale}
              services={mockInfraServices(locale)}
              incidents={mockIncidents(locale)}
              queues={mockQueues(locale)}
              signingPurposes={mockSigningPurposes}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("audit", {
      variants: [
        { id: "list", label: "记录" },
        { id: "inspect", label: "哈希链详情" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="audit" title={shellCopy.audit} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminAudit
              locale={locale}
              events={mockAuditEvents}
              initialEventId={variant === "inspect" ? "AUD-9041" : null}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("support", {
      variants: [
        { id: "list", label: "队列" },
        { id: "inspect", label: "工单抽屉" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="support" title={shellCopy.support} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminSupport
              locale={locale}
              initialTickets={mockTickets(locale)}
              staffOptions={["ops-lin", "ops-chen", "ops-wu"]}
              currentOperator="ops-lin"
              initialTicketId={variant === "inspect" ? "T-4821" : null}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("announcements", {
      variants: [
        { id: "list", label: "列表" },
        { id: "compose", label: "撰写弹窗" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        return (
          <AdminFixtureShell locale={locale} activeRouteId="announcements" title={shellCopy.announcements} navigate={navigate} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange}>
            <AdminAnnouncements
              locale={locale}
              initialItems={mockAnnouncements(locale)}
              initialComposeOpen={variant === "compose"}
            />
          </AdminFixtureShell>
        );
      },
    }),
    screen("config", {
      variants: [
        { id: "default", label: "常规" },
        { id: "confirm", label: "启用确认" },
        { id: "maintenance", label: "维护中" },
      ],
      render: ({ variant, locale, navigate, maintenance, onMaintenanceChange }) => {
        const shellCopy = getAdminCopy(locale, "adminShell");
        const activeMaint = variant === "maintenance" ? true : maintenance;
        return (
          <AdminFixtureShell locale={locale} activeRouteId="config" title={shellCopy.config} navigate={navigate} maintenance={activeMaint} onMaintenanceChange={onMaintenanceChange}>
            <AdminConfig
              locale={locale}
              initialFlags={mockFlags(locale)}
              environmentLabel={shellCopy.envStaging}
              maintenance={activeMaint}
              onMaintenanceChange={onMaintenanceChange}
              initialConfirmOpen={variant === "confirm"}
            />
          </AdminFixtureShell>
        );
      },
    }),
  ];
}
