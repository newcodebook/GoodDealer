import { formatMoney, formatNumber, getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Callout,
  Dialog,
  DownloadIcon,
  Input,
  KeyValueList,
  KeyValueRow,
  MetricStrip,
  Money,
  Pagination,
  SearchIcon,
  Select,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./admin-customers.css";

export type AdminCustomerPurpose = "support_case" | "data_rights_request" | "security_incident";

export interface AdminCustomerView {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly country: string;
  readonly term: "monthly" | "annual" | "ten_year";
  readonly status: "active" | "past_due" | "churned";
  readonly devices: number;
  readonly syncedRecords: number;
  readonly mrr: number;
  readonly since: string;
  readonly lastSeen: string;
  readonly refundUntil: string | null;
  readonly securityEpoch: number;
}

export interface AdminCustomersMetrics {
  readonly total: number;
  readonly active: number;
  readonly refundWindow: number;
  readonly pastDue: number;
  readonly newThisMonth: number;
  readonly netNewThisMonth: number;
  readonly churnedThisMonth: number;
  readonly churnRatePct: number;
  readonly footerMrrK: number;
}

export interface AdminCustomersProps {
  readonly locale: Locale;
  readonly customers: readonly AdminCustomerView[];
  readonly metrics: AdminCustomersMetrics;
  readonly initialStatusFilter?: "all" | "active" | "refund" | "past_due" | "churned";
  readonly initialSelectedId?: string | null;
  readonly notice?: string | null;
  readonly onInspectSlot?: (customerId: string) => void;
  readonly onExport?: () => void;
  readonly onRevokeSessions?: (customerId: string, purpose: AdminCustomerPurpose) => void;
  readonly onSendReset?: (customerId: string, purpose: AdminCustomerPurpose) => void;
  readonly onSetSuspended?: (customerId: string, suspended: boolean, purpose: AdminCustomerPurpose) => void;
}

/**
 * Pure controlled purpose-bound cross-customer directory. Never offers impersonation or
 * self-registration creation; inspecting a row opens a right-docked sheet bound to `adminPurposeRef`.
 */
export function AdminCustomers(props: AdminCustomersProps) {
  const {
    locale,
    customers,
    metrics,
    initialStatusFilter = "all",
    initialSelectedId = null,
    notice = null,
    onInspectSlot,
    onExport,
    onRevokeSessions,
    onSendReset,
    onSetSuspended,
  } = props;
  const copy = getAdminCopy(locale, "adminCustomers");
  const shellCopy = getAdminCopy(locale, "adminShell");
  const termLabels = { monthly: copy.termMonthly, annual: copy.termAnnual, ten_year: copy.termTenYear } as const;
  const statusOptions = [
    { key: "all", label: copy.allStatuses },
    { key: "active", label: copy.statusActive },
    { key: "refund", label: copy.statusRefundWindow },
    { key: "past_due", label: copy.statusPastDue },
    { key: "churned", label: copy.statusChurned },
  ] as const;

  const [query, setQuery] = useState("");
  const [termFilter, setTermFilter] = useState<"all" | AdminCustomerView["term"]>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "refund" | "past_due" | "churned">(initialStatusFilter);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [purpose, setPurpose] = useState<AdminCustomerPurpose>("support_case");
  const selected = selectedId === null ? null : customers.find((item) => item.id === selectedId) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return customers.filter((customer) => {
      if (termFilter !== "all" && customer.term !== termFilter) return false;
      if (statusFilter === "refund" && customer.refundUntil === null) return false;
      if (statusFilter !== "all" && statusFilter !== "refund" && customer.status !== statusFilter) return false;
      if (q === "") return true;
      return (
        customer.name.toLowerCase().includes(q)
        || customer.email.toLowerCase().includes(q)
        || customer.id.toLowerCase().includes(q)
      );
    });
  }, [customers, query, statusFilter, termFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const statusBadge = (status: AdminCustomerView["status"]) => {
    if (status === "past_due") return <Badge tone="warning" mono={false}>{copy.statusPastDue}</Badge>;
    if (status === "churned") return <Badge tone="neutral" mono={false}>{copy.statusChurned}</Badge>;
    return <Badge tone="success" mono={false}>{copy.statusActive}</Badge>;
  };

  const signedInt = (value: number) => `${value >= 0 ? "+" : ""}${value.toLocaleString(locale)}`;

  const columns: readonly TableColumn<AdminCustomerView>[] = [
    {
      key: "name",
      label: copy.colCustomer,
      priority: "essential",
      render: (row) => (
        <div className="acust-cell-id">
          <span className="acust-country">{row.country}</span>
          <div className="acust-name-stack">
            <span className="acust-name">{row.name}</span>
            <span className="acust-email">{row.email}</span>
          </div>
        </div>
      ),
    },
    { key: "id", label: copy.colId, priority: "secondary", render: (row) => <span className="acust-mono acust-faint">{row.id}</span> },
    {
      key: "term",
      label: copy.colTerm,
      priority: "secondary",
      render: (row) => (
        <span className="acust-term">
          <span className={`acust-dot acust-dot--${row.term}`} aria-hidden="true" />
          <span>{termLabels[row.term]}</span>
        </span>
      ),
    },
    {
      key: "status",
      label: copy.colStatus,
      priority: "essential",
      render: (row) => (
        <span className="acust-badges">
          {statusBadge(row.status)}
          {row.refundUntil !== null ? <Badge tone="sync" mono={false}>{copy.statusRefundWindow}</Badge> : null}
        </span>
      ),
    },
    { key: "devices", label: copy.colDevices, numeric: true, priority: "secondary", render: (row) => <span className="acust-mono">{row.devices.toLocaleString(locale)}</span> },
    { key: "syncedRecords", label: copy.colSyncedRecords, numeric: true, priority: "supplementary", render: (row) => <span className="acust-mono acust-muted">{row.syncedRecords.toLocaleString(locale)}</span> },
    {
      key: "mrr",
      label: copy.colMrr,
      numeric: true,
      priority: "essential",
      render: (row) => row.mrr > 0 ? <Money amount={row.mrr} size={12} showCurrency /> : <span className="acust-mono acust-faint">—</span>,
    },
    { key: "lastSeen", label: copy.colLastSeen, numeric: true, priority: "supplementary", render: (row) => <span className="acust-mono acust-faint">{row.lastSeen}</span> },
  ];

  return (
    <div className="acust">
      <MetricStrip
        wrap
        metrics={[
          { key: "total", label: copy.metricTotal, value: metrics.total.toLocaleString(locale), meta: copy.metricTotalMeta },
          { key: "active", label: copy.metricActive, value: metrics.active.toLocaleString(locale), tone: "success", meta: copy.metricActiveMeta },
          { key: "refund", label: copy.metricRefund, value: metrics.refundWindow.toLocaleString(locale), meta: copy.metricRefundMeta },
          { key: "pastDue", label: copy.metricPastDue, value: metrics.pastDue.toLocaleString(locale), tone: "warning", meta: copy.metricPastDueMeta },
          { key: "new", label: copy.metricNew, value: signedInt(metrics.newThisMonth), tone: "success", meta: copy.metricNewMeta.replace("{net}", signedInt(metrics.netNewThisMonth)) },
          { key: "churned", label: copy.metricChurned, value: metrics.churnedThisMonth.toLocaleString(locale), tone: "danger", meta: copy.metricChurnedMeta.replace("{rate}", formatNumber(locale, metrics.churnRatePct, { maximumFractionDigits: 1 })) },
        ]}
      />
      <div aria-live="polite">
        {notice === null ? null : <Banner tone="sync">{notice}</Banner>}
      </div>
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
                { value: "monthly", label: copy.termMonthly },
                { value: "annual", label: copy.termAnnual },
                { value: "ten_year", label: copy.termTenYear },
              ]}
              value={termFilter}
              onChange={(event) => { setTermFilter(event.currentTarget.value as typeof termFilter); setPage(1); }}
            />
            <Select
              size="sm"
              aria-label={copy.colStatus}
              options={statusOptions.map((item) => ({ value: item.key, label: item.label }))}
              value={statusFilter}
              onChange={(event) => { setStatusFilter(event.currentTarget.value as typeof statusFilter); setPage(1); }}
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
            {copy.exportCsv}
          </Button>
        )}
      />
      <div className="acust-table-wrap">
        <Table
          columns={columns}
          rows={pagedRows}
          rowKey="id"
          density="regular"
          maxHeight="100%"
          onRowClick={(row) => setSelectedId(row.id)}
          emptyText={copy.empty}
          label={copy.colCustomer}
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
                <span className="acust-mono">
                  {copy.footerSummary
                    .replace("{count}", customers.length.toLocaleString(locale))
                    .replace("{mrr}", formatNumber(locale, metrics.footerMrrK, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}
                </span>
              )}
            />
          )}
        />
      </div>

      <Dialog
        open={selected !== null}
        placement="right"
        width={500}
        onClose={() => setSelectedId(null)}
        closeLabel={copy.close}
        title={selected === null ? undefined : copy.inspectorTitle.replace("{id}", selected.id)}
        footer={selected === null ? undefined : (
          <>
            <Button onClick={() => setSelectedId(null)}>{copy.close}</Button>
            {onInspectSlot === undefined ? null : (
              <Button variant="primary" onClick={() => { onInspectSlot(selected.id); setSelectedId(null); }}>
                {copy.viewProviderRecord}
              </Button>
            )}
          </>
        )}
      >
        {selected === null ? null : (
          <div className="acust-sheet">
            <div className="acust-sheet-head">
              <span className="acust-country acust-country--lg">{selected.country}</span>
              <div className="acust-name-stack">
                <span className="acust-sheet-name">{selected.name}</span>
                <span className="acust-email">{selected.email} · {selected.id}</span>
              </div>
              {statusBadge(selected.status)}
            </div>

            <Callout compact tone="sync">
              {copy.purposeDisclosure}
            </Callout>

            <div className="acust-purpose-row">
              <span className="gd-t-label">{copy.purposeLabel}</span>
              <Select
                size="sm"
                aria-label={copy.purposeLabel}
                options={[
                  { value: "support_case", label: copy.purposeSupport },
                  { value: "data_rights_request", label: copy.purposeDataRights },
                  { value: "security_incident", label: copy.purposeSecurity },
                ]}
                value={purpose}
                onChange={(event) => setPurpose(event.currentTarget.value as AdminCustomerPurpose)}
              />
            </div>

            <div className="acust-ribbon">
              <div><span className="gd-t-label">{copy.statTerm}</span><strong>{termLabels[selected.term]}</strong></div>
              <div>
                <span className="gd-t-label">{copy.statMrr}</span>
                <strong className="acust-gold">
                  {selected.mrr > 0 ? formatMoney(locale, selected.mrr, "USD", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : "—"}
                </strong>
              </div>
              <div><span className="gd-t-label">{copy.statDevices}</span><strong>{selected.devices.toLocaleString(locale)} / 2</strong></div>
              <div><span className="gd-t-label">{copy.statRecords}</span><strong>{selected.syncedRecords.toLocaleString(locale)}</strong></div>
            </div>

            <KeyValueList>
              <KeyValueRow label={copy.kvSince} value={selected.since} mono />
              <KeyValueRow label={copy.kvLastSeen} value={selected.lastSeen} mono />
              <KeyValueRow label={copy.kvProvider} value={copy.kvProviderValue} />
              <KeyValueRow label={copy.kvEpoch} value={copy.epochValue.replace("{epoch}", selected.securityEpoch.toLocaleString(locale))} mono />
              <KeyValueRow
                label={copy.kvRefund}
                value={selected.refundUntil === null ? copy.kvRefundClosed : copy.kvRefundOpen.replace("{date}", selected.refundUntil)}
              />
              <KeyValueRow
                label={copy.kvPaymentStatus}
                value={selected.status === "past_due" ? copy.kvPaymentPastDue : copy.kvPaymentNormal}
                tone={selected.status === "past_due" ? "danger" : "body"}
              />
            </KeyValueList>

            <div className="acust-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={onRevokeSessions === undefined}
                onClick={() => onRevokeSessions?.(selected.id, purpose)}
              >
                {copy.actionRevokeSessions}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={onSendReset === undefined}
                onClick={() => onSendReset?.(selected.id, purpose)}
              >
                {copy.actionSendReset}
              </Button>
              <Button
                size="sm"
                variant={selected.status === "churned" ? "secondary" : "danger"}
                disabled={onSetSuspended === undefined}
                onClick={() => onSetSuspended?.(selected.id, selected.status !== "churned", purpose)}
              >
                {selected.status === "churned" ? copy.actionRestore : copy.actionSuspend}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
