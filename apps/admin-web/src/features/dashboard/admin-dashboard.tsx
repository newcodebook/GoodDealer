import { formatMoney, formatNumber, getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  ActivityIcon,
  ArrowRightIcon,
  Badge,
  Button,
  CpuIcon,
  CreditCardIcon,
  LifeBuoyIcon,
  MetricStrip,
  Money,
  Panel,
  StatusDot,
  Table,
  UsersIcon,
  type TableColumn,
} from "@gooddealer/ui";
import { useState } from "react";

import type { AdminRouteId } from "../../app-shell/admin-route";
import "./admin-dashboard.css";

export interface AdminMrrPoint {
  readonly month: string;
  readonly valueK: number;
}

export interface AdminTermMixRow {
  readonly key: "monthly" | "annual" | "ten_year";
  readonly label: string;
  readonly count: number;
  readonly mrrUsd: number;
  readonly swatch: "gold" | "blue" | "neutral";
}

export interface AdminRecentTransactionRow {
  readonly id: string;
  readonly customer: string;
  readonly kind: "charge" | "refund";
  readonly status: "succeeded" | "failed";
  readonly amount: number;
}

export interface AdminDashboardAttentionMeta {
  readonly webhookQueueCount: number;
  readonly webhookIncidentId: string;
  readonly pastDueCount: number;
  readonly pastDueCustomer: string;
  readonly pastDueOrg: string;
  readonly switchCustomer: string;
  readonly switchDeviceId: string;
  readonly switchEpoch: number;
}

export interface AdminDashboardProps {
  readonly locale: Locale;
  readonly activeCustomers: number;
  readonly refundEligible: number;
  readonly churnRate: number;
  readonly mrr: number;
  readonly arr: number;
  readonly devicesOnline: number;
  readonly devicesBound: number;
  readonly uptimePct: number;
  readonly queueDepth: number;
  readonly latencyMs: number;
  readonly openTickets: number;
  readonly highPriorityTickets: number;
  readonly activeAlerts: number;
  readonly degradedServices: number;
  readonly mrrSeries: readonly AdminMrrPoint[];
  readonly termMix: readonly AdminTermMixRow[];
  readonly recentTransactions: readonly AdminRecentTransactionRow[];
  readonly fleetStates: {
    readonly active: number;
    readonly standby: number;
    readonly draining: number;
    readonly bootstrapping: number;
    readonly waitingExpiry: number;
  };
  readonly attentionMeta: AdminDashboardAttentionMeta;
  readonly onNavigate: (route: AdminRouteId) => void;
}

/**
 * Pure operations overview: 6-cell MetricStrip, interactive token-only 12-month MRR bar chart,
 * integrated hairline term mix, recent transactions, control-plane alerts, and fleet health ribbon.
 */
