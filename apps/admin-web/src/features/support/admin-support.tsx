import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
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

export interface AdminSupportProps {
  readonly locale: Locale;
  readonly initialTickets: readonly AdminTicketView[];
  readonly staffOptions: readonly string[];
  readonly currentOperator: string;
  readonly initialTicketId?: string | null;
}

/**
 * Purpose-bound support queue. Selecting a ticket opens a right-docked sheet showing the
 * hairline thread, `adminPurposeRef` disclosure, assignee/priority selectors, and reply composer.
 */
export function AdminSupport(props: AdminSupportProps) {
  const { locale, initialTickets, staffOptions, currentOperator, initialTicketId = null } = props;
  const copy = getAdminCopy(locale, "adminSupport");

  const [tickets, setTickets] = useState<readonly AdminTicketView[]>(initialTickets);
  const [tab, setTab] = useState<"open" | "pending" | "resolved" | "all">("open");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialTicketId);
  const [reply, setReply] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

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

  const updateTicket = (id: string, patch: Partial<AdminTicketView>) => {
    setTickets((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const sendReply = () => {
    if (selected === null || reply.trim() === "") return;
    const message: AdminTicketMessageView = {
      id: `MSG-${Date.now()}`,
      author: currentOperator,
      role: "staff",
      at: "now",
      body: reply.trim(),
    };
    setTickets((current) => current.map((item) => (
      item.id === selected.id
        ? { ...item, status: item.status === "open" ? "pending" : item.status, assignee: item.assignee ?? currentOperator, updatedAt: "now", messages: [...item.messages, message] }
        : item
    )));
    setReply("");
    setNotice(copy.replySent);
  };

  const columns: readonly TableColumn<AdminTicketView>[] = [
    { key: "id", label: copy.colTicket, priority: "essential", render: (row) => <span className="asup-mono asup-faint">{row.id}</span> },
    { key: "subject", label: copy.colSubject, priority: "essential", render: (row) => <span className="asup-strong">{row.subject}</span> },
    { key: "customer", label: copy.colCustomer, priority: "secondary", render: (row) => <span className="asup-muted">{row.customer}</span> },
    { key: "purpose", label: copy.colPurpose, priority: "supplementary", render: (row) => <Badge tone="neutral">{row.purpose}</Badge> },
    { key: "priority", label: copy.colPriority, priority: "secondary", render: (row) => priorityBadge(row.priority) },
    { key: "assignee", label: copy.colAssignee, priority: "supplementary", render: (row) => <span className={row.assignee === null ? "asup-warn" : "asup-muted"}>{row.assignee ?? copy.unassigned}</span> },
    { key: "status", label: copy.colStatus, priority: "essential", render: (row) => statusBadge(row.status) },
    { key: "updatedAt", label: copy.colUpdated, numeric: true, priority: "supplementary", render: (row) => <span className="asup-mono asup-faint">{row.updatedAt}</span> },
  ];

  return (
    <div className="asup">
      <MetricStrip
        wrap
        metrics={[
          { key: "open", label: copy.metricOpen, value: String(counts.open + counts.pending), tone: "warning", meta: copy.metricOpenMeta },
          { key: "high", label: copy.metricHigh, value: String(counts.high), tone: counts.high > 0 ? "danger" : "success", meta: copy.metricHighMeta },
          { key: "response", label: copy.metricResponse, value: "42m", meta: copy.metricResponseMeta },
          { key: "resolved", label: copy.metricResolved, value: String(counts.resolved), tone: "success", meta: copy.metricResolvedMeta },
          { key: "unassigned", label: copy.metricUnassigned, value: String(counts.unassigned), meta: copy.metricUnassignedMeta },
          { key: "dataRights", label: copy.metricDataRights, value: String(counts.dataRights), meta: copy.metricDataRightsMeta },
        ]}
      />
      {notice === null ? null : <Banner tone="sync">{notice}</Banner>}

      <div className="asup-tabs">
        <Tabs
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
          onRowClick={(row) => setSelectedId(row.id)}
          emptyText={copy.empty}
          label={copy.colSubject}
          hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", String(count))}
          style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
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
              <Button variant="secondary" onClick={() => updateTicket(selected.id, { assignee: currentOperator, status: "pending" })}>
                {copy.claim}
              </Button>
            ) : null}
            {selected.status !== "resolved" ? (
              <Button variant="primary" onClick={() => updateTicket(selected.id, { status: "resolved" })}>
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
                value={selected.assignee ?? ""}
                options={[
                  { value: "", label: copy.unassigned },
                  ...staffOptions.map((name) => ({ value: name, label: name })),
                ]}
                onChange={(event) => {
                  const val = event.currentTarget.value;
                  updateTicket(selected.id, { assignee: val === "" ? null : val });
                }}
              />
              <Select
                size="sm"
                label={copy.colPriority}
                value={selected.priority}
                options={[
                  { value: "high", label: copy.prioHigh },
                  { value: "normal", label: copy.prioNormal },
                  { value: "low", label: copy.prioLow },
                ]}
                onChange={(event) => updateTicket(selected.id, { priority: event.currentTarget.value as AdminTicketView["priority"] })}
              />
            </div>

            <div className="asup-thread">
              {selected.messages.map((msg) => (
                <article key={msg.id} className={`asup-msg${msg.role === "staff" ? " asup-msg--staff" : ""}`}>
                  <header className="asup-msg-head">
                    <span className="asup-strong">{msg.author}</span>
                    <span className="asup-mono asup-faint">{msg.at}</span>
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
                onChange={(event) => setReply(event.currentTarget.value)}
              />
              <div className="asup-composer-actions">
                <Button variant="primary" size="sm" disabled={reply.trim() === ""} onClick={sendReply}>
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
