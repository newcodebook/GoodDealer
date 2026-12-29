import { z } from "zod";

import { launchPlatformKindSchema, launchPlatformNames } from "../connections/launch-platforms";
import { connectionLabelSchema } from "../connections/connection-label";
import { canonicalDomainNameSchema } from "../portfolio/domain-name";
import { assetLibraryWindowRequestSchema, copyPlainData, portfolioFreshnessSchema } from "../portfolio/view-models";
import type { DnsVerificationRowViewModel, DnsVerificationViewModel } from "../verification";

const safeCount = z.number().int().nonnegative().max(1_024);

const dnsZoneValidationStatusSchema = z.enum(["unverified", "verified", "stale", "conflicted", "detached"]);

const dnsZoneBindingSchema = z.object({
  providerKind: launchPlatformKindSchema,
  connectionLabel: connectionLabelSchema,
  zoneLabel: canonicalDomainNameSchema,
  validationStatus: dnsZoneValidationStatusSchema,
}).strict();

/** Host-admitted Zone binding or succession candidate; connection IDs and digests stay in the Host. */
export const dnsZoneBindingCandidateSchema = z.object({
  providerKind: z.enum(["cloudflare", "porkbun"]),
  connectionLabel: connectionLabelSchema,
  action: z.enum(["bind", "confirm", "succeed"]),
  requiresConfirmation: z.boolean(),
}).strict();

export type DnsZoneValidationStatus = z.infer<typeof dnsZoneValidationStatusSchema>;
export type DnsZoneBindingCandidate = z.infer<typeof dnsZoneBindingCandidateSchema>;

/** The platform whose connection committed the observation; only these two observe Zones today. */
const dnsZoneObservationSummarySchema = z.object({
  providerKind: z.enum(["cloudflare", "porkbun"]),
  observedAt: z.iso.datetime(),
  availability: z.enum(["available", "unavailable"]),
  evidenceStatus: z.enum(["confirmed", "stale", "conflicted", "unknown"]),
  zoneLabel: canonicalDomainNameSchema,
  zoneStatus: z.enum(["active", "pending", "unknown"]),
  authoritativeNameservers: z.array(canonicalDomainNameSchema).max(16).readonly(),
  dnssecStatus: z.enum(["active", "inactive", "unknown", "unsupported"]),
  recordCounts: z.object({ a: safeCount, aaaa: safeCount, cname: safeCount, txt: safeCount, other: safeCount }).strict(),
}).strict();

/** The latest registry nameserver read of the asset; sorted and duplicate-free. */
const dnsDelegationSchema = z.object({
  nameservers: z.array(canonicalDomainNameSchema).max(16).readonly(),
  observedAt: z.iso.datetime(),
}).strict().refine(({ nameservers }) => nameservers.every((value, index) => index === 0 || nameservers[index - 1]! < value),
  "delegation nameservers must be sorted and unique");

type DnsDelegation = z.infer<typeof dnsDelegationSchema>;
type DnsZoneObservationSummary = z.infer<typeof dnsZoneObservationSummarySchema>;

/**
 * The Host's delegation rule, restated so a row whose verdict disagrees with its own evidence is
 * rejected: the delegation set against the shown Zone's nameservers, `unresolved` for an empty
 * registry set, `unknown` without either side.
 */
function expectedDelegationStatus(delegation: DnsDelegation | null, observation: DnsZoneObservationSummary | null) {
  if (delegation === null) return "unknown";
  if (delegation.nameservers.length === 0) return "unresolved";
  if (observation === null || observation.availability !== "available" || observation.authoritativeNameservers.length === 0) {
    return "unknown";
  }
  const zone = new Set(observation.authoritativeNameservers);
  return zone.size === delegation.nameservers.length && delegation.nameservers.every((value) => zone.has(value))
    ? "healthy"
    : "mismatch";
}

