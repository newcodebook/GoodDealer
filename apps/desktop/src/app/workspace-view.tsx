import { defaultLocale, getCapabilityCopy, getPresentationCopy, supportedLocales, type Locale } from "@gooddealer/i18n";
import { Banner, Button } from "@gooddealer/ui";
import { useEffect, useMemo, useRef, useState } from "react";

import { DesktopShell, type DesktopShellStatus, type ShellWindowFrame } from "../app-shell";
import { ConnectionsHub } from "../features/connections";
import { listingActionPrefill, type ListingActionPrefill } from "../features/operations/batch-operations";
import { assetLibraryShortcuts } from "../features/portfolio";
import { createAppRoute, type AppRoute, type AppRouteId, type DefaultAppRouteId } from "./app-route";
import type { WorkspacePresentation } from "./desktop-presentation";
import { DesktopRouter } from "./desktop-router";
import { getAppRouteLabel } from "./route-registry";
import { useDomainSearch, workspaceCommands } from "./workspace-commands";
import { routeChordKey, workspaceNavigation } from "./workspace-navigation";
import type { AuthoritativeWorkspacePorts, AuthoritativeWorkspacePublication } from "./workspace-publication";
import { AssetLibraryRoute } from "./workspace-routes/asset-library-route";
import { BatchRoute } from "./workspace-routes/batch-route";
import { ConflictsRoute } from "./workspace-routes/conflicts-route";
import { DnsHealthRoute } from "./workspace-routes/dns-health-route";
import { DomainDetailRoute } from "./workspace-routes/domain-detail-route";
import { HistoryRoute } from "./workspace-routes/history-route";
import { ManualTasksRoute } from "./workspace-routes/manual-tasks-route";
import { RenewalsRoute } from "./workspace-routes/renewals-route";
import { SalesRoute } from "./workspace-routes/sales-route";
import { SettingsRoute } from "./workspace-routes/settings-route";
import { useWorkspaceToasts } from "./workspace-toasts";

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

/**
 * Production workspace: the shell, rail, and the routes whose Host reads exist. Each page's own read
 * and actions live in `workspace-routes/`; this file decides where they lead. Write affordances
 * are passed only when the adjudicated presentation is writable, so a read-only surface cannot
 * reach a mutation even if a feature would otherwise render the control.
 */
export function WorkspaceView({ locale, presentation, ports, windowFrame, onPublication, onRefresh, onBackgroundSync, refreshing = false, onLocaleChange, onRunOnboarding, onOpenBackup }: WorkspaceViewProps) {
  const backgroundSync = onBackgroundSync ?? onRefresh;
  const shellCopy = getPresentationCopy(locale, "shell");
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
  const searchedDomains = useDomainSearch(ports.portfolio, commandQuery);
  const { toasts, pushToast, dismissToast } = useWorkspaceToasts();
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const prevReadGenRef = useRef(publication.status.readGeneration);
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

  const navigation = useMemo(
    () => workspaceNavigation(locale, surface.availableRouteIds, pendingConflicts),
    [surface.availableRouteIds, pendingConflicts, locale],
  );

  const commands = useMemo(
    () => workspaceCommands({
      locale, nextLocale, navigation, pendingConflicts, searchedDomains,
      query: commandQuery,
      availableRouteIds: surface.availableRouteIds,
      firstDomains: publication.portfolio.window.rows,
      canOpenBackup: onOpenBackup !== undefined,
    }),
    [commandQuery, locale, navigation, nextLocale, onOpenBackup, pendingConflicts, publication.portfolio.window.rows, searchedDomains, surface.availableRouteIds],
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
            <ConnectionsHub
              locale={locale}
              writable={readOnly === null}
              providerConnections={ports.providerConnections}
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
