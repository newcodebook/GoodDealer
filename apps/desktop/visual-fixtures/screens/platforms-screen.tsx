import type {
  AfternicConnectionsStatus,
  AliyunRegistrarStatus,
  AtomMarketplaceStatus,
  CloudflareRegistrarAccountStatus,
  GoDaddyRegistrarStatus,
  PorkbunRegistrarStatus,
  SedoMarketplaceStatus,
  SellerHubStatus,
  SpaceshipRegistrarStatus,
} from "@gooddealer/client-core";
import { defaultLocale, getPresentationCopy } from "@gooddealer/i18n";
import { Banner } from "@gooddealer/ui";
import { useMemo } from "react";

import type { CloudflareConnectionStatus, CloudflareRetirementCandidate } from "../../src/adapters/tauri";
import { ConnectionsHub, type ConnectionsHubPorts } from "../../src/features/connections";
import { MockShell, mockShellStatus } from "../mock/mock-shell";
import type { DesignWindowPlatform } from "../screen-registry";

export const platformsVariants = [
  { id: "multi-account", label: "多账号 · 默认" },
  { id: "empty", label: "空态 · 未连接" },
  { id: "readonly", label: "Standby · 只读" },
] as const;

const spId1 = "11111111-1111-4111-8111-111111111111";
const spId2 = "22222222-2222-4222-8222-222222222222";
const pbId1 = "33333333-3333-4333-8333-333333333333";
const pbId2 = "44444444-4444-4444-8444-444444444444";
const afId1 = "55555555-5555-4555-8555-555555555555";
const cfRegId1 = "66666666-6666-4666-8666-666666666666";

