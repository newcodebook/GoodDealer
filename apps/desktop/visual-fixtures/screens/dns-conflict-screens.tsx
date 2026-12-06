import type { PorkbunRegistrarPort } from "@gooddealer/client-core";
import { defaultLocale, getPresentationCopy } from "@gooddealer/i18n";
import { Banner } from "@gooddealer/ui";
import { useEffect, useState } from "react";

import { DnsVerification, PorkbunDnsTools } from "../../src/features/dns";
import { ConflictCenter } from "../../src/features/sync/conflict-center";
import {
  initialMockConflicts,
  initialMockDnsHealthRows,
  initialMockDnsRows,
  mockConflictCenter,
  mockDnsHealthView,
  mockDnsVerification,
  porkbunObservation,
  type MockConflict,
  type MockDnsHealthRow,
  type MockDnsRow,
} from "../mock/dns-conflict-fixtures";
import { MockShell, mockShellStatus } from "../mock/mock-shell";
import type { DesignWindowPlatform } from "../screen-registry";

const mockPorkbunPort: PorkbunRegistrarPort = {
  status: async () => ({
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    dnsObserve: { qualified: true, entitled: true },
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [{
      connectionId: "33333333-3333-4333-8333-333333333333",
      displayLabel: "工作 Porkbun",
      state: "active",
      scanPending: false,
      lastScan: { observed: 14, imported: 14, skipped: 0, completedAt: "2026-11-26T08:10:00Z" },
    }],
  }),
  submit: async () => undefined,
};

export const dnsVariants = [{ id: "active", label: "Active · 可修复" }, { id: "standby", label: "Standby · 只读" }, { id: "host", label: "Host 观察 · 所有权未接入" }] as const;
export const conflictVariants = [{ id: "active", label: "Active · 可裁决" }, { id: "continuation", label: "本地延续 · 不可裁决" }] as const;

interface ScreenProps {
  readonly variant: string;
  readonly platform: DesignWindowPlatform;
  readonly onNavigateScreen: (id: string) => void;
}

/** DNS & verification with mock re-verification that settles after a moment. */
export function DnsScreen({ variant, platform, onNavigateScreen }: ScreenProps) {
  const locale = defaultLocale;
  const shellCopy = getPresentationCopy(locale, "shell");
  const standby = variant === "standby";
  const [rows, setRows] = useState<readonly MockDnsRow[]>(initialMockDnsRows);
  const [healthRows, setHealthRows] = useState<readonly MockDnsHealthRow[]>(initialMockDnsHealthRows);
  const [verifying, setVerifying] = useState<ReadonlySet<string>>(new Set());
  const [unsynced, setUnsynced] = useState(0);

  useEffect(() => {
    if (verifying.size === 0) return undefined;
    const timer = setTimeout(() => {
      setRows((current) => current.map((row) => verifying.has(row.domain) ? { ...row, ownership: "verified", checkedAt: "2026-08-20T06:10:00Z" } : row));
      setVerifying(new Set());
    }, 1200);
    return () => clearTimeout(timer);
  }, [verifying]);

  return (
    <MockShell
      locale={locale}
      platform={platform}
      activeNavigationId="dns"
      title={getPresentationCopy(locale, "dnsVerification").title}
      status={mockShellStatus(unsynced, verifying.size > 0, standby)}
      onNavigateScreen={onNavigateScreen}
      {...(standby ? { banner: <Banner tone="sync" title={shellCopy.standby}>{shellCopy.standbyNotice}</Banner> } : {})}
    >
      <div className="dns-route">
        {!standby ? <PorkbunDnsTools locale={locale} port={mockPorkbunPort} writable defaultCollapsed onObserved={() => undefined} /> : null}
        {variant === "host" ? (
          <DnsVerification
            locale={locale}
            view={mockDnsHealthView(healthRows)}
            onBindZone={(target, options) => {
              const targetProvider = options?.targetProvider ?? "cloudflare";
              setHealthRows((current) => current.map((row) => {
                if (row.entityId !== target.domainAssetId) return row;
                if (targetProvider === "porkbun") {
                  return {
                    ...row,
                    bindable: false,
                    zoneCandidates: [],
                    delegationStatus: "unknown",
                    zoneBinding: { providerKind: "porkbun", connectionLabel: "工作 Porkbun", zoneLabel: row.entityId, validationStatus: "verified" },
                    observation: porkbunObservation(row.entityId),
                  };
                }
                return {
                  ...row,
                  bindable: false,
                  zoneCandidates: [],
                  zoneBinding: { providerKind: "cloudflare", connectionLabel: "Cloudflare 主账户", zoneLabel: row.entityId, validationStatus: "verified" },
                };
              }));
            }}
          />
        ) : <DnsVerification
          locale={locale}
          view={mockDnsVerification(rows, standby)}
          verifyingIds={verifying}
          onReverify={(targets) => setVerifying(new Set(targets.map((row) => row.domainAssetId)))}
          onRequestTxtPlan={() => onNavigateScreen("batch-preview")}
          onRequestNameserverPlan={(target) => {
            setRows((current) => current.map((row) => row.domain === target.domainAssetId
              ? { ...row, nameservers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"], delegation: "healthy", propagation: "propagating" }
              : row));
            setUnsynced((count) => count + 1);
          }}
        />}
      </div>
    </MockShell>
  );
}

/** Conflict center deciding one mock candidate at a time. */
export function ConflictScreen({ variant, platform, onNavigateScreen }: ScreenProps) {
  const locale = defaultLocale;
  const canResolve = variant !== "continuation";
  const [conflicts, setConflicts] = useState<readonly MockConflict[]>(initialMockConflicts);
  const [resolving, setResolving] = useState<string | null>(null);

  return (
    <MockShell
      locale={locale}
      platform={platform}
      activeNavigationId="conflicts"
      title={getPresentationCopy(locale, "conflictCenter").title}
      status={mockShellStatus(0, resolving !== null)}
      onNavigateScreen={onNavigateScreen}
    >
      <ConflictCenter
        locale={locale}
        view={mockConflictCenter(conflicts, canResolve)}
        resolvingId={resolving}
        onResolve={(candidateId, choice) => {
          setResolving(candidateId);
          setTimeout(() => {
            setConflicts((current) => current.map((conflict) => conflict.id === candidateId
              ? { ...conflict, status: choice === "keep_local" ? "resolved_local" : "resolved_remote" }
              : conflict));
            setResolving(null);
          }, 600);
        }}
      />
    </MockShell>
  );
}
