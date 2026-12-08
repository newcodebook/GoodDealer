import {
  createConflictResolutionIntent,
  type DeviceDirectorySettingsPort,
  type AfternicConnectionPort,
  type SpaceshipRegistrarPort,
  type SellerHubPort,
  type SellerHubBinPricePort,
  type SellerHubCreatePort,
  type SellerHubDnsPort,
  type SellerHubDelistPort,
  type AliyunRegistrarPort,
  type GoDaddyRegistrarPort,
  type PorkbunRegistrarPort,
  type CloudflareRegistrarAccountPort,
  type AtomMarketplacePort,
  type AtomStandardDelistPort,
  type AtomStandardListingPort,
  type SedoListingWritePort,
  type SedoMarketplacePort,
  type AfternicDelistPort,
  type AfternicListingPlanPort,
  type AfternicListingWritePort,
  type AssetLibraryViewModel,
  type BatchOperationsReadPort,
  type HistoryReadPort,
  type ManualTasksReadPort,
  type ConflictCenterViewModel,
  type ConflictResolutionChoice,
  type DnsHealthPort,
  type RenewalsReadPort,
  type SalesReadPort,
  type SettingsReadPort,
  type SyncSnapshotViewModel,
  type ValidatedPortfolioPresentationPort,
} from "@gooddealer/client-core";

import type {
  DeviceSwitchPort,
  TargetBootstrapPort,
  TargetInstallationPort,
  ForcedTakeoverPort,
  LocalBusinessPort,
  LocalBusinessStatus,
  LocalConflictPort,
  LocalSyncStatusPort,
} from "../adapters/tauri";
import type { CloudflareConnectionPort } from "../features/connections";
import type { AppRouteId } from "./app-route";

export interface AuthoritativeWorkspacePublication {
  readonly status: LocalBusinessStatus;
  readonly portfolio: AssetLibraryViewModel | null;
  readonly conflicts: ConflictCenterViewModel | null;
  readonly sync: SyncSnapshotViewModel | null;
}

export interface AuthoritativeWorkspacePorts {
  /** Cloud device metadata; absent in offline-only compositions. */
  readonly devices?: DeviceDirectorySettingsPort;
  readonly deviceSwitch?: DeviceSwitchPort;
  readonly targetBootstrap?: TargetBootstrapPort;
  readonly targetInstallation?: TargetInstallationPort;
  readonly forcedTakeover?: ForcedTakeoverPort;
  readonly business: LocalBusinessPort;
  /** Read by the DNS route on demand; not part of the generation-stable workspace publication. */
  readonly dns: DnsHealthPort;
  /** Read by the settings route on demand; not part of the workspace publication either. */
  readonly settings: SettingsReadPort;
  /** Read by the sales route on demand; not part of the workspace publication. */
  readonly sales: SalesReadPort;
  /** Read by the renewals route on demand; not part of the workspace publication. */
  readonly renewals: RenewalsReadPort;
  /** Read by the batch route on demand; not part of the workspace publication. */
  readonly batches: BatchOperationsReadPort;
  /** Read by the history route on demand; not part of the workspace publication. */
  readonly history: HistoryReadPort;
  /** Read by the manual task route on demand; not part of the workspace publication. */
  readonly manualTasks: ManualTasksReadPort;
  /**
   * Read by settings and onboarding on demand; the Host status carries qualification and the last
   * outcome. Onboarding also connects and revokes through it, under the Host's own gates.
   */
  readonly cloudflare: CloudflareConnectionPort;
  readonly afternic: AfternicConnectionPort;
  readonly spaceship?: SpaceshipRegistrarPort;
  readonly sellerhub?: SellerHubPort;
  readonly sellerhubBinPrice?: SellerHubBinPricePort;
  readonly sellerhubCreate?: SellerHubCreatePort;
  readonly sellerhubDns?: SellerHubDnsPort;
  readonly sellerhubDelist?: SellerHubDelistPort;
  readonly atomStandardDelist?: AtomStandardDelistPort;
  readonly atomStandardListing?: AtomStandardListingPort;
  readonly aliyun?: AliyunRegistrarPort;
  readonly godaddy?: GoDaddyRegistrarPort;
  readonly porkbun?: PorkbunRegistrarPort;
  readonly cloudflareRegistrarAccount?: CloudflareRegistrarAccountPort;
  readonly atom?: AtomMarketplacePort;
  readonly sedo?: SedoMarketplacePort;
  readonly sedoListingWrite?: SedoListingWritePort;
  readonly afternicDelist: AfternicDelistPort;
  readonly afternicListingPlan?: AfternicListingPlanPort;
  readonly afternicListingWrite: AfternicListingWritePort;
  readonly portfolio: ValidatedPortfolioPresentationPort;
  readonly conflicts: LocalConflictPort;
  readonly sync: LocalSyncStatusPort;
}

