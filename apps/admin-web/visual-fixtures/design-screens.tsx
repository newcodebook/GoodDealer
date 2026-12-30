import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import { useState } from "react";

import { productionAdminRouteIds } from "../src/app-shell/admin-route";
import { AdminAccess } from "../src/features/access/admin-access";
import {
  AdminAnnouncements,
  type AdminAnnouncementDraft,
  type AdminAnnouncementView,
} from "../src/features/announcements/admin-announcements";
import { AdminAudit } from "../src/features/audit/admin-audit";
import { AdminBoundaryOverview } from "../src/features/boundary/admin-boundary-overview";
import { AdminConfig, type AdminFlagView } from "../src/features/config/admin-config";
import { AdminCustomers } from "../src/features/customers/admin-customers";
import { AdminDashboard } from "../src/features/dashboard/admin-dashboard";
import { AdminFleet, type AdminFleetDeviceView } from "../src/features/fleet/admin-fleet";
import { AdminInfra } from "../src/features/infra/admin-infra";
import { AdminLicenses } from "../src/features/licenses/admin-licenses";
import { AdminRevenue } from "../src/features/revenue/admin-revenue";
import { AdminSupport, type AdminTicketMessageView, type AdminTicketView } from "../src/features/support/admin-support";
import { AdminFixtureShell } from "./fixture-shell";
import {
  mockAnnouncementAudienceCounts,
  mockAnnouncements,
  mockAnnouncementScheduledDate,
  mockAuditEvents,
  mockCustomers,
  mockCustomersMetrics,
  mockDashboardAttentionMeta,
  mockFlags,
  mockFleetDevices,
  mockFleetMetrics,
  mockIncidents,
  mockInfraMetrics,
  mockInfraServices,
  mockLicenses,
  mockLicensesMetrics,
  mockMrrSeries,
  mockMrrTotal,
  mockQueues,
  mockRecentTransactions,
  mockRetryQueue,
  mockRevenueMetrics,
  mockSigningPurposes,
  mockSupportMetrics,
  mockTermMix,
  mockTickets,
  mockTransactions,
} from "./mock-data";
import { plannedScreens, type DesignScreen } from "./screen-registry";

function CustomersFixture({
  locale,
  variant,
  navigate,
}: {
  readonly locale: Locale;
  readonly variant: string;
  readonly navigate: (screenId: string) => void;
}) {
  const copy = getAdminCopy(locale, "adminCustomers");
  const [notice, setNotice] = useState<string | null>(null);
  const record = (action: string) => setNotice(copy.actionDoneNotice.replace("{action}", action));
  return (
    <AdminCustomers
      locale={locale}
      customers={mockCustomers(locale)}
      metrics={mockCustomersMetrics}
      initialStatusFilter={variant === "refund" ? "refund" : "all"}
      initialSelectedId={variant === "inspect" ? "C-10428" : null}
      notice={notice}
      onInspectSlot={() => navigate("licenses")}
      onExport={() => record(copy.exportCsv)}
      onRevokeSessions={(id) => record(`${copy.actionRevokeSessions} (${id})`)}
      onSendReset={(id) => record(`${copy.actionSendReset} (${id})`)}
      onSetSuspended={(id, suspended) => record(`${suspended ? copy.actionSuspend : copy.actionRestore} (${id})`)}
    />
  );
}

function RevenueFixture({ locale, variant }: { readonly locale: Locale; readonly variant: string }) {
  const copy = getAdminCopy(locale, "adminRevenue");
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <AdminRevenue
      locale={locale}
      metrics={mockRevenueMetrics}
      termMix={mockTermMix(locale)}
      transactions={mockTransactions}
      retryQueue={mockRetryQueue(locale)}
      initialRefundId={variant === "refund" ? "TX-88211" : null}
      notice={notice}
      onRedrive={(id) => setNotice(copy.redriveNotice.replace("{id}", id))}
      onRefund={(id) => setNotice(copy.refundNotice.replace("{id}", id))}
      onExport={() => setNotice(copy.exportStatement)}
    />
  );
}

function FleetFixture({ locale, variant }: { readonly locale: Locale; readonly variant: string }) {
  const copy = getAdminCopy(locale, "adminFleet");
  const [devices, setDevices] = useState<readonly AdminFleetDeviceView[]>(() => mockFleetDevices(locale));
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <AdminFleet
      locale={locale}
      devices={devices}
      metrics={mockFleetMetrics}
      initialRevokeId={variant === "revoke" ? "D-8794" : null}
      notice={notice}
      onForceRevoke={(deviceId) => {
        setDevices((current) => current.map((item) => (item.id === deviceId ? { ...item, state: "removed", health: "stale" } : item)));
        setNotice(copy.revokedNotice.replace("{id}", deviceId));
      }}
      onExport={() => setNotice(copy.exportBtn)}
    />
  );
}

