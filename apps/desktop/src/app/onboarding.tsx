import {
  projectActivationWizardViewModel,
  type ActivationAction,
  type ActivationWizardViewModel,
  type AfternicConnectionsStatus,
  type AliyunRegistrarStatus,
  type AtomMarketplaceStatus,
  type CanonicalDomainName,
  type CloudflareRegistrarAccountStatus,
  type DomainProviderRole,
  type GoDaddyRegistrarStatus,
  type LaunchPlatformKind,
  type PorkbunRegistrarStatus,
  type SedoMarketplaceStatus,
  type SpaceshipRegistrarStatus,
} from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Button } from "@gooddealer/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import type { LocalDeviceLease } from "../adapters/tauri";
import { NativeWindow, type ShellWindowFrame } from "../app-shell";
import {
  ConnectPrepareDialog,
  cloudflareNoticeCopyKey,
  readCloudflareNotice,
  settleCloudflareNotice,
  type ConnectDialogOutcome,
  type ConnectDialogStage,
  type ConnectPrepareSubmit,
} from "../features/connections";
import { AddDomainDialog, type AddDomainOutcome } from "../features/portfolio";
import { ActivationWizard } from "../features/runtime-mode";
import { addDomainAsset, createPortfolioMutationController } from "./portfolio-controllers";
import {
  readAuthoritativeWorkspacePublication,
  type AuthoritativeWorkspacePorts,
  type AuthoritativeWorkspacePublication,
} from "./workspace-publication";

export type OnboardingStep = ActivationWizardViewModel["step"];
const steps: readonly OnboardingStep[] = ["welcome", "device", "connections", "initial_import", "complete"];

export interface OnboardingProviderItem {
  readonly providerId: string;
  readonly displayName: string;
  readonly metadata: string;
  readonly category: DomainProviderRole;
  readonly connectionState: "disconnected" | "connecting" | "connected" | "failed" | "unavailable";
  readonly admittedActions: readonly ("connect" | "disconnect")[];
}

/** Whether the workspace can take the onboarding's writes: Active with the mutate capability. */
export function onboardingWritable(publication: AuthoritativeWorkspacePublication): boolean {
  return publication.status.state === "active" && publication.status.capabilities.includes("workspace:mutate");
}

/**
 * First run is an Active workspace that holds no domain yet. Standby or locked workspaces cannot
 * add domains, and a workspace that already has domains needs no first import, so neither is offered.
 *
 * A returning person on a new device also starts with no local rows until the first pull lands, so
 * the decision waits while sync is still checking or pulling; offering then would invite them to
 * re-add domains they already own. An offline or blocked workspace is not offered onboarding.
 */
export function onboardingOffer(publication: AuthoritativeWorkspacePublication): "wait" | "offer" | "decline" {
  if (!onboardingWritable(publication) || publication.portfolio === null || publication.sync === null) return "decline";
  if (publication.portfolio.totalRows > 0) return "decline";
  const sync = publication.sync;
  if (sync.transport === "checking" || sync.activity === "syncing") return "wait";
  return sync.transport === "reachable" && !sync.recoveryRequired ? "offer" : "decline";
}

/**
 * The wizard view for one step, built only from Host facts and validated by the client-core
 * schema. Null means the facts do not form a valid step, and the caller leaves onboarding.
 */
