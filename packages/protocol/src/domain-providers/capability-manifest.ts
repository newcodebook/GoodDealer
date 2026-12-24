import { z } from "zod";

import {
  domainProviderCapabilityCatalog,
  domainProviderCapabilityIdSchema,
  type DomainProviderCapabilityId,
} from "./domain-capabilities";
import { launchPlatformKindSchema, type LaunchPlatformKind } from "./launch-platforms";

/**
 * ADR-0027 per-platform full-capability manifest. It states, for every launch platform and every
 * catalog capability that has a role, why that full capability cannot run there. Entries are
 * deliberately non-executable: a Host may admit a narrower exact Provider execution while the full
 * capability remains pending. The executable boundary is the Host-owned `ProviderExecution` and
 * its opaque admission, not this catalog manifest; the Host qualification register remains the
 * authority on whether an admitted execution may run.
 */
export const DOMAIN_PROVIDER_CAPABILITY_MANIFEST_VERSION = 1 as const;

/**
 * - `platform_facts_pending`: the platform's facts for this capability are not yet checked in its
 *   ADR-0027 phase, so it is not known whether the platform offers it.
 * - `implementation_pending`: the platform's official API offers it (checked in its phase); not yet
 *   implemented locally.
 * - `official_api_absent`: the platform's official API has no endpoint for it on the checked date.
 *   ADR-0027 puts such a capability on that platform's private-adapter list instead of ruling it out.
 * - `qualification_pending`: implemented locally; awaiting its ADR-0027 qualification.
 */
export const domainProviderUnavailableReasonSchema = z.enum([
  "platform_facts_pending",
  "implementation_pending",
  "official_api_absent",
  "qualification_pending",
]);

export const domainProviderManifestEntrySchema = z.object({
  platform: launchPlatformKindSchema,
  capabilityId: domainProviderCapabilityIdSchema,
  execution: z.literal("not_executable"),
  reason: domainProviderUnavailableReasonSchema,
}).strict();

export type DomainProviderUnavailableReason = z.infer<typeof domainProviderUnavailableReasonSchema>;
export type DomainProviderManifestEntry = z.infer<typeof domainProviderManifestEntrySchema>;

/**
 * Full catalog capabilities that are locally implemented and awaiting qualification. This is not
 * the runtime execution allowlist: the Host may admit a narrower exact execution while the full
 * capability remains pending here, such as a verification-TXT write inside DNS management or an
 * Afternic listing mutation inside listing management. `secure-host-core`'s private
 * `provider_services` modules mirror these entries, and the Host qualification register remains the
 * authority on whether an admitted execution may run.
 */
const implemented: Readonly<Partial<Record<LaunchPlatformKind, readonly DomainProviderCapabilityId[]>>> = {
  cloudflare: ["registrar.domain.observe", "zone.observe", "dns.records.observe"],
  spaceship: ["registrar.domain.observe", "marketplace.listing.observe", "marketplace.price.manage"],
  aliyun: ["registrar.domain.observe"],
  godaddy: ["registrar.domain.observe", "dns.records.observe"],
  porkbun: ["registrar.domain.observe", "dns.records.observe"],
  atom: ["marketplace.listing.observe"],
  sedo: ["marketplace.listing.observe"],
};

type CheckedFacts = Readonly<Partial<Record<DomainProviderCapabilityId, "implementation_pending" | "official_api_absent">>>;

/**
 * Per-platform official facts for capabilities that are not implemented. A platform appears here
 * only after its phase checked every role capability against that day's official documentation;
 * docs/PROVIDER_API_REVIEW.md holds the dated source and the endpoints.
 */
