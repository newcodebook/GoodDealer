import { formatMoney, formatNumber, getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  CircleAlertIcon,
  Dialog,
  DownloadIcon,
  MetricStrip,
  Money,
  ProgressBar,
  Select,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import type { AdminTermMixRow } from "../dashboard/admin-dashboard";
import "./admin-revenue.css";

export interface AdminTransactionView {
  readonly id: string;
  readonly customer: string;
  readonly type: "charge" | "refund";
  readonly method: string;
  readonly amount: number;
  readonly status: "succeeded" | "failed";
  readonly date: string;
  readonly refundEligible: boolean;
}

export interface AdminRetryQueueRow {
  readonly id: string;
  readonly customer: string;
  readonly kind: "dunning" | "worker_retry" | "manual_resolution";
  readonly amount: number;
  readonly tries: number;
  readonly nextAt: string;
}

export interface AdminRevenueMetrics {
  readonly netNewMrrUsd: number;
  readonly refundsUsd: number;
  readonly refundCount: number;
  readonly pastDueUsd: number;
  readonly todayNetUsd: number;
}

export interface AdminRevenueProps {
  readonly locale: Locale;
  readonly metrics: AdminRevenueMetrics;
  readonly termMix: readonly AdminTermMixRow[];
  readonly transactions: readonly AdminTransactionView[];
  readonly retryQueue: readonly AdminRetryQueueRow[];
  readonly initialRefundId?: string | null;
  readonly notice?: string | null;
  readonly onRedrive?: (id: string) => void;
  readonly onRefund?: (transactionId: string) => void;
  readonly onExport?: () => void;
}

/**
 * Pure controlled billing & revenue console. Separates recurring MRR from 10-year fixed receipts
 * and enforces the first-purchase refund rule without mutating local mock state.
 */
export function AdminRevenue(props: AdminRevenueProps) {
  const {
    locale,
    metrics,
    termMix,
    transactions,
    retryQueue,
    initialRefundId = null,
    notice = null,
    onRedrive,
    onRefund,
    onExport,
  } = props;
  const copy = getAdminCopy(locale, "adminRevenue");
  const totalMrr = termMix.reduce((sum, item) => sum + item.mrrUsd, 0);
  const totalLicenses = termMix.reduce((sum, item) => sum + item.count, 0);
  const monthlyShare = totalLicenses > 0 ? ((termMix.find((item) => item.key === "monthly")?.count ?? 0) / totalLicenses) * 100 : 0;
  const annualShare = totalLicenses > 0 ? ((termMix.find((item) => item.key === "annual")?.count ?? 0) / totalLicenses) * 100 : 0;
  const fixedShare = Math.max(0, 100 - monthlyShare - annualShare);

  const wholeUsd = (amount: number) => formatMoney(locale, amount, "USD", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const compactUsd = (amount: number) => formatMoney(locale, amount, "USD", { notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1 });
  const signedWholeUsd = (amount: number) => formatMoney(locale, amount, "USD", { minimumFractionDigits: 0, maximumFractionDigits: 0, signDisplay: "exceptZero" });
  const exactUsd = (amount: number) => formatMoney(locale, amount, "USD");

  const [typeFilter, setTypeFilter] = useState<"all" | AdminTransactionView["type"]>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | AdminTransactionView["status"]>("all");
  const [refundTargetId, setRefundTargetId] = useState<string | null>(initialRefundId);
  const [ack, setAck] = useState(false);
  const refundTarget = refundTargetId === null
    ? null
    : transactions.find((item) => item.id === refundTargetId && item.type === "charge" && item.status === "succeeded" && item.refundEligible) ?? null;

  const filtered = useMemo(() => {
    return transactions.filter((row) => {
      if (typeFilter !== "all" && row.type !== typeFilter) return false;
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      return true;
    });
  }, [statusFilter, transactions, typeFilter]);

  const closeRefund = () => {
    setRefundTargetId(null);
    setAck(false);
  };

  const columns: readonly TableColumn<AdminTransactionView>[] = [
    { key: "id", label: copy.colTxId, priority: "essential", render: (row) => <span className="arev-mono arev-faint">{row.id}</span> },
    { key: "customer", label: copy.colCustomer, priority: "essential", render: (row) => <span className="arev-strong">{row.customer}</span> },
    {
      key: "type",
      label: copy.colType,
      priority: "secondary",
      render: (row) => row.type === "refund"
        ? <Badge tone="neutral" mono={false}>{copy.typeRefund}</Badge>
        : <Badge tone="sync" mono={false}>{copy.typeCharge}</Badge>,
    },
    { key: "method", label: copy.colMethod, priority: "supplementary", render: (row) => <span className="arev-mono arev-muted">{row.method}</span> },
    {
      key: "amount",
      label: copy.colAmount,
      numeric: true,
      priority: "essential",
      render: (row) => (
        <Money
          amount={row.type === "refund" ? -Math.abs(row.amount) : row.amount}
          size={12}
          tone={row.type === "refund" ? "danger" : "gold"}
          showCurrency
        />
      ),
    },
    {
      key: "status",
      label: copy.colStatus,
      priority: "secondary",
      render: (row) => row.status === "failed"
        ? <Badge tone="danger" mono={false}>{copy.statusFailed}</Badge>
        : <Badge tone="success" mono={false}>{copy.statusSucceeded}</Badge>,
    },
    { key: "date", label: copy.colDate, numeric: true, priority: "supplementary", render: (row) => <span className="arev-mono arev-faint">{row.date}</span> },
    {
      key: "actions",
      align: "right",
      render: (row) => row.type === "charge" && row.status === "succeeded" && row.refundEligible
        ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={onRefund === undefined}
            onClick={(event) => { event.stopPropagation(); setRefundTargetId(row.id); setAck(false); }}
          >
            {copy.actionRefund}
          </Button>
        )
        : row.status === "failed"
          ? <span className="arev-faint arev-note">{copy.viewOnlyDunning}</span>
          : <span className="arev-faint arev-note">{copy.windowClosed}</span>,
    },
  ];

  return (
    <div className="arev">
      <MetricStrip
        wrap
        metrics={[
          { key: "mrr", label: copy.metricMrr, value: wholeUsd(totalMrr), tone: "gold", meta: copy.metricMrrMeta },
          { key: "arr", label: copy.metricArr, value: wholeUsd(totalMrr * 12), tone: "gold", meta: copy.metricArrMeta },
          { key: "netNew", label: copy.metricNetNew, value: signedWholeUsd(metrics.netNewMrrUsd), tone: "success", meta: copy.metricNetNewMeta },
          { key: "refunds", label: copy.metricRefunds, value: exactUsd(metrics.refundsUsd), tone: "danger", meta: copy.metricRefundsMeta.replace("{count}", metrics.refundCount.toLocaleString(locale)) },
          { key: "pastDue", label: copy.metricPastDue, value: wholeUsd(metrics.pastDueUsd), tone: "warning", meta: copy.metricPastDueMeta },
          { key: "queue", label: copy.metricRetryQueue, value: retryQueue.length.toLocaleString(locale), meta: copy.metricRetryQueueMeta },
        ]}
      />
      <div aria-live="polite">
        {notice === null ? null : <Banner tone="sync">{notice}</Banner>}
      </div>

      <section className="arev-split">
        <div className="arev-col">
          <div className="arev-head">
            <span className="gd-t-panel">{copy.mixTitle}</span>
            <span className="arev-mono arev-gold">{compactUsd(totalMrr)}</span>
          </div>
          <ProgressBar
            height={8}
            label={copy.mixTitle}
            segments={[
              { value: monthlyShare, tone: "gold" },
              { value: annualShare, tone: "sync" },
              { value: fixedShare, tone: "neutral" },
            ]}
          />
          <div className="arev-legend">
            {termMix.map((row) => (
              <div key={row.key} className="arev-legend-row">
                <span className={`arev-swatch arev-swatch--${row.swatch}`} aria-hidden="true" />
                <span className="arev-strong">{row.label}</span>
                <span className="arev-mono arev-faint">{row.count.toLocaleString(locale)}</span>
                <span className={`arev-mono arev-right${row.mrrUsd > 0 ? " arev-gold" : " arev-faint"}`}>
                  {row.mrrUsd > 0 ? compactUsd(row.mrrUsd) : "—"}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="arev-col arev-col--queue">
          <div className="arev-head">
            <span className="gd-t-panel">{copy.retryQueueTitle}</span>
            <Badge tone="warning" mono={false}>{copy.retryQueueCount.replace("{count}", retryQueue.length.toLocaleString(locale))}</Badge>
          </div>
          <div className="arev-queue">
            {retryQueue.map((item) => (
              <div key={item.id} className="arev-queue-row">
                <CircleAlertIcon size={15} className="arev-queue-icon" />
                <div className="arev-queue-copy">
                  <span className="arev-queue-title">
                    <span>{item.customer}</span>
                    <Badge tone={item.kind === "manual_resolution" ? "danger" : item.kind === "worker_retry" ? "warning" : "neutral"}>
                      {item.kind === "manual_resolution" ? copy.kindManual : item.kind === "worker_retry" ? copy.kindWorker : copy.kindDunning}
                    </Badge>
                  </span>
                  <span className="arev-mono arev-faint">
                    {copy.triesMeta.replace("{tries}", item.tries.toLocaleString(locale)).replace("{next}", item.nextAt)}
                  </span>
                </div>
                <Money amount={item.amount} size={12} tone="gold" showCurrency />
                {item.kind === "dunning" ? (
                  <span className="arev-faint arev-note">{copy.viewOnlyDunning}</span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={onRedrive === undefined}
                    onClick={() => onRedrive?.(item.id)}
                  >
                    {copy.redrive}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      <Toolbar
        region
        left={(
          <>
            <span className="gd-t-panel">{copy.txSectionTitle}</span>
            <Select
              size="sm"
              aria-label={copy.colType}
              options={[
                { value: "all", label: copy.allTypes },
                { value: "charge", label: copy.typeCharge },
                { value: "refund", label: copy.typeRefund },
              ]}
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.currentTarget.value as typeof typeFilter)}
            />
            <Select
              size="sm"
              aria-label={copy.colStatus}
              options={[
                { value: "all", label: copy.allStatuses },
                { value: "succeeded", label: copy.statusSucceeded },
                { value: "failed", label: copy.statusFailed },
              ]}
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.currentTarget.value as typeof statusFilter)}
            />
          </>
        )}
        right={(
          <Button
            size="sm"
            icon={<DownloadIcon size={13} />}
            disabled={onExport === undefined}
            onClick={onExport}
          >
            {copy.exportStatement}
          </Button>
        )}
      />

      <div className="arev-table-wrap">
        <Table
          columns={columns}
          rows={filtered}
          rowKey="id"
          density="regular"
          maxHeight="100%"
          emptyText={copy.empty}
          label={copy.txSectionTitle}
          hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
          style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
          footer={(
            <div className="arev-foot">
              <span>
                {copy.footerSummary
                  .replace("{count}", filtered.length.toLocaleString(locale))
                  .replace("{net}", formatNumber(locale, metrics.todayNetUsd, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}
              </span>
            </div>
          )}
        />
      </div>

      <Dialog
        open={refundTarget !== null}
        onClose={closeRefund}
        closeLabel={copy.cancel}
        title={copy.refundTitle}
        width={500}
        danger
        footer={(
          <>
            <Button onClick={closeRefund}>{copy.cancel}</Button>
            <Button
              variant="danger"
              disabled={!ack || onRefund === undefined}
              onClick={() => {
                if (refundTarget === null || onRefund === undefined) return;
                onRefund(refundTarget.id);
                closeRefund();
              }}
            >
              {copy.confirmRefund
                .replace("{amount}", refundTarget ? formatNumber(locale, refundTarget.amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : formatNumber(locale, 0, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
                .replace("{id}", refundTarget?.id ?? "")}
            </Button>
          </>
        )}
      >
        {refundTarget === null ? null : (
          <div className="arev-dialog">
            <p className="arev-lead">
              {copy.refundLead
                .replace("{customer}", refundTarget.customer)
                .replace("{amount}", formatNumber(locale, refundTarget.amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
                .replace("{id}", refundTarget.id)}
            </p>
            <div className="arev-danger-box">
              <span>{copy.refundRule1}</span>
              <span>{copy.refundRule2}</span>
              <span>{copy.refundRule3}</span>
            </div>
            <div className="arev-ack">
              <Checkbox checked={ack} onChange={() => setAck((value) => !value)} label={copy.refundAck} />
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
