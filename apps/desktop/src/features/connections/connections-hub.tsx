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
import { Badge, Banner, Button, Dialog, MetricStrip, RefreshCwIcon, StatusDot, Tag } from "@gooddealer/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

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
  readonly onRunOnboarding?: () => void;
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
    | { readonly schemaVersion: 1; readonly action: "connect"; readonly displayLabel?: string }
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

type Copy = ReturnType<typeof getPresentationCopy<"settings">>;

const platformMonograms: Readonly<Record<LaunchPlatformKind, string>> = {
  spaceship: "SP",
  cloudflare: "CF",
  afternic: "AF",
  porkbun: "PB",
  godaddy: "GD",
  aliyun: "AL",
  atom: "AT",
  sedo: "SE",
  namecheap: "NC",
  dynadot: "DD",
  ename: "EN",
  "22cn": "22",
};

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

function formatLocalTimestamp(locale: Locale, iso: string): string {
  return formatDate(locale, Date.parse(iso), {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  });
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

function hasScanPending(value: { readonly connections: readonly { readonly scanPending?: boolean }[] } | null | "error"): boolean {
  return isObjectStatus(value) && value.connections.some((conn) => conn.scanPending === true);
}

function resolveAccountNames<T extends { readonly connectionId: string; readonly displayLabel: string }>(
  items: readonly T[],
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.displayLabel, (counts.get(item.displayLabel) ?? 0) + 1);
  }
  const map = new Map<string, string>();
  for (const item of items) {
    const dup = (counts.get(item.displayLabel) ?? 0) > 1;
    map.set(item.connectionId, dup ? `${item.displayLabel} · ${item.connectionId.slice(0, 8)}` : item.displayLabel);
  }
  return map;
}

