import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  DownloadIcon,
  Input,
  MetricStrip,
  Pagination,
  SearchIcon,
  Select,
  StatusDot,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./admin-fleet.css";

export type FleetLeaseState = "active" | "standby" | "draining" | "bootstrapping" | "waiting_expiry" | "removed";

export interface AdminFleetDeviceView {
  readonly id: string;
  readonly customer: string;
  readonly name: string;
  readonly os: "macOS" | "Windows";
  readonly osVersion: string;
  readonly state: FleetLeaseState;
  readonly epoch: number;
  readonly health: "ok" | "warn" | "stale";
  readonly lastSeen: string;
}

export interface AdminFleetProps {
  readonly locale: Locale;
  readonly initialDevices: readonly AdminFleetDeviceView[];
  readonly initialHealthFilter?: "all" | "warn" | "stale";
  readonly initialRevokeId?: string | null;
}

/**
 * Desktop-only ActiveDeviceLease fleet monitor. Force-revocation enters a Tier-3 danger ceremony
 * explaining that revoked devices enter Security Lock until re-authenticated, never local read-only.
 */
export function AdminFleet(props: AdminFleetProps) {
  const { locale, initialDevices, initialRevokeId = null } = props;
  const copy = getAdminCopy(locale, "adminFleet");
  const custCopy = getAdminCopy(locale, "adminCustomers");
  const shellCopy = getAdminCopy(locale, "adminShell");
  const [devices, setDevices] = useState<readonly AdminFleetDeviceView[]>(initialDevices);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<"all" | FleetLeaseState>("all");
  const [osFilter, setOsFilter] = useState<"all" | AdminFleetDeviceView["os"]>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [target, setTarget] = useState<AdminFleetDeviceView | null>(
    () => (initialRevokeId === null ? null : initialDevices.find((item) => item.id === initialRevokeId) ?? null),
  );
  const [purpose, setPurpose] = useState<"security_incident" | "support_case">("security_incident");
  const [ack, setAck] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((device) => {
      if (stateFilter !== "all" && device.state !== stateFilter) return false;
      if (osFilter !== "all" && device.os !== osFilter) return false;
      if (q === "") return true;
      return (
        device.id.toLowerCase().includes(q)
        || device.customer.toLowerCase().includes(q)
        || device.name.toLowerCase().includes(q)
      );
    });
  }, [devices, osFilter, query, stateFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const closeDialog = () => {
    setTarget(null);
    setAck(false);
  };

  const confirmRevoke = () => {
    if (target === null || !ack) return;
    const revokedId = target.id;
    setDevices((current) => current.map((item) => (item.id === revokedId ? { ...item, state: "removed", health: "stale" } : item)));
    setNotice(copy.revokedNotice.replace("{id}", revokedId));
    closeDialog();
  };

  const stateCell = (state: FleetLeaseState) => {
    switch (state) {
      case "active": return <span className="afleet-state"><StatusDot kind="active" /><Badge tone="gold">{copy.stateActive}</Badge></span>;
      case "standby": return <span className="afleet-state"><StatusDot kind="standby" /><Badge tone="sync" mono={false}>{copy.stateStandby}</Badge></span>;
      case "draining": return <span className="afleet-state"><StatusDot kind="warning" pulse /><Badge tone="warning">{copy.stateDraining}</Badge></span>;
      case "bootstrapping": return <span className="afleet-state"><StatusDot kind="sync" pulse /><Badge tone="sync">{copy.stateBootstrapping}</Badge></span>;
      case "waiting_expiry": return <span className="afleet-state"><StatusDot kind="neutral" /><Badge tone="neutral">{copy.stateWaitingExpiry}</Badge></span>;
      case "removed": return <span className="afleet-state"><StatusDot kind="neutral" /><Badge tone="neutral">{copy.stateRemoved}</Badge></span>;
    }
  };

  const columns: readonly TableColumn<AdminFleetDeviceView>[] = [
    { key: "id", label: copy.colId, priority: "essential", render: (row) => <span className="afleet-mono afleet-faint">{row.id}</span> },
    { key: "customer", label: copy.colCustomer, priority: "secondary", render: (row) => <span className="afleet-strong">{row.customer}</span> },
    {
      key: "name",
      label: copy.colDevice,
      priority: "essential",
      render: (row) => (
        <div className="afleet-stack">
          <span className="afleet-strong">{row.name}</span>
          <span className="afleet-os">{row.os} · {row.osVersion}</span>
        </div>
      ),
    },
    { key: "state", label: copy.colState, priority: "essential", render: (row) => stateCell(row.state) },
    {
      key: "epoch",
      label: copy.colEpoch,
      numeric: true,
      priority: "secondary",
      render: (row) => <span className={`afleet-mono${row.state === "active" ? " afleet-gold" : " afleet-faint"}`}>{row.epoch}</span>,
    },
    {
      key: "health",
      label: copy.colHealth,
      priority: "supplementary",
      render: (row) => row.health === "ok"
        ? <Badge tone="success" mono={false}>{copy.healthOk}</Badge>
        : row.health === "warn"
          ? <Badge tone="warning" mono={false}>{copy.healthWarn}</Badge>
          : <Badge tone="danger" mono={false}>{copy.healthStale}</Badge>,
    },
    {
      key: "lastSeen",
      label: copy.colHeartbeat,
      numeric: true,
      priority: "supplementary",
      render: (row) => <span className={`afleet-mono${row.health === "stale" ? " afleet-danger" : " afleet-faint"}`}>{row.lastSeen}</span>,
    },
    {
      key: "actions",
      align: "right",
      render: (row) => row.state === "removed"
        ? <span className="afleet-faint afleet-removed">{copy.revokedLabel}</span>
        : <Button size="sm" variant="ghost" onClick={(event) => { event.stopPropagation(); setTarget(row); }}>{copy.forceRevoke}</Button>,
    },
  ];

  return (
    <div className="afleet">
      <MetricStrip
        wrap
        metrics={[
          { key: "bound", label: copy.metricBound, value: "4,106", meta: copy.metricBoundMeta },
          { key: "active", label: copy.metricActive, value: "1,842", tone: "gold", meta: copy.metricActiveMeta },
          { key: "standby", label: copy.metricStandby, value: "1,903", tone: "blue", meta: copy.metricStandbyMeta },
          { key: "switching", label: copy.metricSwitching, value: "59", meta: copy.metricSwitchingMeta },
          { key: "waiting", label: copy.metricWaiting, value: "302", tone: "muted", meta: copy.metricWaitingMeta },
          { key: "alerts", label: copy.metricAlerts, value: "37", tone: "danger", meta: copy.metricAlertsMeta },
        ]}
      />
      {notice === null ? null : <Banner tone="warning">{notice}</Banner>}
      <Toolbar
        region
        left={(
          <>
            <Input
              size="sm"
              prefix={<SearchIcon size={13} />}
              placeholder={copy.searchPlaceholder}
              value={query}
              onChange={(event) => { setQuery(event.currentTarget.value); setPage(1); }}
              style={{ width: 220 }}
            />
            <Select
              size="sm"
              options={[
                { value: "all", label: copy.allStates },
                { value: "active", label: copy.stateActive },
                { value: "standby", label: copy.stateStandby },
                { value: "draining", label: copy.stateDraining },
                { value: "bootstrapping", label: copy.stateBootstrapping },
                { value: "waiting_expiry", label: copy.stateWaitingExpiry },
                { value: "removed", label: copy.stateRemoved },
              ]}
              value={stateFilter}
              onChange={(event) => { setStateFilter(event.currentTarget.value as typeof stateFilter); setPage(1); }}
            />
            <Select
              size="sm"
              options={[
                { value: "all", label: copy.allOs },
                { value: "macOS", label: "macOS" },
                { value: "Windows", label: "Windows" },
              ]}
              value={osFilter}
              onChange={(event) => { setOsFilter(event.currentTarget.value as typeof osFilter); setPage(1); }}
            />
          </>
        )}
        right={<Button size="sm" icon={<DownloadIcon size={13} />}>{copy.exportBtn}</Button>}
      />
      <div className="afleet-table-wrap">
        <Table
          columns={columns}
          rows={pagedRows}
          rowKey="id"
          density="regular"
          maxHeight="100%"
          emptyText={copy.empty}
          label={copy.colDevice}
          hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", String(count))}
          style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
          footer={(
            <Pagination
              page={currentPage}
              pageSize={pageSize}
              total={filtered.length}
              onPageChange={setPage}
              onPageSizeChange={(next) => { setPageSize(next); setPage(1); }}
              labels={{ perPage: shellCopy.perPage, previous: shellCopy.prevPage, next: shellCopy.nextPage }}
              note={<span className="afleet-mono">{copy.footerInvariant}</span>}
            />
          )}
        />
      </div>

      <Dialog
        open={target !== null}
        onClose={closeDialog}
        closeLabel={copy.cancel}
        title={copy.revokeTitle}
        width={500}
        danger
        footer={(
          <>
            <Button onClick={closeDialog}>{copy.cancel}</Button>
            <Button variant="danger" disabled={!ack} onClick={confirmRevoke}>
              {copy.confirmRevoke.replace("{id}", target?.id ?? "")}
            </Button>
          </>
        )}
      >
        {target === null ? null : (
          <div className="afleet-dialog">
            <p className="afleet-lead">
              {copy.revokeLead.replace("{customer}", target.customer).replace("{id}", target.id).replace("{name}", target.name)}
            </p>
            <div className="afleet-danger-box">
              <span>{copy.revokeConsequence}</span>
              {target.state === "active" ? <strong>{copy.revokeActiveWarning}</strong> : null}
              <span>{copy.revokeAuditNote}</span>
            </div>
            <div className="afleet-purpose">
              <span className="gd-t-label">{copy.purposeLabel}</span>
              <Select
                size="sm"
                options={[
                  { value: "security_incident", label: custCopy.purposeSecurity },
                  { value: "support_case", label: custCopy.purposeSupport },
                ]}
                value={purpose}
                onChange={(event) => setPurpose(event.currentTarget.value as typeof purpose)}
              />
            </div>
            <div className="afleet-ack">
              <Checkbox checked={ack} onChange={() => setAck((value) => !value)} label={copy.revokeAck} />
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
