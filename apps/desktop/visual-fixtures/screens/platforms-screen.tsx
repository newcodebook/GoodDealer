import type {
  ProviderConnectionRecord,
  ProviderConnectionsPort,
} from "@gooddealer/client-core";
import { defaultLocale, getPresentationCopy } from "@gooddealer/i18n";
import { Banner } from "@gooddealer/ui";
import { useMemo } from "react";

import { ConnectionsHub } from "../../src/features/connections";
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
const INC_ID = "77777777-7777-4777-8777-777777777777";
const VALIDATED_AT = "2026-11-26T08:05:00Z";

function record(overrides: Partial<ProviderConnectionRecord> & Pick<ProviderConnectionRecord, "connectionId" | "platform" | "displayLabel" | "roles" | "grantedCapabilities">): ProviderConnectionRecord {
  return {
    connectionIncarnationId: INC_ID,
    credentialGeneration: 1,
    credentialUseState: "active",
    lifecycleStatus: "active",
    validationStatus: "valid",
    accountFingerprint: "a".repeat(64),
    credentialProof: "A".repeat(32),
    lastValidatedAt: VALIDATED_AT,
    activeCredentialChangedAt: VALIDATED_AT,
    purgedAt: null,
    ...overrides,
  };
}

function createMockProviderConnectionsPort(empty: boolean): ProviderConnectionsPort {
  const connections: readonly ProviderConnectionRecord[] = empty
    ? []
    : [
        record({
          connectionId: cfRegId1,
          platform: "cloudflare",
          displayLabel: "Cloudflare 主号",
          roles: ["registrar", "dns"],
          grantedCapabilities: ["registrar.domains.read", "dns.zone.read", "dns.record.write"],
          credentialGeneration: 2,
        }),
        record({
          connectionId: spId1,
          platform: "spaceship",
          displayLabel: "主力 Spaceship",
          roles: ["registrar", "marketplace"],
          grantedCapabilities: ["registrar.domains.read", "marketplace.listings.read", "marketplace.listings.write"],
        }),
        record({
          connectionId: spId2,
          platform: "spaceship",
          displayLabel: "注册专用 Spaceship",
          roles: ["registrar"],
          grantedCapabilities: ["registrar.domains.read", "registrar.nameservers.write"],
        }),
        record({
          connectionId: pbId1,
          platform: "porkbun",
          displayLabel: "工作 Porkbun",
          roles: ["registrar", "dns"],
          grantedCapabilities: ["registrar.domains.read", "dns.record.read"],
        }),
        record({
          connectionId: pbId2,
          platform: "porkbun",
          displayLabel: "个人 Porkbun",
          roles: ["registrar"],
          grantedCapabilities: ["registrar.domains.read"],
        }),
        record({
          connectionId: afId1,
          platform: "afternic",
          displayLabel: "主卖场 Afternic",
          roles: ["marketplace"],
          grantedCapabilities: ["marketplace.listings.read", "marketplace.listings.write"],
        }),
      ];

  return {
    status: async () => ({
      schemaVersion: 2,
      laneState: "ready",
      connections,
      lastOperation: null,
      captureSupported: true,
      readGeneration: 10,
    }),
    connect: async (req) =>
      record({
        connectionId: cfRegId1,
        platform: req.platform,
        displayLabel: req.displayLabel ?? req.platform,
        roles: ["registrar"],
        grantedCapabilities: ["registrar.domains.read"],
      }),
    rotate: async (req) =>
      record({
        connectionId: req.connectionId,
        platform: "cloudflare",
        displayLabel: req.displayLabel ?? "Cloudflare",
        roles: ["registrar", "dns"],
        grantedCapabilities: ["dns.zone.read", "dns.record.write"],
        credentialGeneration: 3,
      }),
    refresh: async () => connections.length,
    revoke: async (req) =>
      record({
        connectionId: req.connectionId,
        platform: "cloudflare",
        displayLabel: "Cloudflare",
        roles: ["dns"],
        grantedCapabilities: [],
        lifecycleStatus: "revoked",
        credentialUseState: "revoked",
      }),
    observeDomain: async () => true,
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
  const providerConnections = useMemo(() => createMockProviderConnectionsPort(isEmpty), [isEmpty]);

  return (
    <MockShell
      locale={locale}
      platform={platform}
      activeNavigationId="platforms"
      title={title}
      status={mockShellStatus(0, false, isReadOnly, { providers: isEmpty ? 0 : 4, accounts: isEmpty ? 0 : 6 })}
      onNavigateScreen={onNavigateScreen}
      {...(isReadOnly ? { banner: <Banner tone="sync" title={shellCopy.standby}>{shellCopy.standbyNotice}</Banner> } : {})}
    >
      <ConnectionsHub
        key={variant}
        locale={locale}
        writable={!isReadOnly}
        providerConnections={providerConnections}
        onChanged={() => undefined}
        onRunOnboarding={() => onNavigateScreen("onboarding")}
      />
    </MockShell>
  );
}
