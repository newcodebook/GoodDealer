import { historyEntryLimit, launchPlatformNames, localHistoryDay, parseAssetLibraryQuery, projectManualTaskInbox, type ImplementedProviderPlatform, type ManualTasksRead, type OpenManualTaskRecord, projectBatchOperationList, projectOperationHistory, type HistoryRead, projectDnsHealthViewModel, projectRenewalDeskViewModel, projectSalesDeskViewModel, type RenewalsRead, type AssetLibraryRow, type AssetLibraryViewModel, type SettingsStorageIntegrity, type StorageRepairKind, type CanonicalDomainName, type ConflictResolutionChoice, type DomainDetailViewModel, type ListingRowActionView, type ListingView } from "@gooddealer/client-core";
import { defaultLocale, formatDate, getCapabilityCopy, getPresentationCopy, supportedLocales, type Locale } from "@gooddealer/i18n";
import { AlertTriangleIcon, Banner, Button, EmptyState, CoinsIcon, GlobeIcon, HistoryIcon, InboxIcon, KeyRoundIcon, ListChecksIcon, Panel, ReceiptIcon, RefreshCwIcon, SettingsIcon, ShieldIcon, Skeleton, type ToastItem } from "@gooddealer/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DesktopShell, type DesktopShellStatus, type ShellNavigationItem, type ShellNavigationSection, type ShellWindowFrame } from "../app-shell";
import { AssetLibrary, assetLibraryShortcuts, DomainDetail, ListingRepriceDialog, SwitchDnsModal, type AssetLibraryPresentation, type DomainDetailPresentation, type DomainDetailSections, type DomainHistoryEntry, type RepriceScope } from "../features/portfolio";
import { DnsVerification } from "../features/dns";
import { SalesDesk } from "../features/marketplace";
import { BatchList, listingActionPrefill, workflowPlanTitle, WorkflowProgressDrawer, WorkflowWorkbench, type ListingActionPrefill } from "../features/operations/batch-operations";
import { ManualTaskInbox } from "../features/operations/manual-tasks";
import { OperationHistory } from "../features/operations/operation-history";
import { manualTaskCapabilityLabel } from "../features/operations/workflow-labels";
import { RenewalDesk, type RenewalListView } from "../features/registration";
import { ConnectionsHub } from "../features/connections";
import { DeviceDirectoryPanel, SettingsPanel } from "../features/settings";
import { ConflictCenter, presentConflictCenter } from "../features/sync/conflict-center";
import { createAppRoute, type AppRoute, type AppRouteId, type DefaultAppRouteId } from "./app-route";
import type { DesktopPresentation } from "./desktop-presentation";
import { DesktopRouter } from "./desktop-router";
import { recoverHostPage, useHostRouteRead, type HostPage, type HostRouteReadState } from "./host-route-read";
import { useLocalHistoryDay } from "./local-history-day";
import { HostRouteStatus, type HostRouteStatusCopy } from "./host-route-status";
import {
  addDomainAsset,
  createPortfolioMutationController,
  createPortfolioReadController,
  presentAssetLibraryRead,
  presentDomainDetailReadError,
  presentPortfolioReadError,
} from "./portfolio-controllers";
import { getAppRouteLabel } from "./route-registry";
import {
  readAuthoritativeWorkspacePublication,
  resolveConflictAndReadWorkspace,
  type AuthoritativeWorkspacePorts,
  type AuthoritativeWorkspacePublication,
} from "./workspace-publication";

type WorkspacePresentation = Extract<DesktopPresentation, { readonly view: "workspace" }>;

export interface WorkspaceViewProps {
  readonly locale: Locale;
  readonly presentation: WorkspacePresentation;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly windowFrame: ShellWindowFrame;
  /** Publishes a generation-stable workspace read; the app root owns the authoritative copy. */
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onRefresh: () => void;
  readonly onBackgroundSync?: (() => void) | undefined;
  readonly refreshing?: boolean;
  readonly onLocaleChange: (locale: Locale) => void;
  /**
   * Re-enters onboarding, where Cloudflare is connected or revoked under the Host's gates. Settings
   * offers it only while the presentation is writable; the app root checks again before entering.
   */
  readonly onRunOnboarding?: () => void;
  readonly onOpenBackup?: () => void;
}

const windowSize = 25;
/** Every chord starts with "G"; the map holds the second key. */
const routeChordKey: Readonly<Partial<Record<AppRouteId, string>>> = {
  "portfolio.list": "D",
  "sales.desk": "S",
  platforms: "P",
  "dns.health": "N",
  "operations.batch": "B",
  "sync.conflicts": "C",
  "operations.manualTasks": "M",
  "operations.history": "H",
};

function routeShortcut(id: string): { readonly shortcut?: readonly string[] } {
  const key = routeChordKey[id as AppRouteId];
  return key === undefined ? {} : { shortcut: ["G", key] };
}

/**
 * Production workspace: the shell, rail, and the routes whose Host reads exist. Write affordances
 * are passed only when the adjudicated presentation is writable, so a read-only surface cannot
 * reach a mutation even if a feature would otherwise render the control.
 */