function AuditFixture({ locale, variant }: { readonly locale: Locale; readonly variant: string }) {
  const copy = getAdminCopy(locale, "adminAudit");
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <AdminAudit
      locale={locale}
      events={mockAuditEvents}
      initialEventId={variant === "inspect" ? "AUD-9041" : null}
      notice={notice}
      onExport={() => setNotice(copy.exportLog)}
    />
  );
}

function SupportFixture({ locale, variant }: { readonly locale: Locale; readonly variant: string }) {
  const copy = getAdminCopy(locale, "adminSupport");
  const [tickets, setTickets] = useState<readonly AdminTicketView[]>(() => mockTickets(locale));
  const [notice, setNotice] = useState<string | null>(null);
  const nowLabel = locale === "zh-CN" ? "刚刚" : "Just now";
  const currentOperator = "ops-lin";

  return (
    <AdminSupport
      locale={locale}
      tickets={tickets}
      metrics={mockSupportMetrics}
      staffOptions={["ops-lin", "ops-chen", "ops-wu"]}
      currentOperator={currentOperator}
      initialTicketId={variant === "inspect" ? "T-4821" : null}
      notice={notice}
      onUpdateTicket={(id, patch) => {
        setTickets((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
      }}
      onSendReply={(id, body) => {
        const message: AdminTicketMessageView = {
          id: `MSG-${Date.now()}`,
          author: currentOperator,
          role: "staff",
          at: nowLabel,
          body,
        };
        setTickets((current) => current.map((item) => (
          item.id === id
            ? { ...item, status: item.status === "open" ? "pending" : item.status, assignee: item.assignee ?? currentOperator, updatedAt: nowLabel, messages: [...item.messages, message] }
            : item
        )));
        setNotice(copy.replySent);
      }}
    />
  );
}

function AnnouncementsFixture({ locale, variant }: { readonly locale: Locale; readonly variant: string }) {
  const copy = getAdminCopy(locale, "adminAnnouncements");
  const [items, setItems] = useState<readonly AdminAnnouncementView[]>(() => mockAnnouncements(locale));
  const [notice, setNotice] = useState<string | null>(null);

  const handleCompose = (draft: AdminAnnouncementDraft) => {
    const next: AdminAnnouncementView = {
      id: `ANN-${String(items.length + 45).padStart(4, "0")}`,
      title: draft.title,
      body: draft.body,
      audience: draft.audience,
      audienceCount: draft.audienceCount,
      status: draft.status,
      dateLabel: draft.dateLabel,
      readRatePct: draft.status === "published" ? 0 : null,
    };
    setItems((current) => [next, ...current]);
    setNotice(copy.publishedNotice);
  };

  return (
    <AdminAnnouncements
      locale={locale}
      items={items}
      audienceCounts={mockAnnouncementAudienceCounts}
      scheduledDateLabel={mockAnnouncementScheduledDate}
      notice={notice}
      initialComposeOpen={variant === "compose"}
      onCompose={handleCompose}
      onPublish={(id) => {
        setItems((current) => current.map((item) => (
          item.id === id ? { ...item, status: "published", dateLabel: copy.dateNow, readRatePct: item.readRatePct ?? 0 } : item
        )));
        setNotice(copy.publishedNotice);
      }}
      onReschedule={(id) => {
        setNotice(`${copy.actionReschedule}: ${id}`);
      }}
      onView={(id) => {
        setNotice(`${copy.actionView}: ${id}`);
      }}
    />
  );
}

function ConfigFixture({
  locale,
  variant,
  maintenance,
  onMaintenanceChange,
}: {
  readonly locale: Locale;
  readonly variant: string;
  readonly maintenance: boolean;
  readonly onMaintenanceChange: (next: boolean) => void;
}) {
  const copy = getAdminCopy(locale, "adminConfig");
  const shellCopy = getAdminCopy(locale, "adminShell");
  const [flags, setFlags] = useState<readonly AdminFlagView[]>(() => mockFlags(locale));
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <AdminConfig
      locale={locale}
      flags={flags}
      environmentLabel={shellCopy.envStaging}
      maintenance={variant === "maintenance" ? true : maintenance}
      notice={notice}
      onToggleFlag={(key, next) => {
        setFlags((current) => current.map((item) => (item.key === key ? { ...item, enabled: next } : item)));
        setNotice(copy.flagNotice.replace("{key}", key));
      }}
      onMaintenanceChange={onMaintenanceChange}
      initialConfirmOpen={variant === "confirm"}
    />
  );
}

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
            <CustomersFixture locale={locale} variant={variant} navigate={navigate} />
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
              metrics={mockLicensesMetrics}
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
            <RevenueFixture locale={locale} variant={variant} />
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
            <FleetFixture locale={locale} variant={variant} />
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
              metrics={mockInfraMetrics}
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
            <AuditFixture locale={locale} variant={variant} />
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
            <SupportFixture locale={locale} variant={variant} />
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
            <AnnouncementsFixture locale={locale} variant={variant} />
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
            <ConfigFixture locale={locale} variant={variant} maintenance={maintenance} onMaintenanceChange={onMaintenanceChange} />
          </AdminFixtureShell>
        );
      },
    }),
  ];
}