const checkedFacts: Readonly<Partial<Record<LaunchPlatformKind, CheckedFacts>>> = {
  // Porkbun API v3.112, https://porkbun.com/api/json/v3/spec, checked 2026-11-24. Selling, bidding,
  // backorders, aftermarket purchase, outbound transfer codes, lock, restore and a privacy toggle
  // have no endpoint; Porkbun Marketplace and aftermarket search are public browse, not the
  // account's own listings. Auction outbid/end and backorder results cannot be watched, so
  // acquisition monitoring is absent. `acquisition.purchase` covers fixed-price closeouts only;
  // aftermarket purchase (website `buyUrl`) and premium renewal stay on the private-adapter list.
  porkbun: {
    "registrar.register": "implementation_pending",
    "registrar.renew": "implementation_pending",
    "registrar.restore": "official_api_absent",
    "registrar.transfer.in": "implementation_pending",
    "registrar.transfer.out": "official_api_absent",
    "registrar.auth-code.request": "official_api_absent",
    "registrar.lock.manage": "official_api_absent",
    "registrar.auto-renew.manage": "implementation_pending",
    "registrar.contact.manage": "implementation_pending",
    "registrar.privacy.manage": "official_api_absent",
    "nameservers.manage": "implementation_pending",
    "registrar.glue.manage": "implementation_pending",
    "registrar.monitor": "implementation_pending",
    "zone.observe": "implementation_pending",
    "dns.zone.provision": "official_api_absent",
    "dns.records.manage": "implementation_pending",
    "dnssec.manage": "implementation_pending",
    "dns.monitor": "implementation_pending",
    "marketplace.listing.observe": "official_api_absent",
    "marketplace.listing.manage": "official_api_absent",
    "marketplace.price.manage": "official_api_absent",
    "marketplace.sales.observe": "official_api_absent",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "official_api_absent",
    "marketplace.monitor": "official_api_absent",
    "acquisition.search": "implementation_pending",
    "acquisition.offer.observe": "implementation_pending",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "implementation_pending",
    "acquisition.arrival.reconcile": "implementation_pending",
    "acquisition.monitor": "official_api_absent",
  },
  // Cloudflare API OpenAPI 4.0.0 (https://github.com/cloudflare/api-schemas, main 1083734) and the
  // Registrar API beta guide, checked 2026-11-25. Registrar writes are registration, auto-renew
  // and transfer-in only: renewal, contact, lock, privacy and nameserver changes, restore and
  // outbound transfer codes have no endpoint (the guide lists renewals and contact updates as not
  // yet available). The guide also says transfers are not yet available while the OpenAPI lists
  // transfer-in; it stays pending and that conflict must be settled before it is implemented.
  // The custom-nameserver and nameserver-set endpoints only change what a hosted Zone hands out;
  // for a Cloudflare Registrar domain, registry nameservers and glue are changed by contacting
  // Cloudflare Support, so nameserver and glue management are absent.
  // Cloudflare has no domain marketplace or aftermarket, and premium registration is unsupported,
  // so acquisition purchase, bids and backorders are absent. Arrival reconciliation still applies
  // to a domain bought elsewhere and transferred in, read through the transfer-in status.
  cloudflare: {
    "registrar.register": "implementation_pending",
    "registrar.renew": "official_api_absent",
    "registrar.restore": "official_api_absent",
    "registrar.transfer.in": "implementation_pending",
    "registrar.transfer.out": "official_api_absent",
    "registrar.auth-code.request": "official_api_absent",
    "registrar.lock.manage": "official_api_absent",
    "registrar.auto-renew.manage": "implementation_pending",
    "registrar.contact.manage": "official_api_absent",
    "registrar.privacy.manage": "official_api_absent",
    "nameservers.manage": "official_api_absent",
    "registrar.glue.manage": "official_api_absent",
    "registrar.monitor": "implementation_pending",
    "dns.zone.provision": "implementation_pending",
    "dns.records.manage": "implementation_pending",
    "dnssec.manage": "implementation_pending",
    "dns.monitor": "implementation_pending",
    "marketplace.listing.observe": "official_api_absent",
    "marketplace.listing.manage": "official_api_absent",
    "marketplace.price.manage": "official_api_absent",
    "marketplace.sales.observe": "official_api_absent",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "official_api_absent",
    "marketplace.monitor": "official_api_absent",
    "acquisition.search": "implementation_pending",
    "acquisition.offer.observe": "implementation_pending",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "official_api_absent",
    "acquisition.arrival.reconcile": "implementation_pending",
    "acquisition.monitor": "official_api_absent",
  },
  // Afternic Aftermarket Portfolio API reference and guides (https://api.afternic.com/docs/portfolio-api/,
  // changelog up to 2026-11-05), checked 2026-11-25. It is a seller-side API only: Afternic is not a
  // registrar or DNS host (GoDaddy is its own platform), and it has no buyer, bid or backorder API.
  // Ownership challenges for a listing held by another account are fetched and triggered only on
  // the website; the API can only resubmit a listing under review, so ownership verification is
  // absent. The Native transport implements exact listing reads and mutations behind the Host's
  // execution admission, but the full listing-management capability remains pending.
  afternic: {
    "registrar.domain.observe": "official_api_absent",
    "registrar.register": "official_api_absent",
    "registrar.renew": "official_api_absent",
    "registrar.restore": "official_api_absent",
    "registrar.transfer.in": "official_api_absent",
    "registrar.transfer.out": "official_api_absent",
    "registrar.auth-code.request": "official_api_absent",
    "registrar.lock.manage": "official_api_absent",
    "registrar.auto-renew.manage": "official_api_absent",
    "registrar.contact.manage": "official_api_absent",
    "registrar.privacy.manage": "official_api_absent",
    "nameservers.manage": "official_api_absent",
    "registrar.glue.manage": "official_api_absent",
    "registrar.monitor": "official_api_absent",
    "zone.observe": "official_api_absent",
    "dns.zone.provision": "official_api_absent",
    "dns.records.observe": "official_api_absent",
    "dns.records.manage": "official_api_absent",
    "dnssec.manage": "official_api_absent",
    "dns.monitor": "official_api_absent",
    "marketplace.listing.observe": "implementation_pending",
    "marketplace.listing.manage": "implementation_pending",
    "marketplace.price.manage": "implementation_pending",
    "marketplace.sales.observe": "implementation_pending",
    "marketplace.sale.auth-code.deliver": "implementation_pending",
    "marketplace.ownership.verify": "official_api_absent",
    "marketplace.monitor": "implementation_pending",
    "acquisition.search": "official_api_absent",
    "acquisition.offer.observe": "official_api_absent",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "official_api_absent",
    "acquisition.arrival.reconcile": "official_api_absent",
    "acquisition.monitor": "official_api_absent",
  },
  // Atom Seller, Partnership and AtomRegistrar OpenAPI 1.0.0 (https://apidocs.atom.com/llms.txt) and
  // the API access article (updated 2026-11-24), checked 2026-11-25. Every Atom API is a limited
  // beta granted on request. The registrar API can lock but not unlock, and unlocking and auth codes
  // are dashboard-only transfer-out actions, so lock management covers locking only and outbound
  // transfer is absent; it has no glue or restore. Sellers have no endpoint to deliver a sale's auth
  // code. Purchases go through the Partnership API (hold, confirm order, transfer auth code), a
  // reseller channel for a partner's own customers: how Atom is paid is not described, and buying
  // for GoodDealer's own user needs a partner grant the docs do not cover. There are no auction or
  // backorder endpoints. Exact inventory observation and Standard delisting are implemented
  // behind Host execution admission; Standard creation is not yet composed, so listing management
  // as a whole stays pending.
  atom: {
    "registrar.domain.observe": "implementation_pending",
    "registrar.register": "implementation_pending",
    "registrar.renew": "implementation_pending",
    "registrar.restore": "official_api_absent",
    "registrar.transfer.in": "implementation_pending",
    "registrar.transfer.out": "official_api_absent",
    "registrar.auth-code.request": "official_api_absent",
    "registrar.lock.manage": "implementation_pending",
    "registrar.auto-renew.manage": "implementation_pending",
    "registrar.contact.manage": "implementation_pending",
    "registrar.privacy.manage": "implementation_pending",
    "nameservers.manage": "implementation_pending",
    "registrar.glue.manage": "official_api_absent",
    "registrar.monitor": "implementation_pending",
    "zone.observe": "implementation_pending",
    "dns.zone.provision": "official_api_absent",
    "dns.records.observe": "implementation_pending",
    "dns.records.manage": "implementation_pending",
    "dnssec.manage": "implementation_pending",
    "dns.monitor": "implementation_pending",
    "marketplace.listing.manage": "implementation_pending",
    "marketplace.price.manage": "implementation_pending",
    "marketplace.sales.observe": "implementation_pending",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "implementation_pending",
    "marketplace.monitor": "implementation_pending",
    "acquisition.search": "implementation_pending",
    "acquisition.offer.observe": "implementation_pending",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "implementation_pending",
    "acquisition.arrival.reconcile": "implementation_pending",
    "acquisition.monitor": "official_api_absent",
  },
  // Sedo Basic API v1 (https://api.sedo.com/apidocs/v1/Basic/), checked 2026-11-25. It is a
  // seller and parking API with a for-sale search: no registrar or DNS functions (parking setup is
  // not DNS), no sales records, ownership verification, offers, purchases or backorders.
  // `DomainSearch` and `DomainStatus` return listed price and for-sale state, which back search and
  // offer observation; with no purchase, there is no arrival to reconcile. Acquisition monitoring
  // watches auctions and backorders (outbid, ended, caught), which Sedo's API does not expose.
  sedo: {
    "registrar.domain.observe": "official_api_absent",
    "registrar.register": "official_api_absent",
    "registrar.renew": "official_api_absent",
    "registrar.restore": "official_api_absent",
    "registrar.transfer.in": "official_api_absent",
    "registrar.transfer.out": "official_api_absent",
    "registrar.auth-code.request": "official_api_absent",
    "registrar.lock.manage": "official_api_absent",
    "registrar.auto-renew.manage": "official_api_absent",
    "registrar.contact.manage": "official_api_absent",
    "registrar.privacy.manage": "official_api_absent",
    "nameservers.manage": "official_api_absent",
    "registrar.glue.manage": "official_api_absent",
    "registrar.monitor": "official_api_absent",
    "zone.observe": "official_api_absent",
    "dns.zone.provision": "official_api_absent",
    "dns.records.observe": "official_api_absent",
    "dns.records.manage": "official_api_absent",
    "dnssec.manage": "official_api_absent",
    "dns.monitor": "official_api_absent",
    "marketplace.listing.manage": "implementation_pending",
    "marketplace.price.manage": "implementation_pending",
    "marketplace.sales.observe": "official_api_absent",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "official_api_absent",
    "marketplace.monitor": "implementation_pending",
    "acquisition.search": "implementation_pending",
    "acquisition.offer.observe": "implementation_pending",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "official_api_absent",
    "acquisition.arrival.reconcile": "official_api_absent",
    "acquisition.monitor": "official_api_absent",
  },
  // Alibaba Cloud Domain 2018-01-29 and 2018-02-08 and Alidns 2015-01-09, from the official
  // OpenAPI metadata at api.aliyun.com, checked 2026-11-25. The registrar API covers registration,
  // renewal, redemption, transfers both ways with auth codes, locks, auto-renew, contacts, privacy,
  // nameservers and DNS hosts (glue); Alidns covers Zones, records and DNSSEC. Fixed-price purchase
  // (`CreateFixedPriceSelectedOrder` charges the account balance) and drop-list reservation
  // (`SaveBatchTaskForReserveDropListDomain`) exist, and reservation results are read through task
  // polling. There are no seller listing, sales or verification endpoints, and no bids. The
  // fixed-price list, status check and order share the `domain:FixPrice` RAM action (international
  // ones share `domain:IntlFixPrice`), and `CheckDomain` only answers registrability, so observing a
  // fixed-price offer is confirmed like a purchase or limited to registration availability.
  aliyun: {
    "registrar.register": "implementation_pending",
    "registrar.renew": "implementation_pending",
    "registrar.restore": "implementation_pending",
    "registrar.transfer.in": "implementation_pending",
    "registrar.transfer.out": "implementation_pending",
    "registrar.auth-code.request": "implementation_pending",
    "registrar.lock.manage": "implementation_pending",
    "registrar.auto-renew.manage": "implementation_pending",
    "registrar.contact.manage": "implementation_pending",
    "registrar.privacy.manage": "implementation_pending",
    "nameservers.manage": "implementation_pending",
    "registrar.glue.manage": "implementation_pending",
    "registrar.monitor": "implementation_pending",
    "zone.observe": "implementation_pending",
    "dns.zone.provision": "implementation_pending",
    "dns.records.observe": "implementation_pending",
    "dns.records.manage": "implementation_pending",
    "dnssec.manage": "implementation_pending",
    "dns.monitor": "implementation_pending",
    "marketplace.listing.observe": "official_api_absent",
    "marketplace.listing.manage": "official_api_absent",
    "marketplace.price.manage": "official_api_absent",
    "marketplace.sales.observe": "official_api_absent",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "official_api_absent",
    "marketplace.monitor": "official_api_absent",
    "acquisition.search": "implementation_pending",
    "acquisition.offer.observe": "implementation_pending",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "implementation_pending",
    "acquisition.purchase": "implementation_pending",
    "acquisition.arrival.reconcile": "implementation_pending",
    "acquisition.monitor": "implementation_pending",
  },
  // eName (易名), checked 2026-11-25. Its document page (https://www.ename.net/page/docs) lists only
  // application forms, and its help center (https://help.ename.cn/faq/faqlist?faqName=API) mentions
  // APIs only in the SSL agreement and the idle-domain agreement, under which eName itself may push
  // listings to partner platforms. No user-facing API contract is published, so every capability is
  // on the ADR-0027 private-adapter list.
  ename: {
    "registrar.domain.observe": "official_api_absent",
    "registrar.register": "official_api_absent",
    "registrar.renew": "official_api_absent",
    "registrar.restore": "official_api_absent",
    "registrar.transfer.in": "official_api_absent",
    "registrar.transfer.out": "official_api_absent",
    "registrar.auth-code.request": "official_api_absent",
    "registrar.lock.manage": "official_api_absent",
    "registrar.auto-renew.manage": "official_api_absent",
    "registrar.contact.manage": "official_api_absent",
    "registrar.privacy.manage": "official_api_absent",
    "nameservers.manage": "official_api_absent",
    "registrar.glue.manage": "official_api_absent",
    "registrar.monitor": "official_api_absent",
    "zone.observe": "official_api_absent",
    "dns.zone.provision": "official_api_absent",
    "dns.records.observe": "official_api_absent",
    "dns.records.manage": "official_api_absent",
    "dnssec.manage": "official_api_absent",
    "dns.monitor": "official_api_absent",
    "marketplace.listing.observe": "official_api_absent",
    "marketplace.listing.manage": "official_api_absent",
    "marketplace.price.manage": "official_api_absent",
    "marketplace.sales.observe": "official_api_absent",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "official_api_absent",
    "marketplace.monitor": "official_api_absent",
    "acquisition.search": "official_api_absent",
    "acquisition.offer.observe": "official_api_absent",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "official_api_absent",
    "acquisition.arrival.reconcile": "official_api_absent",
    "acquisition.monitor": "official_api_absent",
  },
  // Spaceship External API OpenAPI 1.0.0 embedded in https://docs.spaceship.dev/, checked
  // 2026-11-24. Spaceship has no separate Zone resource: hosted DNS is per domain, so Zone
  // observation reads the domain's nameservers and record list. DNSSEC has no endpoint. A
  // SellerHub sale is delivered outside the API, which has no delivery endpoint.
  // SellerHub fixed-price creation and delisting are implemented behind Host execution admission,
  // but listing management as a whole stays pending.
  // `acquisition.purchase` covers only a buyer-initiated SafePay escrow for a named domain;
  // there is no auction, backorder or public aftermarket search, so their monitoring is absent.
  spaceship: {
    "registrar.register": "implementation_pending",
    "registrar.renew": "implementation_pending",
    "registrar.restore": "implementation_pending",
    "registrar.transfer.in": "implementation_pending",
    "registrar.transfer.out": "implementation_pending",
    "registrar.auth-code.request": "implementation_pending",
    "registrar.lock.manage": "implementation_pending",
    "registrar.auto-renew.manage": "implementation_pending",
    "registrar.contact.manage": "implementation_pending",
    "registrar.privacy.manage": "implementation_pending",
    "nameservers.manage": "implementation_pending",
    "registrar.glue.manage": "implementation_pending",
    "registrar.monitor": "implementation_pending",
    "zone.observe": "implementation_pending",
    "dns.zone.provision": "official_api_absent",
    "dns.records.observe": "implementation_pending",
    "dns.records.manage": "implementation_pending",
    "dnssec.manage": "official_api_absent",
    "dns.monitor": "implementation_pending",
    "marketplace.listing.manage": "implementation_pending",
    "marketplace.sales.observe": "implementation_pending",
    "marketplace.sale.auth-code.deliver": "official_api_absent",
    "marketplace.ownership.verify": "implementation_pending",
    "marketplace.monitor": "implementation_pending",
    "acquisition.search": "implementation_pending",
    "acquisition.offer.observe": "implementation_pending",
    "acquisition.bid": "official_api_absent",
    "acquisition.backorder": "official_api_absent",
    "acquisition.purchase": "implementation_pending",
    "acquisition.arrival.reconcile": "implementation_pending",
    "acquisition.monitor": "official_api_absent",
  },
};

function unavailableReason(platform: LaunchPlatformKind, capabilityId: DomainProviderCapabilityId): DomainProviderUnavailableReason {
  if (implemented[platform]?.includes(capabilityId) === true) return "qualification_pending";
  return checkedFacts[platform]?.[capabilityId] ?? "platform_facts_pending";
}

export const domainProviderCapabilityManifest: readonly DomainProviderManifestEntry[] = Object.freeze(
  launchPlatformKindSchema.options.flatMap((platform) => domainProviderCapabilityCatalog
    .filter((capability) => capability.role !== null)
    .map((capability) => Object.freeze({
      platform,
      capabilityId: capability.id,
      execution: "not_executable" as const,
      reason: unavailableReason(platform, capability.id),
    }))),
);

/** The manifest entry for one platform capability; a capability without a role has none. */
export function domainProviderManifestEntry(platform: LaunchPlatformKind, capabilityId: DomainProviderCapabilityId): DomainProviderManifestEntry | null {
  return domainProviderCapabilityManifest.find((entry) => entry.platform === platform && entry.capabilityId === capabilityId) ?? null;
}