export function onboardingView(
  step: OnboardingStep,
  lease: LocalDeviceLease,
  publication: AuthoritativeWorkspacePublication,
  _locale: Locale,
  cloudflare: CloudflareRead | null = null,
  cloudflarePending = false,
  extraProviders: readonly OnboardingProviderItem[] = [],
): ActivationWizardViewModel | null {
  const sync = publication.sync;
  const cardState = cloudflarePending ? "connecting" : cloudflareCardState(cloudflare);
  const admitted = cloudflarePending ? [] : cloudflareAdmittedActions(cloudflare, onboardingWritable(publication));
  const cloudflareConnected = cloudflare?.status?.state === "ready";
  const base = (() => {
    switch (step) {
      case "welcome":
        return { step, availableActions: ["skip", "continue"] };
      case "device":
        return {
          step,
          deviceName: null,
          activationState: "active",
          deviceIdentity: { status: "bound", deviceId: lease.deviceId },
          activeLease: { status: "issued", issuer: "gooddealer_cloud", deviceId: lease.deviceId, leaseEpoch: lease.leaseEpoch },
          availableActions: ["back", "continue"],
        };
      case "connections": {
        const providers: readonly OnboardingProviderItem[] = [
          {
            providerId: "cloudflare",
            displayName: "Cloudflare",
            metadata: "API Token",
            category: "dns",
            connectionState: cardState,
            admittedActions: admitted,
          },
          ...extraProviders,
        ];
        const connectedCount = providers.filter((item) => item.connectionState === "connected").length;
        const canConnectAny = providers.some((item) => item.admittedActions.includes("connect"));
        const canDisconnectAny = providers.some((item) => item.admittedActions.includes("disconnect"));
        return {
          step,
          providers,
          connectedCount,
          availableActions: [
            "back",
            ...(canConnectAny ? ["connect_provider" as const] : []),
            ...(canDisconnectAny ? ["disconnect_provider" as const] : []),
            "continue",
          ],
        };
      }
      case "initial_import": {
        const extraConnected = extraProviders.filter((item) => item.connectionState === "connected").length;
        return {
          step,
          connectedCount: (cloudflareConnected ? 1 : 0) + extraConnected,
          importState: "unavailable",
          progress: 0,
          importedDomains: null,
          importedListings: null,
          conflicts: null,
          baselineServerRevision: null,
          availableActions: ["back", "continue"],
        };
      }
      case "complete":
        return {
          step,
          deviceName: null,
          importedDomains: publication.portfolio?.totalRows ?? 0,
          baselineServerRevision: sync?.appliedThroughServerRevision ?? 0,
          syncReady: sync !== null && sync.transport === "reachable" && !sync.recoveryRequired && sync.blockedReason === null,
          availableActions: ["enter_workspace"],
        };
    }
  })();
  const projected = projectActivationWizardViewModel(base);
  return projected.ok ? projected.value : null;
}

function cloudflareCardState(cloudflare: CloudflareRead | null): "disconnected" | "connected" | "failed" | "unavailable" {
  if (cloudflare === null) return "unavailable";
  const { notice, status } = cloudflare;
  if (notice === "connected") return "connected";
  if (notice === "notConfigured") return "disconnected";
  if (notice === "revoked") return status?.state === "ready" ? "connected" : "disconnected";
  if (notice === "operationFailed" || notice === "operationUnconfirmed" || notice === "zoneUnimportable" || notice === "providerUnreachable"
    || notice === "providerRetryLater" || notice === "credentialRejected") {
    return status?.state === "ready" ? "connected" : "failed";
  }
  return "unavailable";
}

function cloudflareAdmittedActions(cloudflare: CloudflareRead | null, writable: boolean): readonly ("connect" | "disconnect")[] {
  if (!writable || cloudflare === null || cloudflare.status === null || !cloudflare.status.qualified || !cloudflare.status.capturable) return [];
  const { notice, status } = cloudflare;
  if (notice === "unreadable" || notice === "busy" || notice === "recovering" || notice === "blocked") return [];
  if (status.state === "ready" && status.connectionRef !== null) return ["disconnect"];
  return status.state === "not-configured" ? ["connect"] : [];
}

type CloudflareRead = Awaited<ReturnType<typeof readCloudflareNotice>>;

interface ExtraProviderReads {
  readonly spaceship: SpaceshipRegistrarStatus | null;
  readonly porkbun: PorkbunRegistrarStatus | null;
  readonly godaddy: GoDaddyRegistrarStatus | null;
  readonly aliyun: AliyunRegistrarStatus | null;
  readonly cloudflareRegistrarAccount: CloudflareRegistrarAccountStatus | null;
  readonly afternic: AfternicConnectionsStatus | null;
  readonly atom: AtomMarketplaceStatus | null;
  readonly sedo: SedoMarketplaceStatus | null;
}

const emptyExtras: ExtraProviderReads = {
  spaceship: null,
  porkbun: null,
  godaddy: null,
  aliyun: null,
  cloudflareRegistrarAccount: null,
  afternic: null,
  atom: null,
  sedo: null,
};

function standardProviderItem(
  providerId: string,
  displayName: string,
  metadata: string,
  category: DomainProviderRole,
  status: {
    readonly observeQualified: boolean;
    readonly observeEntitled: boolean;
    readonly capturable: boolean;
    readonly laneState: string;
    readonly connections: readonly { readonly state: string }[];
    readonly lastOperation: { readonly kind: string; readonly outcome: string } | null;
  } | null,
  writable: boolean,
  pendingId: string | null,
  overrideConnectable?: boolean,
): OnboardingProviderItem {
  if (pendingId === providerId || status?.laneState === "busy" || status?.laneState === "recovering") {
    return { providerId, displayName, metadata, category, connectionState: "connecting", admittedActions: [] };
  }
  if (status === null) {
    return { providerId, displayName, metadata, category, connectionState: "unavailable", admittedActions: [] };
  }
  if (status.connections.some((conn) => conn.state === "active")) {
    return { providerId, displayName, metadata, category, connectionState: "connected", admittedActions: [] };
  }
  const connectable = writable
    && status.laneState === "ready"
    && status.capturable
    && (overrideConnectable ?? (status.observeQualified && status.observeEntitled));
  if (!connectable) {
    return { providerId, displayName, metadata, category, connectionState: "unavailable", admittedActions: [] };
  }
  const failed = status.lastOperation !== null
    && status.lastOperation.kind.endsWith("_connect")
    && status.lastOperation.outcome !== "confirmed";
  return {
    providerId,
    displayName,
    metadata,
    category,
    connectionState: failed ? "failed" : "disconnected",
    admittedActions: ["connect"],
  };
}