/** Preserves the newer readGeneration when same-state publications race. */
export function selectAuthoritativeWorkspacePublication(
  current: AuthoritativeWorkspacePublication | null,
  next: AuthoritativeWorkspacePublication,
): AuthoritativeWorkspacePublication {
  if (
    current !== null
    && current.status.state === next.status.state
    && next.status.readGeneration < current.status.readGeneration
  ) {
    return current;
  }
  return next;
}

/** Reads a generation-stable set and returns nothing partially publishable. */
export async function readAuthoritativeWorkspacePublication(
  ports: AuthoritativeWorkspacePorts,
  minimumReadGeneration = 0,
): Promise<AuthoritativeWorkspacePublication> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const before = await ports.business.status();
    if (!before.capabilities.includes("local:read")) {
      if (before.readGeneration < minimumReadGeneration) continue;
      return { status: before, portfolio: null, conflicts: null, sync: null };
    }
    const [portfolio, conflicts, sync] = await Promise.all([
      ports.portfolio.loadAssetLibrary({ startIndex: 0, size: 25, query: "" }),
      ports.conflicts.conflictCenter(),
      ports.sync.status(),
    ]);
    const after = await ports.business.status();
    if (
      before.state === after.state
      && before.readGeneration === after.readGeneration
      && after.readGeneration >= minimumReadGeneration
      && portfolio.readGeneration === after.readGeneration
      && conflicts.readGeneration === after.readGeneration
      && sync.readGeneration === after.readGeneration
    ) {
      return { status: after, portfolio, conflicts, sync };
    }
  }
  throw new Error("authoritative workspace snapshot did not stabilize");
}

export async function resolveConflictAndReadWorkspace(
  current: ConflictCenterViewModel,
  candidateId: string,
  choice: ConflictResolutionChoice,
  ports: AuthoritativeWorkspacePorts,
): Promise<AuthoritativeWorkspacePublication> {
  const intent = createConflictResolutionIntent(current, candidateId, choice);
  if (intent === null) throw new Error("conflict resolution is unavailable");
  const receipt = await ports.conflicts.resolveConflict(intent);
  if (receipt.readGeneration !== intent.expectedReadGeneration + 1) {
    throw new Error("conflict resolution generation mismatch");
  }
  return readAuthoritativeWorkspacePublication(ports, receipt.readGeneration);
}

export function eligibleWorkspaceRouteIds(
  sync: SyncSnapshotViewModel | null,
): readonly AppRouteId[] {
  const syncRouteBlocked = sync === null
    || sync.recoveryRequired
    || sync.blockedReason === "security";
  return syncRouteBlocked
    ? ["portfolio.list", "portfolio.detail", "renewals.desk", "sales.desk", "dns.health", "platforms", "operations.batch", "operations.manualTasks", "operations.history", "settings"]
    : ["portfolio.list", "portfolio.detail", "renewals.desk", "sales.desk", "dns.health", "platforms", "operations.batch", "operations.manualTasks", "operations.history", "sync.conflicts", "settings"];
}

export interface SingleFlightWorkspaceSyncOptions {
  readonly readPublication: () => Promise<void>;
  readonly onRefreshingChange: (refreshing: boolean) => void;
  readonly onFailure: () => void;
  readonly backgroundDebounceMs?: number;
  readonly backgroundRetryDelayMs?: number;
  readonly manualRetryDelayMs?: number;
}

export interface SingleFlightWorkspaceSync {
  readonly requestSync: (manual?: boolean) => void;
  readonly scheduleBackground: () => void;
  readonly dispose: () => void;
}

const UNSTABLE_SNAPSHOT_ERROR = "authoritative workspace snapshot did not stabilize";

/**
 * Serializes workspace publication refreshes into one in-flight read with a coalesced trailing slot,
 * ensuring overlapping manual refresh failures never drop queued refreshes or leave spinners stuck.
 */