export function AdminDashboard(props: AdminDashboardProps) {
  const { locale, mrrSeries, termMix, recentTransactions, fleetStates, attentionMeta, onNavigate } = props;
  const copy = getAdminCopy(locale, "adminDashboard");
  const [selectedIdx, setSelectedIdx] = useState(Math.max(0, mrrSeries.length - 1));

  const wholeUsd = (amount: number) => formatMoney(locale, amount, "USD", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const compactUsd = (amount: number, maxFraction = 1) => formatMoney(locale, amount, "USD", {
    notation: "compact",
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFraction,
  });

  const maxVal = Math.max(...mrrSeries.map((point) => point.valueK), 1);
  const minVal = Math.min(...mrrSeries.map((point) => point.valueK), 0);
  const activePoint = mrrSeries[selectedIdx] ?? mrrSeries.at(-1) ?? { month: "—", valueK: 0 };
  const prevPoint = selectedIdx > 0 ? mrrSeries[selectedIdx - 1] : undefined;
  const momNum = prevPoint && prevPoint.valueK > 0
    ? ((activePoint.valueK - prevPoint.valueK) / prevPoint.valueK) * 100
    : 0;
  const momDeltaStr = `${momNum >= 0 ? "+" : ""}${formatNumber(locale, momNum, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const momText = copy.momDelta.replace("{delta}", momDeltaStr);

  const txColumns: readonly TableColumn<AdminRecentTransactionRow>[] = [
    { key: "id", label: copy.colTxId, render: (row) => <span className="adash-mono adash-faint">{row.id}</span> },
    { key: "customer", label: copy.colCustomer, render: (row) => <span className="adash-strong">{row.customer}</span> },
    {
      key: "status",
      label: copy.colStatus,
      render: (row) => row.kind === "refund"
        ? <Badge tone="neutral" mono={false}>{copy.statusRefund}</Badge>
        : row.status === "failed"
          ? <Badge tone="danger" mono={false}>{copy.statusFailed}</Badge>
          : <Badge tone="success" mono={false}>{copy.statusSucceeded}</Badge>,
    },
    {
      key: "amount",
      label: copy.colAmount,
      numeric: true,
      render: (row) => (
        <Money
          amount={row.kind === "refund" ? -Math.abs(row.amount) : row.amount}
          size={12}
          tone={row.kind === "refund" ? "danger" : "gold"}
          showCurrency
        />
      ),
    },
  ];

  const attentionRows = [
    {
      key: "webhook",
      icon: <ActivityIcon size={14} />,
      tone: "warning" as const,
      title: copy.attnWebhookTitle,
      meta: copy.attnWebhookMeta
        .replace("{count}", attentionMeta.webhookQueueCount.toLocaleString(locale))
        .replace("{incident}", attentionMeta.webhookIncidentId),
      cta: copy.attnWebhookCta,
      route: "infra" as const,
    },
    {
      key: "pastdue",
      icon: <CreditCardIcon size={14} />,
      tone: "danger" as const,
      title: copy.attnPastDueTitle.replace("{count}", attentionMeta.pastDueCount.toLocaleString(locale)),
      meta: copy.attnPastDueMeta
        .replace("{customer}", attentionMeta.pastDueCustomer)
        .replace("{org}", attentionMeta.pastDueOrg),
      cta: copy.attnPastDueCta,
      route: "revenue" as const,
    },
    {
      key: "tickets",
      icon: <LifeBuoyIcon size={14} />,
      tone: "warning" as const,
      title: copy.attnTicketsTitle.replace("{count}", props.highPriorityTickets.toLocaleString(locale)),
      meta: copy.attnTicketsMeta,
      cta: copy.attnTicketsCta,
      route: "support" as const,
    },
    {
      key: "switch",
      icon: <CpuIcon size={14} />,
      tone: "warning" as const,
      title: copy.attnSwitchTitle.replace("{count}", fleetStates.draining.toLocaleString(locale)),
      meta: copy.attnSwitchMeta
        .replace("{customer}", attentionMeta.switchCustomer)
        .replace("{device}", attentionMeta.switchDeviceId)
        .replace("{epoch}", attentionMeta.switchEpoch.toLocaleString(locale)),
      cta: copy.attnSwitchCta,
      route: "fleet" as const,
    },
    {
      key: "refund",
      icon: <UsersIcon size={14} />,
      tone: "neutral" as const,
      title: copy.attnRefundTitle.replace("{count}", props.refundEligible.toLocaleString(locale)),
      meta: copy.attnRefundMeta,
      cta: copy.attnRefundCta,
      route: "customers" as const,
    },
  ];

  const fleetCells = [
    { key: "active", label: copy.stateActive, count: fleetStates.active, dot: "active" as const, tone: "gold" as const },
    { key: "standby", label: copy.stateStandby, count: fleetStates.standby, dot: "standby" as const, tone: "body" as const },
    { key: "draining", label: copy.stateDraining, count: fleetStates.draining, dot: "warning" as const, tone: "warning" as const },
    { key: "bootstrapping", label: copy.stateBootstrapping, count: fleetStates.bootstrapping, dot: "sync" as const, tone: "body" as const },
    { key: "waiting", label: copy.stateWaitingExpiry, count: fleetStates.waitingExpiry, dot: "neutral" as const, tone: "muted" as const },
  ];

  return (
    <div className="adash">
      <MetricStrip
        wrap
        metrics={[
          {
            key: "customers",
            label: copy.metricCustomers,
            value: props.activeCustomers.toLocaleString(locale),
            meta: copy.metricCustomersMeta
              .replace("{refund}", props.refundEligible.toLocaleString(locale))
              .replace("{churn}", formatNumber(locale, props.churnRate, { maximumFractionDigits: 1 })),
            onClick: () => onNavigate("customers"),
          },
          {
            key: "mrr",
            label: copy.metricMrr,
            value: wholeUsd(props.mrr),
            tone: "gold",
            meta: copy.metricMrrMeta.replace("{arr}", props.arr.toLocaleString(locale)),
            onClick: () => onNavigate("revenue"),
          },
          {
            key: "devices",
            label: copy.metricDevices,
            value: props.devicesOnline.toLocaleString(locale),
            meta: copy.metricDevicesMeta.replace("{bound}", props.devicesBound.toLocaleString(locale)),
            onClick: () => onNavigate("fleet"),
          },
          {
            key: "sync",
            label: copy.metricSync,
            value: `${formatNumber(locale, props.uptimePct, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`,
            tone: "success",
            meta: copy.metricSyncMeta
              .replace("{queue}", props.queueDepth.toLocaleString(locale))
              .replace("{latency}", props.latencyMs.toLocaleString(locale)),
            onClick: () => onNavigate("infra"),
          },
          {
            key: "tickets",
            label: copy.metricTickets,
            value: props.openTickets.toLocaleString(locale),
            tone: "warning",
            meta: copy.metricTicketsMeta.replace("{high}", props.highPriorityTickets.toLocaleString(locale)),
            onClick: () => onNavigate("support"),
          },
          {
            key: "alerts",
            label: copy.metricAlerts,
            value: props.activeAlerts.toLocaleString(locale),
            tone: props.activeAlerts > 0 ? "danger" : "success",
            meta: copy.metricAlertsMeta.replace("{degraded}", props.degradedServices.toLocaleString(locale)),
            onClick: () => onNavigate("infra"),
          },
        ]}
      />

      <div className="adash-body">
        <div className="adash-grid">
          <div className="adash-main">
            <Panel
              flush
              title={copy.chartTitle}
              actions={(
                <span className="adash-readout">
                  <span className="adash-readout-month">{activePoint.month}</span>
                  <span className="adash-readout-val">{compactUsd(activePoint.valueK * 1000)}</span>
                  <span className="adash-readout-delta">{momText}</span>
                </span>
              )}
            >
              <div className="adash-chart-wrap" role="region" aria-label={copy.chartRegionLabel}>
                <div className="adash-chart-guides" aria-hidden="true">
                  <span>{compactUsd(maxVal * 1000, 0)}</span>
                  <span>{compactUsd(((maxVal + minVal) / 2) * 1000, 0)}</span>
                  <span>{compactUsd(minVal * 1000, 0)}</span>
                </div>
                <div className="adash-bars">
                  {mrrSeries.map((point, index) => {
                    const span = Math.max(maxVal - minVal, 1);
                    const pct = Math.max(12, Math.round(18 + ((point.valueK - minVal) / span) * 82));
                    const isLast = index === mrrSeries.length - 1;
                    const isSelected = index === selectedIdx;
                    const prev = index > 0 ? mrrSeries[index - 1] : undefined;
                    const d = prev && prev.valueK > 0 ? ((point.valueK - prev.valueK) / prev.valueK) * 100 : 0;
                    const deltaLabel = `${d >= 0 ? "+" : ""}${formatNumber(locale, d, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
                    return (
                      <button
                        key={point.month}
                        type="button"
                        className={`adash-bar-col${isSelected ? " adash-bar-col--active" : ""}`}
                        aria-label={copy.chartBarAria
                          .replace("{month}", point.month)
                          .replace("{value}", formatNumber(locale, point.valueK, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))
                          .replace("{delta}", deltaLabel)}
                        aria-pressed={isSelected}
                        onMouseEnter={() => setSelectedIdx(index)}
                        onFocus={() => setSelectedIdx(index)}
                        onClick={() => setSelectedIdx(index)}
                      >
                        <span className="adash-bar-track">
                          <span className={`adash-bar-fill${isLast || isSelected ? " adash-bar-fill--lit" : ""}`} style={{ height: `${pct}%` }} />
                        </span>
                        <span className="adash-bar-label">{point.month.slice(-2)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="adash-mix">
                {termMix.map((row) => (
                  <div key={row.key} className="adash-mix-cell">
                    <span className="adash-mix-head">
                      <span className={`adash-swatch adash-swatch--${row.swatch}`} aria-hidden="true" />
                      <span>{row.label}</span>
                    </span>
                    <span className="adash-mix-count">{row.count.toLocaleString(locale)} <small>{copy.termCountUnit}</small></span>
                    <span className="adash-mix-meta">
                      {row.mrrUsd > 0 ? copy.termMrrMeta.replace("{amount}", compactUsd(row.mrrUsd)) : copy.termFixedNote}
                    </span>
                  </div>
                ))}
              </div>
            </Panel>

            <Panel
              flush
              title={copy.recentTxTitle}
              actions={<Button size="sm" variant="ghost" onClick={() => onNavigate("revenue")}>{copy.viewAll}<ArrowRightIcon size={13} /></Button>}
            >
              <Table
                columns={txColumns}
                rows={recentTransactions}
                rowKey="id"
                density="regular"
                label={copy.recentTxTitle}
                style={{ border: "none", borderRadius: 0 }}
              />
            </Panel>
          </div>

          <aside className="adash-side">
            <Panel flush title={copy.attentionTitle} actions={<Badge tone="warning" mono={false}>{copy.attentionCount.replace("{count}", attentionRows.length.toLocaleString(locale))}</Badge>}>
              {attentionRows.map((item) => (
                <div key={item.key} className="adash-attn">
                  <span className={`adash-attn-chip adash-attn-chip--${item.tone}`}>{item.icon}</span>
                  <div className="adash-attn-copy">
                    <span className="adash-attn-title">{item.title}</span>
                    <span className="adash-attn-meta">{item.meta}</span>
                  </div>
                  <button type="button" className="adash-attn-cta" onClick={() => onNavigate(item.route)}>{item.cta}</button>
                </div>
              ))}
            </Panel>
          </aside>
        </div>

        <Panel
          flush
          title={copy.fleetHealthTitle}
          actions={<Button size="sm" variant="ghost" onClick={() => onNavigate("fleet")}>{copy.fleetDetailCta}<ArrowRightIcon size={13} /></Button>}
        >
          <div className="adash-fleet-ribbon">
            {fleetCells.map((cell) => (
              <div key={cell.key} className="adash-fleet-cell">
                <span className="adash-fleet-label">
                  <StatusDot kind={cell.dot} size={7} />
                  <span>{cell.label}</span>
                </span>
                <span className={`adash-fleet-count adash-fleet-count--${cell.tone}`}>{cell.count.toLocaleString(locale)}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