function buildExtraProviders(
  ports: AuthoritativeWorkspacePorts,
  reads: ExtraProviderReads,
  writable: boolean,
  pendingId: string | null,
  aliyunName: string,
): readonly OnboardingProviderItem[] {
  const items: OnboardingProviderItem[] = [];
  if (ports.spaceship !== undefined) {
    items.push(standardProviderItem(
      "spaceship",
      "Spaceship",
      "Registrar + SellerHub",
      "registrar",
      reads.spaceship,
      writable,
      pendingId,
      reads.spaceship?.connectAvailable ?? false,
    ));
  }
  if (ports.porkbun !== undefined) {
    items.push(standardProviderItem("porkbun", "Porkbun", "API Key (Read-only)", "registrar", reads.porkbun, writable, pendingId));
  }
  if (ports.godaddy !== undefined) {
    items.push(standardProviderItem("godaddy", "GoDaddy", "Personal Access Token", "registrar", reads.godaddy, writable, pendingId));
  }
  if (ports.aliyun !== undefined) {
    items.push(standardProviderItem("aliyun", aliyunName, "AccessKey", "registrar", reads.aliyun, writable, pendingId));
  }
  if (ports.cloudflareRegistrarAccount !== undefined) {
    items.push(standardProviderItem("cloudflare_registrar", "Cloudflare Registrar", "Account ID + Token", "registrar", reads.cloudflareRegistrarAccount, writable, pendingId));
  }
  if (ports.afternic !== undefined) {
    const af = reads.afternic;
    items.push(standardProviderItem(
      "afternic",
      "Afternic",
      "Portfolio API Key",
      "marketplace",
      af,
      writable,
      pendingId,
      af !== null && af.observeEntitled && (af.observeQualified || af.controlledAcceptance !== null)
        && (af.controlledAcceptance === null || af.controlledAcceptance.connectionId === null),
    ));
  }
  if (ports.atom !== undefined) {
    items.push(standardProviderItem("atom", "Atom", "Seller API Token", "marketplace", reads.atom, writable, pendingId));
  }
  if (ports.sedo !== undefined) {
    items.push(standardProviderItem("sedo", "Sedo", "Basic API", "marketplace", reads.sedo, writable, pendingId));
  }
  return items;
}

const providerIdToPlatform: Readonly<Record<string, LaunchPlatformKind>> = {
  spaceship: "spaceship",
  porkbun: "porkbun",
  godaddy: "godaddy",
  aliyun: "aliyun",
  cloudflare_registrar: "cloudflare",
  afternic: "afternic",
  atom: "atom",
  sedo: "sedo",
};

export interface OnboardingProps {
  readonly locale: Locale;
  readonly windowFrame: ShellWindowFrame;
  readonly lease: LocalDeviceLease;
  readonly publication: AuthoritativeWorkspacePublication;
  readonly ports: AuthoritativeWorkspacePorts;
  /** Publishes the workspace read taken after a domain was added. */
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  /** Leaves onboarding for the workspace; called on skip, on finish, or when a step cannot be shown. */
  readonly onFinish: () => void;
}