function stateDotKind(state: "prepared" | "active" | "remediation_required" | "revoked"): "active" | "warning" | "standby" {
  switch (state) {
    case "active":
      return "active";
    case "prepared":
    case "remediation_required":
      return "warning";
    case "revoked":
      return "standby";
  }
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

function roleTagLabel(copy: Copy, role: DomainProviderRole): string {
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
  copy: Copy,
  prefix: CopyPrefix,
  lastOperation: { readonly kind: string; readonly outcome: string } | null,
): string | null {
  if (
    lastOperation === null ||
    lastOperation.kind.endsWith("_revoke") ||
    lastOperation.kind === "porkbun_dns_observe" ||
    lastOperation.kind === "porkbun_delegation_observe"
  ) {
    return null;
  }
  const genericFailure = prefix === "spaceshipRegistrar" ? copy.spaceshipRegistrarFailed : copy.platformsActionFailed;
  const map: Record<string, string> = {
    confirmed: copy[`${prefix}Imported`],
    unqualified: copy[`${prefix}Qualification`],
    unreachable: copy[`${prefix}TryLater`],
    retry_later: copy[`${prefix}TryLater`],
    credential_rejected: copy[`${prefix}Permission`],
    credential_store_unavailable: copy.spaceshipRegistrarCustody,
    local_operation_blocked: genericFailure,
    provider_response_rejected: copy[`${prefix}InvalidResponse`],
    capture_incomplete: copy.spaceshipRegistrarCapture,
    failed: genericFailure,
  };
  return map[lastOperation.outcome] ?? genericFailure;
}

function afternicOutcomeMessage(
  copy: Copy,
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
  copy: Copy,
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
    summary: msg ?? copy.platformsActionFailed,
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
 * Unified Platforms channel board (ADR-0035):
 * Every launch platform lives in a single unified card with its `+ Add account` CTA,
 * inline qualification/operation notices, and stacked connected account rows labeled with
 * the user's custom account name (`displayLabel`).
 */
export function ConnectionsHub({ locale, writable, ports, revision = 0, onChanged, onRunOnboarding }: ConnectionsHubProps) {
  const copy = getPresentationCopy(locale, "settings");
  const [snap, setSnap] = useState<HubSnapshot | null>(null);
  const [roleFilter, setRoleFilter] = useState<PlatformCategoryFilter>("all");
  const [busyAction, setBusyAction] = useState(false);
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null);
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
        isLaneBusy(next.cloudflareRegistrarAccount) || hasScanPending(next.cloudflareRegistrarAccount) ||
        isLaneBusy(next.afternic) ||
        isLaneBusy(next.spaceship) || hasScanPending(next.spaceship) ||
        isLaneBusy(next.sellerhub) || hasScanPending(next.sellerhub) ||
        isLaneBusy(next.aliyun) || hasScanPending(next.aliyun) ||
        isLaneBusy(next.godaddy) || hasScanPending(next.godaddy) ||
        isLaneBusy(next.porkbun) || hasScanPending(next.porkbun) ||
        isLaneBusy(next.atom) || hasScanPending(next.atom) ||
        isLaneBusy(next.sedo) || hasScanPending(next.sedo) ||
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

  const runAction = useCallback((fn: () => Promise<void>, key?: string) => {
    if (!writable || busyAction) return;
    setBusyAction(true);
    setRefreshingKey(key ?? null);
    setActionNotice(null);
    const ticket = generation.current;
    void fn()
      .then(
        () => {
          if (ticket === generation.current) setActionNotice(null);
        },
        () => {
          if (ticket === generation.current) setActionNotice(copy.platformsActionFailed);
        },
      )
      .finally(() => {
        if (ticket === generation.current) {
          setBusyAction(false);
          setRefreshingKey(null);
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
          const created = await ports.cloudflare.create(request.displayLabel);
          await ports.cloudflare.activate(created.connectionRef);
        } else if (ports.cloudflareRegistrarAccount) {
          await ports.cloudflareRegistrarAccount.submit({
            schemaVersion: 1,
            action: "connect",
            displayLabel: request.displayLabel,
          });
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
        await targetPort.submit({
          schemaVersion: 1,
          action: "connect",
          displayLabel: request.displayLabel,
        });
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

  const renderStandardAccountRows = (
    prefix: CopyPrefix,
    refreshLabel: string,
    port: StandardInventoryPort | undefined,
    st: StandardInventoryStatus | null | "error",
    tagLabel?: string,
  ): { readonly rows: ReactNode[]; readonly banner: ReactNode } => {
    if (!port || !isObjectStatus(st)) return { rows: [], banner: null };
    const laneBusy = st.laneState === "busy" || st.laneState === "recovering";
    const opMsg = !laneBusy ? inventoryOutcomeMessage(copy, prefix, st.lastOperation) : null;
    const banner = opMsg && st.lastOperation?.outcome !== "confirmed" ? <Banner tone="warning" title={opMsg} /> : null;
    const names = resolveAccountNames(st.connections);
    const rows = st.connections.map((conn) => {
      const name = names.get(conn.connectionId) ?? conn.displayLabel;
      const scan = conn.lastScan;
      const rowKey = `${prefix}:${conn.connectionId}`;
      const rowScanning = conn.scanPending || laneBusy || refreshingKey === rowKey;
      const canScan = writable && !busyAction && !rowScanning && st.laneState === "ready" && st.observeQualified && st.observeEntitled;
      const stateText = conn.state === "active" ? copy.spaceshipRegistrarActive
        : conn.state === "prepared" ? copy.spaceshipRegistrarPrepared : copy.spaceshipRegistrarRevoked;
      const summary = scan === null ? copy.spaceshipRegistrarNeverScanned : copy.spaceshipRegistrarCounts
        .replace("{observed}", formatNumber(locale, scan.observed))
        .replace("{imported}", formatNumber(locale, scan.imported))
        .replace("{skipped}", formatNumber(locale, scan.skipped));
      const atomReview = scan && "standardReview" in scan
        ? (scan as AtomMarketplaceStatus["connections"][number]["lastScan"] & {
            readonly standardReview: NonNullable<AtomMarketplaceStatus["connections"][number]["lastScan"]>["standardReview"];
          }).standardReview
        : undefined;
      return (
        <div key={`${prefix}-${conn.connectionId}`} className="platform-account-row">
          <div className="platform-account-top">
            <div className="platform-account-id">
              <StatusDot kind={rowScanning ? "sync" : stateDotKind(conn.state)} pulse={rowScanning} />
              <strong className="platform-account-name">{name}</strong>
              {tagLabel ? <Tag>{tagLabel}</Tag> : null}
              <Badge tone={conn.state === "active" ? "success" : conn.state === "prepared" ? "warning" : "neutral"} mono={false}>
                {stateText}
              </Badge>
              {rowScanning ? (
                <Badge tone="sync" mono={false}>
                  <RefreshCwIcon size={11} className="gd-spin-icon" />
                  {copy.platformsScanning}
                </Badge>
              ) : null}
            </div>
            {writable ? (
              <div className="platform-account-actions">
                {conn.state === "active" || (conn.state === "prepared" && prefix !== "cloudflareRegistrarAccount") ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canScan}
                    icon={<RefreshCwIcon size={12} className={rowScanning ? "gd-spin-icon" : undefined} />}
                    aria-label={`${refreshLabel} ${name}`}
                    onClick={() => runAction(() => port.submit({ schemaVersion: 1, action: "refresh", connectionId: conn.connectionId }), rowKey)}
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
          <div className="platform-account-meta">
            <span>{summary}</span>
            {scan ? <span className="conn-hub-time">{formatLocalTimestamp(locale, scan.completedAt)}</span> : null}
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
        </div>
      );
    });
    return { rows, banner };
  };

  const renderSpaceshipChannel = (): { readonly rows: ReactNode[]; readonly notices: ReactNode[] } => {
    const regSt = snap && isObjectStatus(snap.spaceship) ? snap.spaceship : null;
    const hubSt = snap && isObjectStatus(snap.sellerhub) ? snap.sellerhub : null;
    const ids = [...new Set([
      ...(regSt?.connections.map((c) => c.connectionId) ?? []),
      ...(hubSt?.connections.map((c) => c.connectionId) ?? []),
    ])];
    const nameItems = ids.map((connectionId) => {
      const reg = regSt?.connections.find((c) => c.connectionId === connectionId);
      const hub = hubSt?.connections.find((c) => c.connectionId === connectionId);
      return { connectionId, displayLabel: reg?.displayLabel ?? hub?.displayLabel ?? "Spaceship" };
    });
    const names = resolveAccountNames(nameItems);
    const spErr = regSt && regSt.laneState !== "busy" && regSt.laneState !== "recovering" && regSt.lastOperation?.outcome !== "confirmed"
      ? inventoryOutcomeMessage(copy, "spaceshipRegistrar", regSt.lastOperation)
      : null;
    const shErr = hubSt && hubSt.laneState !== "busy" && hubSt.laneState !== "recovering" && hubSt.lastOperation?.outcome !== "confirmed"
      ? inventoryOutcomeMessage(copy, "sellerHub", hubSt.lastOperation)
      : null;
    const notices = [
      ...(spErr ? [<Banner key="sp-err" tone="warning" title={spErr} />] : []),
      ...(shErr ? [<Banner key="sh-err" tone="warning" title={shErr} />] : []),
    ];

    const rows = ids.map((connectionId) => {
      const reg = regSt?.connections.find((c) => c.connectionId === connectionId) ?? null;
      const hub = hubSt?.connections.find((c) => c.connectionId === connectionId) ?? null;
      const name = names.get(connectionId) ?? "Spaceship";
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
      const regKey = `spaceship:${connectionId}`;
      const hubKey = `sellerhub:${connectionId}`;
      const regScanning = (reg?.scanPending ?? false) || regSt?.laneState === "busy" || regSt?.laneState === "recovering" || refreshingKey === regKey;
      const hubScanning = (hub?.scanPending ?? false) || hubSt?.laneState === "busy" || hubSt?.laneState === "recovering" || refreshingKey === hubKey;
      const anyRowScanning = regScanning || hubScanning;
      const canRefreshReg = writable && !busyAction && !regScanning && regSt !== null && regSt.laneState === "ready" && regSt.observeQualified && regSt.observeEntitled && reg !== null && reg.state !== "revoked";
      const canRefreshHub = writable && !busyAction && !hubScanning && hubSt !== null && hubSt.laneState === "ready" && hubSt.observeQualified && hubSt.observeEntitled && hub !== null && hub.state !== "revoked";
      const laneBlocked = (regSt?.laneState === "blocked") || (hubSt?.laneState === "blocked");

      return (
        <div key={`spaceship-${connectionId}`} className="platform-account-row">
          <div className="platform-account-top">
            <div className="platform-account-id">
              <StatusDot kind={anyRowScanning ? "sync" : stateDotKind(overallState)} pulse={anyRowScanning} />
              <strong className="platform-account-name">{name}</strong>
              <Badge tone={overallState === "active" ? "success" : overallState === "prepared" ? "warning" : "neutral"} mono={false}>
                {stateBadge}
              </Badge>
              {anyRowScanning ? (
                <Badge tone="sync" mono={false}>
                  <RefreshCwIcon size={11} className="gd-spin-icon" />
                  {copy.platformsScanning}
                </Badge>
              ) : null}
            </div>
            {writable ? (
              <div className="platform-account-actions">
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
          <div className="platform-account-roles">
            <div className="platform-account-role">
              <div className="platform-account-meta">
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
                    {reg.lastScan ? <span className="conn-hub-time">{formatLocalTimestamp(locale, reg.lastScan.completedAt)}</span> : null}
                  </>
                )}
              </div>
              {writable && reg && reg.state !== "revoked" ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={!canRefreshReg}
                  icon={<RefreshCwIcon size={12} className={regScanning ? "gd-spin-icon" : undefined} />}
                  aria-label={`${copy.spaceshipRegistrarRefresh} ${name}`}
                  onClick={() => ports.spaceship && runAction(() => ports.spaceship!.submit({ schemaVersion: 1, action: "refresh", connectionId }), regKey)}
                >
                  {copy.spaceshipRegistrarRefresh}
                </Button>
              ) : null}
            </div>
            <div className="platform-account-role">
              <div className="platform-account-meta">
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
                    {hub.lastScan ? <span className="conn-hub-time">{formatLocalTimestamp(locale, hub.lastScan.completedAt)}</span> : null}
                  </>
                )}
              </div>
              {writable && hub && hub.state !== "revoked" ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={!canRefreshHub}
                  icon={<RefreshCwIcon size={12} className={hubScanning ? "gd-spin-icon" : undefined} />}
                  aria-label={`${copy.sellerHubRefresh} ${name}`}
                  onClick={() => ports.sellerhub && runAction(() => ports.sellerhub!.submit({ schemaVersion: 1, action: "refresh", connectionId }), hubKey)}
                >
                  {copy.sellerHubRefresh}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      );
    });
    return { rows, notices };
  };

  const renderCloudflareChannel = (): { readonly rows: ReactNode[]; readonly notices: ReactNode[]; readonly hasOwnNotice: boolean } => {
    const hasZoneRow = cfStatus !== null
      && cfStatus.connectionRef !== null
      && (cfStatus.state === "ready" || cfNotice === "busy" || cfNotice === "recovering" || cfNotice === "blocked");
    const regAccounts = renderStandardAccountRows(
      "cloudflareRegistrarAccount",
      copy.cloudflareRegistrarAccountRefresh,
      ports.cloudflareRegistrarAccount,
      snap?.cloudflareRegistrarAccount ?? null,
      copy.cloudflareModeRegistrar,
    );
    const notices: ReactNode[] = [];
    if (cfRetireResult !== null) {
      notices.push(
        <Banner
          key="cf-retire-res"
          tone={cfRetireResult === "complete" || cfRetireResult === "revoked" ? "success" : "warning"}
          title={{
            complete: copy.cloudflareCleanupComplete,
            failed: copy.cloudflareCleanupFailed,
            revoked: copy.cloudflareRevoked,
            revoke_failed: copy.cloudflareRevokeRetryFailed,
          }[cfRetireResult]}
        />,
      );
    }
    const showCfStatusBanner = snap !== null && (
      cfNotice === "unreadable"
      || cfNotice === "revoked"
      || cfNotice === "unqualified"
      || cfNotice === "captureUnsupported"
      || cfNotice === "blocked"
      || cfNotice === "busy"
      || cfNotice === "recovering"
      || cfNotice === "operationFailed"
      || cfNotice === "operationUnconfirmed"
      || cfNotice === "zoneUnimportable"
      || cfNotice === "providerUnreachable"
      || cfNotice === "providerRetryLater"
      || cfNotice === "credentialRejected"
    );
    if (showCfStatusBanner) {
      notices.push(
        <Banner
          key="cf-notice"
          tone={cfNotice === "revoked" ? "success" : "warning"}
          title={copy[cloudflareNoticeCopyKey[cfNotice]]}
        />,
      );
    }
    if (regAccounts.banner) notices.push(<div key="cf-reg-err">{regAccounts.banner}</div>);

    const rows: ReactNode[] = [];
    if (hasZoneRow && cfStatus !== null && cfStatus.connectionRef !== null) {
      const zoneName = cfStatus.displayLabel || "Cloudflare";
      rows.push(
        <div key="cf-zone" className="platform-account-row">
          <div className="platform-account-top">
            <div className="platform-account-id">
              <StatusDot kind={cfStatus.state === "ready" ? "active" : "warning"} pulse={cfStatus.state === "busy"} />
              <strong className="platform-account-name">{zoneName}</strong>
              <Tag>{copy.cloudflareModeZone}</Tag>
              {cfStatus.registrar !== null ? <Tag>{copy.roleRegistrarShort}</Tag> : null}
              <Badge tone={cfStatus.state === "ready" ? "success" : "warning"} mono={false}>
                {cfStatus.state === "ready" ? copy.connected : copy[cloudflareNoticeCopyKey[cfNotice]]}
              </Badge>
            </div>
            {writable ? (
              <div className="platform-account-actions">
                {cfStatus.registrar !== null ? (
                  <Button
                    type="button"
                    size="sm"
                    aria-label={`${copy.cloudflareRegistrarRefresh} ${zoneName}`}
                    disabled={busyAction || cfStatus.state !== "ready"}
                    icon={<RefreshCwIcon size={12} className={cfStatus.state === "busy" || refreshingKey === "cf-zone" ? "gd-spin-icon" : undefined} />}
                    onClick={() => runAction(() => ports.cloudflare.refreshRegistrar(cfStatus.connectionRef!), "cf-zone")}
                  >
                    {copy.cloudflareRegistrarRefresh}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`${copy.afternicDisconnect} ${zoneName}`}
                  disabled={busyAction || !cfStatus.qualified || !cfStatus.capturable || cfNotice === "busy" || cfNotice === "blocked"}
                  onClick={() => setDisconnectTarget({
                    kind: "cloudflare_zone",
                    connectionRef: cfStatus.connectionRef!,
                    name: zoneName,
                  })}
                >
                  {copy.afternicDisconnect}
                </Button>
              </div>
            ) : null}
          </div>
          {cfStatus.registrar ? (
            <div className="platform-account-meta">
              <span>
                {cfStatus.registrar.lastScan === null
                  ? copy.cloudflareRegistrarNeverScanned
                  : copy.cloudflareRegistrarCounts
                      .replace("{observed}", formatNumber(locale, cfStatus.registrar.lastScan.observed))
                      .replace("{imported}", formatNumber(locale, cfStatus.registrar.lastScan.imported))
                      .replace("{skipped}", formatNumber(locale, cfStatus.registrar.lastScan.skipped))}
              </span>
              {cfStatus.registrar.lastScan ? (
                <span className="conn-hub-time">{formatLocalTimestamp(locale, cfStatus.registrar.lastScan.completedAt)}</span>
              ) : null}
            </div>
          ) : null}
        </div>,
      );
    }

    rows.push(...regAccounts.rows);

    for (const candidate of snap?.retirementCandidates ?? []) {
      rows.push(
        <div key={`cf-retire-${candidate.connectionRef}`} className="platform-account-row">
          <div className="platform-account-top">
            <div className="platform-account-id">
              <StatusDot kind="warning" />
              <strong className="platform-account-name">{candidate.displayLabel}</strong>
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
        </div>,
      );
    }

    return { rows, notices, hasOwnNotice: showCfStatusBanner };
  };

  const renderAfternicChannel = (): { readonly rows: ReactNode[]; readonly notices: ReactNode[] } => {
    const afSt = snap && isObjectStatus(snap.afternic) ? snap.afternic : null;
    if (!afSt) return { rows: [], notices: [] };
    const opMsg = afSt.laneState !== "busy" && afSt.laneState !== "recovering"
      ? afternicOutcomeMessage(copy, afSt.lastOperation)
      : null;
    const notices: ReactNode[] = [];
    if (afSt.controlledAcceptance) {
      notices.push(
        <Banner key="af-ca" tone="warning" title={copy.afternicControlledAcceptanceTitle}>
          {copy.afternicControlledAcceptanceScope
            .replace("{domain}", afSt.controlledAcceptance.domain)
            .replace("{expiresAt}", formatLocalTimestamp(locale, afSt.controlledAcceptance.expiresAt))}
        </Banner>,
      );
    }
    if (opMsg) notices.push(<Banner key="af-op" tone="warning" title={opMsg} />);
    const laneScanning = afSt.laneState === "busy" || afSt.laneState === "recovering";
    const names = resolveAccountNames(afSt.connections);
    const rows = afSt.connections.map((conn) => {
      const name = names.get(conn.connectionId) ?? conn.displayLabel;
      const stateText = {
        prepared: copy.afternicPrepared,
        active: copy.afternicActive,
        remediation_required: copy.afternicRemediation,
        revoked: copy.afternicRevoked,
      }[conn.state];
      const rowKey = `afternic:${conn.connectionId}`;
      const rowScanning = laneScanning || refreshingKey === rowKey;
      const showScanAf = writable
        && afSt.observeEntitled
        && (afSt.observeQualified || afSt.controlledAcceptance !== null)
        && (afSt.controlledAcceptance === null || afSt.controlledAcceptance.connectionId === conn.connectionId)
        && (conn.state === "active" || conn.state === "prepared");
      const canScanAf = showScanAf && !busyAction && afSt.laneState === "ready";
      return (
        <div key={`afternic-${conn.connectionId}`} className="platform-account-row">
          <div className="platform-account-top">
            <div className="platform-account-id">
              <StatusDot kind={rowScanning ? "sync" : stateDotKind(conn.state)} pulse={rowScanning} />
              <strong className="platform-account-name">{name}</strong>
              <Badge tone={conn.state === "active" ? "success" : conn.state === "revoked" ? "neutral" : "warning"} mono={false}>
                {stateText}
              </Badge>
              {rowScanning ? (
                <Badge tone="sync" mono={false}>
                  <RefreshCwIcon size={11} className="gd-spin-icon" />
                  {copy.platformsScanning}
                </Badge>
              ) : null}
            </div>
            {writable ? (
              <div className="platform-account-actions">
                {showScanAf ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canScanAf}
                    icon={<RefreshCwIcon size={12} className={rowScanning ? "gd-spin-icon" : undefined} />}
                    aria-label={`${copy.afternicScan} ${name}`}
                    onClick={() => runAction(() => ports.afternic.refresh(conn.connectionId), rowKey)}
                  >
                    {copy.afternicScan}
                  </Button>
                ) : null}
                {conn.purgePending || conn.state === "revoked" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyAction || afSt.laneState === "busy"}
                    aria-label={`${copy.afternicRetryCleanup} ${name}`}
                    onClick={() => runAction(() => ports.afternic.revoke(conn.connectionId))}
                  >
                    {copy.afternicRetryCleanup}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busyAction || afSt.laneState === "busy"}
                    aria-label={`${copy.afternicDisconnect} ${name}`}
                    onClick={() => setDisconnectTarget({
                      kind: "afternic",
                      connectionId: conn.connectionId,
                      name,
                    })}
                  >
                    {copy.afternicDisconnect}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
          <div className="platform-account-meta">
            {conn.lastScan === null ? (
              <span>{copy.afternicNeverScanned}</span>
            ) : (
              <>
                <span>
                  {copy.afternicInventoryCount.replace("{count}", formatNumber(locale, conn.lastScan.observed))}
                  {" · "}
                  {copy.afternicImportedCount.replace("{count}", formatNumber(locale, conn.lastScan.imported))}
                </span>
                <span className="conn-hub-time">{formatLocalTimestamp(locale, conn.lastScan.completedAt)}</span>
              </>
            )}
          </div>
          {conn.lastScan && conn.lastScan.skippedDeleted > 0 ? (
            <p className="gd-t-meta">{copy.afternicSkippedDeleted.replace("{count}", formatNumber(locale, conn.lastScan.skippedDeleted))}</p>
          ) : null}
          {conn.state === "remediation_required" ? <p className="gd-t-meta">{copy.afternicReconnectHelp}</p> : null}
        </div>
      );
    });
    return { rows, notices };
  };

  const renderChannelContent = (entry: PlatformCatalogEntry): {
    readonly rows: ReactNode[];
    readonly notices: ReactNode[];
    readonly hasOwnNotice?: boolean;
  } => {
    switch (entry.platform) {
      case "spaceship":
        return renderSpaceshipChannel();
      case "cloudflare":
        return renderCloudflareChannel();
      case "afternic":
        return renderAfternicChannel();
      case "porkbun": {
        const res = renderStandardAccountRows("porkbunRegistrar", copy.porkbunRefresh, ports.porkbun, snap?.porkbun ?? null);
        return { rows: res.rows, notices: res.banner ? [res.banner] : [] };
      }
      case "godaddy": {
        const res = renderStandardAccountRows("godaddyRegistrar", copy.godaddyRefresh, ports.godaddy, snap?.godaddy ?? null);
        return { rows: res.rows, notices: res.banner ? [res.banner] : [] };
      }
      case "aliyun": {
        const res = renderStandardAccountRows("aliyunRegistrar", copy.aliyunRefresh, ports.aliyun, snap?.aliyun ?? null);
        return { rows: res.rows, notices: res.banner ? [res.banner] : [] };
      }
      case "atom": {
        const res = renderStandardAccountRows("atomMarketplace", copy.atomMarketplaceRefresh, ports.atom, snap?.atom ?? null);
        return { rows: res.rows, notices: res.banner ? [res.banner] : [] };
      }
      case "sedo": {
        const res = renderStandardAccountRows("sedoMarketplace", copy.sedoMarketplaceRefresh, ports.sedo, snap?.sedo ?? null);
        return { rows: res.rows, notices: res.banner ? [res.banner] : [] };
      }
      default:
        return { rows: [], notices: [] };
    }
  };

  const isChannelBusy = (platform: LaunchPlatformKind): boolean => {
    if (snap === null) return false;
    switch (platform) {
      case "cloudflare":
        return cfNotice === "busy" || cfNotice === "recovering" || isLaneBusy(snap.cloudflareRegistrarAccount) || hasScanPending(snap.cloudflareRegistrarAccount);
      case "spaceship":
        return isLaneBusy(snap.spaceship) || hasScanPending(snap.spaceship) || isLaneBusy(snap.sellerhub) || hasScanPending(snap.sellerhub);
      case "afternic":
        return isLaneBusy(snap.afternic);
      case "aliyun":
        return isLaneBusy(snap.aliyun) || hasScanPending(snap.aliyun);
      case "godaddy":
        return isLaneBusy(snap.godaddy) || hasScanPending(snap.godaddy);
      case "porkbun":
        return isLaneBusy(snap.porkbun) || hasScanPending(snap.porkbun);
      case "atom":
        return isLaneBusy(snap.atom) || hasScanPending(snap.atom);
      case "sedo":
        return isLaneBusy(snap.sedo) || hasScanPending(snap.sedo);
      default:
        return false;
    }
  };

  const implementedCatalog = launchPlatformCatalog.filter((entry) => entry.implemented);
  const availabilities = launchPlatformCatalog.map((entry) => [entry, platformAvailability(entry)] as const);
  const totalAccounts = availabilities.reduce((sum, [, a]) => sum + a.configuredCount, 0);
  const activePlatforms = availabilities.filter(([, a]) => a.configuredCount > 0).length;

  const filterButtons: readonly { readonly id: PlatformCategoryFilter; readonly label: string }[] = [
    { id: "all", label: copy.filterAll },
    { id: "registrar", label: copy.filterRegistrar },
    { id: "dns", label: copy.filterDns },
    { id: "marketplace", label: copy.filterMarketplace },
    { id: "acquisition", label: copy.filterAcquisition },
  ];

  const filteredDirectory = availabilities.filter(
    ([entry]) => roleFilter === "all" || entry.productRoles.includes(roleFilter),
  );

  return (
    <div className="conn-hub">
      <MetricStrip
        label={copy.platformsTitle}
        metrics={[
          {
            key: "accounts",
            label: copy.platformsMetricAccounts,
            value: formatNumber(locale, totalAccounts),
            tone: totalAccounts > 0 ? "success" : "muted",
          },
          {
            key: "platforms",
            label: copy.platformsMetricPlatforms,
            value: `${formatNumber(locale, activePlatforms)} / ${formatNumber(locale, implementedCatalog.length)}`,
            tone: activePlatforms > 0 ? "success" : "body",
          },
          {
            key: "supported",
            label: copy.platformsMetricSupported,
            value: formatNumber(locale, launchPlatformCatalog.length),
          },
        ]}
      />

      <div className="conn-hub-bar">
        <div className="conn-hub-filters" role="group" aria-label={copy.platformsTitle}>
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
        <div className="conn-hub-bar-actions">
          {writable && onRunOnboarding !== undefined ? (
            <Button type="button" size="sm" variant="secondary" onClick={onRunOnboarding}>
              {copy.rerunOnboarding}
            </Button>
          ) : null}
          <Button type="button" size="sm" disabled={busyAction} onClick={() => setPollTick((v) => v + 1)}>
            {copy.afternicRefreshStatus}
          </Button>
        </div>
      </div>

      <p className="gd-t-meta">{copy.platformsSubtitle}</p>
      {actionNotice ? <Banner tone="warning" title={actionNotice} /> : null}

      <div className="platform-channel-list">
        {filteredDirectory.map(([entry, avail]) => {
          const channel = renderChannelContent(entry);
          const displayName = entry.platform === "aliyun" ? copy.aliyunRegistrarName : entry.displayName;
          const countLabel = avail.configuredCount === 1
            ? copy.platformsAccountCountSingle
            : fill(copy.platformsAccountCount, { count: formatNumber(locale, avail.configuredCount) });
          return (
            <section
              key={entry.platform}
              aria-label={displayName}
              className={`platform-channel${avail.configuredCount > 0 ? " platform-channel--active" : ""}${entry.implemented ? "" : " platform-channel--planned"}`}
            >
              <div className="platform-channel-head">
                <div className="platform-channel-id">
                  <span className="platform-channel-mark" aria-hidden="true">{platformMonograms[entry.platform]}</span>
                  <div className="platform-channel-meta">
                    <strong className="platform-channel-name">{displayName}</strong>
                    <div className="platform-channel-tags">
                      {entry.productRoles.map((role) => (
                        <Tag key={role}>{roleTagLabel(copy, role)}</Tag>
                      ))}
                    </div>
                    {avail.configuredCount > 0 ? (
                      <Badge tone="success" mono={false}>{countLabel}</Badge>
                    ) : null}
                  </div>
                </div>
                <div className="platform-channel-head-actions">
                  {!entry.implemented ? (
                    <Badge mono={false}>{copy.platformsPlannedBadge}</Badge>
                  ) : snap === null ? (
                    <Badge mono={false}>{copy.statusLoading}</Badge>
                  ) : writable && avail.connectable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={avail.configuredCount === 0 ? "primary" : "secondary"}
                      aria-label={fill(copy.platformsAddAccountAria, { platform: displayName })}
                      onClick={() => setConnectSession({
                        platform: entry.platform,
                        mode: cfZoneConnectable || !cfRegConnectable ? "zone" : "registrar_account",
                        stage: "prepare",
                        outcome: null,
                        submitted: false,
                        rejected: false,
                      })}
                    >
                      {copy.platformsAddAccount}
                    </Button>
                  ) : writable && avail.configuredCount === 0 ? (
                    isChannelBusy(entry.platform) ? (
                      <Badge tone="sync" mono={false}>
                        <RefreshCwIcon size={11} className="gd-spin-icon" />
                        {copy.platformsScanning}
                      </Badge>
                    ) : (
                      <Badge tone="warning" mono={false}>{copy.statusRestricted}</Badge>
                    )
                  ) : null}
                </div>
              </div>

              {channel.notices}

              {channel.rows.length > 0 ? (
                <div className="platform-channel-accounts">
                  {channel.rows}
                </div>
              ) : (
                <div className="platform-channel-empty">
                  <span className="platform-channel-empty-note">
                    {channel.hasOwnNotice ? copy[entry.caveatKey] : (avail.reason ?? copy[entry.caveatKey])}
                  </span>
                  {entry.implemented ? null : (
                    <span className="platform-channel-empty-count">
                      {fill(copy.plannedCapabilitiesCount, { count: formatNumber(locale, entry.officialPendingCount + entry.privatePlannedCount) })}
                    </span>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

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
            <Button type="button" variant="danger" onClick={confirmDisconnect}>{copy.disconnectConfirmAction}</Button>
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
            <Button type="button" variant="danger" onClick={() => { if (cfRetireConfirm) void runCloudflareRetirement(cfRetireConfirm); }}>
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