export function WorkspaceView({ locale, presentation, ports, windowFrame, onPublication, onRefresh, onBackgroundSync, refreshing = false, onLocaleChange, onRunOnboarding, onOpenBackup }: WorkspaceViewProps) {
  const backgroundSync = onBackgroundSync ?? onRefresh;
  const shellCopy = getPresentationCopy(locale, "shell");
  const settingsCopy = getPresentationCopy(locale, "settings");
  const runtimeCopy = getCapabilityCopy(locale, "runtimeMode");
  const nextLocale = supportedLocales.find((candidate) => candidate !== locale) ?? defaultLocale;
  const { surface, publication, readOnly } = presentation;
  const [route, setRoute] = useState<AppRoute>(createAppRoute(surface.defaultRouteId));
  const [detailReturnRoute, setDetailReturnRoute] = useState<DefaultAppRouteId>("portfolio.list");
  const [actionFailed, setActionFailed] = useState(false);
  // Set only by a sales-desk row action; rail navigation opens the batch page without one.
  const [prefill, setPrefill] = useState<ListingActionPrefill | null>(null);
  const [batchSeed, setBatchSeed] = useState<{ readonly domains: readonly string[]; readonly intent?: "create" | "update" | "switch_dns"; readonly seq: number } | null>(null);
  // A sales row's price change opens that domain's detail with the price editor on its market.
  const [detailReprice, setDetailReprice] = useState<{ readonly domainId: string; readonly marketplace: string } | null>(null);
  const [commandQuery, setCommandQuery] = useState("");
  const [searchedDomains, setSearchedDomains] = useState<readonly AssetLibraryRow[]>([]);
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const prevReadGenRef = useRef(publication.status.readGeneration);
  const toastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const pendingConflicts = publication.conflicts.conflicts.filter(
    (item) => item.status === "pending" || item.status === "review_stale",
  ).length;

  useEffect(() => {
    if (prevReadGenRef.current !== publication.status.readGeneration) {
      prevReadGenRef.current = publication.status.readGeneration;
      setWorkspaceRevision((value) => value + 1);
    }
  }, [publication.status.readGeneration]);

  useEffect(() => {
    const listen = ports.business?.onWorkspaceUpdated;
    if (listen === undefined) return undefined;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen(() => {
      if (active) setWorkspaceRevision((value) => value + 1);
    }).then((dispose) => {
      if (active) unlisten = dispose;
      else dispose();
    }).catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, [ports.business]);

  useEffect(() => () => {
    for (const timer of toastTimersRef.current) clearTimeout(timer);
    toastTimersRef.current.clear();
  }, []);

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  };

  const pushToast = (toast: Omit<ToastItem, "id">) => {
    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...toast, id }].slice(-3));
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(timer);
      dismissToast(id);
    }, 4200);
    toastTimersRef.current.add(timer);
  };

  useEffect(() => {
    const trimmed = commandQuery.trim();
    if (trimmed === "") {
      setSearchedDomains([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      let normalized: string;
      try {
        normalized = parseAssetLibraryQuery(trimmed);
      } catch {
        setSearchedDomains([]);
        return;
      }
      void ports.portfolio.loadAssetLibrary({ startIndex: 0, size: 8, query: normalized }).then(
        (view) => { if (!cancelled) setSearchedDomains(view.window.rows); },
        () => { if (!cancelled) setSearchedDomains([]); },
      );
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [commandQuery, ports.portfolio]);

  const navigation = useMemo((): readonly ShellNavigationSection[] => {
    const has = (id: AppRouteId) => surface.availableRouteIds.includes(id);
    const assets = [
      ...(has("portfolio.list") ? [{ id: "portfolio.list", label: shellCopy.assetLibrary, icon: <GlobeIcon /> }] : []),
      ...(has("sales.desk") ? [{ id: "sales.desk", label: shellCopy.sales, icon: <CoinsIcon /> }] : []),
      ...(has("platforms") ? [{ id: "platforms", label: shellCopy.platforms, icon: <KeyRoundIcon /> }] : []),
    ];
    const execution = [
      ...(has("dns.health") ? [{ id: "dns.health", label: shellCopy.dns, icon: <ShieldIcon /> }] : []),
      ...(has("operations.batch") ? [{ id: "operations.batch", label: shellCopy.batches, icon: <ListChecksIcon /> }] : []),
      ...(has("sync.conflicts")
        ? [{ id: "sync.conflicts", label: shellCopy.conflicts, icon: <AlertTriangleIcon />, ...(pendingConflicts > 0 ? { count: pendingConflicts, tone: "danger" as const } : {}) }]
        : []),
      ...(has("operations.manualTasks") ? [{ id: "operations.manualTasks", label: shellCopy.manualTasks, icon: <InboxIcon /> }] : []),
      ...(has("operations.history") ? [{ id: "operations.history", label: shellCopy.history, icon: <HistoryIcon /> }] : []),
    ];
    const withShortcuts = (items: readonly ShellNavigationItem[]) => items.map((item) => ({ ...item, ...routeShortcut(item.id) }));
    return [
      ...(assets.length === 0 ? [] : [{ id: "assets", label: shellCopy.assets, items: withShortcuts(assets) }]),
      ...(execution.length === 0 ? [] : [{ id: "execution", label: shellCopy.execution, items: withShortcuts(execution) }]),
      ...(has("settings") ? [{ id: "preferences", placement: "end" as const, items: [{ id: "settings", label: shellCopy.settings, icon: <SettingsIcon /> }] }] : []),
    ];
  }, [surface.availableRouteIds, pendingConflicts, shellCopy]);

  const commands = useMemo(
    () => {
      const domainCandidates = commandQuery.trim() === ""
        ? publication.portfolio.window.rows.slice(0, 6)
        : (searchedDomains.length > 0 ? searchedDomains : publication.portfolio.window.rows).slice(0, 8);
      const domainCommands = domainCandidates.map((row) => ({
        id: `domain:${row.id}`,
        label: row.domain,
        textValue: `${row.domain} ${row.registrar ?? ""} ${row.tags.join(" ")}`,
        icon: <GlobeIcon />,
        group: shellCopy.commandGroupDomains,
        ...(row.registrar === null ? {} : { meta: row.registrar }),
      }));
      const quickActions = [
        { id: "action:refresh", label: shellCopy.commandRefreshData, icon: <RefreshCwIcon />, group: shellCopy.commandGroupActions },
        { id: "action:locale", label: shellCopy.commandSwitchLocale, icon: <SettingsIcon />, group: shellCopy.commandGroupActions, meta: nextLocale === defaultLocale ? settingsCopy.simplifiedChinese : settingsCopy.englishLanguage },
        ...(pendingConflicts > 0 && surface.availableRouteIds.includes("sync.conflicts")
          ? [{ id: "action:conflicts", label: shellCopy.commandOpenConflicts, icon: <AlertTriangleIcon />, group: shellCopy.commandGroupActions }]
          : []),
        ...(surface.availableRouteIds.includes("renewals.desk")
          ? [{ id: "action:renewals", label: shellCopy.commandOpenRenewals, icon: <ReceiptIcon />, group: shellCopy.commandGroupActions }]
          : []),
        ...(onOpenBackup === undefined
          ? []
          : [{ id: "action:backup", label: shellCopy.openBackup, icon: <SettingsIcon />, group: shellCopy.commandGroupActions }]),
      ];
      const navCommands = navigation.flatMap((section) =>
        section.items.flatMap((item) => {
          return [
            {
              id: item.id,
              label: item.label,
              icon: item.icon,
              group: section.label ?? shellCopy.commandGroupNavigation,
              ...(item.shortcut === undefined ? {} : { shortcut: item.shortcut }),
            },
            ...(item.id === "portfolio.list" && surface.availableRouteIds.includes("renewals.desk")
              ? [{ id: "renewals.desk", label: getAppRouteLabel(locale, "renewals.desk"), icon: <ReceiptIcon />, group: section.label ?? shellCopy.commandGroupNavigation }]
              : []),
          ];
        }),
      );
      return [...domainCommands, ...quickActions, ...navCommands];
    },
    [commandQuery, locale, navigation, nextLocale, onOpenBackup, pendingConflicts, publication.portfolio.window.rows, searchedDomains, settingsCopy.englishLanguage, settingsCopy.simplifiedChinese, shellCopy, surface.availableRouteIds],
  );

  const navigateTo = (id: string) => {
    setActionFailed(false);
    setPrefill(null);
    setBatchSeed(null);
    setDetailReturnRoute("portfolio.list");
    if (
      id === "portfolio.list" ||
      id === "renewals.desk" ||
      id === "sales.desk" ||
      id === "dns.health" ||
      id === "platforms" ||
      id === "operations.batch" ||
      id === "operations.manualTasks" ||
      id === "operations.history" ||
      id === "sync.conflicts" ||
      id === "settings"
    ) {
      setRoute(createAppRoute(id));
    }
  };
  const openAssetDetail = (domainId: string, returnTo: DefaultAppRouteId) => {
    setActionFailed(false);
    setDetailReturnRoute(returnTo);
    setRoute({ id: "portfolio.detail", domainId });
  };
  const handleCommand = (id: string) => {
    if (id === "action:refresh") {
      setActionFailed(false);
      onRefresh();
      return;
    }
    if (id === "action:locale") {
      onLocaleChange(nextLocale);
      return;
    }
    if (id === "action:conflicts") {
      navigateTo("sync.conflicts");
      return;
    }
    if (id === "action:renewals") {
      navigateTo("renewals.desk");
      return;
    }
    if (id === "action:backup") {
      onOpenBackup?.();
      return;
    }
    if (id.startsWith("domain:")) {
      openAssetDetail(id.slice("domain:".length), "portfolio.list");
      return;
    }
    navigateTo(id);
  };
  const shortcuts = useMemo(() => {
    const map: Record<string, () => void> = {};
    for (const [routeId, key] of Object.entries(routeChordKey)) {
      if (key !== undefined && surface.availableRouteIds.includes(routeId as AppRouteId)) {
        map[`g+${key.toLowerCase()}`] = () => navigateTo(routeId);
      }
    }
    return map;
  }, [surface.availableRouteIds]);

  const status: DesktopShellStatus = {
    sync: publication.sync,
    // Device metadata is read on demand in settings; the shell currently publishes only the workspace role.
    device: { name: shellCopy.device, role: surface.kind === "standby" ? "standby" : "active" },
    peerDevice: null,
    leaseEpoch: null,
    license: null,
    providerSummary: null,
  };
  // Detail preserves its originating nav section on the rail; renewals stay grouped under Domains.
  const navigationId = route.id === "portfolio.detail"
    ? (detailReturnRoute === "renewals.desk" ? "portfolio.list" : detailReturnRoute)
    : route.id === "renewals.desk"
      ? "portfolio.list"
      : route.id;
  const crumbTarget: DefaultAppRouteId | undefined = route.id === "renewals.desk"
    ? "portfolio.list"
    : route.id === "portfolio.detail"
      ? detailReturnRoute
      : undefined;
  const crumb = crumbTarget === undefined ? undefined : getAppRouteLabel(locale, crumbTarget);
  const onCrumbClick = crumbTarget === undefined ? undefined : () => setRoute(createAppRoute(crumbTarget));
  const banner = actionFailed ? (
    <Banner
      tone="danger"
      title={shellCopy.actionFailed}
      actions={<Button size="sm" variant="ghost" onClick={() => setActionFailed(false)}>{shellCopy.dismiss}</Button>}
    />
  ) : readOnly === "standby" ? (
    <Banner
      tone="sync"
      title={shellCopy.standby}
      {...(surface.availableRouteIds.includes("settings") && route.id !== "settings"
        ? { actions: <Button size="sm" variant="ghost" onClick={() => navigateTo("settings")}>{shellCopy.manageDevices}</Button> }
        : {})}
    >
      {shellCopy.standbyNotice}
    </Banner>
  ) : readOnly === "commercial" ? (
    <Banner
      tone="warning"
      title={runtimeCopy.commercialReadOnlyTitle}
      {...(onOpenBackup === undefined ? {} : { actions: <Button size="sm" variant="ghost" onClick={onOpenBackup}>{shellCopy.openBackup}</Button> })}
    >
      {runtimeCopy.commercialReadOnlyNotice}
    </Banner>
  ) : undefined;
  const reportFailure = () => {
    setActionFailed(true);
    onRefresh();
  };

  return (
    <DesktopShell
      locale={locale}
      title={getAppRouteLabel(locale, route.id)}
      {...(crumb === undefined ? {} : { crumb })}
      {...(onCrumbClick === undefined ? {} : { onCrumbClick })}
      navigation={navigation}
      activeNavigationId={navigationId}
      onNavigate={navigateTo}
      commands={commands}
      commandQuery={commandQuery}
      onCommandQueryChange={setCommandQuery}
      onCommand={handleCommand}
      shortcuts={shortcuts}
      {...(route.id === "portfolio.list" ? { pageShortcuts: assetLibraryShortcuts(locale) } : {})}
      toasts={toasts}
      onDismissToast={dismissToast}
      status={status}
      windowFrame={windowFrame}
      refreshing={refreshing}
      onRefresh={() => { setActionFailed(false); onRefresh(); }}
      {...(banner === undefined ? {} : { banner })}
    >
      <DesktopRouter
        surface={surface}
        requestedRoute={route}
        renderUnavailable={() => null}
        routeRenderers={{
          "portfolio.list": () => (
            <AssetLibraryRoute
              locale={locale}
              ports={ports}
              initial={publication.portfolio}
              readGeneration={publication.status.readGeneration}
              onStale={backgroundSync}
              writable={readOnly === null}
              onOpenAsset={(domainId) => openAssetDetail(domainId, "portfolio.list")}
              onRenew={surface.availableRouteIds.includes("renewals.desk") ? () => navigateTo("renewals.desk") : undefined}
              onOpenSales={surface.availableRouteIds.includes("sales.desk") ? () => navigateTo("sales.desk") : undefined}
              onOpenConflicts={surface.availableRouteIds.includes("sync.conflicts") ? () => navigateTo("sync.conflicts") : undefined}
              onOpenPlatforms={surface.availableRouteIds.includes("platforms") ? () => navigateTo("platforms") : undefined}
              onCreatePlan={readOnly === null && surface.availableRouteIds.includes("operations.batch") ? (ids) => {
                setActionFailed(false);
                setPrefill(null);
                setBatchSeed((prev) => ({ domains: [...ids], seq: (prev?.seq ?? 0) + 1 }));
                setRoute(createAppRoute("operations.batch"));
              } : undefined}
              onSwitchDns={readOnly === null && surface.availableRouteIds.includes("operations.batch") ? (ids) => {
                setActionFailed(false);
                setPrefill(null);
                setBatchSeed((prev) => ({ domains: [...ids], intent: "switch_dns", seq: (prev?.seq ?? 0) + 1 }));
                setRoute(createAppRoute("operations.batch"));
              } : undefined}
              onPublication={onPublication}
              onNotify={pushToast}
              onFailure={reportFailure}
            />
          ),
          "portfolio.detail": (current) => current.id !== "portfolio.detail" ? null : (
            <DomainDetailRoute
              key={current.domainId}
              locale={locale}
              ports={ports}
              entityId={current.domainId}
              readGeneration={publication.status.readGeneration}
              revision={workspaceRevision}
              onStale={backgroundSync}
              writable={readOnly === null}
              backLabel={getAppRouteLabel(locale, detailReturnRoute)}
              onBack={() => setRoute(createAppRoute(detailReturnRoute))}
              onOpenConflicts={surface.availableRouteIds.includes("sync.conflicts") ? () => navigateTo("sync.conflicts") : undefined}
              repriceMarketplace={detailReprice?.domainId === current.domainId ? detailReprice.marketplace : null}
              onRepriceOpened={() => setDetailReprice(null)}
              onJumpBatch={readOnly === null && surface.availableRouteIds.includes("operations.batch") ? (target) => {
                setActionFailed(false);
                if ("prefill" in target) {
                  setBatchSeed(null);
                  setPrefill({ ...target.prefill, seq: (prefill?.seq ?? 0) + 1 });
                } else {
                  setPrefill(null);
                  setBatchSeed((prev) => ({
                    domains: [...target.batchSeed],
                    ...(target.intent === undefined ? {} : { intent: target.intent }),
                    seq: (prev?.seq ?? 0) + 1,
                  }));
                }
                setRoute(createAppRoute("operations.batch"));
              } : undefined}
              onPublication={onPublication}
              onNotify={pushToast}
              onFailure={reportFailure}
            />
          ),
          "renewals.desk": () => (
            <RenewalsRoute
              locale={locale}
              ports={ports}
              readGeneration={publication.status.readGeneration}
              onStale={backgroundSync}
              onBack={() => navigateTo("portfolio.list")}
              onOpenAsset={(domain) => openAssetDetail(domain, "renewals.desk")}
            />
          ),
          "sales.desk": () => (
            <SalesRoute
              locale={locale}
              ports={ports}
              readGeneration={publication.status.readGeneration}
              onStale={backgroundSync}
              onOpenAsset={(domain) => openAssetDetail(domain, "sales.desk")}
              onOpenPlatforms={surface.availableRouteIds.includes("platforms") ? () => navigateTo("platforms") : undefined}
              onListingAction={readOnly !== null || !surface.availableRouteIds.includes("operations.batch") ? undefined : (listing, entry) => {
                // One domain's price is changed from its detail, for one market or all of them.
                if (entry.action === "change_price") {
                  setDetailReprice({ domainId: listing.domain, marketplace: entry.marketplace });
                  openAssetDetail(listing.domain, "sales.desk");
                  return;
                }
                const next = listingActionPrefill(listing, entry, (prefill?.seq ?? 0) + 1);
                if (next === null) return;
                setBatchSeed(null);
                setPrefill(next);
                setRoute(createAppRoute("operations.batch"));
              }}
            />
          ),
          "dns.health": () => (
            <DnsHealthRoute
              locale={locale}
              ports={ports}
              readGeneration={publication.status.readGeneration}
              revision={workspaceRevision}
              writable={readOnly === null}
              onStale={backgroundSync}
              onPublication={onPublication}
              onNotify={pushToast}
              onFailure={reportFailure}
              onOpenAsset={(domainId) => openAssetDetail(domainId, "dns.health")}
              onOpenPlatforms={surface.availableRouteIds.includes("platforms") ? () => navigateTo("platforms") : undefined}
            />
          ),
          platforms: () => (
            <PlatformsRoute
              locale={locale}
              ports={ports}
              writable={readOnly === null}
              revision={workspaceRevision}
              onChanged={backgroundSync}
              {...(readOnly === null && onRunOnboarding !== undefined ? { onRunOnboarding } : {})}
            />
          ),
          "operations.batch": () => (
            <BatchRoute
              locale={locale}
              ports={ports}
              readGeneration={publication.status.readGeneration}
              revision={workspaceRevision}
              onStale={backgroundSync}
              readOnly={readOnly !== null}
              prefill={prefill}
              batchSeed={prefill === null ? batchSeed : null}
            />
          ),
          "operations.manualTasks": () => (
            <ManualTasksRoute
              locale={locale}
              ports={ports}
              readGeneration={publication.status.readGeneration}
              revision={workspaceRevision}
              writable={readOnly === null}
              onStale={backgroundSync}
              onOpenAsset={(domain) => openAssetDetail(domain, "operations.manualTasks")}
            />
          ),
          "operations.history": () => (
            <HistoryRoute
              locale={locale}
              ports={ports}
              readGeneration={publication.status.readGeneration}
              onStale={backgroundSync}
              onOpenAsset={(domain) => openAssetDetail(domain, "operations.history")}
            />
          ),
          settings: () => (
            <SettingsRoute
              locale={locale}
              ports={ports}
              writable={readOnly === null}
              revisionBase={publication.sync?.appliedThroughServerRevision ?? null}
              onRepaired={onRefresh}
              onLocaleChange={onLocaleChange}
              {...(onOpenBackup === undefined ? {} : { onOpenBackup })}
            />
          ),
          "sync.conflicts": () => (
            <ConflictsRoute
              locale={locale}
              ports={ports}
              publication={publication}
              writable={readOnly === null}
              onPublication={onPublication}
              onRefresh={onRefresh}
              onNotify={pushToast}
              onFailure={reportFailure}
              onOpenAsset={(domain) => openAssetDetail(domain, "sync.conflicts")}
            />
          ),
        }}
      />
    </DesktopShell>
  );
}

function PlatformsRoute({ locale, ports, writable, revision, onChanged, onRunOnboarding }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly writable: boolean;
  readonly revision: number;
  readonly onChanged: () => void;
  readonly onRunOnboarding?: () => void;
}) {
  return (
    <ConnectionsHub
      locale={locale}
      writable={writable}
      providerConnections={ports.providerConnections}
      revision={revision}
      onChanged={onChanged}
      {...(onRunOnboarding === undefined ? {} : { onRunOnboarding })}
    />
  );
}

type SettingsState =
  | { readonly kind: "loading" }
  | {
    readonly kind: "ready";
    readonly storageIntegrity: SettingsStorageIntegrity;
    /** The generation the counts were read at; a repair is refused unless the Host is still there. */
    readonly readGeneration: number;
  }
  | { readonly kind: "failed" };

/**
 * Settings from the Host projection. Device metadata uses its own Cloud read. License,
 * pull cadence and build facts have no Host source yet, so the panel shows those as
 * unavailable instead of placeholder values.
 */
function SettingsRoute({ locale, ports, revisionBase, writable, onRepaired, onLocaleChange, onOpenBackup }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly revisionBase: number | null;
  readonly writable: boolean;
  /** A repair may advance the read generation, so the workspace publication is read again. */
  readonly onRepaired: () => void;
  readonly onLocaleChange: (locale: Locale) => void;
  readonly onOpenBackup?: () => void;
}) {
  const copy = getPresentationCopy(locale, "settings");
  const [state, setState] = useState<SettingsState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState((current) => current.kind === "ready" ? current : { kind: "loading" });
    ports.settings.loadSettings()
      .then((read) => {
        if (!cancelled) setState({ kind: "ready", storageIntegrity: read.storageIntegrity, readGeneration: read.readGeneration });
      })
      .catch(() => { if (!cancelled) setState({ kind: "failed" }); });
    return () => { cancelled = true; };
  }, [ports, attempt]);

  if (state.kind === "loading") {
    return (
      <div className="settings-loading" role="status" aria-busy="true" aria-label={copy.loading}>
        <Panel title={copy.generalPreferencesTitle}><Skeleton lines={2} /></Panel>
        <Panel title={copy.loading}><Skeleton lines={4} /></Panel>
      </div>
    );
  }
  const repairStoredRows = ports.settings.repairStoredRows;
  if (state.kind === "failed") {
    return (
      <EmptyState
        role="alert"
        tone="danger"
        icon={<AlertTriangleIcon size={18} />}
        title={copy.loadFailed}
        actions={<Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{copy.retryRead}</Button>}
      />
    );
  }
  return (
    <SettingsPanel
      locale={locale}
      initialSection="general"
      {...(onOpenBackup === undefined ? {} : {
        dataBackup: (
          <Panel title={copy.localBackupTitle}>
            <p className="gd-t-meta">{copy.localBackupHelp}</p>
            <div className="settings-row">
              <Button variant="secondary" onClick={onOpenBackup}>{getCapabilityCopy(locale, "recovery").portableTitle}</Button>
            </div>
          </Panel>
        ),
      })}
      devices={null}
      {...(ports.devices === undefined ? {} : { deviceManagement: <DeviceDirectoryPanel locale={locale} port={ports.devices} readOnly={!writable} {...(ports.deviceSwitch === undefined ? {} : { switchPort: ports.deviceSwitch })} {...(ports.targetBootstrap === undefined ? {} : { bootstrapPort: ports.targetBootstrap })} {...(ports.targetInstallation === undefined ? {} : { installationPort: ports.targetInstallation })} {...(ports.forcedTakeover === undefined ? {} : { forcedTakeoverPort: ports.forcedTakeover })} /> })}
      license="unavailable"
      sync={null}
      about={{ version: null, dataDirectory: null, revisionBase, storageIntegrity: state.storageIntegrity }}
      onLocaleChange={onLocaleChange}
      {...(writable && repairStoredRows !== undefined ? {
        // Either way the counts and the workspace are read again: a failed call may still have
        // committed and advanced the read generation.
        onRepairStoredRows: (repairKind: StorageRepairKind) => repairStoredRows.call(ports.settings, { schemaVersion: 1, expectedReadGeneration: state.readGeneration, repairKind })
          .then(() => { setAttempt((current) => current + 1); onRepaired(); }, (error: unknown) => { setAttempt((current) => current + 1); onRepaired(); throw error; }),
      } : {})}
    />
  );
}