const dnsHealthRowSchema = z.object({
  entityId: canonicalDomainNameSchema,
  zoneBinding: dnsZoneBindingSchema.nullable(),
  observation: dnsZoneObservationSummarySchema.nullable(),
  /** The Host's verdict that binding the Zone directly would be admitted now; the only basis for offering it. */
  bindable: z.boolean(),
  zoneCandidates: z.array(dnsZoneBindingCandidateSchema).max(2).readonly(),
  delegation: dnsDelegationSchema.nullable(),
  delegationStatus: z.enum(["healthy", "mismatch", "unresolved", "unknown"]),
}).strict().superRefine((row, context) => {
  if (row.delegationStatus !== expectedDelegationStatus(row.delegation, row.observation)) {
    context.addIssue({ code: "custom", path: ["delegationStatus"], message: "delegation status disagrees with its evidence" });
  }
  const providers = new Set<string>();
  for (const [index, candidate] of row.zoneCandidates.entries()) {
    if (providers.has(candidate.providerKind)) {
      context.addIssue({ code: "custom", path: ["zoneCandidates", index, "providerKind"], message: "duplicate zone binding candidate provider" });
      break;
    }
    providers.add(candidate.providerKind);
  }
  const live = row.zoneBinding !== null && row.zoneBinding.validationStatus !== "detached";
  const hasDirectBind = row.zoneCandidates.some(
    (candidate) => candidate.providerKind === "cloudflare" && candidate.action === "bind" && !candidate.requiresConfirmation,
  );
  if (row.bindable !== hasDirectBind) {
    context.addIssue({ code: "custom", path: ["bindable"], message: "bindable must match an unconfirmed Cloudflare bind candidate" });
  }
  // The Host binds directly only from an observation of the asset's own Cloudflare Zone, never over
  // a live binding, and never when delegation contradicts it.
  if (row.bindable && (
    live
    || row.observation?.providerKind !== "cloudflare"
    || row.observation.zoneLabel !== row.entityId
    || row.delegationStatus === "mismatch"
    || row.delegationStatus === "unresolved"
  )) {
    context.addIssue({ code: "custom", path: ["bindable"], message: "a bindable row needs an unbound asset and non-contradicting Cloudflare Zone observed" });
  }
  for (const [index, candidate] of row.zoneCandidates.entries()) {
    if (candidate.action === "bind") {
      if (
        candidate.providerKind !== "cloudflare"
        || candidate.requiresConfirmation
        || live
        || !row.bindable
        || row.observation?.providerKind !== "cloudflare"
        || row.observation.zoneLabel !== row.entityId
      ) {
        context.addIssue({ code: "custom", path: ["zoneCandidates", index], message: "direct bind candidate is only valid for an unbound bindable Cloudflare Zone" });
      }
    } else if (!candidate.requiresConfirmation) {
      context.addIssue({ code: "custom", path: ["zoneCandidates", index, "requiresConfirmation"], message: "confirm and succeed candidates always require explicit confirmation" });
    }
    if (
      candidate.providerKind === "cloudflare"
      && row.observation?.providerKind === "cloudflare"
      && (row.delegationStatus === "mismatch" || row.delegationStatus === "unresolved")
    ) {
      context.addIssue({ code: "custom", path: ["zoneCandidates", index], message: "Cloudflare candidate cannot contradict delegation" });
    }
  }
  // The Host joins a Porkbun observation only through the asset's own live Porkbun binding, and
  // direct binding is offered only from Cloudflare evidence.
  if (row.observation?.providerKind === "porkbun"
    && (!live || row.zoneBinding?.providerKind !== "porkbun" || row.bindable)) {
    context.addIssue({ code: "custom", path: ["observation"], message: "a Porkbun observation needs the live Porkbun binding" });
  }
});

export const dnsHealthWindowRequestSchema = z.object({
  startIndex: z.number().int().nonnegative().max(1_000_000),
  size: z.number().int().min(1).max(200),
  /** A domain prefix, searched by the Host like the asset library's; empty for every asset. */
  query: assetLibraryWindowRequestSchema.shape.query,
}).strict();

/** Host DNS health window: observed facts only, never a delegation, record or ownership verdict. */
export const dnsHealthReadSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("dns_health"),
  readGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  freshness: portfolioFreshnessSchema,
  /** Rows matching the search; the window pages through these. */
  totalRows: z.number().int().nonnegative().max(1_000_200),
  /** Workspace-wide counts, unaffected by the search, for the page metrics. */
  assetCount: z.number().int().nonnegative().max(1_000_200),
  observedCount: z.number().int().nonnegative().max(1_000_200),
  warningCount: z.number().int().nonnegative().max(1_000_200),
  /** Workspace-wide assets whose delegation is a mismatch or unresolved. */
  delegationIssueCount: z.number().int().nonnegative().max(1_000_200),
  window: z.object({
    startIndex: dnsHealthWindowRequestSchema.shape.startIndex,
    size: dnsHealthWindowRequestSchema.shape.size,
    rows: z.array(dnsHealthRowSchema).max(200).readonly(),
  }).strict(),
}).strict().superRefine((read, context) => {
  const { startIndex, size, rows } = read.window;
  if (rows.length > size || startIndex + rows.length > read.totalRows) {
    context.addIssue({ code: "custom", path: ["window", "rows"], message: "window exceeds its bounds" });
  }
  if (read.totalRows > read.assetCount || read.observedCount > read.assetCount || read.warningCount > read.observedCount
    || read.delegationIssueCount > read.assetCount) {
    context.addIssue({ code: "custom", path: ["warningCount"], message: "counts exceed the workspace" });
  }
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index - 1]!.entityId >= rows[index]!.entityId) {
      context.addIssue({ code: "custom", path: ["window", "rows", index], message: "rows must be unique and ordered" });
      break;
    }
  }
});

export type DnsHealthWindowRequest = z.infer<typeof dnsHealthWindowRequestSchema>;
export type DnsHealthRead = z.infer<typeof dnsHealthReadSchema>;
export type DnsHealthRow = z.infer<typeof dnsHealthRowSchema>;

