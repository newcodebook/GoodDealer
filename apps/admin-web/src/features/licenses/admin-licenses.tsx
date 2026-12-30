import { formatMoney, formatNumber, getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Button,
  Callout,
  Dialog,
  Input,
  KeyValueList,
  KeyValueRow,
  MetricStrip,
  Money,
  Pagination,
  ProgressBar,
  SearchIcon,
  Select,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import type { AdminTermMixRow } from "../dashboard/admin-dashboard";
import "./admin-licenses.css";

export type CommercialSlotState =
  | "active"
  | "checkout_pending"
  | "cancellation_pending"
  | "refund_retry_wait"
  | "manual_resolution";

export interface AdminLicenseView {
  readonly id: string;
  readonly customer: string;
  readonly term: "monthly" | "annual" | "ten_year";
  readonly providerLabel: string;
  readonly slotState: CommercialSlotState;
  readonly devices: number;
  readonly mrr: number;
  readonly scheduleDate: string;
  readonly daysUntil: number;
  readonly status: "active" | "past_due";
  readonly refundUntil: string | null;
  readonly authorityEpoch: number;
}

export interface AdminLicensesMetrics {
  readonly active: number;
  readonly refundWindow: number;
  readonly renewalsThisMonth: number;
  readonly pastDue: number;
  readonly fixedExpiring90d: number;
}

export interface AdminLicensesProps {
  readonly locale: Locale;
  readonly metrics: AdminLicensesMetrics;
  readonly termMix: readonly AdminTermMixRow[];
  readonly licenses: readonly AdminLicenseView[];
  readonly initialSelectedId?: string | null;
}

/**
 * Pure licenses & CommercialProviderSlot inspector. Never mints shareable checkout URLs; keeps
 * recurring MRR strictly separated from 10-year fixed-term receipts.
 */
export function AdminLicenses(props: AdminLicensesProps) {
  const { locale, metrics, termMix, licenses, initialSelectedId = null } = props;
  const copy = getAdminCopy(locale, "adminLicenses");
  const custCopy = getAdminCopy(locale, "adminCustomers");
  const shellCopy = getAdminCopy(locale, "adminShell");
  const termLabels = { monthly: custCopy.termMonthly, annual: custCopy.termAnnual, ten_year: custCopy.termTenYear } as const;
  const totalMrr = termMix.reduce((sum, item) => sum + item.mrrUsd, 0);
  const totalLicenses = termMix.reduce((sum, item) => sum + item.count, 0);
  const wholeUsd = (amount: number) => formatMoney(locale, amount, "USD", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const compactUsd = (amount: number) => formatMoney(locale, amount, "USD", { notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1 });

  const [query, setQuery] = useState("");
  const [termFilter, setTermFilter] = useState<"all" | AdminLicenseView["term"]>("all");
  const [slotFilter, setSlotFilter] = useState<"all" | CommercialSlotState>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const selected = selectedId === null ? null : licenses.find((item) => item.id === selectedId) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return licenses.filter((item) => {
      if (termFilter !== "all" && item.term !== termFilter) return false;
      if (slotFilter !== "all" && item.slotState !== slotFilter) return false;
      if (q === "") return true;
      return item.customer.toLowerCase().includes(q) || item.id.toLowerCase().includes(q) || item.slotState.includes(q);
    });
  }, [licenses, query, slotFilter, termFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const slotLabel = (slot: CommercialSlotState) => {
    switch (slot) {
      case "active": return copy.slotActive;
      case "checkout_pending": return copy.slotCheckoutPending;
      case "cancellation_pending": return copy.slotCancellationPending;
      case "refund_retry_wait": return copy.slotRefundRetry;
      case "manual_resolution": return copy.slotManual;
    }
  };

  const slotBadge = (slot: CommercialSlotState) => {
    switch (slot) {
      case "active": return <Badge tone="success" mono={false}>{copy.slotActive}</Badge>;
      case "checkout_pending": return <Badge tone="sync" mono={false}>{copy.slotCheckoutPending}</Badge>;
      case "cancellation_pending": return <Badge tone="sync" mono={false}>{copy.slotCancellationPending}</Badge>;
      case "refund_retry_wait": return <Badge tone="warning" mono={false}>{copy.slotRefundRetry}</Badge>;
      case "manual_resolution": return <Badge tone="danger" mono={false}>{copy.slotManual}</Badge>;
    }
  };

  const columns: readonly TableColumn<AdminLicenseView>[] = [
    {
      key: "customer",
      label: copy.colCustomer,
      priority: "essential",
      render: (row) => (
        <div className="alic-stack">
          <span className="alic-strong">{row.customer}</span>
          <span className="alic-mono alic-faint">{row.id}</span>
        </div>
      ),
    },
    {
      key: "term",
      label: copy.colTerm,
      priority: "secondary",
      render: (row) => (
        <span className="alic-term">
          <span className={`alic-dot alic-dot--${row.term}`} aria-hidden="true" />
          <span>{termLabels[row.term]}</span>
        </span>
      ),
    },
    { key: "provider", label: copy.colProvider, priority: "supplementary", render: (row) => <span className="alic-muted">{row.providerLabel}</span> },
    { key: "slotState", label: copy.colSlot, priority: "essential", render: (row) => slotBadge(row.slotState) },
    { key: "devices", label: copy.colDevices, priority: "supplementary", render: (row) => <span className="alic-mono">{row.devices.toLocaleString(locale)} <span className="alic-faint">/ 2</span></span> },
    {
      key: "mrr",
      label: copy.colMrr,
      numeric: true,
      priority: "essential",
      render: (row) => row.mrr > 0 ? <Money amount={row.mrr} size={12} showCurrency /> : <span className="alic-mono alic-faint">—</span>,
    },
    {
      key: "schedule",
      label: copy.colSchedule,
      numeric: true,
      priority: "secondary",
      render: (row) => (
        <div className="alic-schedule">
          <span className={`alic-mono${row.status === "past_due" ? " alic-warn" : ""}`}>{row.scheduleDate}</span>
          <span className={`alic-schedule-note${row.daysUntil <= 30 && row.term === "ten_year" ? " alic-warn" : ""}`}>
            {row.term === "ten_year" ? copy.fixedExpiryNote : copy.renewsInDays.replace("{days}", row.daysUntil.toLocaleString(locale))}
          </span>
        </div>
      ),
    },
    {
      key: "actions",
      align: "right",
      render: (row) => <Button size="sm" variant="ghost" onClick={(event) => { event.stopPropagation(); setSelectedId(row.id); }}>{copy.inspect}</Button>,
    },
  ];

  const monthlyPct = totalLicenses > 0 ? ((termMix.find((item) => item.key === "monthly")?.count ?? 0) / totalLicenses) * 100 : 0;
  const annualPct = totalLicenses > 0 ? ((termMix.find((item) => item.key === "annual")?.count ?? 0) / totalLicenses) * 100 : 0;
  const fixedPct = Math.max(0, 100 - monthlyPct - annualPct);

  return (
    <div className="alic">
      <MetricStrip
        wrap
        metrics={[
          { key: "active", label: copy.metricActive, value: metrics.active.toLocaleString(locale), meta: copy.metricActiveMeta },
          { key: "mrr", label: copy.metricMrr, value: wholeUsd(totalMrr), tone: "gold", meta: copy.metricMrrMeta },
          { key: "refund", label: copy.metricRefund, value: metrics.refundWindow.toLocaleString(locale), meta: copy.metricRefundMeta },
          { key: "renewals", label: copy.metricRenewals, value: metrics.renewalsThisMonth.toLocaleString(locale), meta: copy.metricRenewalsMeta },
          { key: "pastDue", label: copy.metricPastDue, value: metrics.pastDue.toLocaleString(locale), tone: "warning", meta: copy.metricPastDueMeta },
          { key: "fixedEnding", label: copy.metricFixedExpiring, value: metrics.fixedExpiring90d.toLocaleString(locale), tone: "warning", meta: copy.metricFixedExpiringMeta },
        ]}
      />

      <section className="alic-dist-band" aria-label={copy.distributionTitle}>
        <div className="alic-dist-head">
          <span className="gd-t-panel">{copy.distributionTitle}</span>
          <span className="alic-mono alic-gold">{copy.mrrCompact.replace("{amount}", compactUsd(totalMrr))}</span>
        </div>
        <ProgressBar
          height={8}
          label={copy.recurringShareNote}
          segments={[
            { value: monthlyPct, tone: "gold" },
            { value: annualPct, tone: "sync" },
            { value: fixedPct, tone: "neutral" },
          ]}
        />
        <div className="alic-dist-cols">
          {termMix.map((row) => (
            <div key={row.key} className="alic-dist-cell">
              <span className="alic-term">
                <span className={`alic-dot alic-dot--${row.key}`} aria-hidden="true" />
                <span>{row.label}</span>
              </span>
              <span className="alic-dist-count">{row.count.toLocaleString(locale)} <small>{copy.unitLicense}</small></span>
              <span className="alic-mono alic-faint">
                {row.mrrUsd > 0 ? copy.mrrCompact.replace("{amount}", compactUsd(row.mrrUsd)) : copy.fixedTermNote}
              </span>
            </div>
          ))}
        </div>
      </section>

      <Toolbar
        region
        left={(
          <>
            <Input
              size="sm"
              aria-label={copy.searchPlaceholder}
              prefix={<SearchIcon size={13} />}
              placeholder={copy.searchPlaceholder}
              value={query}
              onChange={(event) => { setQuery(event.currentTarget.value); setPage(1); }}
              style={{ width: 230 }}
            />
            <Select
              size="sm"
              aria-label={copy.colTerm}
              options={[
                { value: "all", label: copy.allTerms },
                { value: "monthly", label: custCopy.termMonthly },
                { value: "annual", label: custCopy.termAnnual },
                { value: "ten_year", label: custCopy.termTenYear },
              ]}
              value={termFilter}
              onChange={(event) => { setTermFilter(event.currentTarget.value as typeof termFilter); setPage(1); }}
            />
            <Select
              size="sm"
              aria-label={copy.colSlot}
              options={[
                { value: "all", label: copy.allSlots },
                { value: "active", label: copy.slotActive },
                { value: "checkout_pending", label: copy.slotCheckoutPending },
                { value: "cancellation_pending", label: copy.slotCancellationPending },
                { value: "refund_retry_wait", label: copy.slotRefundRetry },
                { value: "manual_resolution", label: copy.slotManual },
              ]}
              value={slotFilter}
              onChange={(event) => { setSlotFilter(event.currentTarget.value as typeof slotFilter); setPage(1); }}
            />
          </>
        )}
      />

      <div className="alic-table-wrap">
        <Table
          columns={columns}
          rows={pagedRows}
          rowKey="id"
          density="regular"
          maxHeight="100%"
          onRowClick={(row) => setSelectedId(row.id)}
          emptyText={copy.empty}
          label={copy.distributionTitle}
          hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
          style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
          footer={(
            <Pagination
              page={currentPage}
              pageSize={pageSize}
              total={filtered.length}
              onPageChange={setPage}
              onPageSizeChange={(next) => { setPageSize(next); setPage(1); }}
              labels={{ perPage: shellCopy.perPage, previous: shellCopy.prevPage, next: shellCopy.nextPage }}
              note={(
                <span className="alic-mono">
                  {copy.footerSummary
                    .replace("{count}", filtered.length.toLocaleString(locale))
                    .replace("{mrr}", formatNumber(locale, totalMrr / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}
                </span>
              )}
            />
          )}
        />
      </div>

      <Dialog
        open={selected !== null}
        onClose={() => setSelectedId(null)}
        closeLabel={copy.close}
        width={480}
        title={selected === null ? undefined : copy.inspectorTitle.replace("{id}", selected.id)}
        footer={<Button onClick={() => setSelectedId(null)}>{copy.close}</Button>}
      >
        {selected === null ? null : (
          <div className="alic-dialog">
            <Callout compact tone="sync">{copy.inspectorPolicy}</Callout>
            <KeyValueList>
              <KeyValueRow label={copy.colCustomer} value={selected.customer} />
              <KeyValueRow label={copy.kvAuthority} value={selected.status === "past_due" ? custCopy.statusPastDue : custCopy.statusActive} />
              <KeyValueRow label={copy.kvSlot} value={slotLabel(selected.slotState)} />
              <KeyValueRow label={copy.kvOffer} value={termLabels[selected.term]} />
              <KeyValueRow label={copy.kvProvider} value={copy.kvProviderValue} />
              <KeyValueRow label={copy.kvEpoch} value={copy.epochValue.replace("{epoch}", selected.authorityEpoch.toLocaleString(locale))} mono />
              <KeyValueRow label={copy.kvRefundWindow} value={selected.refundUntil ?? "—"} mono />
            </KeyValueList>
          </div>
        )}
      </Dialog>
    </div>
  );
}
