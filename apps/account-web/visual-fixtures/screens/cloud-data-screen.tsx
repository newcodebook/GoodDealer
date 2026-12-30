import type { Locale } from "@gooddealer/i18n/account-console";

import {
  AccountCloudData,
  type AccountCloudDomainView,
  type AccountCloudEvidenceView,
} from "../../src/features/cloud-data/account-cloud-data";
import { FixtureShell } from "./fixture-shell";

export const cloudDataVariants = [
  { id: "populated", label: "允许字段镜像" },
  { id: "empty", label: "空镜像" },
] as const;

type CloudDataVariant = (typeof cloudDataVariants)[number]["id"];

const sampleDomains: readonly AccountCloudDomainView[] = [
  { entityId: "quanta.trade", portfolio: "Core", tags: ["brandable", "tier-1"], targetPriceCurrency: "USD", targetPriceAmount: 48000, cloudflareDnsCount: 8, note: "Long-term hold" },
  { entityId: "nordicledger.com", portfolio: "Finance", tags: ["fintech"], targetPriceCurrency: "USD", targetPriceAmount: 19500, cloudflareDnsCount: 5, note: "Inbound review pending" },
  { entityId: "mintseal.io", portfolio: "Core", tags: ["product"], targetPriceCurrency: "USD", targetPriceAmount: 8200, cloudflareDnsCount: 4, note: "" },
  { entityId: "vergeops.dev", portfolio: "Infra", tags: ["developer", "short"], targetPriceCurrency: "EUR", targetPriceAmount: 6400, cloudflareDnsCount: null, note: "Wait for Q1 outreach" },
  { entityId: "hangrid.cn", portfolio: "CN", tags: ["regional"], targetPriceCurrency: "CNY", targetPriceAmount: 36000, cloudflareDnsCount: 3, note: "Primary regional anchor" },
  { entityId: "clearvault.org", portfolio: "Finance", tags: ["security"], targetPriceCurrency: null, targetPriceAmount: null, cloudflareDnsCount: 6, note: "Price unallocated" },
];

const sampleEvidence: readonly AccountCloudEvidenceView[] = [
  { revision: 8241, kind: "sync", summary: "Replica checkpoint batch accepted", sourceDevice: "Studio Workstation", itemCount: 14, recordedAt: "2026-10-31T08:55:00.000Z" },
  { revision: 8240, kind: "evidence", summary: "Signed execution evidence digest recorded", sourceDevice: "Studio Workstation", itemCount: 3, recordedAt: "2026-10-31T08:40:00.000Z" },
  { revision: 8238, kind: "sync", summary: "Portfolio tags and target price notes synced", sourceDevice: "Studio Workstation", itemCount: 6, recordedAt: "2026-10-30T17:12:00.000Z" },
  { revision: 8235, kind: "evidence", summary: "Sanitized DNS summary count updated", sourceDevice: "MacBook Pro", itemCount: 2, recordedAt: "2026-10-29T11:04:00.000Z" },
];

export function CloudDataScreen({ variant, locale, navigate }: { readonly variant: string; readonly locale: Locale; readonly navigate: (screenId: string) => void }) {
  const mode = (variant in { populated: true, empty: true } ? variant : "populated") as CloudDataVariant;
  return (
    <FixtureShell locale={locale} routeId="cloudData" onNavigateScreen={navigate}>
      <AccountCloudData
        locale={locale}
        timeZone="UTC"
        currentRevision={mode === "empty" ? 0 : 8241}
        domains={mode === "empty" ? [] : sampleDomains}
        evidence={mode === "empty" ? [] : sampleEvidence}
      />
    </FixtureShell>
  );
}