/** Production first-run onboarding over the kit wizard. Domains are added via provider connect or create path. */
export function Onboarding({ locale, windowFrame, lease, publication, ports, onPublication, onFinish }: OnboardingProps) {
  const copy = getPresentationCopy(locale, "activation");
  const assetCopy = getPresentationCopy(locale, "assetLibrary");
  const settingsCopy = getPresentationCopy(locale, "settings");
  const [step, setStep] = useState<OnboardingStep>("welcome");
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(0);
  const mutations = useRef(createPortfolioMutationController(ports.business)).current;
  useEffect(() => { mutations.mount(); return () => mutations.unmount(); }, [mutations]);

  const [cloudflare, setCloudflare] = useState<CloudflareRead | null>(null);
  const [cloudflarePending, setCloudflarePending] = useState(false);
  const [extras, setExtras] = useState<ExtraProviderReads>(emptyExtras);
  const [pendingProviderId, setPendingProviderId] = useState<string | null>(null);
  const [prepDialog, setPrepDialog] = useState<{
    readonly providerId: string;
    readonly platform: LaunchPlatformKind;
    readonly stage: ConnectDialogStage;
    readonly outcome: ConnectDialogOutcome | null;
  } | null>(null);

  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const readExtras = useCallback(async (): Promise<ExtraProviderReads> => {
    const safe = <T,>(port: { status(): Promise<T> } | undefined): Promise<T | null> =>
      port === undefined ? Promise.resolve(null) : port.status().catch(() => null);
    const [spaceship, porkbun, godaddy, aliyun, cloudflareRegistrarAccount, afternic, atom, sedo] = await Promise.all([
      safe(ports.spaceship),
      safe(ports.porkbun),
      safe(ports.godaddy),
      safe(ports.aliyun),
      safe(ports.cloudflareRegistrarAccount),
      safe(ports.afternic),
      safe(ports.atom),
      safe(ports.sedo),
    ]);
    return { spaceship, porkbun, godaddy, aliyun, cloudflareRegistrarAccount, afternic, atom, sedo };
  }, [ports]);

  useEffect(() => {
    if (step !== "connections" && step !== "initial_import") return undefined;
    let current = true;
    void readCloudflareNotice(ports.cloudflare).then((read) => { if (current) setCloudflare(read); });
    void readExtras().then((next) => { if (current) setExtras(next); });
    return () => { current = false; };
  }, [step, ports, readExtras]);

  const writable = onboardingWritable(publication);
  const extraProviders = buildExtraProviders(ports, extras, writable, pendingProviderId, settingsCopy.aliyunRegistrarName);
  const view = onboardingView(step, lease, publication, locale, cloudflare, cloudflarePending, extraProviders);

  const refreshWorkspaceAfterProvider = useCallback(() => {
    void readAuthoritativeWorkspacePublication(ports).then(
      (next) => { if (mounted.current) onPublication(next); },
      () => undefined,
    );
  }, [ports, onPublication]);

  const toggleProvider = useCallback((providerId: string, connect: boolean) => {
    if (view === null || view.step !== "connections") return;
    const provider = view.providers.find((entry) => entry.providerId === providerId);
    if (provider === undefined || !provider.admittedActions.includes(connect ? "connect" : "disconnect")) return;

    if (provider.providerId === "cloudflare") {
      if (cloudflarePending) return;
      const connectionRef = cloudflare?.status?.connectionRef ?? null;
      setCloudflarePending(true);
      void (async () => {
        try {
          if (connect) {
            const created = await ports.cloudflare.create("Cloudflare");
            await ports.cloudflare.activate(created.connectionRef);
          } else if (connectionRef !== null) {
            await ports.cloudflare.revoke(connectionRef);
          }
        } catch {
          // The Host's status names the reason; the settle read below reports it.
        }
        const read = await settleCloudflareNotice(ports.cloudflare, () => mounted.current);
        if (!mounted.current) return;
        setCloudflare(read);
        setCloudflarePending(false);
        if (connect && read.notice === "connected") refreshWorkspaceAfterProvider();
      })();
      return;
    }

    if (!connect || pendingProviderId !== null) return;
    const platform = providerIdToPlatform[providerId];
    if (platform === undefined) return;
    setPrepDialog({ providerId, platform, stage: "prepare", outcome: null });
  }, [view, cloudflarePending, cloudflare, ports, pendingProviderId, refreshWorkspaceAfterProvider]);

  const submitExtraConnect = (request: ConnectPrepareSubmit) => {
    if (prepDialog === null || pendingProviderId !== null) return;
    const targetId = prepDialog.providerId;
    setPendingProviderId(targetId);
    setPrepDialog((cur) => cur ? { ...cur, stage: "working", outcome: null } : cur);

    void (async () => {
      let rejected = false;
      try {
        if (targetId === "afternic") {
          await ports.afternic.connect(request.displayLabel);
        } else if (targetId === "cloudflare_registrar" && ports.cloudflareRegistrarAccount) {
          await ports.cloudflareRegistrarAccount.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        } else if (targetId === "spaceship" && ports.spaceship) {
          await ports.spaceship.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        } else if (targetId === "porkbun" && ports.porkbun) {
          await ports.porkbun.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        } else if (targetId === "godaddy" && ports.godaddy) {
          await ports.godaddy.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        } else if (targetId === "aliyun" && ports.aliyun) {
          await ports.aliyun.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        } else if (targetId === "atom" && ports.atom) {
          await ports.atom.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        } else if (targetId === "sedo" && ports.sedo) {
          await ports.sedo.submit({ schemaVersion: 1, action: "connect", displayLabel: request.displayLabel });
        }
      } catch {
        rejected = true;
      }

      let settled = await readExtras();
      for (let attempt = 0; attempt < 120 && mounted.current; attempt += 1) {
        const lane = targetId === "spaceship" ? settled.spaceship?.laneState
          : targetId === "porkbun" ? settled.porkbun?.laneState
            : targetId === "godaddy" ? settled.godaddy?.laneState
              : targetId === "aliyun" ? settled.aliyun?.laneState
                : targetId === "cloudflare_registrar" ? settled.cloudflareRegistrarAccount?.laneState
                  : targetId === "afternic" ? settled.afternic?.laneState
                    : targetId === "atom" ? settled.atom?.laneState
                      : targetId === "sedo" ? settled.sedo?.laneState
                        : "ready";
        if (lane !== "busy" && lane !== "recovering") break;
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
        settled = await readExtras();
      }
      if (!mounted.current) return;
      setExtras(settled);
      setPendingProviderId(null);

      const activeNow = buildExtraProviders(ports, settled, writable, null, settingsCopy.aliyunRegistrarName)
        .some((item) => item.providerId === targetId && item.connectionState === "connected");
      const succeeded = !rejected && activeNow;
      setPrepDialog((cur) => cur ? {
        ...cur,
        stage: "result",
        outcome: {
          succeeded,
          summary: succeeded ? settingsCopy.connectPrepSuccessSummary : settingsCopy.connectPrepFailedSummary,
        },
      } : cur);
      if (succeeded) refreshWorkspaceAfterProvider();
    })();
  };

  useEffect(() => { if (view === null) onFinish(); }, [view, onFinish]);
  if (view === null) return null;

  const onAction = (action: Exclude<ActivationAction, "submit_device" | "connect_provider" | "disconnect_provider">) => {
    if (!view.availableActions.includes(action)) return;
    const index = steps.indexOf(step);
    if (action === "skip" || action === "enter_workspace") onFinish();
    else if (action === "back") setStep(steps[Math.max(0, index - 1)]!);
    else if (action === "continue") setStep(steps[Math.min(steps.length - 1, index + 1)]!);
  };
  // Same path as the asset library: the domain is the deduplication key, so a repeat is `exists`.
  const addDomain = async (domain: CanonicalDomainName): Promise<AddDomainOutcome> => {
    const result = await addDomainAsset(ports.business, mutations, domain, publication.status.readGeneration);
    if (result.outcome !== "added" && result.outcome !== "re-adding") return result.outcome;
    setAdded((count) => count + 1);
    // The add is committed; a failed re-read only leaves the counts stale until the next publication.
    void readAuthoritativeWorkspacePublication(ports, result.accepted.receipt.readGeneration).then(onPublication, () => undefined);
    return result.outcome;
  };

  const totalWorkspaceDomains = publication.portfolio?.totalRows ?? 0;

  return (
    <NativeWindow locale={locale} windowFrame={windowFrame} context={copy.tagline}>
      <div className="onboarding-stage">
        <ActivationWizard
          locale={locale}
          view={view}
          onAction={onAction}
          onToggleProvider={toggleProvider}
          multiPlatform={extraProviders.length > 0}
          workspaceDomainCount={totalWorkspaceDomains}
          {...(cloudflare === null ? {} : { connectionsNotice: settingsCopy[cloudflareNoticeCopyKey[cloudflare.notice]] })}
          importActions={(
            <>
              {added > 0 ? <span className="gd-t-meta">{copy.addedDomains.replace("{count}", formatNumber(locale, added))}</span> : null}
              <Button size="sm" onClick={() => setAdding(true)}>{assetCopy.addDomain}</Button>
            </>
          )}
        />
      </div>
      <AddDomainDialog locale={locale} open={adding} onClose={() => setAdding(false)} onSubmit={addDomain} />
      <ConnectPrepareDialog
        locale={locale}
        platform={prepDialog?.platform ?? null}
        stage={prepDialog?.stage ?? "prepare"}
        outcome={prepDialog?.outcome ?? null}
        cloudflareZoneAvailable={false}
        cloudflareRegistrarAvailable={prepDialog?.providerId === "cloudflare_registrar"}
        onSubmit={submitExtraConnect}
        onRetry={() => setPrepDialog((cur) => cur ? { ...cur, stage: "prepare", outcome: null } : cur)}
        onClose={() => setPrepDialog(null)}
      />
    </NativeWindow>
  );
}
