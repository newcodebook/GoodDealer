import type {
  AliyunRegistrarPort,
  AliyunRegistrarStatus,
  AfternicConnectionPort,
  AfternicConnectionsStatus,
  AtomMarketplacePort,
  AtomMarketplaceStatus,
  CloudflareRegistrarAccountPort,
  CloudflareRegistrarAccountStatus,
  DomainProviderRole,
  GoDaddyRegistrarPort,
  GoDaddyRegistrarStatus,
  LaunchPlatformKind,
  PorkbunRegistrarPort,
  PorkbunRegistrarStatus,
  SedoMarketplacePort,
  SedoMarketplaceStatus,
  SellerHubPort,
  SellerHubStatus,
  SpaceshipRegistrarPort,
  SpaceshipRegistrarStatus,
} from "@gooddealer/client-core";
import { formatDate, formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Banner, Button, Dialog, Panel, Tag } from "@gooddealer/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import type { CloudflareConnectionStatus, CloudflareRetirementCandidate } from "../../adapters/tauri";
import {
  cloudflareNotice,
  cloudflareNoticeCopyKey,
  type CloudflareConnectionPort,
  type CloudflareNotice,
} from "./cloudflare-notice";
import {
  ConnectPrepareDialog,
  type CloudflareConnectMode,
  type ConnectDialogOutcome,
  type ConnectDialogStage,
  type ConnectPrepareSubmit,
} from "./connect-prepare-dialog";
import { launchPlatformCatalog, type PlatformCatalogEntry, type PlatformCategoryFilter } from "./platform-catalog";
import "./connections-hub.css";

export interface ConnectionsHubPorts {
  readonly cloudflare: CloudflareConnectionPort;
  readonly afternic: AfternicConnectionPort;
  readonly cloudflareRegistrarAccount?: CloudflareRegistrarAccountPort;
  readonly spaceship?: SpaceshipRegistrarPort;
  readonly sellerhub?: SellerHubPort;
  readonly aliyun?: AliyunRegistrarPort;
  readonly godaddy?: GoDaddyRegistrarPort;
  readonly porkbun?: PorkbunRegistrarPort;
  readonly atom?: AtomMarketplacePort;
  readonly sedo?: SedoMarketplacePort;
}

export interface ConnectionsHubProps {
  readonly locale: Locale;
  readonly writable: boolean;
  readonly ports: ConnectionsHubPorts;
  readonly revision?: number;
  readonly onChanged: () => void;
}

type StandardInventoryStatus =
  | CloudflareRegistrarAccountStatus
  | AliyunRegistrarStatus
  | GoDaddyRegistrarStatus
  | PorkbunRegistrarStatus
  | AtomMarketplaceStatus
  | SedoMarketplaceStatus;

type StandardInventoryPort = {
  submit(intent:
    | { readonly schemaVersion: 1; readonly action: "connect" }
    | { readonly schemaVersion: 1; readonly action: "refresh"; readonly connectionId: string }
    | { readonly schemaVersion: 1; readonly action: "revoke"; readonly connectionId: string }): Promise<void>;
};

interface HubSnapshot {
  readonly cloudflare: {
    readonly status: CloudflareConnectionStatus | null;
    readonly notice: CloudflareNotice;
  };
  readonly retirementCandidates: readonly CloudflareRetirementCandidate[];
  readonly cloudflareRegistrarAccount: CloudflareRegistrarAccountStatus | null | "error";
  readonly afternic: AfternicConnectionsStatus | null | "error";
  readonly spaceship: SpaceshipRegistrarStatus | null | "error";
  readonly sellerhub: SellerHubStatus | null | "error";
  readonly aliyun: AliyunRegistrarStatus | null | "error";
  readonly godaddy: GoDaddyRegistrarStatus | null | "error";
  readonly porkbun: PorkbunRegistrarStatus | null | "error";
  readonly atom: AtomMarketplaceStatus | null | "error";
  readonly sedo: SedoMarketplaceStatus | null | "error";
}

type DisconnectTarget =
  | { readonly kind: "cloudflare_zone"; readonly connectionRef: string; readonly name: string }
  | { readonly kind: "afternic"; readonly connectionId: string; readonly name: string }
  | { readonly kind: "spaceship"; readonly connectionId: string; readonly name: string; readonly useSellerHub: boolean }
  | {
      readonly kind: "standard";
      readonly port: StandardInventoryPort;
      readonly connectionId: string;
      readonly name: string;
    };

