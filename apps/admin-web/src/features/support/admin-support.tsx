import { formatNumber, getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Callout,
  Dialog,
  Input,
  MetricStrip,
  SearchIcon,
  Select,
  Table,
  Tabs,
  Textarea,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./admin-support.css";

export interface AdminTicketMessageView {
  readonly id: string;
  readonly author: string;
  readonly role: "customer" | "staff";
  readonly at: string;
  readonly body: string;
}

export interface AdminTicketView {
  readonly id: string;
  readonly subject: string;
  readonly customer: string;
  readonly purpose: "support_case" | "data_rights_request" | "security_incident";
  readonly priority: "high" | "normal" | "low";
  readonly assignee: string | null;
  readonly status: "open" | "pending" | "resolved";
  readonly updatedAt: string;
  readonly messages: readonly AdminTicketMessageView[];
}

export interface AdminSupportMetrics {
  readonly avgFirstResponseLabel: string;
  readonly closureRatePct: number;
}

export interface AdminSupportProps {
  readonly locale: Locale;
  readonly tickets: readonly AdminTicketView[];
  readonly metrics: AdminSupportMetrics;
  readonly staffOptions: readonly string[];
  readonly currentOperator: string;
  readonly initialTicketId?: string | null;
  readonly notice?: string | null;
  readonly onUpdateTicket?: (id: string, patch: Partial<Pick<AdminTicketView, "assignee" | "priority" | "status">>) => void;
  readonly onSendReply?: (id: string, body: string) => void;
}

/**
 * Pure controlled purpose-bound support queue. Selecting a ticket opens a right-docked sheet
 * showing the hairline thread, `adminPurposeRef` disclosure, and delegated update callbacks.
 */
export function AdminSupport(props: AdminSupportProps) {
  const {
    locale,
    tickets,
    metrics,
    staffOptions,
    currentOperator,
    initialTicketId = null,
    notice = null,
    onUpdateTicket,
    onSendReply,
  } = props;
  const copy = getAdminCopy(locale, "adminSupport");

  const [tab, setTab] = useState<"open" | "pending" | "resolved" | "all">("open");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialTicketId);
  const [reply, setReply] = useState("");

  const selected = useMemo(
    () => (selectedId === null ? null : tickets.find((item) => item.id === selectedId) ?? null),
    [selectedId, tickets],
  );

  const counts = useMemo(() => ({
    open: tickets.filter((item) => item.status === "open").length,
    pending: tickets.filter((item) => item.status === "pending").length,
    resolved: tickets.filter((item) => item.status === "resolved").length,
    high: tickets.filter((item) => item.status !== "resolved" && item.priority === "high").length,
    unassigned: tickets.filter((item) => item.status !== "resolved" && item.assignee === null).length,
    dataRights: tickets.filter((item) => item.purpose === "data_rights_request").length,
  }), [tickets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tickets.filter((ticket) => {
      if (tab !== "all" && ticket.status !== tab) return false;
      if (q === "") return true;
      return (
        ticket.id.toLowerCase().includes(q)
        || ticket.subject.toLowerCase().includes(q)
        || ticket.customer.toLowerCase().includes(q)
      );
    });
  }, [query, tab, tickets]);

  const priorityBadge = (priority: AdminTicketView["priority"]) => {
    if (priority === "high") return <Badge tone="danger" mono={false}>{copy.prioHigh}</Badge>;
    if (priority === "low") return <Badge tone="neutral" mono={false}>{copy.prioLow}</Badge>;
    return <Badge tone="sync" mono={false}>{copy.prioNormal}</Badge>;
  };

  const statusBadge = (status: AdminTicketView["status"]) => {
    if (status === "open") return <Badge tone="warning" mono={false}>{copy.statusOpen}</Badge>;
    if (status === "pending") return <Badge tone="sync" mono={false}>{copy.statusPending}</Badge>;
    return <Badge tone="success" mono={false}>{copy.statusResolved}</Badge>;
  };

  const submitReply = () => {
    if (selected === null || onSendReply === undefined || reply.trim() === "") return;
    onSendReply(selected.id, reply.trim());
    setReply("");
  };

  const columns: readonly TableColumn<AdminTicketView>[] = [
    { key: "id", label: copy.colTicket, priority: "essential", render: (row) => <span className="gd-t-code-sm asup-faint">{row.id}</span> },
    { key: "subject", label: copy.colSubject, priority: "essential", render: (row) => <span className="asup-strong">{row.subject}</span> },
    { key: "customer", label: copy.colCustomer, priority: "secondary", render: (row) => <span className="asup-muted">{row.customer}</span> },
    { key: "purpose", label: copy.colPurpose, priority: "supplementary", render: (row) => <Badge tone="neutral">{row.purpose}</Badge> },
    { key: "priority", label: copy.colPriority, priority: "secondary", render: (row) => priorityBadge(row.priority) },
    { key: "assignee", label: copy.colAssignee, priority: "supplementary", render: (row) => <span className={row.assignee === null ? "asup-warn" : "asup-muted"}>{row.assignee ?? copy.unassigned}</span> },
    { key: "status", label: copy.colStatus, priority: "essential", render: (row) => statusBadge(row.status) },
    { key: "updatedAt", label: copy.colUpdated, numeric: true, priority: "supplementary", render: (row) => <span className="gd-t-code-sm asup-faint">{row.updatedAt}</span> },
  ];

  return (
    <div className="asup">
      <MetricStrip
        wrap
        metrics={[
          { key: "open", label: copy.metricOpen, value: (counts.open + counts.pending).toLocaleString(locale), tone: "warning", meta: copy.metricOpenMeta },
          { key: "high", label: copy.metricHigh, value: counts.high.toLocaleString(locale), tone: counts.high > 0 ? "danger" : "success", meta: copy.metricHighMeta },
          { key: "response", label: copy.metricResponse, value: metrics.avgFirstResponseLabel, meta: copy.metricResponseMeta },
          { key: "resolved", label: copy.metricResolved, value: counts.resolved.toLocaleString(locale), tone: "success", meta: copy.metricResolvedMeta.replace("{rate}", formatNumber(locale, metrics.closureRatePct, { maximumFractionDigits: 0 })) },
          { key: "unassigned", label: copy.metricUnassigned, value: counts.unassigned.toLocaleString(locale), meta: copy.metricUnassignedMeta },
          { key: "dataRights", label: copy.metricDataRights, value: counts.dataRights.toLocaleString(locale), meta: copy.metricDataRightsMeta },
        ]}
      />
      <div aria-live="polite">
        {notice === null ? null : <Banner tone="sync">{notice}</Banner>}
      </div>

      <div className="asup-tabs">
        <Tabs
          borderless
          active={tab}
          onChange={(next) => setTab(next as typeof tab)}
          items={[
            { key: "open", label: copy.tabOpen, count: counts.open },
            { key: "pending", label: copy.tabPending, count: counts.pending },
            { key: "resolved", label: copy.tabResolved, count: counts.resolved },
            { key: "all", label: copy.tabAll, count: tickets.length },
          ]}
        />
      </div>

      <Toolbar
        region
        left={(
          <Input
            size="sm"
            aria-label={copy.searchPlaceholder}
            prefix={<SearchIcon size={13} />}
            placeholder={copy.searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            style={{ width: 250 }}
          />
        )}
      />

      <div className="asup-table-wrap">
        <Table
          columns={columns}
          rows={filtered}
          rowKey="id"
          density="regular"
          maxHeight="100%"
          bpSupplementary={970}
          onRowClick={(row) => setSelectedId(row.id)}
          emptyText={copy.empty}
          label={copy.colSubject}
          hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
          borderless
        />
      </div>

      <Dialog
        open={selected !== null}
        placement="right"
        width={540}
        onClose={() => { setSelectedId(null); setReply(""); }}
        closeLabel={copy.close}
        title={selected === null ? undefined : copy.inspectorTitle.replace("{id}", selected.id)}
        footer={selected === null ? undefined : (
          <>
            <Button onClick={() => { setSelectedId(null); setReply(""); }}>{copy.close}</Button>
            {selected.assignee === null ? (
              <Button
                variant="secondary"
                disabled={onUpdateTicket === undefined}
                onClick={() => onUpdateTicket?.(selected.id, { assignee: currentOperator, status: "pending" })}
              >
                {copy.claim}
              </Button>
            ) : null}
            {selected.status !== "resolved" ? (
              <Button
                variant="primary"
                disabled={onUpdateTicket === undefined}
                onClick={() => onUpdateTicket?.(selected.id, { status: "resolved" })}
              >
                {copy.markResolved}
              </Button>
            ) : null}
          </>
        )}
      >
        {selected === null ? null : (
          <div className="asup-sheet">
            <div className="asup-sheet-head">
              <div className="asup-sheet-subject">{selected.subject}</div>
              <div className="asup-sheet-badges">
                {statusBadge(selected.status)}
                {priorityBadge(selected.priority)}
              </div>
            </div>

            <Callout compact tone="sync">
              {copy.purposeDisclosure.replace("{purpose}", selected.purpose)}
            </Callout>

            <div className="asup-controls">
              <Select
                size="sm"
                label={copy.colAssignee}
                disabled={onUpdateTicket === undefined}
                value={selected.assignee ?? ""}
                options={[
                  { value: "", label: copy.unassigned },
                  ...staffOptions.map((name) => ({ value: name, label: name })),
                ]}
                onChange={(event) => {
                  const val = event.currentTarget.value;
                  onUpdateTicket?.(selected.id, { assignee: val === "" ? null : val });
                }}
              />
              <Select
                size="sm"
                label={copy.colPriority}
                disabled={onUpdateTicket === undefined}
                value={selected.priority}
                options={[
                  { value: "high", label: copy.prioHigh },
                  { value: "normal", label: copy.prioNormal },
                  { value: "low", label: copy.prioLow },
                ]}
                onChange={(event) => onUpdateTicket?.(selected.id, { priority: event.currentTarget.value as AdminTicketView["priority"] })}
              />
            </div>

            <div className="asup-thread">
              {selected.messages.map((msg) => (
                <article key={msg.id} className={`asup-msg${msg.role === "staff" ? " asup-msg--staff" : ""}`}>
                  <header className="asup-msg-head">
                    <span className="asup-strong">{msg.author}</span>
                    <span className="gd-t-code-sm asup-faint">{msg.at}</span>
                  </header>
                  <p className="asup-msg-body">{msg.body}</p>
                </article>
              ))}
            </div>

            <div className="asup-composer">
              <Textarea
                label={copy.replyLabel}
                placeholder={copy.replyPlaceholder}
                rows={4}
                value={reply}
                disabled={onSendReply === undefined}
                onChange={(event) => setReply(event.currentTarget.value)}
              />
              <div className="asup-composer-actions">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={onSendReply === undefined || reply.trim() === ""}
                  onClick={submitReply}
                >
                  {copy.sendReply}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
