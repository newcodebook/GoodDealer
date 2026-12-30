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
export type AdminFleetRevokePurpose = "security_incident" | "support_case";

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

export interface AdminFleetMetrics {
  readonly bound: number;
  readonly customerCount: number;
  readonly active: number;
  readonly standby: number;
  readonly switching: number;
  readonly waitingExpiry: number;
  readonly alerts: number;
}

export interface AdminFleetProps {
  readonly locale: Locale;
  readonly devices: readonly AdminFleetDeviceView[];
  readonly metrics: AdminFleetMetrics;
  readonly initialHealthFilter?: "all" | AdminFleetDeviceView["health"];
  readonly initialRevokeId?: string | null;
  readonly notice?: string | null;
  readonly onForceRevoke?: (deviceId: string, purpose: AdminFleetRevokePurpose) => void;
  readonly onExport?: () => void;
}

/**
 * Pure controlled Desktop-only ActiveDeviceLease fleet monitor. Force-revocation enters a Tier-3
 * danger ceremony explaining that revoked devices enter Security Lock until re-authenticated.
 */
export function AdminFleet(props: AdminFleetProps) {
  const {
    locale,
    devices,
    metrics,
    initialHealthFilter = "all",
    initialRevokeId = null,
    notice = null,
    onForceRevoke,
    onExport,
  } = props;
  const copy = getAdminCopy(locale, "adminFleet");
  const custCopy = getAdminCopy(locale, "adminCustomers");
  const shellCopy = getAdminCopy(locale, "adminShell");
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<"all" | FleetLeaseState>("all");
  const [osFilter, setOsFilter] = useState<"all" | AdminFleetDeviceView["os"]>("all");
  const [healthFilter, setHealthFilter] = useState<"all" | AdminFleetDeviceView["health"]>(initialHealthFilter);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [targetId, setTargetId] = useState<string | null>(initialRevokeId);
  const [purpose, setPurpose] = useState<AdminFleetRevokePurpose>("security_incident");
  const [ack, setAck] = useState(false);
  const target = targetId === null ? null : devices.find((item) => item.id === targetId && item.state !== "removed") ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((device) => {
      if (stateFilter !== "all" && device.state !== stateFilter) return false;
      if (osFilter !== "all" && device.os !== osFilter) return false;
      if (healthFilter !== "all" && device.health !== healthFilter) return false;
      if (q === "") return true;
      return (
        device.id.toLowerCase().includes(q)
        || device.customer.toLowerCase().includes(q)
        || device.name.toLowerCase().includes(q)
      );
    });
  }, [devices, healthFilter, osFilter, query, stateFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const closeDialog = () => {
    setTargetId(null);
    setAck(false);
  };

  const confirmRevoke = () => {
    if (target === null || !ack || onForceRevoke === undefined) return;
    onForceRevoke(target.id, purpose);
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
      render: (row) => <span className={`afleet-mono${row.state === "active" ? " afleet-gold" : " afleet-faint"}`}>{row.epoch.toLocaleString(locale)}</span>,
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
        : (
          <Button
            size="sm"
            variant="ghost"
            disabled={onForceRevoke === undefined}
            onClick={(event) => { event.stopPropagation(); setTargetId(row.id); setAck(false); }}
          >
            {copy.forceRevoke}
          </Button>
        ),
    },
  ];

  return (
    <div className="afleet">
      <MetricStrip
        wrap
        metrics={[
          { key: "bound", label: copy.metricBound, value: metrics.bound.toLocaleString(locale), meta: copy.metricBoundMeta.replace("{count}", metrics.customerCount.toLocaleString(locale)) },
          { key: "active", label: copy.metricActive, value: metrics.active.toLocaleString(locale), tone: "gold", meta: copy.metricActiveMeta },
          { key: "standby", label: copy.metricStandby, value: metrics.standby.toLocaleString(locale), tone: "blue", meta: copy.metricStandbyMeta },
          { key: "switching", label: copy.metricSwitching, value: metrics.switching.toLocaleString(locale), meta: copy.metricSwitchingMeta },
          { key: "waiting", label: copy.metricWaiting, value: metrics.waitingExpiry.toLocaleString(locale), tone: "muted", meta: copy.metricWaitingMeta },
          { key: "alerts", label: copy.metricAlerts, value: metrics.alerts.toLocaleString(locale), tone: "danger", meta: copy.metricAlertsMeta },
        ]}
      />
      <div aria-live="polite">
        {notice === null ? null : <Banner tone="warning">{notice}</Banner>}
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
              style={{ width: 220 }}
            />
            <Select
              size="sm"
              aria-label={copy.colState}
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
              aria-label={copy.allOs}
              options={[
                { value: "all", label: copy.allOs },
                { value: "macOS", label: "macOS" },
                { value: "Windows", label: "Windows" },
              ]}
              value={osFilter}
              onChange={(event) => { setOsFilter(event.currentTarget.value as typeof osFilter); setPage(1); }}
            />
            <Select
              size="sm"
              aria-label={copy.colHealth}
              options={[
                { value: "all", label: copy.allHealth },
                { value: "ok", label: copy.healthOk },
                { value: "warn", label: copy.healthWarn },
                { value: "stale", label: copy.healthStale },
              ]}
              value={healthFilter}
              onChange={(event) => { setHealthFilter(event.currentTarget.value as typeof healthFilter); setPage(1); }}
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
            {copy.exportBtn}
          </Button>
        )}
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
            <Button
              variant="danger"
              disabled={!ack || onForceRevoke === undefined}
              onClick={confirmRevoke}
            >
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
                aria-label={copy.purposeLabel}
                options={[
                  { value: "security_incident", label: custCopy.purposeSecurity },
                  { value: "support_case", label: custCopy.purposeSupport },
                ]}
                value={purpose}
                onChange={(event) => setPurpose(event.currentTarget.value as AdminFleetRevokePurpose)}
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