const hostWindowSize = 200;

/**
 * General history remains a Host-generation projection. Afternic's concrete removal journey uses
 * its persisted opaque plan references; synthetic presentation row IDs never authorize an action.
 */
function BatchRoute({ locale, ports, readGeneration, revision, onStale, readOnly, prefill, batchSeed }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly revision: number;
  readonly onStale: () => void;
  readonly readOnly: boolean;
  /** The sales-desk row action that opened this route; its panel comes first, prefilled. */
  readonly prefill: ListingActionPrefill | null;
  /** Domains selected in Domains before jumping to Batch operations. */
  readonly batchSeed: { readonly domains: readonly string[]; readonly intent?: "create" | "update" | "switch_dns"; readonly seq: number } | null;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const { state, retry } = useHostRouteRead(
    ports.batches, (port, request) => port.loadBatchOperations(request), readGeneration, onStale,
    (windows) => projectBatchOperationList(windows, (row) => workflowPlanTitle(locale, { ...row, domainCount: row.targetCount })),
    // Titles are named in the current language while projecting, so a language change reads again.
    { windowSize: hostWindowSize, restartKey: locale },
  );
  const initialIntentKind = batchSeed?.intent === "create"
    ? ("publish_listings" as const)
    : batchSeed?.intent === "update"
      ? ("reprice_listings" as const)
      : batchSeed?.intent === "switch_dns"
        ? ("switch_dns_provider" as const)
        : undefined;
  return (
    <>
      <WorkflowWorkbench
        locale={locale}
        writable={!readOnly}
        workflows={ports.workflows}
        prefill={prefill}
        {...(batchSeed === null ? {} : { initialDomains: batchSeed.domains, initialSeq: batchSeed.seq })}
        {...(initialIntentKind === undefined ? {} : { initialIntentKind })}
        revision={revision}
        onChanged={onStale}
      />
      {state.kind === "ready"
        ? <BatchList locale={locale} jobs={state.value.items} creationAvailability={state.value.creationAvailability} />
        : <HostRouteStatus state={state} copy={copy} onRetry={retry} />}
    </>
  );
}