export function parseDnsHealthRead(input: unknown): DnsHealthRead {
  return dnsHealthReadSchema.parse(copyPlainData(input));
}

export interface DnsHealthPort {
  loadDnsHealth(request: DnsHealthWindowRequest): Promise<DnsHealthRead>;
}

function observationStatus(observation: DnsHealthRow["observation"]): DnsVerificationRowViewModel["propagationStatus"] {
  if (observation === null) return "unobserved";
  // A pending or unknown Zone means the platform has not seen delegation; that needs attention.
  return observation.availability === "available"
    && observation.evidenceStatus === "confirmed"
    && observation.zoneStatus === "active"
    ? "current"
    : "warning";
}

function projectRow(row: DnsHealthRow): DnsVerificationRowViewModel {
  const bound = row.zoneBinding !== null && row.zoneBinding.validationStatus !== "detached";
  // An observation from another platform says nothing about the bound Zone, so it is not shown as one.
  const observation = bound && row.zoneBinding!.providerKind !== row.observation?.providerKind ? null : row.observation;
  const recordCount = observation === null || observation.availability !== "available"
    ? null
    : Object.values(observation.recordCounts).reduce((sum, value) => sum + value, 0);
  return {
    domainAssetId: row.entityId,
    domain: row.entityId,
    // Ownership verification is not composed; every row says so instead of guessing.
    ownershipStatus: "unavailable",
    verificationAttemptId: null,
    verificationStatus: null,
    challenge: null,
    // Registrar delegation as the Host judged it against the Zone this row shows. The Zone's own
    // nameservers are reported separately; a hidden observation leaves no basis for a verdict.
    delegatedNameservers: row.delegation === null ? [] : [...row.delegation.nameservers],
    delegationStatus: observation === null && row.observation !== null
      && (row.delegationStatus === "healthy" || row.delegationStatus === "mismatch")
      ? "unknown"
      : row.delegationStatus,
    zoneNameservers: observation === null ? [] : [...observation.authoritativeNameservers],
    dnssecStatus: observation?.dnssecStatus ?? null,
    recordHealth: recordCount === null ? "unobserved" : "observed",
    recordCount,
    providerDisplayName: bound ? row.zoneBinding!.connectionLabel : observation === null ? "—" : launchPlatformNames[observation.providerKind],
    providerResolved: bound,
    zoneBindingStatus: row.zoneBinding?.validationStatus ?? null,
    zoneCandidates: row.zoneCandidates.map((candidate) => ({ ...candidate })),
    propagationStatus: observationStatus(observation),
    lastCheckedAt: observation?.observedAt ?? null,
    records: [],
    // The Host decides: revoked or invalid credentials, a credential generation that no longer
    // matches the observation, a paused Zone or an archived asset all leave this false.
    availableActions: row.bindable ? ["bind_zone"] : [],
  };
}

/**
 * Projects one page of `pageSize` rows from Host DNS health windows into the DNS page model. The
 * windows must come from one Host generation, be contiguous from the page's first window and hold
 * every row of the page (fewer only on the last page); mixed or partial reads are rejected rather
 * than stitched together. Metrics and the page state come from the Host's workspace-wide counts.
 */
export function projectDnsHealthViewModel(windows: readonly DnsHealthRead[], pageSize: number): DnsVerificationViewModel {
  const first = windows[0];
  if (first === undefined) throw new TypeError("DNS health needs at least one Host window");
  let expectedStart = first.window.startIndex;
  for (const window of windows) {
    if (
      window.readGeneration !== first.readGeneration
      || window.totalRows !== first.totalRows
      || window.assetCount !== first.assetCount
      || window.observedCount !== first.observedCount
      || window.warningCount !== first.warningCount
      || window.delegationIssueCount !== first.delegationIssueCount
      || window.window.startIndex !== expectedStart
    ) {
      throw new TypeError("DNS health windows must be contiguous reads of one Host generation");
    }
    expectedStart += window.window.rows.length;
  }
  if (expectedStart !== Math.min(first.totalRows, first.window.startIndex + pageSize)) {
    throw new TypeError("DNS health windows must cover the whole page");
  }
  const rows = windows.flatMap((window) => window.window.rows.map(projectRow));
  return {
    state: first.warningCount > 0 || first.delegationIssueCount > 0 ? "warning" : "normal",
    readSource: first.freshness.source,
    serverRevision: first.freshness.serverRevision,
    lastReplicationActivityAt: first.freshness.lastReplicationActivityAt,
    lastSuccessfulProviderObservationAt: first.freshness.lastSuccessfulProviderObservationAt,
    ownershipAvailability: "unavailable",
    metrics: {
      verified: 0,
      pendingOrFailed: 0,
      nameserverIssues: first.delegationIssueCount,
      recordIssues: 0,
      propagating: 0,
      observed: first.observedCount,
      unobserved: first.assetCount - first.observedCount,
    },
    rows,
    page: { startIndex: first.window.startIndex, size: pageSize, totalItems: first.totalRows },
  };
}