interface ConnectSession {
  readonly platform: LaunchPlatformKind;
  readonly mode: CloudflareConnectMode;
  readonly stage: ConnectDialogStage;
  readonly outcome: ConnectDialogOutcome | null;
  readonly submitted: boolean;
  readonly rejected: boolean;
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

function formatUtc(locale: Locale, iso: string): string {
  return `${formatDate(locale, Date.parse(iso), { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC`;
}

function readOptional<T>(port: { status(): Promise<T> } | undefined): Promise<T | null | "error"> {
  if (port === undefined) return Promise.resolve(null);
  return port.status().catch(() => "error" as const);
}

function isObjectStatus<T extends object>(value: T | null | "error"): value is T {
  return value !== null && value !== "error";
}

function isLaneBusy(value: { readonly laneState: string } | null | "error"): boolean {
  return isObjectStatus(value) && (value.laneState === "busy" || value.laneState === "recovering");
}

function snapshotSignature(snap: HubSnapshot): string {
  return JSON.stringify({
    cf: snap.cloudflare.status === null ? null : {
      s: snap.cloudflare.status.state,
      r: snap.cloudflare.status.connectionRef,
      reg: snap.cloudflare.status.registrar?.lastScan?.completedAt ?? null,
    },
    ret: snap.retirementCandidates.map((c) => `${c.connectionRef}:${c.action}`),
    cfReg: isObjectStatus(snap.cloudflareRegistrarAccount) ? snap.cloudflareRegistrarAccount.connections : snap.cloudflareRegistrarAccount,
    af: isObjectStatus(snap.afternic) ? snap.afternic.connections : snap.afternic,
    sp: isObjectStatus(snap.spaceship) ? snap.spaceship.connections : snap.spaceship,
    sh: isObjectStatus(snap.sellerhub) ? snap.sellerhub.connections : snap.sellerhub,
    al: isObjectStatus(snap.aliyun) ? snap.aliyun.connections : snap.aliyun,
    gd: isObjectStatus(snap.godaddy) ? snap.godaddy.connections : snap.godaddy,
    pb: isObjectStatus(snap.porkbun) ? snap.porkbun.connections : snap.porkbun,
    at: isObjectStatus(snap.atom) ? snap.atom.connections : snap.atom,
    se: isObjectStatus(snap.sedo) ? snap.sedo.connections : snap.sedo,
  });
}

function roleTagLabel(copy: ReturnType<typeof getPresentationCopy<"settings">>, role: DomainProviderRole): string {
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

type CopyPrefix =
  | "cloudflareRegistrarAccount"
  | "aliyunRegistrar"
  | "godaddyRegistrar"
  | "porkbunRegistrar"
  | "atomMarketplace"
  | "sedoMarketplace"
  | "spaceshipRegistrar"
  | "sellerHub";

function inventoryOutcomeMessage(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  prefix: CopyPrefix,
  lastOperation: { readonly kind: string; readonly outcome: string } | null,
): string | null {
  if (lastOperation === null || lastOperation.kind.endsWith("_revoke")) return null;
  const map: Record<string, string> = {
    confirmed: copy[`${prefix}Imported`],
    unqualified: copy[`${prefix}Qualification`],
    unreachable: copy[`${prefix}TryLater`],
    retry_later: copy[`${prefix}TryLater`],
    credential_rejected: copy[`${prefix}Permission`],
    credential_store_unavailable: copy.spaceshipRegistrarCustody,
    local_operation_blocked: copy.spaceshipRegistrarFailed,
    provider_response_rejected: copy[`${prefix}InvalidResponse`],
    capture_incomplete: copy.spaceshipRegistrarCapture,
    failed: copy.spaceshipRegistrarFailed,
  };
  return map[lastOperation.outcome] ?? copy.spaceshipRegistrarFailed;
}

function afternicOutcomeMessage(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  lastOperation: AfternicConnectionsStatus["lastOperation"],
): string | null {
  if (lastOperation === null || lastOperation.kind === "afternic_revoke") return null;
  const map: Record<AfternicConnectionsStatus["lastOperation"] extends infer T ? T extends { readonly outcome: infer O } ? O & string : never : never, string | null> = {
    confirmed: null,
    unconfirmed: copy.afternicActionUnconfirmed,
    unqualified: copy.afternicQualificationPending,
    unreachable: copy.afternicTryLater,
    retry_later: copy.afternicTryLater,
    credential_rejected: copy.afternicCredentialRejected,
    credential_store_unavailable: copy.afternicCredentialStoreUnavailable,
    local_operation_blocked: copy.afternicLocalOperationBlocked,
    provider_response_rejected: copy.afternicProviderResponseRejected,
    failed: copy.afternicActionUnconfirmed,
  };
  return map[lastOperation.outcome];
}

function buildConnectOutcome(
  locale: Locale,
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  session: ConnectSession,
  snap: HubSnapshot,
): ConnectDialogOutcome {
  if (session.platform === "cloudflare" && session.mode === "zone") {
    const notice = snap.cloudflare.notice;
    const message = copy[cloudflareNoticeCopyKey[notice]];
    const ok = !session.rejected && snap.cloudflare.status?.state === "ready"
      && (snap.cloudflare.status.lastOperation === null || snap.cloudflare.status.lastOperation.outcome === "confirmed");
    return {
      succeeded: ok,
      summary: message,
      roleBadges: ok ? [{ label: copy.cloudflareModeZone, tone: "success" }] : [],
    };
  }
  if (session.platform === "spaceship") {
    const sp = isObjectStatus(snap.spaceship) ? snap.spaceship : null;
    const sh = isObjectStatus(snap.sellerhub) ? snap.sellerhub : null;
    const spActive = sp?.connections.some((c) => c.state === "active") ?? false;
    const shActive = sh?.connections.some((c) => c.state === "active") ?? false;
    const lastOp = sp?.lastOperation ?? null;
    const ok = !session.rejected && (lastOp?.outcome === "confirmed" || (spActive || shActive));
    const roleBadges: { readonly label: string; readonly tone: "success" | "warning" | "neutral" }[] = [
      {
        label: spActive
          ? fill(copy.statusRoleActive, { role: copy.roleRegistrarShort })
          : fill(copy.statusRoleMissingScope, { role: copy.roleRegistrarShort }),
        tone: spActive ? "success" : "warning",
      },
      {
        label: shActive
          ? fill(copy.statusRoleActive, { role: "SellerHub" })
          : fill(copy.statusRoleMissingScope, { role: "SellerHub" }),
        tone: shActive ? "success" : "warning",
      },
    ];
    const message = lastOp ? inventoryOutcomeMessage(copy, "spaceshipRegistrar", lastOp) : null;
    return {
      succeeded: ok,
      summary: message ?? (ok ? copy.spaceshipRegistrarImported : copy.spaceshipRegistrarFailed),
      roleBadges,
    };
  }
  if (session.platform === "afternic") {
    const af = isObjectStatus(snap.afternic) ? snap.afternic : null;
    const lastOp = af?.lastOperation ?? null;
    const ok = !session.rejected && lastOp?.outcome === "confirmed";
    const err = lastOp ? afternicOutcomeMessage(copy, lastOp) : null;
    const latest = af?.connections.at(-1)?.lastScan ?? null;
    const detail = ok && latest
      ? `${copy.afternicInventoryCount.replace("{count}", formatNumber(locale, latest.observed))} · ${copy.afternicImportedCount.replace("{count}", formatNumber(locale, latest.imported))}`
      : undefined;
    return {
      succeeded: ok,
      summary: err ?? (ok ? copy.afternicActive : copy.afternicActionUnconfirmed),
      ...(detail === undefined ? {} : { detail }),
    };
  }
  const map: Partial<Record<LaunchPlatformKind, { readonly status: StandardInventoryStatus | null | "error"; readonly prefix: CopyPrefix }>> = {
    cloudflare: { status: snap.cloudflareRegistrarAccount, prefix: "cloudflareRegistrarAccount" },
    aliyun: { status: snap.aliyun, prefix: "aliyunRegistrar" },
    godaddy: { status: snap.godaddy, prefix: "godaddyRegistrar" },
    porkbun: { status: snap.porkbun, prefix: "porkbunRegistrar" },
    atom: { status: snap.atom, prefix: "atomMarketplace" },
    sedo: { status: snap.sedo, prefix: "sedoMarketplace" },
  };
  const target = map[session.platform];
  const st = target && isObjectStatus(target.status) ? target.status : null;
  const lastOp = st?.lastOperation ?? null;
  const ok = !session.rejected && lastOp?.outcome === "confirmed";
  const msg = target && lastOp ? inventoryOutcomeMessage(copy, target.prefix, lastOp) : null;
  return {
    succeeded: ok,
    summary: msg ?? copy.spaceshipRegistrarFailed,
  };
}

function isSettledConnect(session: ConnectSession, snap: HubSnapshot): boolean {
  if (!session.submitted) return false;
  switch (session.platform) {
    case "cloudflare":
      return session.mode === "zone"
        ? snap.cloudflare.notice !== "busy" && snap.cloudflare.notice !== "recovering"
        : !isLaneBusy(snap.cloudflareRegistrarAccount);
    case "spaceship":
      return !isLaneBusy(snap.spaceship) && !isLaneBusy(snap.sellerhub);
    case "afternic":
      return !isLaneBusy(snap.afternic);
    case "aliyun":
      return !isLaneBusy(snap.aliyun);
    case "godaddy":
      return !isLaneBusy(snap.godaddy);
    case "porkbun":
      return !isLaneBusy(snap.porkbun);
    case "atom":
      return !isLaneBusy(snap.atom);
    case "sedo":
      return !isLaneBusy(snap.sedo);
    default:
      return true;
  }
}

/**
 * Unified Provider Connections Hub (ADR-0035).
 * Replaces the dual read-only summary + 11 stacked per-provider maintenance panels with:
 * 1) Connected accounts grouped per real connection (Spaceship & Cloudflare unified), and
 * 2) 12-platform directory with role filters and a standardized 4-step connect flow.
 */
export function ConnectionsHub({ locale, writable, ports, revision = 0, onChanged }: ConnectionsHubProps) {
  const copy = getPresentationCopy(locale, "settings");
  const [snap, setSnap] = useState<HubSnapshot | null>(null);
  const [roleFilter, setRoleFilter] = useState<PlatformCategoryFilter>("all");
  const [busyAction, setBusyAction] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [connectSession, setConnectSession] = useState<ConnectSession | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectTarget | null>(null);
  const [cfRetireConfirm, setCfRetireConfirm] = useState<CloudflareRetirementCandidate | null>(null);
  const [cfRetireResult, setCfRetireResult] = useState<"complete" | "failed" | "revoked" | "revoke_failed" | null>(null);
  const [pollTick, setPollTick] = useState(0);

  const generation = useRef(0);
  const prevSig = useRef<string | null>(null);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const connectRef = useRef<ConnectSession | null>(null);
  connectRef.current = connectSession;

  useEffect(() => {
    const ticket = ++generation.current;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const loadAll = async () => {
      const [
        cfStatus,
        retirementCandidates,
        cloudflareRegistrarAccount,
        afternic,
        spaceship,
        sellerhub,
        aliyun,
        godaddy,
        porkbun,
        atom,
        sedo,
      ] = await Promise.all([
        ports.cloudflare.status().catch(() => null),
        writable ? ports.cloudflare.retirementCandidates().catch(() => [] as readonly CloudflareRetirementCandidate[]) : Promise.resolve([]),
        readOptional(ports.cloudflareRegistrarAccount),
        readOptional(ports.afternic),
        readOptional(ports.spaceship),
        readOptional(ports.sellerhub),
        readOptional(ports.aliyun),
        readOptional(ports.godaddy),
        readOptional(ports.porkbun),
        readOptional(ports.atom),
        readOptional(ports.sedo),
      ]);
      if (ticket !== generation.current) return;

      const next: HubSnapshot = {
        cloudflare: { status: cfStatus, notice: cloudflareNotice(cfStatus) },
        retirementCandidates,
        cloudflareRegistrarAccount,
        afternic,
        spaceship,
        sellerhub,
        aliyun,
        godaddy,
        porkbun,
        atom,
        sedo,
      };
      setSnap(next);

      const sig = snapshotSignature(next);
      if (prevSig.current !== null && prevSig.current !== sig) {
        changedRef.current();
      }
      prevSig.current = sig;

      const curConnect = connectRef.current;
      if (curConnect !== null && curConnect.stage === "working" && isSettledConnect(curConnect, next)) {
        setConnectSession({
          ...curConnect,
          stage: "result",
          outcome: buildConnectOutcome(locale, copy, curConnect, next),
        });
      }

      const anyBusy =
        next.cloudflare.notice === "busy" ||
        next.cloudflare.notice === "recovering" ||
        isLaneBusy(next.cloudflareRegistrarAccount) ||
        isLaneBusy(next.afternic) ||
        isLaneBusy(next.spaceship) ||
        isLaneBusy(next.sellerhub) ||
        isLaneBusy(next.aliyun) ||
        isLaneBusy(next.godaddy) ||
        isLaneBusy(next.porkbun) ||
        isLaneBusy(next.atom) ||
        isLaneBusy(next.sedo) ||
        (isObjectStatus(next.afternic) && next.afternic.controlledAcceptance !== null);

      if (anyBusy) {
        timer = setTimeout(() => { void loadAll(); }, 1000);
      }
    };

    void loadAll();
    return () => {
      generation.current += 1;
      clearTimeout(timer);
    };
  }, [ports, writable, revision, pollTick, locale, copy]);

  const runAction = useCallback((fn: () => Promise<void>) => {
    if (!writable || busyAction) return;
    setBusyAction(true);
    setActionNotice(null);
    const ticket = generation.current;
    void fn()
      .then(
        () => {
          if (ticket === generation.current) setActionNotice(null);
        },
        () => {
          if (ticket === generation.current) setActionNotice(copy.spaceshipRegistrarFailed);
        },
      )
      .finally(() => {
        if (ticket === generation.current) {
          setBusyAction(false);
          setPollTick((v) => v + 1);
        }
      });
  }, [writable, busyAction, copy]);

  const submitConnect = (request: ConnectPrepareSubmit) => {
    if (!writable || busyAction) return;
    const session: ConnectSession = {
      platform: request.platform,
      mode: request.cloudflareMode,
      stage: "working",
      outcome: null,
      submitted: false,
      rejected: false,
    };
    setConnectSession(session);
    const ticket = generation.current;

    const invoke = async () => {
      if (request.platform === "cloudflare") {
        if (request.cloudflareMode === "zone") {
          const created = await ports.cloudflare.create("Cloudflare");
          await ports.cloudflare.activate(created.connectionRef);
        } else if (ports.cloudflareRegistrarAccount) {
          await ports.cloudflareRegistrarAccount.submit({ schemaVersion: 1, action: "connect" });
        }
        return;
      }
      if (request.platform === "afternic") {
        await ports.afternic.connect(request.displayLabel);
        return;
      }
      const targetPort: StandardInventoryPort | undefined =
        request.platform === "spaceship" ? ports.spaceship
          : request.platform === "aliyun" ? ports.aliyun
            : request.platform === "godaddy" ? ports.godaddy
              : request.platform === "porkbun" ? ports.porkbun
                : request.platform === "atom" ? ports.atom
                  : request.platform === "sedo" ? ports.sedo
                    : undefined;
      if (targetPort) {
        await targetPort.submit({ schemaVersion: 1, action: "connect" });
      }
    };

    void invoke()
      .then(
        () => {
          if (ticket === generation.current) {
            setConnectSession((cur) => cur ? { ...cur, submitted: true, rejected: false } : cur);
          }
        },
        () => {
          if (ticket === generation.current) {
            setConnectSession((cur) => cur ? { ...cur, submitted: true, rejected: true } : cur);
          }
        },
      )
      .finally(() => {
        if (ticket === generation.current) setPollTick((v) => v + 1);
      });
  };

  const confirmDisconnect = () => {
    const target = disconnectTarget;
    if (target === null) return;
    setDisconnectTarget(null);
    if (target.kind === "cloudflare_zone") {
      runAction(() => ports.cloudflare.revoke(target.connectionRef));
    } else if (target.kind === "afternic") {
      runAction(() => ports.afternic.revoke(target.connectionId));
    } else if (target.kind === "spaceship") {
      const port = target.useSellerHub ? ports.sellerhub : ports.spaceship;
      if (port) {
        runAction(() => port.submit({ schemaVersion: 1, action: "revoke", connectionId: target.connectionId }));
      }
    } else {
      runAction(() => target.port.submit({ schemaVersion: 1, action: "revoke", connectionId: target.connectionId }));
    }
  };

  const runCloudflareRetirement = async (candidate: CloudflareRetirementCandidate) => {
    if (!writable || busyAction) return;
    setCfRetireConfirm(null);
    setBusyAction(true);
    setCfRetireResult(null);
    const ticket = generation.current;
    try {
      const revoke = candidate.action === "retry_revoke";
      if (revoke) await ports.cloudflare.revoke(candidate.connectionRef);
      else {
        await ports.cloudflare.purge(
          candidate.connectionRef,
          candidate.action === "retry_retirement" ? "retry_pending" : "confirm_retirement",
        );
      }
      for (let poll = 0; poll < 120; poll += 1) {
        if (generation.current !== ticket) return;
        const st = await ports.cloudflare.status();
        if (st.state !== "busy") {
          const candidates = await ports.cloudflare.retirementCandidates();
          const complete = st.lastOperation?.kind === (revoke ? "revoke" : "purge")
            && st.lastOperation.outcome === "confirmed"
            && !candidates.some((item) => item.connectionRef === candidate.connectionRef);
          setCfRetireResult(complete ? (revoke ? "revoked" : "complete") : (revoke ? "revoke_failed" : "failed"));
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
      }
    } catch {
      if (generation.current === ticket) {
        setCfRetireResult(candidate.action === "retry_revoke" ? "revoke_failed" : "failed");
      }
    } finally {
      if (generation.current === ticket) {
        setBusyAction(false);
        setPollTick((v) => v + 1);
      }
    }
  };

  const cfStatus = snap?.cloudflare.status ?? null;
  const cfNotice = snap?.cloudflare.notice ?? "unreadable";
  const cfZoneConnectable = writable
    && cfStatus !== null
    && cfStatus.qualified
    && cfStatus.capturable
    && cfStatus.state === "not-configured"
    && cfNotice !== "busy"
    && cfNotice !== "recovering"
    && cfNotice !== "blocked";
  const cfRegStatus = snap && isObjectStatus(snap.cloudflareRegistrarAccount) ? snap.cloudflareRegistrarAccount : null;
  const cfRegConnectable = writable
    && cfRegStatus !== null
    && cfRegStatus.laneState === "ready"
    && cfRegStatus.observeQualified
    && cfRegStatus.observeEntitled
    && cfRegStatus.capturable;

  const platformAvailability = (entry: PlatformCatalogEntry): {
    readonly connectable: boolean;
    readonly configuredCount: number;
    readonly reason: string | null;
  } => {
    if (!entry.implemented || snap === null) {
      return { connectable: false, configuredCount: 0, reason: null };
    }
    if (entry.platform === "cloudflare") {
      const zoneCount = cfStatus !== null && cfStatus.connectionRef !== null && cfStatus.state === "ready" ? 1 : 0;
      const regCount = cfRegStatus?.connections.filter((c) => c.state !== "revoked").length ?? 0;
      const reason = cfNotice !== "connected" && cfNotice !== "notConfigured"
        ? copy[cloudflareNoticeCopyKey[cfNotice]]
        : cfRegStatus !== null && !cfRegStatus.observeEntitled
          ? copy.cloudflareRegistrarAccountEntitlement
          : null;
      return {
        connectable: cfZoneConnectable || cfRegConnectable,
        configuredCount: zoneCount + regCount,
        reason,
      };
    }
    if (entry.platform === "spaceship") {
      const sp = isObjectStatus(snap.spaceship) ? snap.spaceship : null;
      const sh = isObjectStatus(snap.sellerhub) ? snap.sellerhub : null;
      const ids = new Set([
        ...(sp?.connections.filter((c) => c.state !== "revoked").map((c) => c.connectionId) ?? []),
        ...(sh?.connections.filter((c) => c.state !== "revoked").map((c) => c.connectionId) ?? []),
      ]);
      const connectable = writable && sp !== null && sp.laneState === "ready" && sp.connectAvailable && sp.capturable;
      const reason = sp === null ? (snap.spaceship === "error" ? copy.spaceshipRegistrarUnavailable : null)
        : !sp.observeEntitled && !sh?.observeEntitled ? copy.spaceshipRegistrarEntitlement
          : (!sp.observeQualified && !sh?.observeQualified) || !sp.capturable ? copy.spaceshipRegistrarQualification
            : null;
      return { connectable, configuredCount: ids.size, reason };
    }
    if (entry.platform === "afternic") {
      const af = isObjectStatus(snap.afternic) ? snap.afternic : null;
      const controlled = af?.controlledAcceptance ?? null;
      const connectable = writable
        && af !== null
        && af.laneState === "ready"
        && af.observeEntitled
        && (af.observeQualified || controlled !== null)
        && af.capturable
        && (controlled === null || controlled.connectionId === null);
      const reason = af === null ? (snap.afternic === "error" ? copy.afternicReadFailed : null)
        : !af.observeEntitled ? copy.afternicEntitlementRequired
          : !af.observeQualified && controlled === null ? copy.afternicQualificationPending
            : !af.capturable ? copy.afternicCaptureUnavailable
              : null;
      return {
        connectable,
        configuredCount: af?.connections.filter((c) => c.state !== "revoked").length ?? 0,
        reason,
      };
    }
    const lookup: Partial<Record<LaunchPlatformKind, { readonly st: StandardInventoryStatus | null | "error"; readonly prefix: CopyPrefix }>> = {
      aliyun: { st: snap.aliyun, prefix: "aliyunRegistrar" },
      godaddy: { st: snap.godaddy, prefix: "godaddyRegistrar" },
      porkbun: { st: snap.porkbun, prefix: "porkbunRegistrar" },
      atom: { st: snap.atom, prefix: "atomMarketplace" },
      sedo: { st: snap.sedo, prefix: "sedoMarketplace" },
    };
    const item = lookup[entry.platform];
    if (!item || item.st === null) return { connectable: false, configuredCount: 0, reason: null };
    if (item.st === "error") return { connectable: false, configuredCount: 0, reason: copy[`${item.prefix}Unavailable`] };
    const st = item.st;
    const connectable = writable && st.laneState === "ready" && st.observeQualified && st.observeEntitled && st.capturable;
    const reason = !st.observeEntitled ? copy[`${item.prefix}Entitlement`]
      : !st.observeQualified || !st.capturable ? copy[`${item.prefix}Qualification`]
        : null;
    return {
      connectable,
      configuredCount: st.connections.filter((c) => c.state !== "revoked").length,
      reason,
    };
  };

  // Build Connected Accounts cards.
  const spaceshipReg = snap && isObjectStatus(snap.spaceship) ? snap.spaceship : null;
  const spaceshipHub = snap && isObjectStatus(snap.sellerhub) ? snap.sellerhub : null;
  const spaceshipIds = [...new Set([
    ...(spaceshipReg?.connections.map((c) => c.connectionId) ?? []),
    ...(spaceshipHub?.connections.map((c) => c.connectionId) ?? []),
  ])];

  const hasCloudflareZoneCard = cfStatus !== null
    && cfStatus.connectionRef !== null
    && (cfStatus.state === "ready" || cfNotice === "busy" || cfNotice === "recovering" || cfNotice === "blocked");

  const showStandaloneCloudflareBanner = snap !== null
    && !hasCloudflareZoneCard
    && (cfNotice === "unreadable"
      || cfNotice === "revoked"
      || cfNotice === "blocked"
      || cfNotice === "busy"
      || cfNotice === "recovering"
      || cfNotice === "operationFailed"
      || cfNotice === "operationUnconfirmed"
      || cfNotice === "zoneUnimportable"
      || cfNotice === "providerUnreachable"
      || cfNotice === "providerRetryLater"
      || cfNotice === "credentialRejected");

  const renderStandardCards = (
    platformName: string,
    role: DomainProviderRole,
    prefix: CopyPrefix,
    refreshLabel: string,
    port: StandardInventoryPort | undefined,
    st: StandardInventoryStatus | null | "error",
  ) => {
    if (!port || !isObjectStatus(st)) return null;
    const canScan = writable && !busyAction && st.laneState === "ready" && st.observeQualified && st.observeEntitled;
    const opMsg = st.laneState !== "busy" ? inventoryOutcomeMessage(copy, prefix, st.lastOperation) : null;
    return st.connections.map((conn) => {
      const name = st.connections.length === 1 ? platformName : `${platformName} · ${conn.connectionId.slice(0, 8)}`;
      const scan = conn.lastScan;
      const stateText = conn.state === "active" ? copy.spaceshipRegistrarActive
        : conn.state === "prepared" ? copy.spaceshipRegistrarPrepared : copy.spaceshipRegistrarRevoked;
      const summary = scan === null ? copy.spaceshipRegistrarNeverScanned : copy.spaceshipRegistrarCounts
        .replace("{observed}", formatNumber(locale, scan.observed))
        .replace("{imported}", formatNumber(locale, scan.imported))
        .replace("{skipped}", formatNumber(locale, scan.skipped));
      const atomReview = scan && "standardReview" in scan ? (scan as AtomMarketplaceStatus["connections"][number]["lastScan"] & { readonly standardReview: NonNullable<AtomMarketplaceStatus["connections"][number]["lastScan"]>["standardReview"] }).standardReview : undefined;
      return (
        <div key={`${prefix}-${conn.connectionId}`} className="conn-hub-card">
          <div className="conn-hub-card-head">
            <div className="conn-hub-card-title">
              <strong>{name}</strong>
              <Tag>{roleTagLabel(copy, role)}</Tag>
              <Badge tone={conn.state === "active" ? "success" : conn.state === "prepared" ? "warning" : "neutral"} mono={false}>
                {stateText}
              </Badge>
            </div>
            {writable ? (
              <div className="conn-hub-actions">
                {conn.state === "active" || (conn.state === "prepared" && prefix !== "cloudflareRegistrarAccount") ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canScan}
                    aria-label={`${refreshLabel} ${name}`}
                    onClick={() => runAction(() => port.submit({ schemaVersion: 1, action: "refresh", connectionId: conn.connectionId }))}
                  >
                    {refreshLabel}
                  </Button>
                ) : null}
                {conn.state === "revoked" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyAction || st.laneState === "blocked"}
                    aria-label={`${copy.spaceshipRegistrarCleanup} ${name}`}
                    onClick={() => runAction(() => port.submit({ schemaVersion: 1, action: "revoke", connectionId: conn.connectionId }))}
                  >
                    {copy.spaceshipRegistrarCleanup}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busyAction || st.laneState === "blocked"}
                    aria-label={`${copy.spaceshipRegistrarDisconnect} ${name}`}
                    onClick={() => setDisconnectTarget({ kind: "standard", port, connectionId: conn.connectionId, name })}
                  >
                    {copy.spaceshipRegistrarDisconnect}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
          <div className="conn-hub-role-meta">
            <span>{summary}</span>
            {scan ? <span className="conn-hub-time">{formatUtc(locale, scan.completedAt)}</span> : null}
          </div>
          {conn.state === "active" && atomReview !== undefined ? (
            atomReview === null ? (
              <p className="gd-t-meta">{copy.atomStandardUnavailable}</p>
            ) : (
              <details className="conn-hub-atom-details">
                <summary>{copy.atomStandardCount.replace("{count}", formatNumber(locale, atomReview.observed))}</summary>
                {atomReview.sample.length > 0 ? (
                  <ul>{atomReview.sample.map((domain) => <li key={domain}>{domain}</li>)}</ul>
                ) : null}
              </details>
            )
          ) : null}
          {opMsg && st.lastOperation?.outcome !== "confirmed" ? <Banner tone="warning" title={opMsg} /> : null}
        </div>
      );
    });
  };

  const afternicSt = snap && isObjectStatus(snap.afternic) ? snap.afternic : null;
  const hasAnyConnectedCard =
    spaceshipIds.length > 0 ||
    hasCloudflareZoneCard ||
    showStandaloneCloudflareBanner ||
    (snap?.retirementCandidates.length ?? 0) > 0 ||
    cfRetireResult !== null ||
    (cfRegStatus?.connections.length ?? 0) > 0 ||
    (afternicSt?.connections.length ?? 0) > 0 ||
    (snap && isObjectStatus(snap.porkbun) && snap.porkbun.connections.length > 0) ||
    (snap && isObjectStatus(snap.godaddy) && snap.godaddy.connections.length > 0) ||
    (snap && isObjectStatus(snap.aliyun) && snap.aliyun.connections.length > 0) ||
    (snap && isObjectStatus(snap.atom) && snap.atom.connections.length > 0) ||
    (snap && isObjectStatus(snap.sedo) && snap.sedo.connections.length > 0);

  const filterButtons: readonly { readonly id: PlatformCategoryFilter; readonly label: string }[] = [
    { id: "all", label: copy.filterAll },
    { id: "registrar", label: copy.filterRegistrar },
    { id: "dns", label: copy.filterDns },
    { id: "marketplace", label: copy.filterMarketplace },
    { id: "acquisition", label: copy.filterAcquisition },
  ];

  const filteredDirectory = launchPlatformCatalog.filter(
    (entry) => roleFilter === "all" || entry.productRoles.includes(roleFilter),
  );

  return (
    <div className="conn-hub">
      <Panel
        title={copy.connectedAccountsTitle}
        actions={
          <Button type="button" size="sm" disabled={busyAction} onClick={() => setPollTick((v) => v + 1)}>
            {copy.afternicRefreshStatus}
          </Button>
        }
      >
        {actionNotice ? <Banner tone="warning" title={actionNotice} /> : null}
        {cfRetireResult ? (
          <Banner
            tone={cfRetireResult === "complete" || cfRetireResult === "revoked" ? "success" : "warning"}
            title={{
              complete: copy.cloudflareCleanupComplete,
              failed: copy.cloudflareCleanupFailed,
              revoked: copy.cloudflareRevoked,
              revoke_failed: copy.cloudflareRevokeRetryFailed,
            }[cfRetireResult]}
          />
        ) : null}
        {showStandaloneCloudflareBanner ? (
          <Banner tone="warning" title={copy[cloudflareNoticeCopyKey[cfNotice]]} />
        ) : null}
        {afternicSt?.controlledAcceptance ? (
          <Banner
            tone="warning"
            title={copy.afternicControlledAcceptanceTitle}
          >
            {copy.afternicControlledAcceptanceScope
              .replace("{domain}", afternicSt.controlledAcceptance.domain)
              .replace("{expiresAt}", formatUtc(locale, afternicSt.controlledAcceptance.expiresAt))}
          </Banner>
        ) : null}

        {!hasAnyConnectedCard ? (
          <p className="gd-t-meta">{copy.connectedAccountsEmpty}</p>
        ) : (
          <div className="conn-hub-list">
            {spaceshipIds.map((connectionId) => {
              const reg = spaceshipReg?.connections.find((c) => c.connectionId === connectionId) ?? null;
              const hub = spaceshipHub?.connections.find((c) => c.connectionId === connectionId) ?? null;
              const name = spaceshipIds.length === 1 ? "Spaceship" : `Spaceship · ${connectionId.slice(0, 8)}`;
              const overallState = reg?.state === "active" || hub?.state === "active"
                ? "active"
                : reg?.state === "prepared" || hub?.state === "prepared"
                  ? "prepared"
                  : "revoked";
              const stateBadge = overallState === "active"
                ? copy.spaceshipRegistrarActive
                : overallState === "prepared"
                  ? copy.spaceshipRegistrarPrepared
                  : copy.spaceshipRegistrarRevoked;
              const canRefreshReg = writable && !busyAction && spaceshipReg !== null && spaceshipReg.laneState === "ready" && spaceshipReg.observeQualified && spaceshipReg.observeEntitled && reg !== null && reg.state !== "revoked";
              const canRefreshHub = writable && !busyAction && spaceshipHub !== null && spaceshipHub.laneState === "ready" && spaceshipHub.observeQualified && spaceshipHub.observeEntitled && hub !== null && hub.state !== "revoked";
              const spErr = spaceshipReg && spaceshipReg.laneState !== "busy" && spaceshipReg.lastOperation?.outcome !== "confirmed"
                ? inventoryOutcomeMessage(copy, "spaceshipRegistrar", spaceshipReg.lastOperation)
                : null;
              const shErr = spaceshipHub && spaceshipHub.laneState !== "busy" && spaceshipHub.lastOperation?.outcome !== "confirmed"
                ? inventoryOutcomeMessage(copy, "sellerHub", spaceshipHub.lastOperation)
                : null;
              const laneBlocked = (spaceshipReg?.laneState === "blocked") || (spaceshipHub?.laneState === "blocked");

              return (
                <div key={`spaceship-${connectionId}`} className="conn-hub-card">
                  <div className="conn-hub-card-head">
                    <div className="conn-hub-card-title">
                      <strong>{name}</strong>
                      <Badge tone={overallState === "active" ? "success" : overallState === "prepared" ? "warning" : "neutral"} mono={false}>
                        {stateBadge}
                      </Badge>
                    </div>
                    {writable ? (
                      <div className="conn-hub-actions">
                        {overallState === "revoked" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyAction || laneBlocked}
                            aria-label={`${copy.spaceshipRegistrarCleanup} ${name}`}
                            onClick={() => {
                              const port = reg ? ports.spaceship : ports.sellerhub;
                              if (port) runAction(() => port.submit({ schemaVersion: 1, action: "revoke", connectionId }));
                            }}
                          >
                            {copy.spaceshipRegistrarCleanup}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busyAction || laneBlocked}
                            aria-label={`${copy.spaceshipRegistrarDisconnect} ${name}`}
                            onClick={() => setDisconnectTarget({
                              kind: "spaceship",
                              connectionId,
                              name,
                              useSellerHub: reg === null,
                            })}
                          >
                            {copy.spaceshipRegistrarDisconnect}
                          </Button>
                        )}
                      </div>
                    ) : null}
                  </div>
                  <div className="conn-hub-roles">
                    <div className="conn-hub-role-row">
                      <div className="conn-hub-role-meta">
                        <Tag>{copy.roleRegistrarShort}</Tag>
                        {reg === null ? (
                          <span>{fill(copy.statusRoleMissingScope, { role: copy.roleRegistrarShort })}</span>
                        ) : (
                          <>
                            <span>
                              {reg.lastScan === null
                                ? copy.spaceshipRegistrarNeverScanned
                                : copy.spaceshipRegistrarCounts
                                    .replace("{observed}", formatNumber(locale, reg.lastScan.observed))
                                    .replace("{imported}", formatNumber(locale, reg.lastScan.imported))
                                    .replace("{skipped}", formatNumber(locale, reg.lastScan.skipped))}
                            </span>
                            {reg.lastScan ? <span className="conn-hub-time">{formatUtc(locale, reg.lastScan.completedAt)}</span> : null}
                          </>
                        )}
                      </div>
                      {writable && reg && reg.state !== "revoked" ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={!canRefreshReg}
                          aria-label={`${copy.spaceshipRegistrarRefresh} ${name}`}
                          onClick={() => ports.spaceship && runAction(() => ports.spaceship!.submit({ schemaVersion: 1, action: "refresh", connectionId }))}
                        >
                          {copy.spaceshipRegistrarRefresh}
                        </Button>
                      ) : null}
                    </div>
                    <div className="conn-hub-role-row">
                      <div className="conn-hub-role-meta">
                        <Tag>{copy.roleMarketplaceShort}</Tag>
                        {hub === null ? (
                          <span>{fill(copy.statusRoleMissingScope, { role: "SellerHub" })}</span>
                        ) : (
                          <>
                            <span>
                              {hub.lastScan === null
                                ? copy.spaceshipRegistrarNeverScanned
                                : copy.spaceshipRegistrarCounts
                                    .replace("{observed}", formatNumber(locale, hub.lastScan.observed))
                                    .replace("{imported}", formatNumber(locale, hub.lastScan.imported))
                                    .replace("{skipped}", formatNumber(locale, hub.lastScan.skipped))}
                            </span>
                            {hub.lastScan ? <span className="conn-hub-time">{formatUtc(locale, hub.lastScan.completedAt)}</span> : null}
                          </>
                        )}
                      </div>
                      {writable && hub && hub.state !== "revoked" ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={!canRefreshHub}
                          aria-label={`${copy.sellerHubRefresh} ${name}`}
                          onClick={() => ports.sellerhub && runAction(() => ports.sellerhub!.submit({ schemaVersion: 1, action: "refresh", connectionId }))}
                        >
                          {copy.sellerHubRefresh}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {spErr ? <Banner tone="warning" title={spErr} /> : null}
                  {shErr ? <Banner tone="warning" title={shErr} /> : null}
                </div>
              );
            })}

            {hasCloudflareZoneCard && cfStatus !== null && cfStatus.connectionRef !== null ? (
              <div className="conn-hub-card">
                <div className="conn-hub-card-head">
                  <div className="conn-hub-card-title">
                    <strong>{cfStatus.displayLabel || "Cloudflare"}</strong>
                    <Tag>{copy.cloudflareModeZone}</Tag>
                    {cfStatus.registrar !== null ? <Tag>{copy.roleRegistrarShort}</Tag> : null}
                    <Badge tone={cfStatus.state === "ready" ? "success" : "warning"} mono={false}>
                      {cfStatus.state === "ready" ? copy.connected : copy[cloudflareNoticeCopyKey[cfNotice]]}
                    </Badge>
                  </div>
                  {writable ? (
                    <div className="conn-hub-actions">
                      {cfStatus.registrar !== null ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyAction || cfStatus.state !== "ready"}
                          onClick={() => runAction(() => ports.cloudflare.refreshRegistrar(cfStatus.connectionRef!))}
                        >
                          {copy.cloudflareRegistrarRefresh}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busyAction || !cfStatus.qualified || !cfStatus.capturable || cfNotice === "busy" || cfNotice === "blocked"}
                        onClick={() => setDisconnectTarget({
                          kind: "cloudflare_zone",
                          connectionRef: cfStatus.connectionRef!,
                          name: cfStatus.displayLabel || "Cloudflare",
                        })}
                      >
                        {copy.afternicDisconnect}
                      </Button>
                    </div>
                  ) : null}
                </div>
                <p className="gd-t-meta">{copy[cloudflareNoticeCopyKey[cfNotice]]}</p>
                {cfStatus.registrar ? (
                  <div className="conn-hub-role-meta">
                    <span>
                      {cfStatus.registrar.lastScan === null
                        ? copy.cloudflareRegistrarNeverScanned
                        : copy.cloudflareRegistrarCounts
                            .replace("{observed}", formatNumber(locale, cfStatus.registrar.lastScan.observed))
                            .replace("{imported}", formatNumber(locale, cfStatus.registrar.lastScan.imported))
                            .replace("{skipped}", formatNumber(locale, cfStatus.registrar.lastScan.skipped))}
                    </span>
                    {cfStatus.registrar.lastScan ? (
                      <span className="conn-hub-time">{formatUtc(locale, cfStatus.registrar.lastScan.completedAt)}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {snap?.retirementCandidates.map((candidate) => (
              <div key={`cf-retire-${candidate.connectionRef}`} className="conn-hub-card">
                <div className="conn-hub-card-head">
                  <div className="conn-hub-card-title">
                    <strong>{candidate.displayLabel}</strong>
                    <Badge tone="warning" mono={false}>{copy.cloudflareCleanupTitle}</Badge>
                  </div>
                  {writable ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyAction || !(cfStatus?.capturable ?? false) || cfStatus?.state === "busy" || cfStatus?.state === "blocked"}
                      onClick={() => {
                        if (candidate.action === "retire") setCfRetireConfirm(candidate);
                        else void runCloudflareRetirement(candidate);
                      }}
                    >
                      {{
                        retire: copy.cloudflareCleanupAction,
                        retry_retirement: copy.cloudflareCleanupRetry,
                        retry_revoke: copy.cloudflareRevokeRetry,
                      }[candidate.action]}
                    </Button>
                  ) : null}
                </div>
                <p className="gd-t-meta">
                  {{
                    retire: copy.cloudflareCleanupReason,
                    retry_retirement: copy.cloudflareCleanupPending,
                    retry_revoke: copy.cloudflareRevokeRetryReason,
                  }[candidate.action]}
                </p>
              </div>
            ))}

            {renderStandardCards(
              "Cloudflare",
              "registrar",
              "cloudflareRegistrarAccount",
              copy.cloudflareRegistrarAccountRefresh,
              ports.cloudflareRegistrarAccount,
              snap?.cloudflareRegistrarAccount ?? null,
            )}

            {afternicSt?.connections.map((conn) => {
              const stateText = {
                prepared: copy.afternicPrepared,
                active: copy.afternicActive,
                remediation_required: copy.afternicRemediation,
                revoked: copy.afternicRevoked,
              }[conn.state];
              const canScanAf = writable
                && !busyAction
                && afternicSt.laneState === "ready"
                && afternicSt.observeEntitled
                && (afternicSt.observeQualified || afternicSt.controlledAcceptance !== null)
                && (afternicSt.controlledAcceptance === null || afternicSt.controlledAcceptance.connectionId === conn.connectionId)
                && (conn.state === "active" || conn.state === "prepared");
              const opMsg = afternicSt.laneState !== "busy" && afternicSt.laneState !== "recovering"
                ? afternicOutcomeMessage(copy, afternicSt.lastOperation)
                : null;
              return (
                <div key={`afternic-${conn.connectionId}`} className="conn-hub-card">
                  <div className="conn-hub-card-head">
                    <div className="conn-hub-card-title">
                      <strong>Afternic · {conn.displayLabel}</strong>
                      <Tag>{copy.roleMarketplaceShort}</Tag>
                      <Badge tone={conn.state === "active" ? "success" : conn.state === "revoked" ? "neutral" : "warning"} mono={false}>
                        {stateText}
                      </Badge>
                    </div>
                    {writable ? (
                      <div className="conn-hub-actions">
                        {canScanAf ? (
                          <Button
                            type="button"
                            size="sm"
                            aria-label={`${copy.afternicScan} ${conn.displayLabel}`}
                            onClick={() => runAction(() => ports.afternic.refresh(conn.connectionId))}
                          >
                            {copy.afternicScan}
                          </Button>
                        ) : null}
                        {conn.purgePending || conn.state === "revoked" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyAction || afternicSt.laneState === "busy"}
                            aria-label={`${copy.afternicRetryCleanup} ${conn.displayLabel}`}
                            onClick={() => runAction(() => ports.afternic.revoke(conn.connectionId))}
                          >
                            {copy.afternicRetryCleanup}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busyAction || afternicSt.laneState === "busy"}
                            aria-label={`${copy.afternicDisconnect} ${conn.displayLabel}`}
                            onClick={() => setDisconnectTarget({
                              kind: "afternic",
                              connectionId: conn.connectionId,
                              name: `Afternic · ${conn.displayLabel}`,
                            })}
                          >
                            {copy.afternicDisconnect}
                          </Button>
                        )}
                      </div>
                    ) : null}
                  </div>
                  <div className="conn-hub-role-meta">
                    {conn.lastScan === null ? (
                      <span>{copy.afternicNeverScanned}</span>
                    ) : (
                      <>
                        <span>
                          {copy.afternicInventoryCount.replace("{count}", formatNumber(locale, conn.lastScan.observed))}
                          {" · "}
                          {copy.afternicImportedCount.replace("{count}", formatNumber(locale, conn.lastScan.imported))}
                        </span>
                        <span className="conn-hub-time">{formatUtc(locale, conn.lastScan.completedAt)}</span>
                      </>
                    )}
                  </div>
                  {conn.lastScan && conn.lastScan.skippedDeleted > 0 ? (
                    <p className="gd-t-meta">{copy.afternicSkippedDeleted.replace("{count}", formatNumber(locale, conn.lastScan.skippedDeleted))}</p>
                  ) : null}
                  {conn.state === "remediation_required" ? <p className="gd-t-meta">{copy.afternicReconnectHelp}</p> : null}
                  {opMsg ? <Banner tone="warning" title={opMsg} /> : null}
                </div>
              );
            })}

            {renderStandardCards("Porkbun", "registrar", "porkbunRegistrar", copy.porkbunRefresh, ports.porkbun, snap?.porkbun ?? null)}
            {renderStandardCards("GoDaddy", "registrar", "godaddyRegistrar", copy.godaddyRefresh, ports.godaddy, snap?.godaddy ?? null)}
            {renderStandardCards(copy.aliyunRegistrarName, "registrar", "aliyunRegistrar", copy.aliyunRefresh, ports.aliyun, snap?.aliyun ?? null)}
            {renderStandardCards("Atom", "marketplace", "atomMarketplace", copy.atomMarketplaceRefresh, ports.atom, snap?.atom ?? null)}
            {renderStandardCards("Sedo", "marketplace", "sedoMarketplace", copy.sedoMarketplaceRefresh, ports.sedo, snap?.sedo ?? null)}
          </div>
        )}
      </Panel>

