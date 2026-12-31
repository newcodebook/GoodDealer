import {
  launchPlatformNames,
  type DnsVerificationRowViewModel,
  type DnsVerificationViewModel,
  type DnsZoneBindingCandidate,
  type DnsZoneValidationStatus,
} from "@gooddealer/client-core";
import { formatDate, formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  AlertTriangleIcon,
  Badge,
  Button,
  CellStack,
  Checkbox,
  Dialog,
  DomainName,
  EmptyState,
  Input,
  MetricStrip,
  Pagination,
  RefreshCwIcon,
  SearchIcon,
  Select,
  ShieldIcon,
  StatusDot,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { shellPaginationLabels, shellTableLabels } from "../../../app-shell";
import { useState, type ReactNode } from "react";

import "./dns-verification.css";

type OwnershipFilter = "all" | "verified" | "pending" | "failed";
type DnsDialog =
  | { readonly kind: "txt" | "nameserver" | "challenge"; readonly row: DnsVerificationRowViewModel }
  | { readonly kind: "zone_confirm"; readonly row: DnsVerificationRowViewModel }
  | null;

export interface DnsVerificationProps {
  readonly locale: Locale;
  readonly view: DnsVerificationViewModel;
  /** The Host search text, for a paged view; an unpaged view searches its own rows. */
  readonly query?: string;
  readonly queryError?: string;
  readonly onQueryChange?: (query: string) => void;
  /** Requests another Host page; only a view that carries `page` is paged. */
  readonly onPageChange?: (startIndex: number, size: number) => void;
  /** The view is the last page while the Host reads another page or search. */
  readonly busy?: boolean;
  /** Rows whose ownership re-check is in flight. */
  readonly verifyingIds?: ReadonlySet<string>;
  readonly onReverify?: (rows: readonly DnsVerificationRowViewModel[]) => void;
  /** Requests an append-only TXT plan; the Host re-reads the RRset before anything is written. */
  readonly onRequestTxtPlan?: (row: DnsVerificationRowViewModel) => void;
  /** Requests a high-risk Nameserver plan after the acknowledgement gate. */
  readonly onRequestNameserverPlan?: (row: DnsVerificationRowViewModel, nameservers: readonly string[]) => void;
  /** Binds, confirms, or succeeds a row to a Host-observed DNS Zone (ADR-0033). */
  readonly onBindZone?: (
    row: DnsVerificationRowViewModel,
    options?: {
      readonly targetProvider?: DnsZoneBindingCandidate["providerKind"];
      readonly userConfirmed?: boolean;
    },
  ) => void;
  /** The row whose binding is in flight; every bind action is disabled meanwhile. */
  readonly bindingId?: string | null;
  /** Requests a DNS provider switch workflow modal for this domain row. */
  readonly onSwitchDns?: (row: DnsVerificationRowViewModel) => void;
  readonly onOpenAsset?: (domainAssetId: string) => void;
  readonly onOpenPlatforms?: () => void;
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

function isNameserverHost(value: string): boolean {
  const host = value.trim().toLowerCase().replace(/\.$/u, "");
  return host.split(".").length >= 2 && host.split(".").every((label) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/u.test(label));
}

/**
 * DNS & verification: delegation, record health, and TXT ownership per domain, each fixed at its own
 * platform. Until ownership is composed, the page shows only the Zone facts the Host observed.
 */
export function DnsVerification({ locale, view, query: hostQuery, queryError, onQueryChange, onPageChange, busy = false, verifyingIds = new Set(), onReverify, onRequestTxtPlan, onRequestNameserverPlan, onBindZone, bindingId = null, onSwitchDns, onOpenAsset, onOpenPlatforms }: DnsVerificationProps) {
  const copy = getPresentationCopy(locale, "dnsVerification");
  const [localQuery, setLocalQuery] = useState("");
  // A paged view is searched by the Host; only an unpaged view filters its own rows.
  const { page } = view;
  const query = page === undefined ? localQuery : hostQuery ?? "";
  const setQuery = (next: string) => { if (page === undefined) setLocalQuery(next); else onQueryChange?.(next); };
  const [filter, setFilter] = useState<OwnershipFilter>("all");
  const [dialog, setDialog] = useState<DnsDialog>(null);
  const [nameservers, setNameservers] = useState(["", ""]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [selectedZoneProvider, setSelectedZoneProvider] = useState<DnsZoneBindingCandidate["providerKind"]>("cloudflare");
  const [zoneConfirmAck, setZoneConfirmAck] = useState(false);
  const readOnly = view.readSource === "standby_cloud";
  const needle = page === undefined ? query.trim().toLowerCase() : "";
  const rows = view.rows.filter((row) =>
    (filter === "all" || row.ownershipStatus === filter)
    && (needle === "" || row.domain.includes(needle) || row.providerDisplayName.toLowerCase().includes(needle)));
  const pendingRows = view.rows.filter((row) => row.ownershipStatus === "pending" && row.availableActions.includes("reverify_ownership"));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Today's checks show the time only; older ones keep the date so a stale check never looks fresh.
  const checkedAt = (value: string | null) => {
    if (value === null) return "—";
    const at = Date.parse(value);
    const sameDay = formatDate(locale, at, { dateStyle: "short", timeZone }) === formatDate(locale, Date.now(), { dateStyle: "short", timeZone });
    return formatDate(locale, at, sameDay
      ? { timeStyle: "short", hour12: false, timeZone }
      : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
  };
  const openNameserver = (row: DnsVerificationRowViewModel) => { setNameservers(["", ""]); setAcknowledged(false); setDialog({ kind: "nameserver", row }); };
  const openZoneConfirm = (row: DnsVerificationRowViewModel) => {
    const candidates = row.zoneCandidates ?? [];
    const preferred = candidates.find((candidate) => candidate.action === "succeed")
      ?? candidates.find((candidate) => candidate.action === "confirm")
      ?? candidates[0];
    setSelectedZoneProvider(preferred?.providerKind ?? "cloudflare");
    setZoneConfirmAck(false);
    setDialog({ kind: "zone_confirm", row });
  };

  const ownershipConnected = view.ownershipAvailability === "available";
  const dnssecLabel = { active: copy.dnssecActive, inactive: copy.dnssecInactive, unknown: copy.dnssecUnknown, unsupported: copy.dnssecUnsupported } as const;
  const zoneStatusBadgeMap = {
    verified: { tone: "success", label: copy.zoneStatusVerified },
    unverified: { tone: "warning", label: copy.zoneStatusUnverified },
    conflicted: { tone: "danger", label: copy.zoneStatusConflicted },
    stale: { tone: "warning", label: copy.zoneStatusStale },
    detached: { tone: "neutral", label: copy.zoneStatusDetached },
  } as const;
  const zoneBindingBadge = (status: DnsZoneValidationStatus | null | undefined) => {
    if (status === null || status === undefined) return null;
    const entry = zoneStatusBadgeMap[status];
    return <Badge tone={entry.tone} mono={false}>{entry.label}</Badge>;
  };
  const ownershipBadge = (row: DnsVerificationRowViewModel) => row.ownershipStatus === "unavailable"
    ? <Badge mono={false}>{copy.notConnected}</Badge>
    : row.ownershipStatus === "verified"
    ? <Badge tone="success" mono={false}>{copy.verified}</Badge>
    : row.ownershipStatus === "pending"
      ? <Badge tone="warning" mono={false}>{copy.pending}</Badge>
      : <Badge tone="danger" mono={false}>{copy.invalid}</Badge>;
  const recordBadge = (row: DnsVerificationRowViewModel) => row.recordHealth === "observed"
    ? <span className="gd-t-code dns-muted">{fill(copy.recordCount, { count: formatNumber(locale, row.recordCount ?? 0) })}</span>
    : row.recordHealth === "unobserved"
    ? <span className="dns-muted">{copy.unobserved}</span>
    : row.recordHealth === "healthy"
    ? <Badge tone="success" mono={false}>{copy.normal}</Badge>
    : row.recordHealth === "warning"
      ? <Badge tone="warning" mono={false}>{copy.warning}</Badge>
      : <Badge tone="danger" mono={false}>{copy.missing}</Badge>;
  const statusCell = (row: DnsVerificationRowViewModel) => {
    // Without ownership and delegation evidence a confirmed active Zone is only "observed", never healthy.
    const [kind, label] = row.propagationStatus === "current" ? ["success", ownershipConnected ? copy.normal : copy.observedState] as const
      : row.propagationStatus === "propagating" ? ["sync", copy.propagating] as const
        : row.propagationStatus === "unobserved" ? ["neutral", copy.unobserved] as const : ["warning", copy.warning] as const;
    return <StatusDot kind={kind} pulse={row.propagationStatus === "propagating"} label={label} />;
  };

  // One repair per row, in order of what blocks ownership: verification, delegation, then records.
  const actionCell = (row: DnsVerificationRowViewModel) => {
    if (verifyingIds.has(row.domainAssetId)) {
      return <span className="dns-verifying"><RefreshCwIcon size={12} className="gd-spin-icon" />{copy.verifying}</span>;
    }
    const withBindSpinner = (button: ReactNode) => bindingId !== row.domainAssetId ? button : (
      <span className="dns-verifying">
        <RefreshCwIcon size={12} className="gd-spin-icon" aria-label={copy.bindingZone} />
        {button}
      </span>
    );
    const can = (action: DnsVerificationRowViewModel["availableActions"][number]) => !readOnly && row.availableActions.includes(action);
    const primaryAction = (() => {
      if (row.ownershipStatus !== "verified" && can("reverify_ownership") && onReverify !== undefined) {
        return <Button size="sm" onClick={() => onReverify([row])}>{copy.reverify}</Button>;
      }
      if (row.delegationStatus !== "healthy" && can("plan_nameserver_change") && onRequestNameserverPlan !== undefined) {
        return <Button size="sm" onClick={() => openNameserver(row)}>{copy.changeNameserver}</Button>;
      }
      if (row.recordHealth !== "healthy" && can("plan_txt_append") && onRequestTxtPlan !== undefined) {
        return <Button size="sm" onClick={() => setDialog({ kind: "txt", row })}>{copy.addTxt}</Button>;
      }
      if (row.challenge !== null) {
        return <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "challenge", row })}>{copy.viewTxt}</Button>;
      }
      const candidates = row.zoneCandidates ?? [];
      if (!readOnly && onBindZone !== undefined && candidates.length > 0) {
        if (candidates.length === 1 && candidates[0]!.action === "bind" && !candidates[0]!.requiresConfirmation) {
          return withBindSpinner(<Button size="sm" disabled={bindingId !== null} onClick={() => onBindZone(row)}>{copy.bindZone}</Button>);
        }
        const hasSuccession = candidates.some((candidate) => candidate.action === "succeed");
        return withBindSpinner(
          <Button size="sm" disabled={bindingId !== null} onClick={() => openZoneConfirm(row)}>
            {hasSuccession ? copy.succeedZone : copy.confirmZone}
          </Button>,
        );
      }
      if (can("bind_zone") && onBindZone !== undefined) {
        return withBindSpinner(<Button size="sm" disabled={bindingId !== null} onClick={() => onBindZone(row)}>{copy.bindZone}</Button>);
      }
      return null;
    })();
    const switchAction = !readOnly && onSwitchDns !== undefined
      ? <Button size="sm" variant="ghost" onClick={() => onSwitchDns(row)}>{copy.switchDnsAction}</Button>
      : null;
    if (primaryAction === null && switchAction === null) return null;
    if (switchAction === null) return primaryAction;
    if (primaryAction === null) return switchAction;
    return (
      <span className="dns-row-actions">
        {primaryAction}
        {switchAction}
      </span>
    );
  };

  const zoneFacts = (row: DnsVerificationRowViewModel) => row.zoneNameservers.length === 0 && row.dnssecStatus === null ? null : (
    <span className="dns-zone-facts">
      {row.zoneNameservers.length === 0 ? null : <span className="dns-zone-ns" title={row.zoneNameservers.join(" · ")}>{copy.zoneNameservers} <span className="gd-t-code-sm">{row.zoneNameservers.join(" · ")}</span></span>}
      {row.dnssecStatus === null ? null : <span>{copy.dnssec} {dnssecLabel[row.dnssecStatus]}</span>}
    </span>
  );

  const columns: TableColumn<DnsVerificationRowViewModel>[] = [
    {
      key: "domain",
      label: copy.domain,
      pinned: true,
      render: (row) => onOpenAsset === undefined
        ? <span className="gd-t-code dns-strong"><DomainName domain={row.domain} /></span>
        : <button type="button" className="gd-t-code dns-strong gd-inline-link" onClick={() => onOpenAsset(row.domainAssetId)}><DomainName domain={row.domain} /></button>,
    },
    { key: "ownershipStatus", label: copy.ownership, width: 108, render: ownershipBadge },
    {
      key: "delegatedNameservers",
      label: copy.nameserver,
      priority: "secondary",
      // The column is registrar delegation, as in the brand kit. The Zone's own nameservers and
      // DNSSEC are observed DNS-platform facts, so they sit below it instead of standing in for it.
      render: (row) => (
        <CellStack detail={zoneFacts(row)}>
          <span className={`gd-t-code dns-delegation${row.delegationStatus === "healthy" || row.delegationStatus === "unknown" ? " dns-muted" : " dns-danger"}`}>
            {row.delegationStatus === "healthy" || row.delegationStatus === "unknown" ? null : <AlertTriangleIcon size={12} />}
            {row.delegatedNameservers[0] ?? copy.unknownNameserver}
          </span>
        </CellStack>
      ),
    },
    { key: "recordHealth", label: copy.records, width: 96, render: recordBadge },
    {
      key: "providerDisplayName",
      label: copy.dnsProvider,
      muted: true,
      width: 176,
      priority: "supplementary",
      render: (row) => (
        <span className="dns-provider-cell">
          <span>{row.providerDisplayName}</span>
          {zoneBindingBadge(row.zoneBindingStatus)}
        </span>
      ),
    },
    { key: "propagationStatus", label: copy.status, width: 112, render: statusCell },
    { key: "lastCheckedAt", label: copy.lastChecked, numeric: true, muted: true, width: 104, render: (row) => checkedAt(row.lastCheckedAt) },
    { key: "action", label: "", width: 196, align: "right", render: actionCell },
  ];

  const filters: readonly { readonly value: OwnershipFilter; readonly label: string }[] = [
    { value: "all", label: copy.allOwnership },
    { value: "verified", label: copy.verified },
    { value: "pending", label: copy.pending },
    { value: "failed", label: copy.invalid },
  ];
  const nameserverValid = isNameserverHost(nameservers[0] ?? "") && ((nameservers[1] ?? "") === "" || isNameserverHost(nameservers[1] ?? ""));
  const zoneConfirmDialog = dialog?.kind === "zone_confirm" ? dialog : null;
  const zoneCandidates = zoneConfirmDialog?.row.zoneCandidates ?? [];
  const selectedZoneCandidate = zoneCandidates.find((candidate) => candidate.providerKind === selectedZoneProvider) ?? zoneCandidates[0];
  const zoneSuccessionSelected = selectedZoneCandidate?.action === "succeed";

  return (
    <section className="dns-verification" aria-label={copy.title} aria-busy={busy || undefined}>
      <MetricStrip
        label={copy.title}
        metrics={!ownershipConnected ? [
          { key: "observed", label: copy.observedZones, value: formatNumber(locale, view.metrics.observed), tone: "blue" },
          { key: "unobserved", label: copy.unobservedZones, value: formatNumber(locale, view.metrics.unobserved), tone: view.metrics.unobserved > 0 ? "warning" : "muted" },
        ] : [
          { key: "verified", label: copy.verifiedOwnership, value: formatNumber(locale, view.metrics.verified), tone: "success" },
          { key: "pending", label: copy.pendingOrInvalid, value: formatNumber(locale, view.metrics.pendingOrFailed), tone: view.metrics.pendingOrFailed > 0 ? "warning" : "muted" },
          { key: "ns", label: copy.nameserverMismatch, value: formatNumber(locale, view.metrics.nameserverIssues), tone: view.metrics.nameserverIssues > 0 ? "danger" : "muted" },
          { key: "records", label: copy.recordsWarningOrMissing, value: formatNumber(locale, view.metrics.recordIssues), tone: view.metrics.recordIssues > 0 ? "warning" : "muted" },
          { key: "propagating", label: copy.propagating, value: formatNumber(locale, view.metrics.propagating), tone: "blue" },
        ]}
      />
      <Toolbar
        region
        label={copy.title}
        left={(
          <>
            <Input
              id="dns-verification-search"
              size="sm"
              prefix={<SearchIcon size={13} />}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchPlaceholder}
              value={query}
              {...(queryError === undefined ? {} : { error: queryError })}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {!ownershipConnected ? null : <Select
              size="sm"
              aria-label={copy.ownership}
              options={filters.map((item) => ({ value: item.value, label: item.label }))}
              value={filter}
              onChange={(event) => { const next = filters.find((item) => item.value === event.currentTarget.value); if (next !== undefined) setFilter(next.value); }}
            />}
          </>
        )}
        right={onReverify === undefined || readOnly ? null : (
          <Button size="sm" variant="primary" icon={<ShieldIcon size={14} />} disabled={pendingRows.length === 0} onClick={() => onReverify(pendingRows)}>
            {copy.reverifyPending}{pendingRows.length > 0 ? ` · ${pendingRows.length}` : ""}
          </Button>
        )}
      />
      <div className="dns-guide">
        <ShieldIcon size={13} />
        {/* The brand guide describes TXT ownership and repair flows; until ownership is composed, the
            guide states what the page actually shows instead. */}
        <span>{ownershipConnected ? copy.guide : copy.ownershipUnavailableNotice}</span>
        <span className="dns-source">{readOnly ? copy.sourceStandby : copy.sourceActive} · {copy.revision} {formatNumber(locale, view.serverRevision)}</span>
      </div>
      {readOnly ? <p className="dns-readonly gd-t-meta">{copy.readOnlyNotice}</p> : null}
      <div className="dns-body">
        <Table<DnsVerificationRowViewModel>
          borderless
          {...shellTableLabels(locale)}
          label={copy.title}
          density="regular"
          rowKey="domainAssetId"
          columns={columns}
          rows={rows}
          bpSecondary={960}
          bpSupplementary={1200}
          maxHeight="100%"
          emptyText={view.rows.length === 0 && query.trim() === "" ? (
            <EmptyState
              compact
              icon={<ShieldIcon size={18} />}
              title={copy.noRows}
              description={copy.noRowsHint}
              actions={onOpenPlatforms === undefined ? null : <Button size="sm" onClick={onOpenPlatforms}>{copy.connectPlatformAction}</Button>}
            />
          ) : <EmptyState compact icon={<SearchIcon size={18} />} title={copy.searchEmpty} />}
          {...(page === undefined ? {} : {
            footer: (
              <Pagination
                page={Math.floor(page.startIndex / page.size) + 1}
                pageSize={page.size}
                total={page.totalItems}
                busy={busy}
                labels={shellPaginationLabels(locale)}
                {...(onPageChange === undefined ? {} : {
                  onPageChange: (next: number) => onPageChange((next - 1) * page.size, page.size),
                  onPageSizeChange: (size: number) => onPageChange(0, size),
                })}
              />
            ),
          })}
        />
      </div>
      <Dialog
        open={dialog?.kind === "challenge"}
        onClose={() => setDialog(null)}
        title={copy.ownershipTitle}
        width={460}
        footer={<Button variant="primary" onClick={() => setDialog(null)}>{copy.close}</Button>}
      >
        {dialog?.kind !== "challenge" || dialog.row.challenge === null ? null : (
          <div className="dns-dialog">
            <div className="dns-dialog-row">
              {dialog.row.ownershipStatus === "verified" ? <Badge tone="success" mono={false}>{copy.verified}</Badge> : ownershipBadge(dialog.row)}
              <span className="gd-t-body-2">{dialog.row.domain} · {copy.lastChecked} {checkedAt(dialog.row.lastCheckedAt)}</span>
            </div>
            <dl className="dns-challenge">
              <dt>{copy.type}</dt><dd className="dns-record-type">{dialog.row.challenge.recordType}</dd>
              <dt>{copy.host}</dt><dd>{dialog.row.challenge.host}</dd>
              <dt>{copy.redactedPreview}</dt><dd>{dialog.row.challenge.valuePreview}</dd>
              <dt>{copy.fingerprint}</dt><dd className="dns-fingerprint">{dialog.row.challenge.fingerprint}</dd>
            </dl>
            <span className="gd-t-meta">{copy.secureHostChallengeNotice}</span>
          </div>
        )}
      </Dialog>
      <Dialog
        open={dialog?.kind === "txt"}
        onClose={() => setDialog(null)}
        title={copy.txtAppendTitle}
        width={480}
        footer={(
          <>
            <Button onClick={() => setDialog(null)}>{copy.cancel}</Button>
            <Button variant="primary" onClick={() => { if (dialog?.kind === "txt") onRequestTxtPlan?.(dialog.row); setDialog(null); }}>{copy.requestTxtPlan}</Button>
          </>
        )}
      >
        {dialog?.kind !== "txt" ? null : (
          <div className="dns-dialog">
            <div className="dns-dialog-row"><span className="gd-t-label">{copy.processingPlatform}</span><span className="gd-t-body-2">{dialog.row.providerDisplayName}</span><Badge tone="sync" mono={false}>{copy.appendOnly}</Badge></div>
            <span className="gd-t-body">{dialog.row.domain} · TXT _atomverify</span>
            <ul className="dns-points">
              <li>{copy.existingValuesPreserved}</li>
              <li>{copy.freshRrsetRequired}</li>
              <li>{copy.secureHostChallengeNotice}</li>
            </ul>
          </div>
        )}
      </Dialog>
      <Dialog
        open={dialog?.kind === "nameserver"}
        onClose={() => setDialog(null)}
        title={dialog?.kind === "nameserver" ? `${copy.nameserverChangeTitle} · ${dialog.row.domain}` : copy.nameserverChangeTitle}
        width={520}
        danger
        footer={(
          <>
            <Button onClick={() => setDialog(null)}>{copy.cancel}</Button>
            <Button
              variant="danger"
              disabled={!acknowledged || !nameserverValid}
              onClick={() => {
                if (dialog?.kind === "nameserver") onRequestNameserverPlan?.(dialog.row, nameservers.map((value) => value.trim().toLowerCase()).filter((value) => value !== ""));
                setDialog(null);
              }}
            >
              {copy.requestHighRiskPlan}
            </Button>
          </>
        )}
      >
        {dialog?.kind !== "nameserver" ? null : (
          <div className="dns-dialog">
            <div className="dns-dialog-row"><span className="gd-t-label">{copy.processingPlatform}</span><span className="gd-t-body-2">{copy.registrarDelegation}</span></div>
            <div className="dns-dialog-row"><span className="gd-t-label">{copy.currentNameservers}</span><span className="gd-t-code dns-muted">{dialog.row.delegatedNameservers.join(" · ") || copy.unknownNameserver}</span></div>
            <div className="dns-ns-inputs">
              {nameservers.map((value, index) => (
                <Input
                  key={index}
                  label={`${copy.targetNameservers} ${index + 1}`}
                  mono
                  placeholder={`ns${index + 1}.example.com`}
                  value={value}
                  onChange={(event) => { const next = event.currentTarget.value; setNameservers((current) => current.map((item, position) => position === index ? next : item)); }}
                />
              ))}
            </div>
            <div className="dns-risk">
              <div className="dns-risk-head"><AlertTriangleIcon size={15} /><b>{copy.highRiskNameserver}</b></div>
              <span>{copy.highRiskNameserverDescription}</span>
              <div className="dns-risk-ack"><Checkbox checked={acknowledged} onChange={() => setAcknowledged((current) => !current)} label={copy.acknowledgeNameserver} /></div>
            </div>
          </div>
        )}
      </Dialog>
      <Dialog
        open={zoneConfirmDialog !== null}
        onClose={() => setDialog(null)}
        title={zoneConfirmDialog === null
          ? copy.zoneConfirmDialogTitle
          : `${zoneSuccessionSelected ? copy.zoneSucceedDialogTitle : copy.zoneConfirmDialogTitle} · ${zoneConfirmDialog.row.domain}`}
        width={520}
        danger={zoneSuccessionSelected}
        footer={(
          <>
            <Button onClick={() => setDialog(null)}>{copy.cancel}</Button>
            <Button
              variant={zoneSuccessionSelected ? "danger" : "primary"}
              disabled={!zoneConfirmAck || selectedZoneCandidate === undefined || bindingId !== null}
              onClick={() => {
                if (zoneConfirmDialog !== null && selectedZoneCandidate !== undefined) {
                  onBindZone?.(zoneConfirmDialog.row, {
                    targetProvider: selectedZoneCandidate.providerKind,
                    userConfirmed: true,
                  });
                }
                setDialog(null);
              }}
            >
              {zoneSuccessionSelected ? copy.confirmZoneSucceedAction : copy.confirmZoneOwnershipAction}
            </Button>
          </>
        )}
      >
        {zoneConfirmDialog === null || selectedZoneCandidate === undefined ? null : (
          <div className="dns-dialog">
            <div className="dns-dialog-row">
              <span className="gd-t-label">{copy.zoneDialogCurrentBinding}</span>
              {zoneConfirmDialog.row.providerResolved || zoneConfirmDialog.row.zoneBindingStatus !== null ? (
                <>
                  <span className="gd-t-body-2">{zoneConfirmDialog.row.providerDisplayName}</span>
                  {zoneBindingBadge(zoneConfirmDialog.row.zoneBindingStatus)}
                </>
              ) : (
                <span className="dns-muted">{copy.zoneDialogUnbound}</span>
              )}
            </div>
            {zoneCandidates.length > 1 ? (
              <Select
                label={copy.zoneDialogTargetProvider}
                size="sm"
                options={zoneCandidates.map((candidate) => ({
                  value: candidate.providerKind,
                  label: `${launchPlatformNames[candidate.providerKind]} · ${candidate.connectionLabel}`,
                }))}
                value={selectedZoneCandidate.providerKind}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  if (next === "cloudflare" || next === "porkbun") setSelectedZoneProvider(next);
                }}
              />
            ) : (
              <div className="dns-dialog-row">
                <span className="gd-t-label">{copy.zoneDialogTargetProvider}</span>
                <span className="gd-t-body-2">
                  {launchPlatformNames[selectedZoneCandidate.providerKind]} · {selectedZoneCandidate.connectionLabel}
                </span>
              </div>
            )}
            <div className="dns-dialog-row">
              <span className="gd-t-label">{copy.nameserver}</span>
              <span className="gd-t-code dns-muted">
                {zoneConfirmDialog.row.delegatedNameservers.join(" · ") || copy.unknownNameserver}
              </span>
            </div>
            <div className="dns-dialog-row">
              <span className="gd-t-label">{copy.zoneNameservers}</span>
              <span className="gd-t-code dns-muted">
                {selectedZoneCandidate.providerKind === "porkbun"
                  ? copy.zoneDialogProviderNoNs
                  : (zoneConfirmDialog.row.zoneNameservers.join(" · ") || "—")}
              </span>
            </div>
            <div className={zoneSuccessionSelected ? "dns-risk" : "dns-zone-confirm-box"}>
              <div className={zoneSuccessionSelected ? "dns-risk-head" : "dns-zone-confirm-head"}>
                {zoneSuccessionSelected ? <AlertTriangleIcon size={15} /> : <ShieldIcon size={15} />}
                <b>{zoneSuccessionSelected ? copy.zoneSucceedDialogTitle : copy.zoneConfirmDialogTitle}</b>
              </div>
              <span>{zoneSuccessionSelected ? copy.zoneSucceedDescription : copy.zoneConfirmDescription}</span>
              <div className="dns-risk-ack">
                <Checkbox
                  checked={zoneConfirmAck}
                  onChange={() => setZoneConfirmAck((current) => !current)}
                  label={zoneSuccessionSelected ? copy.acknowledgeZoneSucceed : copy.acknowledgeZoneConfirm}
                />
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </section>
  );
}
