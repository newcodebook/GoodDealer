import {
  domainProviderCapabilityCatalog,
  domainProviderCapabilityManifest,
  domainProviderRoles,
  launchPlatformKindSchema,
  type DomainProviderRole,
  type LaunchPlatformKind,
} from "@gooddealer/protocol/domain-providers";

/** ADR-0027's launch platforms and capability manifest, declared once in the protocol for every TypeScript contract. */
export {
  domainProviderCapabilityCatalog,
  domainProviderCapabilityManifest,
  domainProviderRoles,
  launchPlatformKindSchema,
};
export type { DomainProviderRole, LaunchPlatformKind };

/** Platform brand names; they are proper nouns and are not translated. */
export const launchPlatformNames: Readonly<Record<LaunchPlatformKind, string>> = {
  "22cn": "22.cn",
  afternic: "Afternic",
  aliyun: "Aliyun",
  atom: "Atom",
  cloudflare: "Cloudflare",
  dynadot: "Dynadot",
  ename: "eName",
  godaddy: "GoDaddy",
  namecheap: "Namecheap",
  porkbun: "Porkbun",
  sedo: "Sedo",
  spaceship: "Spaceship",
};