const keepWindows = <T,>(windows: readonly T[]): readonly T[] => windows;

/**
 * Reads every manual task window for one Host generation and merges open V2 workflow manual tasks.
 * Live rechecks ask the Host to re-observe the external platform before completing workflow steps.
 */
function ManualTasksRoute({ locale, ports, readGeneration, revision, writable, onStale, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly revision: number;
  readonly writable: boolean;
  readonly onStale: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const copy = getPresentationCopy(locale, "manualTaskInbox");
  const [selected, setSelected] = useState<string | null>(null);
  const [openWorkflowTasks, setOpenWorkflowTasks] = useState<readonly OpenManualTaskRecord[]>([]);
  const { state, retry } = useHostRouteRead(
    ports.manualTasks, (port, request) => port.loadManualTasks(request), readGeneration, onStale,
    keepWindows<ManualTasksRead>, { windowSize: hostWindowSize },
  );

  useEffect(() => {
    const workflows = ports.workflows;
    if (workflows === undefined) {
      setOpenWorkflowTasks([]);
      return undefined;
    }
    let active = true;
    void workflows.readStatus({ limit: 50 }).then(
      (res) => { if (active) setOpenWorkflowTasks(res.openManualTasks); },
      () => { if (active) setOpenWorkflowTasks([]); },
    );
    return () => { active = false; };
  }, [ports.workflows, readGeneration, revision]);

  const recheckWorkflowTask = writable && ports.workflows !== undefined
    ? async (taskId: string): Promise<boolean> => {
      const resolved = await ports.workflows.recheckManualTask(taskId);
      try {
        const next = await ports.workflows.readStatus({ limit: 50 });
        setOpenWorkflowTasks(next.openManualTasks);
      } catch {
        // Next revision or sync will refresh open workflow tasks.
      }
      onStale();
      return resolved;
    }
    : undefined;

  const view = useMemo(() => {
    if (state.kind !== "ready") return null;
    try {
      return projectManualTaskInbox(state.value, {
        reason: (platform, capability) => (platform === null ? copy.manualReasonUnbound : copy.manualReason.replace("{platform}", platform)).replace("{capability}", manualTaskCapabilityLabel(locale, capability)),
        completionCondition: copy.completionByObservation,
        noPlatform: copy.noPlatform,
        noAccount: "—",
      }, selected);
    } catch {
      return null;
    }
  }, [state, copy, locale, selected]);

  if (view !== null) {
    return (
      <ManualTaskInbox
        locale={locale}
        view={view}
        openWorkflowTasks={openWorkflowTasks}
        {...(recheckWorkflowTask === undefined ? {} : { onRecheckWorkflowTask: recheckWorkflowTask })}
        onSelect={setSelected}
        onOpenAsset={onOpenAsset}
      />
    );
  }
  return <HostRouteStatus state={state.kind === "loading" ? state : { kind: "failed" }} copy={copy} onRetry={retry} />;
}

/**
 * Reads the newest history windows for one Host generation, up to the view's entry limit. The
 * ledger gets no reversal or export callback: rollback needs a qualified Host command and export
 * has no Host source, so every Revision is read-only.
 */
function HistoryRoute({ locale, ports, readGeneration, onStale, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly onStale: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const copy = getPresentationCopy(locale, "operationHistory");
  const [selected, setSelected] = useState<string | null>(null);
  // Every window of one read asks for the same local day, and the read restarts with the next day
  // when this one ends, so "changes today" never mixes two days or keeps counting yesterday.
  const today = useLocalHistoryDay();
  const { state, retry } = useHostRouteRead(
    ports.history, (port, request) => port.loadHistory({ ...request, ...today }), readGeneration, onStale,
    keepWindows<HistoryRead>, { windowSize: hostWindowSize, rowLimit: historyEntryLimit, restartKey: today.todayFrom },
  );

  const view = useMemo(() => {
    if (state.kind !== "ready") return null;
    try {
      return projectOperationHistory(state.value, {
        create: copy.createAsset,
        edit: copy.editAsset,
        delete: copy.deleteAsset,
        actor: copy.localWorkspace,
        platform: copy.assetLibrary,
        empty: copy.emptyValue,
        fields: { note: copy.fieldNote, portfolioId: copy.fieldPortfolio, tags: copy.fieldTags, targetPrice: copy.fieldTargetPrice },
      }, selected);
    } catch {
      return null;
    }
  }, [state, copy, selected]);

  if (view !== null) return <OperationHistory locale={locale} view={view} onSelect={setSelected} onOpenAsset={onOpenAsset} />;
  return <HostRouteStatus state={state.kind === "loading" ? state : { kind: "failed" }} copy={copy} onRetry={retry} />;
}

function projectRenewalList(windows: readonly RenewalsRead[], pageSize: number): RenewalListView {
  const view = projectRenewalDeskViewModel(windows, pageSize);
  if (view.state !== "list") throw new TypeError("renewals project to the list state");
  return view;
}

/** Rows per renewal page until the person picks another size; within the Host's 200-row window. */
const renewalPageSize = 50;

/**
 * Reads one renewal page for one Host generation; the Host reports whole-desk counts with it, so
 * the desk never reads every window. The desk gets no selection, term, auto-renew or plan
 * callbacks: renewal quotes and registrar writes need capabilities that are not qualified yet, so
 * the plan is reported unavailable.
 */
function RenewalsRoute({ locale, ports, readGeneration, onStale, onBack, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly onStale: () => void;
  readonly onBack: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const copy = getPresentationCopy(locale, "renewalDesk");
  const [page, setPage] = useState({ startIndex: 0, size: renewalPageSize });
  const { state, retry } = useHostRouteRead(
    ports.renewals, (port, request) => port.loadRenewals(request), readGeneration, onStale,
    (windows) => projectRenewalList(windows, page.size), { windowSize: page.size, startIndex: page.startIndex, rowLimit: page.size },
  );
  const outcome = state.kind === "ready" ? { kind: "ready" as const, totalItems: state.value.page?.totalItems ?? 0 } : state;
  const recovered = recoverHostPage(page, outcome);
  useEffect(() => {
    if (recovered !== null) setPage(recovered);
  }, [recovered?.startIndex, recovered?.size]);
  // Another page keeps the desk mounted on the last page, marked busy, until it arrives.
  const shown = state.kind === "ready" ? state.value : state.previous;
  if (shown !== undefined) {
    return withReadFailure(state, copy, retry, <RenewalDesk locale={locale} view={shown} busy={state.kind === "loading"} onBack={onBack} onOpenAsset={onOpenAsset} onPageChange={(startIndex, size) => changeHostPage(state, page, { startIndex, size }, setPage, retry)} />);
  }
  return <HostRouteStatus state={state} copy={copy} onRetry={retry} />;
}

/**
 * A paged desk showing its last result. When the latest page, search or retry failed, the failure is
 * reported above that result instead of replacing it, so the desk and its search box stay mounted;
 * the stale rows sit under the failure, which says they are stale, until a retry or another read
 * succeeds.
 */
function withReadFailure(state: HostRouteReadState<unknown>, copy: HostRouteStatusCopy & { readonly staleResult: string }, retry: () => void, desk: ReactNode) {
  // The same element shape in every state, so reporting a failure never remounts the desk.
  return <>{state.kind === "failed" ? <HostRouteStatus state={state} copy={copy} onRetry={retry} staleNote={copy.staleResult} /> : null}{desk}</>;
}

/**
 * Moves a paged route to the page the person picked. After a failed read the pager shows the last
 * result, so the page that failed is not the highlighted one; picking it again would set the page
 * it already is and read nothing, so it retries instead of looking like a dead control.
 */
function changeHostPage(state: HostRouteReadState<unknown>, page: HostPage, next: HostPage, setPage: (page: HostPage) => void, retry: () => void) {
  if (state.kind === "failed" && next.startIndex === page.startIndex && next.size === page.size) retry();
  else setPage(next);
}

/** Listed domains per sales page until the person picks another size; within the Host's 200-row window. */
const salesPageSize = 50;

/**
 * Reads one page of listed domains for one Host generation; the Host merges each domain's markets
 * and reports workspace-wide metrics, so the desk never reads every window. Each row carries the
 * listing writes the Host admitted (ADR-0034); choosing one opens that platform's batch panel
 * prefilled. Offer and transfer writes have no qualified capability, so the desk gets no callback.
 */
function SalesRoute({ locale, ports, readGeneration, onStale, onOpenAsset, onOpenPlatforms, onListingAction }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly onStale: () => void;
  readonly onOpenAsset: (domain: string) => void;
  readonly onOpenPlatforms?: (() => void) | undefined;
  /** Absent while the workspace is read-only or batch operations are unavailable. */
  readonly onListingAction?: ((listing: ListingView, entry: ListingRowActionView) => void) | undefined;
}) {
  const copy = getPresentationCopy(locale, "salesDesk");
  const [page, setPage] = useState({ startIndex: 0, size: salesPageSize });
  const { state, retry } = useHostRouteRead(
    ports.sales, (port, request) => port.loadSales(request), readGeneration, onStale,
    (windows) => projectSalesDeskViewModel(windows, page.size), { windowSize: page.size, startIndex: page.startIndex, rowLimit: page.size },
  );
  const outcome = state.kind === "ready" ? { kind: "ready" as const, totalItems: state.value.page?.totalItems ?? 0 } : state;
  const recovered = recoverHostPage(page, outcome);
  useEffect(() => {
    if (recovered !== null) setPage(recovered);
  }, [recovered?.startIndex, recovered?.size]);
  // Another page keeps the desk, and its tab, mounted on the last page, marked busy, until it arrives.
  const shown = state.kind === "ready" ? state.value : state.previous;
  if (shown !== undefined) {
    return withReadFailure(state, copy, retry, <SalesDesk locale={locale} view={shown} busy={state.kind === "loading"} initialTab="listings"
      onOpenAsset={onOpenAsset}
      {...(onOpenPlatforms === undefined ? {} : { onOpenPlatforms })}
      {...(onListingAction === undefined ? {} : { onHostListingAction: onListingAction })}
      onPageChange={(startIndex, size) => changeHostPage(state, page, { startIndex, size }, setPage, retry)} />);
  }
  return <HostRouteStatus state={state} copy={copy} onRetry={retry} />;
}

/** Rows per DNS page until the person picks another size; within the Host's 200-row window. */
const dnsPageSize = 50;

/**
 * Reads one DNS health page for one Host generation; the Host searches by domain prefix and reports
 * workspace-wide counts, so the page never reads every window. A window from a newer generation
 * means the workspace publication is stale, so the root republishes instead of stitching reads.
 */
function DnsHealthRoute({ locale, ports, readGeneration, revision, writable, onStale, onPublication, onNotify, onFailure, onOpenAsset, onOpenPlatforms }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly revision: number;
  readonly writable: boolean;
  readonly onStale: () => void;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
  readonly onOpenAsset: (domainId: string) => void;
  readonly onOpenPlatforms?: (() => void) | undefined;
}) {
  const copy = getPresentationCopy(locale, "dnsVerification");
  const shellCopy = getPresentationCopy(locale, "shell");
  const [bindingId, setBindingId] = useState<string | null>(null);
  const [switchDnsDomain, setSwitchDnsDomain] = useState<CanonicalDomainName | null>(null);
  const [activeWorkflowPlanId, setActiveWorkflowPlanId] = useState<string | null>(null);
  // Binding is a local write from Host-verified Zone evidence; the Host re-checks that evidence
  // and the read generation, and a committed bind republishes the workspace at its receipt. A
  // read-only surface is never handed the write.
  const bindProvider = writable ? ports.business.bindDomainAssetProvider : undefined;
  const bindZone = bindProvider !== undefined
    ? (
      row: { readonly domainAssetId: string },
      options?: { readonly targetProvider?: "cloudflare" | "porkbun"; readonly userConfirmed?: boolean },
    ) => {
      if (bindingId !== null) return;
      setBindingId(row.domainAssetId);
      const request = {
        schemaVersion: 1 as const,
        expectedReadGeneration: readGeneration,
        entityId: row.domainAssetId as CanonicalDomainName,
        ...(options?.targetProvider === undefined ? {} : { targetProvider: options.targetProvider }),
        ...(options?.userConfirmed === undefined ? {} : { userConfirmed: options.userConfirmed }),
      };
      void bindProvider.call(ports.business, request)
        .then((receipt) => readAuthoritativeWorkspacePublication(ports, receipt.readGeneration))
        .then((pub) => {
          onPublication(pub);
          onNotify({ tone: "success", title: shellCopy.toastZoneBound.replace("{domain}", row.domainAssetId) });
        }, onFailure)
        .finally(() => setBindingId(null));
    }
    : undefined;
  const [page, setPage] = useState({ startIndex: 0, size: dnsPageSize });
  const [text, setText] = useState("");
  // The Host accepts the asset library's canonical prefix; other text can match no domain, so it is
  // shown as an empty result instead of being sent.
  let query: string | null;
  try { query = parseAssetLibraryQuery(text); } catch { query = null; }
  const { state, retry } = useHostRouteRead(
    ports.dns, (port, request) => port.loadDnsHealth({ ...request, query: query ?? "" }), readGeneration, onStale,
    (windows) => projectDnsHealthViewModel(windows, page.size),
    { windowSize: page.size, startIndex: page.startIndex, rowLimit: page.size, restartKey: query ?? "" },
  );
  const outcome = state.kind === "ready" ? { kind: "ready" as const, totalItems: state.value.page?.totalItems ?? 0 } : state;
  const recovered = recoverHostPage(page, outcome);
  useEffect(() => {
    if (recovered !== null) setPage(recovered);
  }, [recovered?.startIndex, recovered?.size]);
  // A search or another page keeps the page, and so the focused search box, mounted on the last
  // result, marked busy, until the Host answers.
  const shown = state.kind === "ready" ? state.value : state.previous;
  if (shown !== undefined) {
    const view = query === null ? { ...shown, rows: [], page: { startIndex: 0, size: page.size, totalItems: 0 } } : shown;
    return withReadFailure(state, copy, retry, (
      <div className="dns-route">
        <DnsVerification
          locale={locale}
          view={view}
          busy={state.kind === "loading"}
          query={text}
          {...(query === null ? { queryError: copy.invalidQueryHint } : {})}
          onQueryChange={(next) => { setText(next); setPage({ startIndex: 0, size: page.size }); }}
          onPageChange={(startIndex, size) => changeHostPage(state, page, { startIndex, size }, setPage, retry)}
          bindingId={bindingId}
          onOpenAsset={onOpenAsset}
          {...(onOpenPlatforms === undefined ? {} : { onOpenPlatforms })}
          {...(bindZone === undefined ? {} : { onBindZone: bindZone })}
          {...(writable ? { onSwitchDns: (row) => setSwitchDnsDomain(row.domainAssetId as CanonicalDomainName) } : {})}
        />
        {switchDnsDomain !== null && writable ? (
          <SwitchDnsModal
            locale={locale}
            domain={switchDnsDomain}
            workflows={ports.workflows}
            onClose={() => setSwitchDnsDomain(null)}
            onApproved={(planId) => {
              setSwitchDnsDomain(null);
              setActiveWorkflowPlanId(planId);
              onStale();
            }}
          />
        ) : null}
        {activeWorkflowPlanId !== null ? (
          <WorkflowProgressDrawer
            locale={locale}
            writable={writable}
            workflows={ports.workflows}
            activePlanId={activeWorkflowPlanId}
            revision={revision}
            onChanged={onStale}
          />
        ) : null}
      </div>
    ));
  }
  return <HostRouteStatus state={state} copy={copy} onRetry={retry} />;
}

function AssetLibraryRoute({ locale, ports, initial, readGeneration, writable, onStale, onOpenAsset, onRenew, onOpenSales, onOpenConflicts, onOpenPlatforms, onCreatePlan, onSwitchDns, onPublication, onNotify, onFailure }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly initial: AssetLibraryViewModel;
  readonly readGeneration: number;
  readonly writable: boolean;
  readonly onStale?: () => void;
  readonly onOpenAsset: (domainId: string) => void;
  readonly onRenew: (() => void) | undefined;
  readonly onOpenSales?: (() => void) | undefined;
  readonly onOpenConflicts?: (() => void) | undefined;
  readonly onOpenPlatforms?: (() => void) | undefined;
  readonly onCreatePlan?: ((ids: readonly string[]) => void) | undefined;
  readonly onSwitchDns?: ((ids: readonly string[]) => void) | undefined;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const controller = useRef(createPortfolioReadController(ports.portfolio)).current;
  const mutations = useRef(createPortfolioMutationController(ports.business)).current;
  const onStaleRef = useRef(onStale);
  onStaleRef.current = onStale;
  useEffect(() => { mutations.mount(); return () => mutations.unmount(); }, [mutations]);
  // An added domain republishes the workspace at the receipt's generation, as an edit does.
  const addDomain = async (domain: CanonicalDomainName) => {
    const result = await addDomainAsset(ports.business, mutations, domain, readGeneration);
    if (result.outcome === "added" || result.outcome === "re-adding") {
      onNotify({
        tone: result.outcome === "re-adding" ? "info" : "success",
        title: (result.outcome === "re-adding" ? shellCopy.toastDomainReAdding : shellCopy.toastDomainAdded).replace("{domain}", domain),
      });
      void readAuthoritativeWorkspacePublication(ports, result.accepted.receipt.readGeneration).then(onPublication, onFailure);
    }
    return result.outcome;
  };
  const [query, setQuery] = useState("");
  const queryRef = useRef(query);
  queryRef.current = query;
  const [presentation, setPresentation] = useState<AssetLibraryPresentation>(presentAssetLibraryRead(initial));
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const current = presentation.state === "ready" ? presentation.data : null;

  useEffect(() => { controller.mount(); return () => controller.unmount(); }, [controller]);
  // A newer Host generation replaces the first window; any in-flight read for the old one is dropped.
  useEffect(() => {
    controller.acceptHostGeneration(initial.readGeneration);
    if (queryRef.current.trim() === "") {
      setPresentation(presentAssetLibraryRead(initial));
    } else {
      load(0, windowSize, queryRef.current);
    }
  }, [controller, initial]);

  const load = (startIndex: number, size: number, nextQuery: string) => {
    let normalized: string;
    try { normalized = parseAssetLibraryQuery(nextQuery); }
    catch { setPresentation({ state: "invalid-query", data: current }); return; }
    void controller.loadAssetLibrary(
      { startIndex, size, query: normalized },
      (value) => setPresentation(presentAssetLibraryRead(value, normalized !== "")),
      (error) => setPresentation(presentPortfolioReadError(error, current)),
      () => onStaleRef.current?.(),
    );
  };

  return (
    <AssetLibrary
      locale={locale}
      presentation={presentation}
      query={query}
      onQueryChange={(next) => { setQuery(next); load(0, windowSize, next); }}
      selectedIds={selectedIds}
      onSelectionChange={setSelectedIds}
      onWindowChange={(startIndex, size) => load(startIndex, size, query)}
      onOpenAsset={onOpenAsset}
      {...(onRenew === undefined ? {} : { onRenew })}
      {...(onOpenSales === undefined ? {} : { onOpenSales })}
      {...(onOpenConflicts === undefined ? {} : { onOpenConflicts })}
      {...(onOpenPlatforms === undefined ? {} : { onOpenPlatforms })}
      {...(onCreatePlan === undefined ? {} : { onCreatePlan: (ids: readonly string[]) => { setSelectedIds([]); onCreatePlan(ids); } })}
      {...(onSwitchDns === undefined ? {} : { onSwitchDns: (ids: readonly string[]) => { setSelectedIds([]); onSwitchDns(ids); } })}
      {...(writable ? { onAddDomain: addDomain } : {})}
    />
  );
}

function DomainDetailRoute({ locale, ports, entityId, readGeneration, revision, writable, onStale, backLabel, onBack, onOpenConflicts, repriceMarketplace, onRepriceOpened, onJumpBatch, onPublication, onNotify, onFailure }: {
  readonly locale: Locale;
  /** A market whose price editor opens once the detail has loaded; null opens none. */
  readonly repriceMarketplace: string | null;
  readonly onRepriceOpened: () => void;
  readonly onJumpBatch?: ((target: { readonly prefill: ListingActionPrefill } | { readonly batchSeed: readonly string[]; readonly intent?: "create" | "update" }) => void) | undefined;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly entityId: string;
  readonly readGeneration: number;
  readonly revision: number;
  readonly writable: boolean;
  readonly onStale?: () => void;
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly onOpenConflicts: (() => void) | undefined;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const historyCopy = getPresentationCopy(locale, "operationHistory");
  const reader = useRef(createPortfolioReadController(ports.portfolio)).current;
  const mutations = useRef(createPortfolioMutationController(ports.business)).current;
  const onStaleRef = useRef(onStale);
  onStaleRef.current = onStale;
  const [presentation, setPresentation] = useState<DomainDetailPresentation>({ state: "loading" });
  const [sections, setSections] = useState<DomainDetailSections>({});
  const [reprice, setReprice] = useState<RepriceScope | null>(null);
  const [switchDnsOpen, setSwitchDnsOpen] = useState(false);
  const [observingDomain, setObservingDomain] = useState(false);
  const [activeWorkflowPlanId, setActiveWorkflowPlanId] = useState<string | null>(null);
  const repriceSettledRef = useRef(false);
  const openReprice = (next: RepriceScope) => {
    repriceSettledRef.current = false;
    setReprice(next);
  };
  // A settled price change rereads the detail even when the Host generation has not moved yet.
  const [reloads, setReloads] = useState(0);

  // Mounted before the read effect so a StrictMode remount never leaves the reader fenced.
  useEffect(() => {
    reader.mount();
    mutations.mount();
    return () => { reader.unmount(); mutations.unmount(); };
  }, [reader, mutations]);
  useEffect(() => {
    reader.acceptHostGeneration(readGeneration);
    void reader.loadDomainDetail(
      entityId,
      (value) => setPresentation({ state: "ready", data: value }),
      (error) => setPresentation(presentDomainDetailReadError(error)),
      () => onStaleRef.current?.(),
    );
  }, [reader, entityId, readGeneration, reloads]);

  const detail: DomainDetailViewModel | null = presentation.state === "ready" ? presentation.data : null;
  const detailAssetId = detail?.asset.id ?? null;
  const detailDomain = detail?.asset.domain ?? null;
  const detailGen = detail?.readGeneration ?? null;
  const repriceOpen = reprice !== null;
  useEffect(() => {
    if (detailAssetId === null || detailDomain === null) {
      setSections({});
      return;
    }
    if (repriceOpen) return;
    let cancelled = false;
    const day = localHistoryDay(new Date());
    const loadDns = typeof ports.dns?.loadDnsHealth === "function"
      ? ports.dns.loadDnsHealth({ startIndex: 0, size: 10, query: detailDomain })
      : Promise.reject(new Error("unavailable"));
    const loadHist = typeof ports.history?.loadHistory === "function"
      ? ports.history.loadHistory({ startIndex: 0, size: 50, ...day })
      : Promise.reject(new Error("unavailable"));

    void Promise.allSettled([loadDns, loadHist]).then(([dnsResult, historyResult]) => {
      if (cancelled) return;
      let nextDns: DomainDetailSections["dns"];
      let nextHistory: readonly DomainHistoryEntry[] | undefined;
      if (dnsResult.status === "fulfilled" && dnsResult.value?.window?.rows !== undefined) {
        const dnsRow = dnsResult.value.window.rows.find((row) => row.entityId === detailAssetId);
        if (dnsRow !== undefined) {
          const nameservers = dnsRow.delegation !== null && dnsRow.delegation.nameservers.length > 0
            ? dnsRow.delegation.nameservers
            : dnsRow.observation?.authoritativeNameservers ?? [];
          const provider = dnsRow.zoneBinding !== null
            ? dnsRow.zoneBinding.connectionLabel
            : dnsRow.observation !== null
              ? launchPlatformNames[dnsRow.observation.providerKind]
              : "";
          if (provider !== "" || nameservers.length > 0) {
            nextDns = { provider: provider || "—", nameservers, records: [] };
          }
        }
      }
      if (historyResult.status === "fulfilled" && historyResult.value?.window?.rows !== undefined) {
        const fieldLabel: Record<"note" | "portfolioId" | "tags" | "targetPrice", string> = {
          note: historyCopy.fieldNote,
          portfolioId: historyCopy.fieldPortfolio,
          tags: historyCopy.fieldTags,
          targetPrice: historyCopy.fieldTargetPrice,
        };
        const entries = historyResult.value.window.rows
          .filter((row) => row.entityId === detailAssetId)
          .slice(0, 10)
          .map((row): DomainHistoryEntry => {
            const label = row.operation === "create"
              ? historyCopy.createAsset
              : row.operation === "delete"
                ? historyCopy.deleteAsset
                : historyCopy.editAsset;
            const changedFields = row.changes.map((change) => fieldLabel[change.fieldPath]).join(", ");
            const whenLabel = row.committedAt === null
              ? "—"
              : formatDate(locale, Date.parse(row.committedAt), {
                dateStyle: "short",
                timeStyle: "short",
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              });
            return {
              revision: String(row.serverRevision ?? row.localRevision),
              whenLabel,
              label,
              field: changedFields || label,
            };
          });
        if (entries.length > 0) nextHistory = entries;
      }
      setSections({
        ...(nextDns === undefined ? {} : { dns: nextDns }),
        ...(nextHistory === undefined ? {} : { history: nextHistory }),
      });
    });
    return () => { cancelled = true; };
  }, [detailAssetId, detailDomain, detailGen, reloads, repriceOpen, locale, ports.dns, ports.history, historyCopy]);
  useEffect(() => {
    if (repriceMarketplace === null || detail === null) return;
    const market = detail.marketListings.find((row) => row.marketplace === repriceMarketplace && row.actions.includes("change_price"));
    if (writable && market !== undefined) openReprice(`${market.marketplace}:${market.connectionId}`);
    onRepriceOpened();
  }, [repriceMarketplace, detail, writable, onRepriceOpened]);
  const runAssetMutation = (
    identity: string,
    expectedReadGeneration: number,
    mutate: Parameters<typeof mutations.execute>[2],
    onCommitted: () => void,
  ) => new Promise<void>((resolve, reject) => {
    let settled = false;
    void mutations.execute(
      identity,
      expectedReadGeneration,
      mutate,
      ({ receipt }) => {
        void readAuthoritativeWorkspacePublication(ports, receipt.readGeneration).then(
          (pub) => {
            settled = true;
            onPublication(pub);
            onCommitted();
            resolve();
          },
          (error: unknown) => {
            settled = true;
            onFailure();
            reject(error);
          },
        );
      },
      (error) => {
        settled = true;
        onFailure();
        reject(error);
      },
    ).finally(() => {
      if (!settled) {
        settled = true;
        onFailure();
        reject(new Error("aborted"));
      }
    });
  });

  const commitTargetPrice = writable && detail !== null
    ? (amount: string, currency?: string) => {
      const asset = detail.asset;
      const nextCurrency = currency ?? asset.targetPrice?.currency ?? "USD";
      return runAssetMutation(
        `edit:${asset.id}`,
        detail.readGeneration,
        async () => ports.business.editDomainAsset({
          mutationId: crypto.randomUUID(),
          expectedReadGeneration: detail.readGeneration,
          expectedAssetVersion: asset.assetVersion,
          asset: { entityId: asset.id, note: asset.note, portfolioId: asset.portfolioId, tags: [...asset.tags], targetPrice: { currency: nextCurrency, amount } },
        }),
        () => {
          onNotify({ tone: "success", title: shellCopy.toastBinUpdated.replace("{domain}", asset.domain) });
        },
      );
    }
    : undefined;
  const commitDetails = writable && detail !== null
    ? ({ note, tags }: { readonly note: string | null; readonly tags: readonly string[] }) => {
      const asset = detail.asset;
      return runAssetMutation(
        `edit:${asset.id}`,
        detail.readGeneration,
        async () => ports.business.editDomainAsset({
          mutationId: crypto.randomUUID(),
          expectedReadGeneration: detail.readGeneration,
          expectedAssetVersion: asset.assetVersion,
          asset: {
            entityId: asset.id,
            note,
            portfolioId: asset.portfolioId,
            tags: [...tags],
            targetPrice: asset.targetPrice === null ? null : { ...asset.targetPrice },
          },
        }),
        () => {
          onNotify({ tone: "success", title: shellCopy.toastDomainDetailsSaved.replace("{domain}", asset.domain) });
        },
      );
    }
    : undefined;
  const deleteAsset = writable && detail !== null
    ? () => {
      const asset = detail.asset;
      return runAssetMutation(
        `delete:${asset.id}`,
        detail.readGeneration,
        async () => ports.business.deleteDomainAsset({
          mutationId: crypto.randomUUID(),
          expectedReadGeneration: detail.readGeneration,
          expectedAssetVersion: asset.assetVersion,
          entityId: asset.id,
        }),
        () => {
          onNotify({ tone: "success", title: shellCopy.toastDomainDeleted.replace("{domain}", asset.domain) });
          onBack();
        },
      );
    }
    : undefined;

  const observeDomain = writable && detail !== null
    ? async () => {
      if (observingDomain) return;
      setObservingDomain(true);
      try {
        await ports.providerConnections.observeDomain({ entityId: detail.asset.id });
        if (onStaleRef.current !== undefined) onStaleRef.current();
        setReloads((value) => value + 1);
      } catch {
        onFailure();
      } finally {
        setObservingDomain(false);
      }
    }
    : undefined;

  const delistMarket = detail?.marketListings.find((row) => row.actions.includes("delist_listing"));
  const delistPrefill: ListingActionPrefill | null = delistMarket === undefined || detail === null
    ? null
    : {
      intentKind: "delist_listings",
      domainsText: detail.asset.domain,
      platform: delistMarket.marketplace as ImplementedProviderPlatform,
      seq: 0,
    };

  return (
    <>
    {reprice !== null && detail !== null && writable ? (
      <ListingRepriceDialog
        locale={locale}
        domain={detail.asset.domain}
        markets={detail.marketListings}
        scope={reprice}
        ports={{
          workflows: ports.workflows,
          ...(ports.business.onWorkspaceUpdated === undefined ? {} : { onWorkspaceUpdated: ports.business.onWorkspaceUpdated }),
        }}
        onClose={() => {
          setReprice(null);
          if (!repriceSettledRef.current) {
            if (onStaleRef.current !== undefined) onStaleRef.current();
            else setReloads((value) => value + 1);
          }
        }}
        onSettled={(settledPlans) => {
          repriceSettledRef.current = true;
          if (settledPlans.some((plan) => plan.state === "changed")) {
            onNotify({ tone: "success", title: shellCopy.toastListingPriceUpdated.replace("{domain}", detail.asset.domain) });
          }
          if (onStaleRef.current !== undefined) onStaleRef.current();
          else setReloads((value) => value + 1);
        }}
      />
    ) : null}
    {switchDnsOpen && detail !== null && writable ? (
      <SwitchDnsModal
        locale={locale}
        domain={detail.asset.domain}
        workflows={ports.workflows}
        onClose={() => setSwitchDnsOpen(false)}
        onApproved={(planId) => {
          setSwitchDnsOpen(false);
          setActiveWorkflowPlanId(planId);
          if (onStaleRef.current !== undefined) onStaleRef.current();
          else setReloads((value) => value + 1);
        }}
      />
    ) : null}
    <DomainDetail
      locale={locale}
      presentation={presentation}
      sections={sections}
      backLabel={backLabel}
      onBack={onBack}
      {...(commitTargetPrice === undefined ? {} : { onTargetPriceCommit: commitTargetPrice })}
      {...(commitDetails === undefined ? {} : { onDetailsCommit: commitDetails })}
      {...(deleteAsset === undefined ? {} : { onDeleteAsset: deleteAsset })}
      {...(onOpenConflicts === undefined ? {} : { onOpenConflicts })}
      {...(observeDomain === undefined ? {} : { onObserveDomain: observeDomain, observingDomain })}
      {...(writable && detail !== null ? { onSwitchDns: () => setSwitchDnsOpen(true) } : {})}
      {...(writable ? { onRepriceListing: openReprice } : {})}
      {...(writable && onJumpBatch !== undefined && detail !== null ? {
        onList: () => onJumpBatch({ batchSeed: [detail.asset.domain], intent: "create" }),
        ...(delistPrefill === null ? {} : {
          onDelist: () => onJumpBatch({ prefill: delistPrefill }),
        }),
      } : {})}
    />
    {activeWorkflowPlanId !== null ? (
      <WorkflowProgressDrawer
        locale={locale}
        writable={writable}
        workflows={ports.workflows}
        activePlanId={activeWorkflowPlanId}
        revision={revision}
        onChanged={() => {
          if (onStaleRef.current !== undefined) onStaleRef.current();
          setReloads((value) => value + 1);
        }}
      />
    ) : null}
    </>
  );
}

function ConflictsRoute({ locale, ports, publication, writable, onPublication, onRefresh, onNotify, onFailure, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly publication: WorkspacePresentation["publication"];
  readonly writable: boolean;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onRefresh: () => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const view = useMemo(() => presentConflictCenter(locale, publication.conflicts), [locale, publication.conflicts]);
  const resolve = (candidateId: string, choice: ConflictResolutionChoice) => {
    if (resolvingId !== null) return;
    setResolvingId(candidateId);
    void resolveConflictAndReadWorkspace(publication.conflicts, candidateId, choice, ports)
      .then((pub) => {
        onPublication(pub);
        onNotify({ tone: "success", title: shellCopy.toastConflictResolved });
      }, onFailure)
      .finally(() => setResolvingId(null));
  };
  return (
    <ConflictCenter
      locale={locale}
      view={view}
      resolvingId={resolvingId}
      onRefresh={onRefresh}
      onOpenAsset={onOpenAsset}
      {...(writable ? { onResolve: resolve } : {})}
    />
  );
}
