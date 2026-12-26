import {
  domainProviderCapabilityManifest,
  launchPlatformNames,
  type DomainProviderRole,
  type LaunchPlatformKind,
} from "@gooddealer/client-core";

export type PlatformCategoryFilter = "all" | DomainProviderRole;

export interface PlatformCatalogEntry {
  readonly platform: LaunchPlatformKind;
  readonly displayName: string;
  readonly implemented: boolean;
  readonly productRoles: readonly DomainProviderRole[];
  readonly implementedCount: number;
  readonly officialPendingCount: number;
  readonly privatePlannedCount: number;
  readonly minimalScopes: readonly string[];
  readonly caveatKey:
    | "platformCaveatCloudflare"
    | "platformCaveatSpaceship"
    | "platformCaveatAfternic"
    | "platformCaveatGoDaddy"
    | "platformCaveatPorkbun"
    | "platformCaveatAliyun"
    | "platformCaveatNamecheap"
    | "platformCaveatEname"
    | "platformCaveatTwentyTwoCn"
    | "platformCaveatAtom"
    | "platformCaveatSedo"
    | "platformCaveatPlanned";
}

const platformOrder: readonly LaunchPlatformKind[] = [
  "spaceship",
  "cloudflare",
  "afternic",
  "porkbun",
  "godaddy",
  "aliyun",
  "namecheap",
  "atom",
  "sedo",
  "dynadot",
  "ename",
  "22cn",
];

const platformProductRoles: Readonly<Record<LaunchPlatformKind, readonly DomainProviderRole[]>> = {
  spaceship: ["registrar", "dns", "marketplace", "acquisition"],
  cloudflare: ["registrar", "dns"],
  afternic: ["marketplace"],
  porkbun: ["registrar", "dns", "acquisition"],
  godaddy: ["registrar", "dns", "marketplace", "acquisition"],
  aliyun: ["registrar", "dns", "marketplace", "acquisition"],
  atom: ["registrar", "dns", "marketplace", "acquisition"],
  sedo: ["marketplace", "acquisition"],
  namecheap: ["registrar", "dns", "marketplace", "acquisition"],
  dynadot: ["registrar", "dns", "marketplace", "acquisition"],
  ename: ["registrar", "dns", "marketplace", "acquisition"],
  "22cn": ["registrar", "dns", "marketplace", "acquisition"],
};

const implementedPlatforms: ReadonlySet<LaunchPlatformKind> = new Set([
  "spaceship",
  "cloudflare",
  "afternic",
  "porkbun",
  "godaddy",
  "aliyun",
  "namecheap",
  "atom",
  "sedo",
  "ename",
  "22cn",
]);

const minimalScopesByPlatform: Readonly<Record<LaunchPlatformKind, readonly string[]>> = {
  spaceship: ["domains:read", "domains:write", "dnsrecords:read", "dnsrecords:write", "sellerhub:read", "sellerhub:write"],
  cloudflare: ["Zone:Read", "Zone:Edit", "DNS:Read", "DNS:Edit", "Registrar Domains:Read"],
  afternic: ["Portfolio API Key", "Portfolio API Secret"],
  porkbun: ["API Key", "Secret API Key", "Domain API Access"],
  godaddy: ["domains.domain:read", "domains.domain:update", "domains.dns:update"],
  aliyun: [
    "domain:QueryCommonInfo",
    "domain:ModifyDomainDNS",
    "alidns:DescribeDomains",
    "alidns:DescribeDomainRecords",
    "alidns:AddDomain",
    "alidns:AddDomainRecord",
  ],
  atom: ["Seller User ID", "Seller API Token"],
  sedo: ["Partner ID", "Username", "Sign Key", "API Password"],
  namecheap: ["API Access", "API Username & Key", "Whitelisted Client IPv4"],
  dynadot: [],
  ename: ["www.ename.net Session Cookie", "auction.ename.com Session Cookie"],
  "22cn": ["i.22.cn Session Cookie"],
};

const caveatKeyByPlatform: Readonly<Record<LaunchPlatformKind, PlatformCatalogEntry["caveatKey"]>> = {
  cloudflare: "platformCaveatCloudflare",
  spaceship: "platformCaveatSpaceship",
  afternic: "platformCaveatAfternic",
  godaddy: "platformCaveatGoDaddy",
  porkbun: "platformCaveatPorkbun",
  aliyun: "platformCaveatAliyun",
  atom: "platformCaveatAtom",
  sedo: "platformCaveatSedo",
  namecheap: "platformCaveatNamecheap",
  dynadot: "platformCaveatPlanned",
  ename: "platformCaveatEname",
  "22cn": "platformCaveatTwentyTwoCn",
};

export const launchPlatformCatalog: readonly PlatformCatalogEntry[] = Object.freeze(
  platformOrder.map((platform) => {
    const entries = domainProviderCapabilityManifest.filter((item) => item.platform === platform);
    const implementedCount = entries.filter((item) => item.reason === "qualification_pending").length;
    const officialPendingCount = entries.filter((item) => item.reason === "implementation_pending").length;
    const privatePlannedCount = entries.filter(
      (item) => item.reason === "official_api_absent" || item.reason === "platform_facts_pending",
    ).length;
    return Object.freeze({
      platform,
      displayName: launchPlatformNames[platform],
      implemented: implementedPlatforms.has(platform),
      productRoles: platformProductRoles[platform],
      implementedCount,
      officialPendingCount,
      privatePlannedCount,
      minimalScopes: minimalScopesByPlatform[platform],
      caveatKey: caveatKeyByPlatform[platform],
    });
  }),
);

export function catalogEntryForPlatform(platform: LaunchPlatformKind): PlatformCatalogEntry {
  const entry = launchPlatformCatalog.find((item) => item.platform === platform);
  if (entry === undefined) throw new Error(`missing platform catalog entry for ${platform}`);
  return entry;
}
