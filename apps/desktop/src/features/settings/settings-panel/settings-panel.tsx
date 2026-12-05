import type {
  ConnectionSettingsAction,
  ConnectionSettingsItemViewModel,
  ConnectionSettingsViewModel,
  StorageRepairKind,
  SyncSettingsViewModel,
} from "@gooddealer/client-core";
import { defaultLocale, formatDate, formatNumber, getPresentationCopy, isLocale, supportedLocales, type Locale } from "@gooddealer/i18n";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  ExternalLinkIcon,
  KeyValueList,
  KeyValueRow,
  MonitorIcon,
  Panel,
  RefreshCwIcon,
  Select,
  StatusDot,
  Switch,
  Tabs,
  Tag,
} from "@gooddealer/ui";
import activeLeaseUrl from "@gooddealer/ui/assets/icons/active-lease.svg";
import keyholeUrl from "@gooddealer/ui/assets/icons/keyhole.svg";
import { useState, type ReactNode } from "react";

import {
  canHandoffTo,
  connectionStatus,
  leaseHolder,
  settingsSections,
  storageIntegrityChecks,
  storageRepairEffectCopyKey,
  type AboutView,
  type DeviceRuntimeEntry,
  type DeviceRuntimeView,
  type LicenseView,
  type SettingsSection,
} from "./settings-contract";
import "./settings-panel.css";

type PullRefreshCadence = SyncSettingsViewModel["pullRefreshCadence"];

