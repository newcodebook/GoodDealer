import {
  normalizeProviderRuntimeErrorCode,
  type DomainProviderRole,
  type ImplementedProviderPlatform,
  type LaunchPlatformKind,
  type ProviderConnectionRecord,
  type ProviderConnectionsPort,
  type ProviderConnectionStatusResponse,
  type ProviderRuntimeErrorCode,
} from "@gooddealer/client-core";
import { formatDate, formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  MetricStrip,
  RefreshCwIcon,
  StatusDot,
  Tabs,
  Tag,
  Toolbar,
} from "@gooddealer/ui";
import { useCallback, useEffect, useState } from "react";

import {
  ConnectPrepareDialog,
  type ConnectDialogOutcome,
  type ConnectDialogStage,
  type ConnectPrepareSubmit,
} from "./connect-prepare-dialog";
import {
  launchPlatformCatalog,
  type PlatformCatalogEntry,
  type PlatformCategoryFilter,
} from "./platform-catalog";
import "./connections-hub.css";

export interface ConnectionsHubProps {
  readonly locale: Locale;
  readonly writable: boolean;
  readonly providerConnections: ProviderConnectionsPort;
  readonly revision?: number;
  readonly onChanged: () => void;
  readonly onRunOnboarding?: () => void;
}

type ModalTarget =
  | { readonly mode: "connect"; readonly platform: LaunchPlatformKind }
  | {
      readonly mode: "rotate";
      readonly platform: LaunchPlatformKind;
      readonly connectionId: string;
      readonly displayLabel: string;
    };

function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) =>
    String(values[key] ?? match),
  );
}

function roleLabel(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  role: DomainProviderRole,
): string {
  switch (role) {
    case "registrar":
      return copy.roleRegistrarShort;
    case "dns":
      return copy.roleDnsShort;
    case "marketplace":
      return copy.roleMarketplaceShort;
    case "acquisition":
      return copy.roleAcquisitionShort;
  }
}

function validationTone(
  record: ProviderConnectionRecord,
): "success" | "warning" | "danger" | "neutral" {
  if (record.lifecycleStatus === "revoked" || record.lifecycleStatus === "deleted") {
    return "neutral";
  }
  if (record.lifecycleStatus === "invalid" || record.validationStatus === "invalid") {
    return "danger";
  }
  if (record.validationStatus === "valid" && record.credentialUseState === "active") {
    return "success";
  }
  return "warning";
}

function validationText(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  record: ProviderConnectionRecord,
): string {
  if (record.lifecycleStatus === "revoked") return copy.afternicRevoked;
  if (record.validationStatus === "valid") return copy.connected;
  if (record.validationStatus === "insufficient_scope") return copy.reauthorizationRequired;
  if (record.validationStatus === "invalid") return copy.notVerified;
  return copy.verifying;
}

function describeRuntimeError(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  code: ProviderRuntimeErrorCode | null,
): string {
  switch (code) {
    case "credential_account_mismatch":
      return copy.rotateMismatchError;
    case "credential_rejected":
      return copy.connectPrepFailedSummary;
    case "insufficient_scope":
      return copy.reauthorizationRequired;
    case "capture_cancelled":
      return copy.connectPrepFailedSummary;
    default:
      return copy.platformsActionFailed;
  }
}

function laneLabel(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  laneState: ProviderConnectionStatusResponse["laneState"],
): string {
  switch (laneState) {
    case "ready":
      return copy.laneStatusReady;
    case "busy":
      return copy.laneStatusBusy;
    case "blocked":
      return copy.laneStatusBlocked;
    default:
      return copy.statusLoading;
  }
}

/**
 * Unified Providers Hub (ADR-0036): one card per platform, unified multi-role connections,
 * granted capability chips, in-place credential rotation (`credentialGeneration`), refresh, and revoke.
 */