function createMockHubPorts(empty: boolean): ConnectionsHubPorts {
  const cfStatus: CloudflareConnectionStatus = empty
    ? {
      schemaVersion: 1,
      state: "not-configured",
      connectionRef: null,
      displayLabel: null,
      qualified: true,
      capturable: true,
      lastOperation: null,
      readGeneration: 1,
      registrar: null,
    }
    : {
      schemaVersion: 1,
      state: "ready",
      connectionRef: "cf-zone-1",
      displayLabel: "主站点 Cloudflare",
      qualified: true,
      capturable: true,
      lastOperation: null,
      readGeneration: 1,
      registrar: {
        lastScan: { observed: 7, imported: 7, skipped: 0, completedAt: "2026-11-26T08:00:00Z" },
        lastOutcome: "confirmed",
      },
    };

  const retirementCandidates: readonly CloudflareRetirementCandidate[] = empty
    ? []
    : [{ connectionRef: "cf-old-1", displayLabel: "待清理旧连接", action: "retry_retirement" }];

  const cfRegStatus: CloudflareRegistrarAccountStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    dnsObserveQualified: true,
    dnsObserveEntitled: true,
    connectAvailable: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: empty
      ? []
      : [{
        connectionId: cfRegId1,
        displayLabel: "Cloudflare 主号",
        state: "active",
        hasRegistrar: true,
        hasDns: true,
        scanPending: false,
        lastScan: { observed: 3, imported: 3, skipped: 0, completedAt: "2026-11-26T08:05:00Z" },
        dnsScanPending: false,
        lastDnsScan: { observed: 5, imported: 4, skipped: 1, completedAt: "2026-11-26T08:06:00Z" },
      }],
  };

  const spStatus: SpaceshipRegistrarStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    connectAvailable: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: empty
      ? []
      : [
        {
          connectionId: spId1,
          displayLabel: "主力 Spaceship",
          state: "active",
          scanPending: false,
          lastScan: { observed: 12, imported: 10, skipped: 2, completedAt: "2026-11-26T07:50:00Z" },
        },
        {
          connectionId: spId2,
          displayLabel: "注册专用 Spaceship",
          state: "active",
          scanPending: false,
          lastScan: { observed: 3, imported: 3, skipped: 0, completedAt: "2026-11-26T07:52:00Z" },
        },
      ],
  };

  const shStatus: SellerHubStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: empty
      ? []
      : [{
        connectionId: spId1,
        displayLabel: "主力 Spaceship",
        state: "active",
        scanPending: false,
        lastScan: { observed: 5, imported: 5, skipped: 0, completedAt: "2026-11-26T07:51:00Z" },
      }],
  };

  const pbStatus: PorkbunRegistrarStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    dnsObserve: { qualified: true, entitled: true },
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: empty
      ? []
      : [
        {
          connectionId: pbId1,
          displayLabel: "工作 Porkbun",
          state: "active",
          scanPending: false,
          lastScan: { observed: 14, imported: 14, skipped: 0, completedAt: "2026-11-26T08:10:00Z" },
        },
        {
          connectionId: pbId2,
          displayLabel: "个人 Porkbun",
          state: "active",
          scanPending: false,
          lastScan: { observed: 6, imported: 6, skipped: 0, completedAt: "2026-11-26T08:12:00Z" },
        },
      ],
  };

  const afStatus: AfternicConnectionsStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    controlledAcceptance: null,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: empty
      ? []
      : [{
        connectionId: afId1,
        displayLabel: "主卖场 Afternic",
        state: "active",
        purgePending: false,
        lastScan: { observed: 18, imported: 18, skippedDeleted: 0, completedAt: "2026-11-26T08:02:00Z" },
      }],
  };

  const gdStatus: GoDaddyRegistrarStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [],
  };

  const alStatus: AliyunRegistrarStatus = {
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [],
  };

  const atStatus: AtomMarketplaceStatus = {
    schemaVersion: 1,
    observeQualified: false,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [],
  };

  const seStatus: SedoMarketplaceStatus = {
    schemaVersion: 1,
    observeQualified: false,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [],
  };

  const noopAsync = async () => undefined;

  return {
    cloudflare: {
      status: async () => cfStatus,
      create: async (displayLabel) => ({ schemaVersion: 1, connectionRef: "cf-zone-new", displayLabel, created: true, readGeneration: 1 }),
      activate: noopAsync,
      revoke: noopAsync,
      retirementCandidates: async () => retirementCandidates,
      purge: noopAsync,
      refreshRegistrar: noopAsync,
    },
    cloudflareRegistrarAccount: { status: async () => cfRegStatus, submit: noopAsync },
    spaceship: { status: async () => spStatus, submit: noopAsync },
    sellerhub: { status: async () => shStatus, submit: noopAsync },
    porkbun: { status: async () => pbStatus, submit: noopAsync },
    godaddy: { status: async () => gdStatus, submit: noopAsync },
    aliyun: { status: async () => alStatus, submit: noopAsync },
    atom: { status: async () => atStatus, submit: noopAsync },
    sedo: { status: async () => seStatus, submit: noopAsync },
    afternic: { status: async () => afStatus, connect: noopAsync, refresh: noopAsync, revoke: noopAsync },
  };
}

/** Top-level Platforms screen hosting unified multi-account channel management. */
export function PlatformsScreen({ variant, platform, onNavigateScreen }: {
  readonly variant: string;
  readonly platform: DesignWindowPlatform;
  readonly onNavigateScreen: (id: string) => void;
}) {
  const locale = defaultLocale;
  const isEmpty = variant === "empty";
  const isReadOnly = variant === "readonly";
  const shellCopy = getPresentationCopy(locale, "shell");
  const title = getPresentationCopy(locale, "settings").platformsTitle;
  const ports = useMemo(() => createMockHubPorts(isEmpty), [isEmpty]);

  return (
    <MockShell
      locale={locale}
      platform={platform}
      activeNavigationId="platforms"
      title={title}
      status={mockShellStatus(0, false, isReadOnly, { providers: isEmpty ? 0 : 4, accounts: isEmpty ? 0 : 7 })}
      onNavigateScreen={onNavigateScreen}
      {...(isReadOnly ? { banner: <Banner tone="sync" title={shellCopy.standby}>{shellCopy.standbyNotice}</Banner> } : {})}
    >
      <ConnectionsHub
        key={variant}
        locale={locale}
        writable={!isReadOnly}
        ports={ports}
        onChanged={() => undefined}
        onRunOnboarding={() => onNavigateScreen("onboarding")}
      />
    </MockShell>
  );
}
