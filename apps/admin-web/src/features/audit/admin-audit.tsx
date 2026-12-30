import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  DownloadIcon,
  Input,
  KeyValueList,
  KeyValueRow,
  MetricStrip,
  SearchIcon,
  SegmentedControl,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./admin-audit.css";

export type AdminAuditKind = "user" | "staff" | "service";

export interface AdminAuditEventView {
  readonly id: string;
  readonly timestamp: string;
  readonly kind: AdminAuditKind;
  readonly actor: string;
  readonly action: string;
  readonly purposeRef: string | null;
  readonly target: string;
  readonly keyTransitionId: string;
  readonly prevDigest: string;
  readonly digest: string;
  readonly sensitive: boolean;
}

export interface AdminAuditProps {
  readonly locale: Locale;
  readonly events: readonly AdminAuditEventView[];
  readonly initialEventId?: string | null;
  readonly notice?: string | null;
  readonly onExport?: () => void;
}

/**
 * Pure controlled append-only signed audit ledger across the three real Cloud audit kinds
 * (`user`, `staff`, `service`) verified via OpenBao Transit hash chains.
 */
export function AdminAudit(props: AdminAuditProps) {
  const { locale, events, initialEventId = null, notice = null, onExport } = props;
  const copy = getAdminCopy(locale, "adminAudit");

  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | AdminAuditKind>("all");
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialEventId);
  const selected = selectedId === null ? null : events.find((item) => item.id === selectedId) ?? null;

  const counts = useMemo(() => ({
    staff: events.filter((item) => item.kind === "staff").length,
    service: events.filter((item) => item.kind === "service").length,
    sensitive: events.filter((item) => item.sensitive).length,
  }), [events]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((event) => {
      if (kindFilter !== "all" && event.kind !== kindFilter) return false;
      if (sensitiveOnly && !event.sensitive) return false;
      if (q === "") return true;
      return (
        event.id.toLowerCase().includes(q)
        || event.action.toLowerCase().includes(q)
        || event.actor.toLowerCase().includes(q)
        || event.target.toLowerCase().includes(q)
        || event.keyTransitionId.toLowerCase().includes(q)
      );
    });
  }, [events, kindFilter, query, sensitiveOnly]);

  const kindBadge = (kind: AdminAuditKind) => {
    if (kind === "staff") return <Badge tone="warning">{copy.kindStaff}</Badge>;
    if (kind === "service") return <Badge tone="sync">{copy.kindService}</Badge>;
    return <Badge tone="neutral">{copy.kindUser}</Badge>;
  };

  const columns: readonly TableColumn<AdminAuditEventView>[] = [
    { key: "timestamp", label: copy.colTime, numeric: true, priority: "secondary", render: (row) => <span className="aaud-mono aaud-faint">{row.timestamp.replace(/^\d{4}-/u, "")}</span> },
    { key: "kind", label: copy.colKind, priority: "essential", render: (row) => kindBadge(row.kind) },
    { key: "actor", label: copy.colActor, priority: "secondary", render: (row) => <span className="aaud-mono aaud-muted">{row.actor}</span> },
    {
      key: "action",
      label: copy.colAction,
      priority: "essential",
      render: (row) => (
        <span className={`aaud-action${row.sensitive ? " aaud-action--sensitive" : ""}`}>
          <span className="aaud-mono aaud-strong">{row.action}</span>
          {row.sensitive ? <Badge tone="warning" mono={false}>{copy.sensitiveBadge}</Badge> : null}
        </span>
      ),
    },
    { key: "purposeRef", label: copy.colPurpose, priority: "supplementary", render: (row) => <span className="aaud-mono aaud-faint">{row.purposeRef ?? "—"}</span> },
    { key: "target", label: copy.colTarget, priority: "secondary", render: (row) => <span className="aaud-mono aaud-muted">{row.target}</span> },
    { key: "keyTransitionId", label: copy.colKeyTransition, priority: "supplementary", render: (row) => <span className="aaud-mono aaud-faint">{row.keyTransitionId}</span> },
  ];

  return (
    <div className="aaud">
      <MetricStrip
        wrap
        metrics={[
          { key: "total", label: copy.metricTotal, value: events.length.toLocaleString(locale), meta: copy.metricTotalMeta },
          { key: "staff", label: copy.metricStaff, value: counts.staff.toLocaleString(locale), tone: "warning", meta: copy.metricStaffMeta },
          { key: "service", label: copy.metricService, value: counts.service.toLocaleString(locale), meta: copy.metricServiceMeta },
          { key: "sensitive", label: copy.metricSensitive, value: counts.sensitive.toLocaleString(locale), tone: "danger", meta: copy.metricSensitiveMeta },
          { key: "chain", label: copy.metricChain, value: copy.metricChainValue, tone: "success", meta: copy.metricChainMeta },
          { key: "retention", label: copy.metricRetention, value: copy.metricRetentionValue, meta: copy.metricRetentionMeta },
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
              onChange={(event) => setQuery(event.currentTarget.value)}
              style={{ width: 240 }}
            />
            <SegmentedControl
              label={copy.colKind}
              value={kindFilter}
              onChange={(value) => setKindFilter(value as typeof kindFilter)}
              items={[
                { value: "all", label: copy.kindAll },
                { value: "user", label: copy.kindUser },
                { value: "staff", label: copy.kindStaff },
                { value: "service", label: copy.kindService },
              ]}
            />
            <Checkbox
              checked={sensitiveOnly}
              onChange={() => setSensitiveOnly((value) => !value)}
              label={copy.sensitiveOnly}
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
            {copy.exportLog}
          </Button>
        )}
      />

      <div className="aaud-table-wrap">
        <Table
          columns={columns}
          rows={filtered}
          rowKey="id"
          density="regular"
          maxHeight="100%"
          onRowClick={(row) => setSelectedId(row.id)}
          emptyText={copy.empty}
          label={copy.colAction}
          hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
          style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
          footer={<span className="aaud-foot">{copy.footerSummary.replace("{count}", filtered.length.toLocaleString(locale))}</span>}
        />
      </div>

      <Dialog
        open={selected !== null}
        placement="right"
        width={520}
        onClose={() => setSelectedId(null)}
        closeLabel={copy.close}
        title={selected === null ? undefined : copy.inspectorTitle.replace("{id}", selected.id)}
        footer={<Button onClick={() => setSelectedId(null)}>{copy.close}</Button>}
      >
        {selected === null ? null : (
          <div className="aaud-sheet">
            <div className="aaud-sheet-head">
              {kindBadge(selected.kind)}
              {selected.sensitive ? <Badge tone="warning" mono={false}>{copy.sensitiveBadge}</Badge> : null}
            </div>
            <KeyValueList>
              <KeyValueRow label={copy.kvEventId} value={selected.id} mono />
              <KeyValueRow label={copy.kvTimestamp} value={selected.timestamp} mono />
              <KeyValueRow label={copy.kvKind} value={selected.kind} mono />
              <KeyValueRow label={copy.kvActor} value={selected.actor} mono />
              <KeyValueRow label={copy.kvAction} value={selected.action} mono />
              <KeyValueRow label={copy.kvPurpose} value={selected.purposeRef ?? "—"} mono />
              <KeyValueRow label={copy.kvTarget} value={selected.target} mono />
              <KeyValueRow label={copy.kvKeyTransition} value={selected.keyTransitionId} mono />
              <KeyValueRow label={copy.kvPrevDigest} value={selected.prevDigest} mono />
              <KeyValueRow label={copy.kvDigest} value={selected.digest} mono />
            </KeyValueList>
          </div>
        )}
      </Dialog>
    </div>
  );
}