export function ConnectionsHub({
  locale,
  writable,
  providerConnections,
  revision,
  onChanged,
  onRunOnboarding,
}: ConnectionsHubProps) {
  const copy = getPresentationCopy(locale, "settings");
  const [filter, setFilter] = useState<PlatformCategoryFilter>("all");
  const [statusData, setStatusData] = useState<ProviderConnectionStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [modalTarget, setModalTarget] = useState<ModalTarget | null>(null);
  const [modalStage, setModalStage] = useState<ConnectDialogStage>("prepare");
  const [modalOutcome, setModalOutcome] = useState<ConnectDialogOutcome | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<ProviderConnectionRecord | null>(null);
  const [purgeSecret, setPurgeSecret] = useState(true);

  const loadStatus = useCallback(async () => {
    try {
      const next = await providerConnections.status();
      setStatusData(next);
      setErrorBanner(null);
    } catch {
      setErrorBanner(copy.platformsActionFailed);
    } finally {
      setLoading(false);
    }
  }, [providerConnections, copy.platformsActionFailed]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, revision]);

  useEffect(() => {
    if (loading || (statusData?.laneState !== "recovering" && statusData?.laneState !== "busy")) {
      return undefined;
    }
    const timer = globalThis.setInterval(() => {
      void loadStatus();
    }, 1500);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, [loading, statusData?.laneState, loadStatus]);

  const connections = statusData?.connections ?? [];
  const activeConnections = connections.filter(
    (item) => item.lifecycleStatus !== "revoked" && item.lifecycleStatus !== "deleted",
  );
  const activePlatformCount = new Set(activeConnections.map((item) => item.platform)).size;
  const supportedPlatformCount = launchPlatformCatalog.filter((entry) => entry.implemented).length;
  const laneReady = statusData?.laneState === "ready";

  const openConnectModal = (platform: LaunchPlatformKind) => {
    setModalTarget({ mode: "connect", platform });
    setModalStage("prepare");
    setModalOutcome(null);
  };

  const openRotateModal = (record: ProviderConnectionRecord) => {
    setModalTarget({
      mode: "rotate",
      platform: record.platform,
      connectionId: record.connectionId,
      displayLabel: record.displayLabel,
    });
    setModalStage("prepare");
    setModalOutcome(null);
  };

  const handleModalSubmit = async (request: ConnectPrepareSubmit) => {
    setModalStage("working");
    setModalOutcome(null);
    try {
      const record =
        request.mode === "rotate" && request.connectionId
          ? await providerConnections.rotate({
              connectionId: request.connectionId,
              displayLabel: request.displayLabel,
            })
          : await providerConnections.connect({
              platform: request.platform as ImplementedProviderPlatform,
              displayLabel: request.displayLabel,
            });
      setModalOutcome({
        succeeded: true,
        summary: fill(copy.credentialGenerationBadge, { gen: record.credentialGeneration }),
        roleBadges: record.roles.map((role) => ({
          label: roleLabel(copy, role),
          tone: "success",
        })),
        detail: record.grantedCapabilities.join(" · "),
      });
      setModalStage("result");
      onChanged();
      void loadStatus();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setModalOutcome({
        succeeded: false,
        summary: describeRuntimeError(copy, code),
      });
      setModalStage("result");
    }
  };

  const handleRefreshAll = async () => {
    setBusyKey("refresh-all");
    setErrorBanner(null);
    try {
      await providerConnections.refresh({});
      onChanged();
      await loadStatus();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setErrorBanner(describeRuntimeError(copy, code));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRefreshOne = async (connectionId: string) => {
    setBusyKey(`refresh:${connectionId}`);
    setErrorBanner(null);
    try {
      await providerConnections.refresh({ connectionId });
      onChanged();
      await loadStatus();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setErrorBanner(describeRuntimeError(copy, code));
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setBusyKey(`revoke:${target.connectionId}`);
    setErrorBanner(null);
    try {
      await providerConnections.revoke({
        connectionId: target.connectionId,
        purgeSecret,
      });
      setRevokeTarget(null);
      onChanged();
      await loadStatus();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setErrorBanner(describeRuntimeError(copy, code));
      setRevokeTarget(null);
    } finally {
      setBusyKey(null);
    }
  };

  const filteredEntries = launchPlatformCatalog.filter(
    (entry) => filter === "all" || entry.productRoles.includes(filter),
  );

  const sortedEntries: readonly PlatformCatalogEntry[] = [
    ...filteredEntries.filter((entry) =>
      activeConnections.some((item) => item.platform === entry.platform),
    ),
    ...filteredEntries.filter(
      (entry) =>
        entry.implemented && !activeConnections.some((item) => item.platform === entry.platform),
    ),
    ...filteredEntries.filter((entry) => !entry.implemented),
  ];

  const categories: readonly { readonly id: PlatformCategoryFilter; readonly label: string }[] = [
    { id: "all", label: copy.filterAll },
    { id: "registrar", label: copy.filterRegistrar },
    { id: "dns", label: copy.filterDns },
    { id: "marketplace", label: copy.filterMarketplace },
    { id: "acquisition", label: copy.filterAcquisition },
  ];

  return (
    <section className="conn-hub" aria-label={copy.platformsTitle}>
      <MetricStrip
        metrics={[
          {
            label: copy.platformsMetricAccounts,
            value: formatNumber(locale, activeConnections.length),
          },
          {
            label: copy.platformsMetricPlatforms,
            value: formatNumber(locale, activePlatformCount),
          },
          {
            label: copy.platformsMetricSupported,
            value: formatNumber(locale, supportedPlatformCount),
          },
          {
            label: copy.laneStatusLabel,
            value: statusData ? laneLabel(copy, statusData.laneState) : copy.statusLoading,
            mono: false,
            tone: laneReady ? "success" : "muted",
          },
        ]}
      />

      <Toolbar
        region
        label={copy.platformsTitle}
        left={(
          <Tabs
            borderless
            active={filter}
            onChange={(key) => {
              const next = categories.find((category) => category.id === key);
              if (next !== undefined) setFilter(next.id);
            }}
            items={categories.map((category) => ({
              key: category.id,
              label: category.label,
              count: launchPlatformCatalog.filter((entry) => category.id === "all" || entry.productRoles.includes(category.id)).length,
            }))}
          />
        )}
        right={<>
          {writable && activeConnections.length > 0 ? (
            <Button
              type="button"
              size="sm"
              disabled={!laneReady || busyKey !== null}
              onClick={() => void handleRefreshAll()}
            >
              <RefreshCwIcon size={13} className={busyKey === "refresh-all" ? "gd-spin-icon" : undefined} />
              {copy.providerRefreshAll}
            </Button>
          ) : null}
          {writable && onRunOnboarding ? (
            <Button type="button" size="sm" onClick={onRunOnboarding}>
              {copy.rerunOnboarding}
            </Button>
          ) : null}
        </>}
      />

      {!writable ? <Banner tone="neutral" title={copy.connectionReadOnlyNotice} /> : null}
      {errorBanner ? <Banner tone="warning" title={errorBanner} /> : null}
      {loading ? <p className="gd-t-meta">{copy.statusLoading}</p> : null}

      <div className="platform-channel-list">
        {sortedEntries.map((entry) => {
          const platformAccounts = connections.filter(
            (item) => item.platform === entry.platform && item.lifecycleStatus !== "deleted",
          );
          const hasActive = platformAccounts.some((item) => item.lifecycleStatus !== "revoked");
          return (
            <article
              key={entry.platform}
              className={`platform-channel${hasActive ? " platform-channel--active" : ""}${entry.implemented ? "" : " platform-channel--planned"}`}
            >
              <div className="platform-channel-head">
                <div className="platform-channel-id">
                  <span className="platform-channel-mark">
                    {entry.displayName.slice(0, 2).toUpperCase()}
                  </span>
                  <div className="platform-channel-meta">
                    <strong className="platform-channel-name">{entry.displayName}</strong>
                    <div className="platform-channel-tags">
                      {entry.productRoles.map((role) => (
                        <Tag key={role}>{roleLabel(copy, role)}</Tag>
                      ))}
                      {!entry.implemented ? (
                        <Badge mono={false}>{copy.platformsPlannedBadge}</Badge>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className="platform-channel-head-actions">
                  {entry.implemented && writable ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyKey !== null || !laneReady}
                      aria-label={fill(copy.platformsAddAccountAria, { platform: entry.displayName })}
                      onClick={() => openConnectModal(entry.platform)}
                    >
                      {hasActive ? copy.platformsAddAccount : copy.connectAction}
                    </Button>
                  ) : null}
                </div>
              </div>

              {platformAccounts.length > 0 ? (
                <div className="platform-channel-accounts">
                  {platformAccounts.map((account) => {
                    const isRevoked = account.lifecycleStatus === "revoked";
                    const refreshing = busyKey === `refresh:${account.connectionId}`;
                    return (
                      <div key={account.connectionId} className="platform-account-row">
                        <div className="platform-account-top">
                          <div className="platform-account-id">
                            <StatusDot
                              kind={validationTone(account)}
                              pulse={account.credentialUseState === "rotating"}
                            />
                            <span className="platform-account-name">{account.displayLabel}</span>
                            <Badge tone={validationTone(account)} mono={false}>
                              {validationText(copy, account)}
                            </Badge>
                            <Badge tone="neutral" mono>
                              {fill(copy.credentialGenerationBadge, {
                                gen: account.credentialGeneration,
                              })}
                            </Badge>
                          </div>

                          {writable && !isRevoked ? (
                            <div className="platform-account-actions">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={!laneReady || busyKey !== null}
                                onClick={() => void handleRefreshOne(account.connectionId)}
                              >
                                <RefreshCwIcon size={12} className={refreshing ? "gd-spin-icon" : undefined} />
                                {copy.providerRefreshAction}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={!laneReady || busyKey !== null}
                                onClick={() => openRotateModal(account)}
                              >
                                {copy.rotateCredentialAction}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="danger-quiet"
                                disabled={busyKey !== null}
                                onClick={() => {
                                  setPurgeSecret(true);
                                  setRevokeTarget(account);
                                }}
                              >
                                {copy.disconnectAction}
                              </Button>
                            </div>
                          ) : null}
                        </div>

                        <div className="platform-account-meta">
                          {account.grantedCapabilities.length === 0 ? null : <span>{copy.providerCapabilitiesLabel}</span>}
                          {account.grantedCapabilities.map((cap) => (
                            <Tag key={cap}>{cap}</Tag>
                          ))}
                          {account.lastValidatedAt ? (
                            <span className="conn-hub-time">
                              {formatDate(locale, Date.parse(account.lastValidatedAt), { dateStyle: "short", timeStyle: "short" })}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="platform-channel-empty">
                  <span className="platform-channel-empty-note">{copy[entry.caveatKey]}</span>
                  <span className="platform-channel-empty-count">
                    {entry.implemented
                      ? fill(copy.implementedCapabilitiesCount, { count: entry.implementedCount })
                      : fill(copy.plannedCapabilitiesCount, {
                          count: entry.officialPendingCount + entry.privatePlannedCount,
                        })}
                  </span>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <ConnectPrepareDialog
        locale={locale}
        platform={modalTarget?.platform ?? null}
        mode={modalTarget?.mode ?? "connect"}
        connectionId={modalTarget?.mode === "rotate" ? modalTarget.connectionId : null}
        initialDisplayLabel={modalTarget?.mode === "rotate" ? modalTarget.displayLabel : ""}
        stage={modalStage}
        outcome={modalOutcome}
        onSubmit={(req) => void handleModalSubmit(req)}
        onRetry={() => {
          setModalStage("prepare");
          setModalOutcome(null);
        }}
        onClose={() => setModalTarget(null)}
      />

      <Dialog
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        title={
          revokeTarget
            ? fill(copy.disconnectConfirmTitle, { name: revokeTarget.displayLabel })
            : ""
        }
        width={480}
        closeLabel={copy.cancel}
        footer={
          revokeTarget ? (
            <>
              <Button type="button" onClick={() => setRevokeTarget(null)}>
                {copy.cancel}
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={busyKey !== null}
                onClick={() => void handleConfirmRevoke()}
              >
                {copy.disconnectConfirmAction}
              </Button>
            </>
          ) : null
        }
      >
        {revokeTarget ? (
          <div className="conn-prep">
            <p className="gd-t-body-2">
              {revokeTarget.platform === "spaceship"
                ? copy.disconnectConfirmSpaceshipBody
                : revokeTarget.platform === "cloudflare"
                  ? copy.disconnectConfirmCloudflareBody
                  : copy.disconnectConfirmBody}
            </p>
            <Checkbox
              checked={purgeSecret}
              onChange={(event) => setPurgeSecret(event.currentTarget.checked)}
              label={copy.purgeSecretCheckbox}
            />
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}
