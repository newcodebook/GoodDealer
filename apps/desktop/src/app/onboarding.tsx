import {
  projectActivationWizardViewModel,
  type ActivationAction,
  type ActivationWizardViewModel,
  type CanonicalDomainName,
  type DomainProviderRole,
  type ImplementedProviderPlatform,
  type LaunchPlatformKind,
  type ProviderConnectionStatusResponse,
} from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Button } from "@gooddealer/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import type { LocalDeviceLease } from "../adapters/tauri";
import { NativeWindow, type ShellWindowFrame } from "../app-shell";
import {
  ConnectPrepareDialog,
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

const unavailableCloudflareProvider: OnboardingProviderItem = {
  providerId: "cloudflare",
  displayName: "Cloudflare",
  metadata: "Registrar + DNS",
  category: "dns",
  connectionState: "unavailable",
  admittedActions: [],
};

/**
 * The wizard view for one step, built only from Host facts and validated by the client-core
 * schema. Null means the facts do not form a valid step, and the caller leaves onboarding.
 */
export function onboardingView(
  step: OnboardingStep,
  lease: LocalDeviceLease,
  publication: AuthoritativeWorkspacePublication,
  _locale: Locale,
  providers: readonly OnboardingProviderItem[] = [],
): ActivationWizardViewModel | null {
  const sync = publication.sync;
  const listedProviders = providers.length > 0 ? providers : [unavailableCloudflareProvider];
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
        const connectedCount = listedProviders.filter((item) => item.connectionState === "connected").length;
        const canConnectAny = listedProviders.some((item) => item.admittedActions.includes("connect"));
        const canDisconnectAny = listedProviders.some((item) => item.admittedActions.includes("disconnect"));
        return {
          step,
          providers: listedProviders,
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
        const connectedCount = listedProviders.filter((item) => item.connectionState === "connected").length;
        return {
          step,
          connectedCount,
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

function providerCatalogEntries(aliyunName: string): readonly {
  readonly providerId: ImplementedProviderPlatform;
  readonly displayName: string;
  readonly metadata: string;
  readonly category: DomainProviderRole;
}[] {
  return [
    { providerId: "cloudflare", displayName: "Cloudflare", metadata: "Registrar + DNS", category: "dns" },
    { providerId: "spaceship", displayName: "Spaceship", metadata: "Registrar + SellerHub", category: "registrar" },
    { providerId: "porkbun", displayName: "Porkbun", metadata: "Registrar + DNS", category: "registrar" },
    { providerId: "godaddy", displayName: "GoDaddy", metadata: "Personal Access Token", category: "registrar" },
    { providerId: "aliyun", displayName: aliyunName, metadata: "AccessKey", category: "registrar" },
    { providerId: "namecheap", displayName: "Namecheap", metadata: "Registrar + DNS", category: "registrar" },
    { providerId: "ename", displayName: "eName", metadata: "Official Login (CNY)", category: "registrar" },
    { providerId: "22cn", displayName: "22.cn", metadata: "Official Login (CNY)", category: "registrar" },
    { providerId: "afternic", displayName: "Afternic", metadata: "Portfolio API Key", category: "marketplace" },
    { providerId: "atom", displayName: "Atom", metadata: "Seller API Token", category: "marketplace" },
    { providerId: "sedo", displayName: "Sedo", metadata: "Basic API", category: "marketplace" },
  ];
}

function buildProviders(
  status: ProviderConnectionStatusResponse | null,
  writable: boolean,
  pendingId: string | null,
  lastFailedId: string | null,
  aliyunName: string,
): readonly OnboardingProviderItem[] {
  return providerCatalogEntries(aliyunName).map(({ providerId, displayName, metadata, category }) => {
    if (pendingId === providerId || status?.laneState === "busy" || status?.laneState === "recovering") {
      return { providerId, displayName, metadata, category, connectionState: "connecting", admittedActions: [] };
    }
    if (status === null) {
      return { providerId, displayName, metadata, category, connectionState: "unavailable", admittedActions: [] };
    }
    if (status.connections.some((conn) => conn.platform === providerId && conn.lifecycleStatus === "active")) {
      return { providerId, displayName, metadata, category, connectionState: "connected", admittedActions: [] };
    }
    if (!writable || status.laneState !== "ready" || !status.captureSupported) {
      return { providerId, displayName, metadata, category, connectionState: "unavailable", admittedActions: [] };
    }
    return {
      providerId,
      displayName,
      metadata,
      category,
      connectionState: lastFailedId === providerId ? "failed" : "disconnected",
      admittedActions: ["connect"],
    };
  });
}

const providerIdToPlatform: Readonly<Record<string, LaunchPlatformKind>> = {
  cloudflare: "cloudflare",
  spaceship: "spaceship",
  porkbun: "porkbun",
  godaddy: "godaddy",
  aliyun: "aliyun",
  namecheap: "namecheap",
  ename: "ename",
  "22cn": "22cn",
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

  const [providerStatus, setProviderStatus] = useState<ProviderConnectionStatusResponse | null>(null);
  const [pendingProviderId, setPendingProviderId] = useState<string | null>(null);
  const [lastFailedId, setLastFailedId] = useState<string | null>(null);
  const [prepDialog, setPrepDialog] = useState<{
    readonly providerId: string;
    readonly platform: LaunchPlatformKind;
    readonly stage: ConnectDialogStage;
    readonly outcome: ConnectDialogOutcome | null;
  } | null>(null);

  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const readProviderStatus = useCallback(async (): Promise<ProviderConnectionStatusResponse | null> => {
    try {
      return await ports.providerConnections.status();
    } catch {
      return null;
    }
  }, [ports.providerConnections]);

  useEffect(() => {
    if (step !== "connections" && step !== "initial_import") return undefined;
    let current = true;
    void readProviderStatus().then((next) => { if (current) setProviderStatus(next); });
    return () => { current = false; };
  }, [step, readProviderStatus]);

  useEffect(() => {
    if (
      (step !== "connections" && step !== "initial_import")
      || (providerStatus?.laneState !== "recovering" && providerStatus?.laneState !== "busy")
    ) {
      return undefined;
    }
    let current = true;
    const timer = globalThis.setInterval(() => {
      void readProviderStatus().then((next) => { if (current) setProviderStatus(next); });
    }, 1500);
    return () => {
      current = false;
      globalThis.clearInterval(timer);
    };
  }, [step, providerStatus?.laneState, readProviderStatus]);

  const writable = onboardingWritable(publication);
  const providers = buildProviders(providerStatus, writable, pendingProviderId, lastFailedId, settingsCopy.aliyunRegistrarName);
  const view = onboardingView(step, lease, publication, locale, providers);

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
    if (!connect || pendingProviderId !== null) return;
    const platform = providerIdToPlatform[providerId];
    if (platform === undefined) return;
    setPrepDialog({ providerId, platform, stage: "prepare", outcome: null });
  }, [view, pendingProviderId]);

  const submitProviderConnect = (request: ConnectPrepareSubmit) => {
    if (prepDialog === null || pendingProviderId !== null) return;
    const targetId = prepDialog.providerId as ImplementedProviderPlatform;
    setPendingProviderId(targetId);
    setLastFailedId((prev) => (prev === targetId ? null : prev));
    setPrepDialog((cur) => cur ? { ...cur, stage: "working", outcome: null } : cur);

    void (async () => {
      let rejected = false;
      try {
        await ports.providerConnections.connect({
          platform: targetId,
          displayLabel: request.displayLabel,
        });
      } catch {
        rejected = true;
      }

      let settled = await readProviderStatus();
      for (let attempt = 0; attempt < 120 && mounted.current; attempt += 1) {
        const lane = settled?.laneState;
        if (lane !== "busy" && lane !== "recovering") break;
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
        settled = await readProviderStatus();
      }
      if (!mounted.current) return;
      setProviderStatus(settled);
      setPendingProviderId(null);

      const activeNow = (settled?.connections ?? [])
        .some((conn) => conn.platform === targetId && conn.lifecycleStatus === "active");
      const succeeded = !rejected && activeNow;
      if (!succeeded) setLastFailedId(targetId);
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
          multiPlatform
          workspaceDomainCount={totalWorkspaceDomains}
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
        onSubmit={submitProviderConnect}
        onRetry={() => setPrepDialog((cur) => cur ? { ...cur, stage: "prepare", outcome: null } : cur)}
        onClose={() => setPrepDialog(null)}
      />
    </NativeWindow>
  );
}