      <Panel
        title={copy.platformDirectoryTitle}
        actions={<span className="gd-t-meta">{copy.platformDirectorySubtitle}</span>}
      >
        <div className="conn-hub-filters" role="group" aria-label={copy.platformDirectoryTitle}>
          {filterButtons.map((filter) => (
            <button
              key={filter.id}
              type="button"
              className={`conn-hub-filter${roleFilter === filter.id ? " conn-hub-filter--active" : ""}`}
              aria-pressed={roleFilter === filter.id}
              onClick={() => setRoleFilter(filter.id)}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <div className="conn-hub-grid">
          {filteredDirectory.map((entry) => {
            const avail = platformAvailability(entry);
            const badge = !entry.implemented
              ? <Badge mono={false}>{copy.statusPlanned}</Badge>
              : avail.configuredCount > 0
                ? <Badge tone="success" mono={false}>{copy.statusConnectedBadge}</Badge>
                : avail.connectable
                  ? <Badge tone="gold" mono={false}>{copy.statusConnectable}</Badge>
                  : <Badge tone="warning" mono={false}>{copy.statusRestricted}</Badge>;
            return (
              <div
                key={entry.platform}
                className={`conn-hub-platform${entry.implemented ? "" : " conn-hub-platform--muted"}`}
              >
                <div>
                  <div className="conn-hub-platform-head">
                    <strong>{entry.platform === "aliyun" ? copy.aliyunRegistrarName : entry.displayName}</strong>
                    {badge}
                  </div>
                  <div className="conn-hub-platform-tags">
                    {entry.productRoles.map((role) => (
                      <Tag key={role}>{roleTagLabel(copy, role)}</Tag>
                    ))}
                  </div>
                  <p className="gd-t-meta conn-hub-platform-caveat">
                    {avail.reason ?? copy[entry.caveatKey]}
                  </p>
                </div>
                <div className="conn-hub-platform-foot">
                  <span className="gd-t-meta">
                    {entry.implemented
                      ? fill(copy.implementedCapabilitiesCount, { count: formatNumber(locale, entry.implementedCount) })
                      : fill(copy.plannedCapabilitiesCount, { count: formatNumber(locale, entry.officialPendingCount + entry.privatePlannedCount) })}
                  </span>
                  {writable && avail.connectable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      aria-label={`${copy.connectAction} ${entry.displayName}`}
                      onClick={() => setConnectSession({
                        platform: entry.platform,
                        mode: cfZoneConnectable || !cfRegConnectable ? "zone" : "registrar_account",
                        stage: "prepare",
                        outcome: null,
                        submitted: false,
                        rejected: false,
                      })}
                    >
                      {copy.connectAction}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      <ConnectPrepareDialog
        locale={locale}
        platform={connectSession?.platform ?? null}
        stage={connectSession?.stage ?? "prepare"}
        outcome={connectSession?.outcome ?? null}
        cloudflareZoneAvailable={cfZoneConnectable}
        cloudflareZoneReason={cfNotice !== "connected" && cfNotice !== "notConfigured" ? copy[cloudflareNoticeCopyKey[cfNotice]] : null}
        cloudflareRegistrarAvailable={cfRegConnectable}
        cloudflareRegistrarReason={cfRegStatus === null ? null : !cfRegStatus.observeEntitled ? copy.cloudflareRegistrarAccountEntitlement : !cfRegStatus.observeQualified || !cfRegStatus.capturable ? copy.cloudflareRegistrarAccountQualification : null}
        onSubmit={submitConnect}
        onRetry={() => setConnectSession((cur) => cur ? { ...cur, stage: "prepare", outcome: null, submitted: false, rejected: false } : cur)}
        onClose={() => setConnectSession(null)}
      />

      <Dialog
        open={disconnectTarget !== null}
        onClose={() => setDisconnectTarget(null)}
        title={disconnectTarget === null ? "" : fill(copy.disconnectConfirmTitle, { name: disconnectTarget.name })}
        danger
        width={460}
        closeLabel={copy.cancel}
        footer={disconnectTarget === null ? null : (
          <>
            <Button type="button" onClick={() => setDisconnectTarget(null)}>{copy.cancel}</Button>
            <Button type="button" variant="primary" onClick={confirmDisconnect}>{copy.disconnectConfirmAction}</Button>
          </>
        )}
      >
        {disconnectTarget === null ? null : (
          <p className="gd-t-body-2">
            {disconnectTarget.kind === "spaceship" ? copy.disconnectConfirmSpaceshipBody : copy.disconnectConfirmBody}
          </p>
        )}
      </Dialog>

      <Dialog
        open={cfRetireConfirm !== null}
        onClose={() => setCfRetireConfirm(null)}
        title={copy.cloudflareCleanupConfirmTitle}
        danger
        closeLabel={copy.cancel}
        footer={(
          <>
            <Button type="button" onClick={() => setCfRetireConfirm(null)}>{copy.cancel}</Button>
            <Button type="button" variant="primary" onClick={() => { if (cfRetireConfirm) void runCloudflareRetirement(cfRetireConfirm); }}>
              {copy.cloudflareCleanupConfirmAction}
            </Button>
          </>
        )}
      >
        <p>{cfRetireConfirm?.displayLabel}</p>
        <p>{copy.cloudflareCleanupConfirm}</p>
      </Dialog>
    </div>
  );
}