export interface SettingsPanelProps {
  readonly locale: Locale;
  readonly initialSection?: SettingsSection;
  /** Optional: omitted in production Settings since platform management moved to the top-level Platforms route. */
  readonly connections?: ConnectionSettingsViewModel;
  readonly onConnectionAction?: (connection: ConnectionSettingsItemViewModel, action: ConnectionSettingsAction) => void;
  readonly onAddConnection?: () => void;
  readonly onRunOnboarding?: () => void;
  readonly connectionsHub?: ReactNode;
  readonly connectionMaintenance?: ReactNode;
  readonly dataBackup?: ReactNode;
  /** Null while the Host has no device projection; the section says so instead of inventing one. */
  readonly devices: DeviceRuntimeView | null;
  readonly deviceManagement?: ReactNode;
  /** Fires only after the handoff acknowledgement, for a target the Host admitted. */
  readonly onHandoff?: (deviceId: string) => void;
  /** Null is an uninitialized license; `"unavailable"` means the Host does not report one yet. */
  readonly license: LicenseView | null | "unavailable";
  readonly onManageSubscription?: () => void;
  readonly onRenew?: () => void;
  /** Null while the pull cadence is not a Host setting; the mandatory policies still render. */
  readonly sync: SyncSettingsViewModel | null;
  readonly onPullRefreshChange?: (cadence: PullRefreshCadence) => void;
  readonly about: AboutView;
  readonly onLocaleChange?: (locale: Locale) => void;
  /**
   * Present only on a writable workspace. Resolves once the Host repaired the category and the
   * caller started reading the counts again; rejects when the Host reported no result.
   */
  readonly onRepairStoredRows?: (kind: StorageRepairKind) => Promise<void>;
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

const cadences: readonly PullRefreshCadence[] = ["when_visible", "every_5_minutes", "every_15_minutes"];
const methodLabel = { api: "API", oauth: "OAuth" } as const;

/** Settings: connections, the device lease and handoff ceremony, license, sync policy, and about. */
export function SettingsPanel({
  locale,
  initialSection = "general",
  connections,
  onConnectionAction,
  onAddConnection,
  onRunOnboarding,
  connectionsHub,
  connectionMaintenance,
  dataBackup,
  devices,
  deviceManagement,
  onHandoff,
  license,
  onManageSubscription,
  onRenew,
  sync,
  onPullRefreshChange,
  about,
  onLocaleChange,
  onRepairStoredRows,
}: SettingsPanelProps) {
  const copy = getPresentationCopy(locale, "settings");
  const visibleSections = settingsSections.filter((key) => {
    if (key === "connections") return connections !== undefined || connectionsHub !== undefined;
    if (key === "license") return license !== "unavailable" || initialSection === "license";
    if (key === "sync") return sync !== null || initialSection === "sync";
    return true;
  });
  const resolvedInitialSection = visibleSections.includes(initialSection) ? initialSection : "general";
  const [section, setSection] = useState<SettingsSection>(resolvedInitialSection);
  const [handoffTarget, setHandoffTarget] = useState<DeviceRuntimeEntry | null>(null);
  const [handoffAck, setHandoffAck] = useState(false);
  const [repair, setRepair] = useState<StorageRepairState>({ kind: null, pending: false, failed: false });
  const sectionLabels: Readonly<Record<SettingsSection, string>> = {
    general: copy.general,
    connections: copy.connections,
    devices: copy.devicesAndRuntime,
    license: copy.license,
    sync: copy.syncPreferences,
    about: copy.about,
  };
  const holder = devices === null ? null : leaseHolder(devices);
  const integrity = about.storageIntegrity;
  const integrityIssues = integrity === null ? [] : storageIntegrityChecks.flatMap((check) => integrity[check] === 0 ? [] : [[check, integrity[check]] as const]);
  const closeHandoff = () => { setHandoffTarget(null); setHandoffAck(false); };
  const repairCount = repair.kind === null || integrity === null ? 0 : integrity[repair.kind];
  const confirmRepair = (kind: StorageRepairKind) => {
    if (onRepairStoredRows === undefined) return;
    setRepair({ kind, pending: true, failed: false });
    onRepairStoredRows(kind).then(
      () => setRepair({ kind: null, pending: false, failed: false }),
      () => setRepair({ kind: null, pending: false, failed: true }),
    );
  };
  const cadenceLabel = (cadence: PullRefreshCadence) => cadence === "when_visible" ? copy.whenVisible : cadence === "every_5_minutes" ? copy.every5Minutes : copy.every15Minutes;
  const syncPolicyPanel = (
    <Panel title={copy.syncPreferences}>
      <KeyValueList>
        {/* Business synchronization is mandatory, so the switch only reports the policy. */}
        <KeyValueRow label={copy.autoSync} value={<Switch checked disabled label={<span className="settings-sr">{copy.autoSync}</span>} />} />
        {sync === null ? null : <KeyValueRow
          label={copy.pullRefresh}
          value={(
            <Select
              size="sm"
              aria-label={copy.pullRefresh}
              disabled={onPullRefreshChange === undefined}
              options={cadences.map((cadence) => ({ value: cadence, label: cadenceLabel(cadence) }))}
              value={sync.pullRefreshCadence}
              onChange={(event) => { const next = cadences.find((cadence) => cadence === event.currentTarget.value); if (next !== undefined) onPullRefreshChange?.(next); }}
            />
          )}
        />}
        <KeyValueRow label={copy.conflictPolicy} value={<Select size="sm" aria-label={copy.conflictPolicy} disabled options={[{ value: "manual_review", label: copy.alwaysManual }]} value="manual_review" />} />
      </KeyValueList>
      <div className="settings-notes settings-notes--inset">
        <span className="gd-t-meta">{copy.cloudSyncRequired}</span>
        <span className="gd-t-meta">{copy.syncCadence}</span>
        <span className="gd-t-meta">{copy.offlineReadOnly}</span>
      </div>
    </Panel>
  );

  return (
    <section className="settings" aria-label={copy.title}>
      <div className="settings-tabs">
        <Tabs
          active={section}
          onChange={(key) => {
            const next = visibleSections.find((candidate) => candidate === key);
            if (next !== undefined) setSection(next);
          }}
          items={visibleSections.map((key) => ({ key, label: sectionLabels[key] }))}
        />
      </div>
      <div className="settings-content">
        <div className="settings-column">
          {section === "general" ? (
            <>
              <Panel title={copy.generalPreferencesTitle}>
                <KeyValueList>
                  <KeyValueRow
                    label={copy.locale}
                    value={(
                      <Select
                        size="sm"
                        aria-label={copy.locale}
                        disabled={onLocaleChange === undefined}
                        options={supportedLocales.map((value) => ({ value, label: value === defaultLocale ? copy.simplifiedChinese : copy.englishLanguage }))}
                        value={locale}
                        onChange={(event) => { const next = event.currentTarget.value; if (isLocale(next)) onLocaleChange?.(next); }}
                      />
                    )}
                  />
                </KeyValueList>
              </Panel>
              {dataBackup}
            </>
          ) : null}
          {section === "connections" && connectionsHub !== undefined ? (
            <>
              {connectionsHub}
              {connections?.surface === "active" && onRunOnboarding !== undefined ? (
                <div className="settings-notes">
                  <div className="settings-row">
                    <Button size="sm" onClick={onRunOnboarding}>{copy.rerunOnboarding}</Button>
                    <span className="gd-t-meta">{copy.onboardingScope}</span>
                  </div>
                </div>
              ) : null}
              {connectionMaintenance}
            </>
          ) : null}
          {section === "connections" && connectionsHub === undefined && connections !== undefined ? (
            <>
              <ConnectionsSection locale={locale} view={connections} {...(onConnectionAction === undefined ? {} : { onAction: onConnectionAction })} />
              <div className="settings-notes">
                <span className="gd-t-meta">{connections.surface === "standby" ? copy.connectionReadOnlyNotice : copy.platformCredentialNotice}</span>
                {connections.surface === "active" && (onAddConnection !== undefined || onRunOnboarding !== undefined) ? (
                  <div className="settings-row">
                    {onAddConnection === undefined ? null : <Button size="sm" variant="primary" onClick={onAddConnection}>{copy.addAccountConnection}</Button>}
                    {onRunOnboarding === undefined ? null : <Button size="sm" onClick={onRunOnboarding}>{copy.rerunOnboarding}</Button>}
                    {onRunOnboarding === undefined ? null : <span className="gd-t-meta">{copy.onboardingScope}</span>}
                  </div>
                ) : null}
              </div>
              {connectionMaintenance}
            </>
          ) : null}

          {section === "devices" ? deviceManagement : null}
          {section === "devices" && deviceManagement === undefined && devices === null ? (
            <Panel title={copy.deviceExecutionTitle}><span className="gd-t-meta">{copy.devicesUnavailable}</span></Panel>
          ) : null}
          {section === "devices" && deviceManagement === undefined && devices !== null ? (
            <>
              <Panel flush title={copy.deviceExecutionTitle} actions={devices.leaseEpoch === null ? null : <span className="settings-mono settings-gold">{copy.epoch} {formatNumber(locale, devices.leaseEpoch)}</span>}>
                {devices.devices.map((device) => (
                  <DeviceRow
                    key={device.id}
                    locale={locale}
                    device={device}
                    epoch={device.id === holder?.id ? devices.leaseEpoch : null}
                    {...(onHandoff !== undefined && canHandoffTo(devices, device.id) ? { onHandoff: () => { setHandoffAck(false); setHandoffTarget(device); } } : {})}
                  />
                ))}
              </Panel>
              <div className="settings-legend">
                <img src={activeLeaseUrl} width="26" height="26" alt="" />
                <span>{copy.leaseLegend}</span>
              </div>
            </>
          ) : null}
          {section === "devices" && sync === null ? syncPolicyPanel : null}

          {section === "license" && license === "unavailable" ? (
            <Panel title={copy.licenseOwnership}><span className="gd-t-meta">{copy.licenseUnavailable}</span></Panel>
          ) : null}
          {section === "license" && license !== "unavailable" ? (
            <Panel title={copy.licenseOwnership} actions={license === null ? <Badge mono={false}>{copy.notInitialized}</Badge> : <Badge tone="gold" mono={false}>{license.planLabel}</Badge>}>
              {license === null ? <span className="gd-t-meta">{copy.notInitialized}</span> : (
                <div className="settings-license">
                  <img src={keyholeUrl} width="30" height="30" alt="" />
                  <div className="settings-license-body">
                    <KeyValueList>
                      <KeyValueRow label={copy.licenseLabel} value={fill(copy.licenseValidUntil, { plan: license.planLabel, date: formatDate(locale, Date.parse(`${license.validUntil}T00:00:00Z`), { timeZone: "UTC" }) })} />
                      <KeyValueRow label={copy.ownershipVerification} value={license.ownershipVerified ? <span className="settings-success">{copy.verified}</span> : <span className="settings-warning">{copy.notVerified}</span>} />
                      <KeyValueRow label={copy.workspaceLabel} value={license.workspaceSummary} tone="muted" />
                    </KeyValueList>
                    <div className="settings-row settings-row--end">
                      {onManageSubscription === undefined ? null : <Button size="sm" variant="ghost" icon={<ExternalLinkIcon size={13} />} onClick={onManageSubscription}>{copy.manageSubscription}</Button>}
                      {onRenew === undefined ? null : <Button size="sm" onClick={onRenew}>{copy.renew}</Button>}
                    </div>
                  </div>
                </div>
              )}
            </Panel>
          ) : null}

          {section === "sync" ? syncPolicyPanel : null}

          {section === "about" ? (
            <Panel title={copy.about}>
              <KeyValueList>
                <KeyValueRow label={copy.version} value={about.version ?? copy.notAvailable} mono={about.version !== null} tone="muted" />
                <KeyValueRow label={copy.localDataDirectory} value={about.dataDirectory ?? copy.notAvailable} mono={about.dataDirectory !== null} tone="muted" />
                <KeyValueRow label={copy.revisionBase} value={about.revisionBase === null ? copy.notAvailable : formatNumber(locale, about.revisionBase)} mono={about.revisionBase !== null} tone="muted" />
                <KeyValueRow
                  label={copy.storageIntegrity}
                  tone={integrityIssues.length === 0 ? "muted" : "danger"}
                  value={about.storageIntegrity === null ? copy.notAvailable : integrityIssues.length === 0 ? copy.storageIntegrityClean : (
                    <span className="settings-notes">
                      {integrityIssues.map(([check, count]) => (
                        <span key={check} className="settings-row">
                          <span>{fill(copy[check], { count: formatNumber(locale, count) })}</span>
                          {onRepairStoredRows === undefined ? null : (
                            <Button size="sm" disabled={repair.pending} onClick={() => setRepair({ kind: check, pending: false, failed: false })}>{copy.storageRepairAction}</Button>
                          )}
                        </span>
                      ))}
                    </span>
                  )}
                />
              </KeyValueList>
              {integrityIssues.length === 0 || onRepairStoredRows !== undefined ? null : (
                <div className="settings-notes settings-notes--inset">
                  <span className="gd-t-meta">{copy.storageRepairUnavailable}</span>
                </div>
              )}
              {repair.failed ? <Banner tone="danger" title={copy.storageRepairFailed} /> : null}
            </Panel>
          ) : null}
        </div>
      </div>

      <StorageRepairDialog
        locale={locale}
        kind={repair.kind}
        count={repairCount}
        pending={repair.pending}
        onClose={() => { if (!repair.pending) setRepair({ kind: null, pending: false, failed: false }); }}
        onConfirm={confirmRepair}
      />

      <Dialog
        open={handoffTarget !== null}
        onClose={closeHandoff}
        title={copy.transferTitle}
        width={512}
        footer={handoffTarget === null ? null : (
          <>
            <Button onClick={closeHandoff}>{copy.cancel}</Button>
            <Button variant="primary" disabled={!handoffAck} onClick={() => { onHandoff?.(handoffTarget.id); closeHandoff(); }}>{fill(copy.handoffTo, { name: handoffTarget.name })}</Button>
          </>
        )}
      >
        {handoffTarget === null || holder === null ? null : (
          <div className="settings-dialog">
            <span className="gd-t-body">{fill(copy.handoffDescription, { from: holder.self ? fill(copy.selfDeviceName, { name: holder.name }) : holder.name, to: handoffTarget.name })}</span>
            <div className="settings-steps">
              <span><b>{copy.handoffDrainStep}</b>{copy.handoffDrainDetail}</span>
              <span><b>{copy.handoffActivateStep}</b>{fill(copy.handoffActivateDetail, { name: handoffTarget.name })}</span>
              {devices === null || devices.leaseEpoch === null ? null : (
                <span><b>{copy.handoffEpochStep}</b>{fill(copy.handoffEpochDetail, { from: formatNumber(locale, devices.leaseEpoch), to: formatNumber(locale, devices.leaseEpoch + 1) })}</span>
              )}
            </div>
            <div className="settings-ack"><Checkbox checked={handoffAck} onChange={() => setHandoffAck((value) => !value)} label={copy.transferAck} /></div>
          </div>
        )}
      </Dialog>
    </section>
  );
}

interface StorageRepairState {
  /** The category whose confirmation is open, or null. */
  readonly kind: StorageRepairKind | null;
  readonly pending: boolean;
  readonly failed: boolean;
}

/**
 * Confirms one repair category. It names the count the user saw and what the repair does to those
 * rows; the Host reselects them with the same predicate, so nothing else is touched.
 */
export function StorageRepairDialog({ locale, kind, count, pending, onClose, onConfirm }: {
  readonly locale: Locale;
  readonly kind: StorageRepairKind | null;
  readonly count: number;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (kind: StorageRepairKind) => void;
}) {
  const copy = getPresentationCopy(locale, "settings");
  return (
    <Dialog
      open={kind !== null}
      onClose={onClose}
      title={copy.storageRepairTitle}
      width={512}
      footer={kind === null ? null : (
        <>
          <Button disabled={pending} onClick={onClose}>{copy.cancel}</Button>
          <Button variant="primary" disabled={pending || count === 0} onClick={() => onConfirm(kind)}>
            {pending ? copy.storageRepairRunning : fill(copy.storageRepairConfirm, { count: formatNumber(locale, count) })}
          </Button>
        </>
      )}
    >
      {kind === null ? null : (
        <div className="settings-dialog">
          <span className="gd-t-body">{fill(copy[kind], { count: formatNumber(locale, count) })}</span>
          <span className="gd-t-body">{copy[storageRepairEffectCopyKey[kind]]}</span>
          <span className="gd-t-meta">{copy.storageRepairAudit}</span>
        </div>
      )}
    </Dialog>
  );
}

function ConnectionsSection({ locale, view, onAction }: {
  readonly locale: Locale;
  readonly view: ConnectionSettingsViewModel;
  readonly onAction?: (connection: ConnectionSettingsItemViewModel, action: ConnectionSettingsAction) => void;
}) {
  const copy = getPresentationCopy(locale, "settings");
  const groups = { registrar: [copy.registrar, copy.registrarDescription], dns: [copy.dnsProvider, copy.dnsProviderDescription], marketplace: [copy.salesPlatform, copy.salesPlatformDescription], acquisition: [copy.acquisitionPlatform, copy.acquisitionPlatformDescription], undeclared: [copy.undeclaredRole, copy.undeclaredRoleDescription] } as const;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // A check from an earlier day keeps its date so an old validation never reads as current.
  const checked = (value: string | null) => {
    if (value === null) return "—";
    const at = Date.parse(value);
    const sameDay = formatDate(locale, at, { dateStyle: "short", timeZone }) === formatDate(locale, Date.now(), { dateStyle: "short", timeZone });
    return formatDate(locale, at, sameDay
      ? { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }
      : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
  };
  const actionLabel = (action: ConnectionSettingsAction) => action === "connect" ? copy.connect : action === "reauthorize" ? copy.reauthorize : copy.manage;

  return (
    <>
      {view.groups.map((group) => (
        <Panel key={group.category} flush title={groups[group.category][0]} actions={<span className="gd-t-meta">{groups[group.category][1]}</span>}>
          {group.connections.length === 0 ? <div className="settings-conn settings-faint">{copy.neverConfigured}</div> : null}
          {group.connections.map((connection) => {
            const status = connectionStatus(connection);
            const admission = connection.admission;
            return (
              <div key={connection.providerConnectionId} className="settings-conn">
                <StatusDot kind={status.tone} pulse={status.tone === "sync"} />
                <span className="settings-conn-name">{connection.provider}</span>
                <span className="settings-conn-badge"><Badge tone={status.tone === "neutral" ? "neutral" : status.tone} mono={false}>{copy[status.copyKey]}</Badge></span>
                <span className="settings-conn-meta">{connection.accountAlias} · {connection.view === "active" ? connection.summary : copy.cannotVerifyOnStandby}</span>
                {connection.method === null ? null : <Tag>{methodLabel[connection.method]}</Tag>}
                <span className="settings-conn-time">{connection.view === "active" ? checked(connection.lastCheckedAt) : copy.readOnly}</span>
                <span className="settings-conn-action">
                  {admission.actionAvailability === "available" && onAction !== undefined ? (
                    <Button size="sm" variant={admission.action === "connect" ? "primary" : admission.action === "manage" ? "ghost" : "secondary"} onClick={() => onAction(connection, admission.action)}>{actionLabel(admission.action)}</Button>
                  ) : null}
                </span>
              </div>
            );
          })}
        </Panel>
      ))}
    </>
  );
}

function DeviceRow({ locale, device, epoch, onHandoff }: {
  readonly locale: Locale;
  readonly device: DeviceRuntimeEntry;
  readonly epoch: number | null;
  readonly onHandoff?: () => void;
}) {
  const copy = getPresentationCopy(locale, "settings");
  const busy = device.state === "activating" || device.state === "draining";
  const [dot, badge, meta] = device.state === "active" ? ["active", <Badge key="b" tone="gold">ACTIVE</Badge>, copy.holdsLease] as const
    : device.state === "standby" ? ["standby", <Badge key="b" mono={false}>Standby</Badge>, copy.standbyMeta] as const
      : device.state === "activating" ? ["sync", <Badge key="b" tone="sync" mono={false}>{copy.activatingDevice}</Badge>, copy.activatingMeta] as const
        : ["warning", <Badge key="b" tone="warning" mono={false}>{copy.drainingDevice}</Badge>, copy.drainingMeta] as const;
  return (
    <div className={`settings-device${device.state === "active" ? " settings-device--active" : ""}`}>
      <MonitorIcon size={17} className={device.state === "active" ? "settings-gold" : "settings-muted"} />
      <div className="settings-device-id">
        <span className="settings-device-name">{device.name}{device.self ? <span className="settings-self">{copy.thisDevice}</span> : null}</span>
        <span className="settings-row">
          <StatusDot kind={dot} pulse={busy} />
          {badge}
          {device.state === "active" && epoch !== null ? <span className="settings-mono settings-gold">{copy.epoch} {formatNumber(locale, epoch)}</span> : null}
        </span>
      </div>
      <span className="settings-device-meta">{meta}</span>
      <span className="settings-conn-time">{device.lastSeenLabel}</span>
      <span className="settings-conn-action">
        {onHandoff === undefined ? null : <Button size="sm" onClick={onHandoff}>{copy.handoff}</Button>}
        {busy ? <RefreshCwIcon size={14} className="settings-muted gd-spin" /> : null}
      </span>
    </div>
  );
}