export function createSingleFlightWorkspaceSync({
  readPublication,
  onRefreshingChange,
  onFailure,
  backgroundDebounceMs = 80,
  backgroundRetryDelayMs = 400,
  manualRetryDelayMs = 250,
}: SingleFlightWorkspaceSyncOptions): SingleFlightWorkspaceSync {
  let active = true;
  let manualRefreshTicket = 0;
  let syncInFlight = false;
  let syncTrailing = false;
  let syncTrailingManual = false;
  let manualRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let workspaceDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let workspaceRetryTimer: ReturnType<typeof setTimeout> | undefined;

  const clearSyncRetryTimers = () => {
    if (manualRetryTimer !== undefined) {
      clearTimeout(manualRetryTimer);
      manualRetryTimer = undefined;
    }
    if (workspaceRetryTimer !== undefined) {
      clearTimeout(workspaceRetryTimer);
      workspaceRetryTimer = undefined;
    }
  };

  const finishManualRefresh = (ticket: number | undefined) => {
    if (active && ticket !== undefined && ticket === manualRefreshTicket) {
      onRefreshingChange(false);
    }
  };

  const runSingleFlightSync = (
    manualTicket: number | undefined,
    isBackground: boolean,
    retryCount = 0,
  ) => {
    if (!active) return;
    if (syncInFlight) {
      syncTrailing = true;
      if (manualTicket !== undefined) syncTrailingManual = true;
      return;
    }
    clearSyncRetryTimers();
    syncInFlight = true;
    void readPublication()
      .then(() => {
        syncInFlight = false;
        if (!active) return;
        if (syncTrailing) {
          const nextManual = syncTrailingManual ? manualRefreshTicket : undefined;
          syncTrailing = false;
          syncTrailingManual = false;
          if (nextManual === undefined) finishManualRefresh(manualTicket);
          runSingleFlightSync(nextManual, nextManual === undefined, 0);
          return;
        }
        finishManualRefresh(manualTicket);
      })
      .catch((error: unknown) => {
        syncInFlight = false;
        if (!active) return;
        const maxRetries = isBackground && manualTicket === undefined ? 2 : 3;
        const delay = isBackground && manualTicket === undefined
          ? backgroundRetryDelayMs
          : manualRetryDelayMs;
        if (
          error instanceof Error
          && error.message === UNSTABLE_SNAPSHOT_ERROR
          && retryCount < maxRetries
        ) {
          const next = () => runSingleFlightSync(manualTicket, isBackground, retryCount + 1);
          if (isBackground && manualTicket === undefined) {
            workspaceRetryTimer = setTimeout(() => {
              workspaceRetryTimer = undefined;
              next();
            }, delay);
          } else {
            manualRetryTimer = setTimeout(() => {
              manualRetryTimer = undefined;
              next();
            }, delay);
          }
          return;
        }
        const trailingManual = syncTrailing && syncTrailingManual ? manualRefreshTicket : undefined;
        const hadTrailing = syncTrailing;
        syncTrailing = false;
        syncTrailingManual = false;
        if (trailingManual !== undefined) {
          runSingleFlightSync(trailingManual, false, 0);
          return;
        }
        if (
          !isBackground
          || (error instanceof Error && error.message !== UNSTABLE_SNAPSHOT_ERROR)
        ) {
          finishManualRefresh(manualTicket);
          onFailure();
          return;
        }
        if (hadTrailing) {
          runSingleFlightSync(undefined, true, 0);
        } else {
          finishManualRefresh(manualTicket);
        }
      });
  };

  return {
    requestSync: (manual = false) => {
      if (!active) return;
      if (workspaceDebounceTimer !== undefined) {
        clearTimeout(workspaceDebounceTimer);
        workspaceDebounceTimer = undefined;
      }
      const ticket = manual ? ++manualRefreshTicket : undefined;
      if (manual) onRefreshingChange(true);
      runSingleFlightSync(ticket, !manual, 0);
    },
    scheduleBackground: () => {
      if (!active) return;
      if (workspaceRetryTimer !== undefined) {
        clearTimeout(workspaceRetryTimer);
        workspaceRetryTimer = undefined;
      }
      if (workspaceDebounceTimer !== undefined) clearTimeout(workspaceDebounceTimer);
      workspaceDebounceTimer = setTimeout(() => {
        workspaceDebounceTimer = undefined;
        runSingleFlightSync(undefined, true, 0);
      }, backgroundDebounceMs);
    },
    dispose: () => {
      active = false;
      onRefreshingChange(false);
      clearSyncRetryTimers();
      if (workspaceDebounceTimer !== undefined) {
        clearTimeout(workspaceDebounceTimer);
        workspaceDebounceTimer = undefined;
      }
    },
  };
}
