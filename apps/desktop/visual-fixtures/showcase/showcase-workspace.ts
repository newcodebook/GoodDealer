import {
  dnsProviderCapabilityDescriptors,
  launchPlatformNames,
  marketplaceCapabilityDescriptors,
  parseAssetLibraryViewModel,
  parseBatchOperationsRead,
  parseConflictCenterRead,
  parseDeviceDirectoryView,
  parseDnsHealthRead,
  parseDomainDetailViewModel,
  parseHistoryRead,
  parseProviderConnectionStatusResponse,
  parseRenewalsRead,
  parseSalesRead,
  parseSettingsRead,
  parseSyncSnapshotViewModel,
  parseWorkflowPlanApproveResponse,
  parseWorkflowPlanPreviewResponse,
  parseWorkflowPlanStatusResponse,
  registrarNameserverCapabilityDescriptors,
  type AssetLibraryRow,
  type LaunchPlatformKind,
  type WorkflowPlanPreview,
  type WorkflowsPort,
} from "@gooddealer/client-core";
import type { Locale } from "@gooddealer/i18n";

import { adjudicateDesktopPresentation, type DesktopPresentation } from "../../src/app/desktop-presentation";
import type { AuthoritativeWorkspacePorts } from "../../src/app/workspace-publication";

/**
 * Sample workspace behind the public product images (scripts/capture-marketing-product-shots.mjs).
 * Unlike the review fixtures in ../mock it is published, so every asset sits under the reserved
 * `.example` name (RFC 2606) and can never be somebody's real domain. Each projection goes through
 * the client-core parser and is rendered by the production WorkspaceView: a screen the Host contract
 * would not accept, or one production does not compose, cannot be photographed.
 */
export const showcaseDomainSuffix = ".example";
export const repriceDomain = "goldrail.example";
export const switchDnsDomain = "harbor.example";
export const selectedDomains = ["beacon.example", "cobalt.example", "ember.example", "helio.example", "lumen.example", "marble.example"];

const generation = 41;
const totalAssets = 214;
const listedAssets = 186;
const observedAt = "2027-01-15T06:02:00Z";
const freshness = {
  source: "active_local",
  readOnlyReason: null,
  serverRevision: 8241,
  lastReplicationActivityAt: observedAt,
  lastSuccessfulProviderObservationAt: "2027-01-15T05:48:00Z",
  canEdit: true,
} as const;

/** Tag text is what a person typed, so each locale's workspace carries its own. */
const tagText = {
  brand: { "en-US": "brandable", "zh-CN": "品牌" },
  finance: { "en-US": "finance", "zh-CN": "金融" },
  ai: { "en-US": "ai", "zh-CN": "AI" },
  short: { "en-US": "short", "zh-CN": "短域名" },
} as const satisfies Record<string, Record<Locale, string>>;

type Row = readonly [
  name: string,
  tags: readonly (keyof typeof tagText)[],
  registrar: LaunchPlatformKind,
  price: number | null,
  expiresOn: string,
  markets: readonly LaunchPlatformKind[],
  sync?: "pending" | "conflicted",
];

// Ordered by domain, as the Host's window is; `markets` are ordered by platform kind for the same reason.
const rows: readonly Row[] = [
  ["amberline", ["brand"], "spaceship", 4800, "2027-11-02", ["afternic", "sedo"]],
  ["atlas", ["short"], "porkbun", 22000, "2028-01-15", ["afternic", "atom", "sedo"]],
  ["beacon", ["brand"], "namecheap", 9400, "2027-08-19", ["afternic"]],
  ["cobalt", ["ai"], "spaceship", 6300, "2027-05-30", ["atom", "spaceship"]],
  ["crest", ["finance"], "godaddy", 9800, "2027-11-30", ["afternic", "sedo"], "conflicted"],
  ["driftline", [], "spaceship", 2400, "2027-02-24", ["afternic", "spaceship"], "pending"],
  ["ember", ["brand"], "porkbun", 2900, "2027-04-09", ["afternic"]],
  ["fieldnote", [], "namecheap", null, "2027-02-08", []],
  ["goldrail", ["brand"], "spaceship", 3500, "2027-10-02", ["afternic", "sedo", "spaceship"]],
  ["harbor", ["short"], "porkbun", 12800, "2028-03-14", ["afternic", "sedo"]],
  ["helio", ["ai"], "spaceship", 1750, "2027-09-08", ["sedo"]],
  ["ledgerly", ["finance"], "aliyun", 15000, "2027-02-17", ["afternic", "atom"]],
  ["lumen", ["ai"], "namecheap", 5200, "2027-09-19", ["afternic", "sedo"]],
  ["marble", [], "spaceship", 3900, "2027-07-22", ["spaceship"]],
  ["northbay", ["brand"], "godaddy", 8200, "2028-05-01", ["afternic", "sedo"]],
  ["orchard", [], "porkbun", 2600, "2027-12-11", ["sedo"], "pending"],
  ["parcel", [], "spaceship", null, "2027-11-21", []],
  ["quanta", ["finance"], "spaceship", 6600, "2027-06-11", ["afternic", "spaceship"]],
  ["riverstone", ["brand"], "namecheap", 4100, "2027-03-02", ["afternic"]],
  ["saltworks", [], "aliyun", 1900, "2027-10-27", ["sedo"]],
  ["tessera", ["short"], "porkbun", 18500, "2028-02-06", ["afternic", "atom", "sedo"]],
  ["umbra", ["ai"], "spaceship", 7400, "2027-08-03", ["atom", "spaceship"]],
  ["vantage", ["brand"], "godaddy", 11200, "2027-12-29", ["afternic", "sedo"]],
  ["willow", [], "namecheap", 3300, "2027-05-18", ["afternic"]],
  ["zephyr", ["short"], "spaceship", 9900, "2028-04-20", ["afternic", "sedo", "spaceship"]],
];

const usd = (amount: number) => ({ currency: "USD", amount: String(amount) });
const uuid = (serial: number) => `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
const connectionIds: Readonly<Partial<Record<LaunchPlatformKind, string>>> = {
  afternic: uuid(1), atom: uuid(2), cloudflare: uuid(3), porkbun: uuid(4), sedo: uuid(5), spaceship: uuid(6),
};
const connectionId = (platform: LaunchPlatformKind) => {
  const id = connectionIds[platform];
  if (id === undefined) throw new Error(`the showcase has no ${platform} connection`);
  return id;
};
/** One market still carries an older price, so the preview has a disagreement to settle. */
const marketPrice = (domain: string, market: LaunchPlatformKind, price: number) =>
  domain === repriceDomain && market === "spaceship" ? 3900 : price;
/** The markets whose price the application can change (ADR-0036 descriptors). */
const repriceable = new Set<string>(marketplaceCapabilityDescriptors
  .filter((entry) => entry.supportedActions.includes("reprice_listing")).map((entry) => entry.platform));

function assetRow([name, tags, registrar, price, expiresOn, markets, sync]: Row, locale: Locale): AssetLibraryRow {
  const domain = `${name}${showcaseDomainSuffix}`;
  const agreed = price !== null && markets.every((market) => marketPrice(domain, market, price) === price);
  return {
    id: domain,
    domain,
    tags: tags.map((tag) => tagText[tag][locale]),
    registrar: launchPlatformNames[registrar],
    lifecycleStatus: "active",
    syncStatus: sync ?? "clean",
    targetPrice: price === null ? null : usd(price),
    expiresOn,
    expiring: expiresOn < "2027-03-17",
    assetVersion: 3,
    registeredOn: `${2014 + (name.length % 7)}${expiresOn.slice(4)}`,
    listing: markets.length === 0 ? null : { marketplaces: [...markets], listingStatus: "active", askingPrice: agreed ? usd(price) : null },
  };
}

/** Previews with the steps and evidence the Host's planner emits for these three intents. */
const previewPlan: WorkflowsPort["previewPlan"] = async ({ intent }) => {
  const base = {
    credentialGeneration: 1, mode: "automatic", blockedReason: null, manualInstructionSummary: null,
    oldNameservers: [], newNameservers: [], migratedRecordCount: 0, unmigratedRecordCount: 0,
    sourceObservationMissing: false, unmigratedRecordTypes: [], unmigratedRecordWarning: null,
  } as const;
  const plan = (primaryPlatform: LaunchPlatformKind, risk: "low" | "high", title: string, requiredCapabilities: readonly string[], steps: readonly object[]) =>
    parseWorkflowPlanPreviewResponse({
      schemaVersion: 2,
      preview: {
        planId: uuid(100), operationKind: intent.intentKind, intentKind: intent.intentKind, primaryPlatform,
        workflowRiskLevel: risk, riskLevel: risk === "high" ? "high" : "standard",
        planHash: "a".repeat(64), title, expiresAt: "2027-01-15T07:02:00Z", requiredCapabilities, steps,
      },
    });
  if (intent.intentKind === "reprice_listings") {
    const target = intent.targets[0];
    if (target === undefined) throw new Error("the showcase previews one domain");
    return plan("afternic", "low", "Reprice", target.targetPlatforms.map((platform) => `${platform}:marketplace:write`),
      target.targetPlatforms.map((platform, ordinal) => ({
        ...base, stepId: uuid(200 + ordinal), itemId: uuid(300 + ordinal), dependsOnStepId: null, ordinal,
        entityId: target.entityId, connectionId: connectionId(platform), platform,
        capability: `${platform}:marketplace:write`, actionKind: "reprice_listing", stepKind: "marketplace_listing_reprice",
      })));
  }
  if (intent.intentKind === "publish_listings") {
    // SellerHub asks for proof of ownership, so its listing brings a TXT step that waits for it.
    const steps = intent.targets.flatMap((target) => target.targetPlatforms.flatMap((platform) => [
      { entityId: target.entityId, platform, capability: `${platform}:marketplace:write`, actionKind: "create_listing", stepKind: "marketplace_listing_create", follows: false },
      ...(marketplaceCapabilityDescriptors.find((entry) => entry.platform === platform)?.requiresOwnershipVerification === true
        ? [{ entityId: target.entityId, platform: "cloudflare", capability: "cloudflare:dns:write", actionKind: "dns_verification_txt_publish", stepKind: "dns_verification_txt_publish", follows: true } as const]
        : []),
    ]));
    return plan("afternic", "low", `publish_listings (${steps.length} items)`, [...new Set(steps.map((step) => step.capability))],
      steps.map(({ follows, ...step }, ordinal) => ({
        ...base, ...step, stepId: uuid(200 + ordinal), itemId: uuid(300 + ordinal),
        dependsOnStepId: follows ? uuid(199 + ordinal) : null, ordinal, connectionId: connectionId(step.platform),
      })));
  }
  if (intent.intentKind === "switch_dns_provider") {
    const target = intent.targets[0];
    if (target === undefined) throw new Error("the showcase previews one domain");
    const servers = { oldNameservers: [...oldNameservers], newNameservers: [...newNameservers] };
    // The Host repeats the total on the first, second and last step; the dialog reads the first.
    const records = { migratedRecordCount: 12 };
    const steps = [
      { platform: "cloudflare", capability: "cloudflare:dns:write", actionKind: "dns_zone_provision", stepKind: "dns_zone_provision", ...servers, ...records },
      { platform: "cloudflare", capability: "cloudflare:dns:write", actionKind: "dns_record_import", stepKind: "dns_record_import", ...records },
      { platform: "porkbun", capability: "porkbun:registrar:write", actionKind: "registrar_nameserver_update", stepKind: "registrar_nameserver_update", ...servers },
      { platform: "cloudflare", capability: "cloudflare:dns:observe", actionKind: null, stepKind: "dns_zone_reconcile_and_succeed", ...servers, ...records },
    ] as const;
    return plan("cloudflare", "high", "Switch DNS", ["cloudflare:dns:write", "porkbun:registrar:write"], steps.map((step, ordinal) => ({
      ...base, ...step, stepId: uuid(200 + ordinal), itemId: uuid(300 + ordinal),
      dependsOnStepId: ordinal === 0 ? null : uuid(199 + ordinal), ordinal,
      entityId: target.entityId, connectionId: connectionId(step.platform),
    })));
  }
  throw new Error(`the showcase does not preview ${intent.intentKind}`);
};

/** How far the approved plan has come, in step order: each listing advances by itself. */
const progress = [
  ["succeeded", null], ["succeeded", null], ["succeeded", null],
  ["succeeded", null], ["waiting_remote", "ownership_verifying"], ["succeeded", null],
  ["succeeded", null], ["running", null],
] as const;

/** An approved plan the way the Host reports it back, step by step. */
const planStatus = (preview: WorkflowPlanPreview) => ({
  planId: preview.planId, operationId: uuid(101), intentKind: preview.intentKind, operationKind: preview.operationKind,
  primaryPlatform: preview.primaryPlatform, workflowRiskLevel: preview.workflowRiskLevel, planPhase: "executing", operationPhase: "running",
  highRiskAcknowledged: false, title: preview.title, expiresAt: preview.expiresAt, createdAt: observedAt, approvedAt: observedAt, completedAt: null,
  steps: preview.steps.map(({ actionKind: _action, credentialGeneration: _generation, unmigratedRecordTypes: _types, ...step }, index) => {
    const [effectiveStatus, reconcileReason] = progress[index] ?? ["queued", null];
    return { ...step, effectiveStatus, reconcileOutcome: reconcileReason === null ? null : "verification_pending", reconcileReason };
  }),
});

/** The two computers an account may bind: the one in the picture works, the other stands by. */
const devices = parseDeviceDirectoryView({
  schemaVersion: 1, listRevision: 7,
  devices: [
    { deviceId: "device-studio-mac-8c41d2e7", displayName: "Studio Mac", platform: "macos", status: "bound", role: "active", currentDevice: true, lastSeenAt: "2027-01-15T06:00:00Z" },
    { deviceId: "device-travel-laptop-5b90fa36", displayName: "Travel laptop", platform: "windows", status: "bound", role: "standby", currentDevice: false, lastSeenAt: "2027-01-12T19:00:00Z" },
  ],
});

/** The change ledger, newest first: a target price as [before, after], or null for an added domain. */
const edits: readonly (readonly [name: string, committedAt: string, change: readonly [number, number] | null])[] = [
  ["northbay", "2027-01-15T05:41:00Z", [7500, 8200]],
  ["quanta", "2027-01-15T05:38:00Z", [7200, 6600]],
  ["tessera", "2027-01-15T04:12:00Z", [16000, 18500]],
  ["goldrail", "2027-01-14T09:11:00Z", [3900, 3500]],
  ["fieldnote", "2027-01-14T08:20:00Z", null],
  ["umbra", "2027-01-13T10:05:00Z", [6900, 7400]],
  ["ember", "2027-01-12T07:46:00Z", [3200, 2900]],
  ["parcel", "2027-01-11T03:30:00Z", null],
];

/** Domains that expire within 60 days of the sample day, soonest first; null means the registrar did not say. */
const renewals: readonly (readonly [name: string, expiresOn: string, registrar: LaunchPlatformKind, autoRenew: boolean | null])[] = [
  ["juniper", "2027-01-21", "godaddy", false],
  ["cedarpoint", "2027-01-29", "spaceship", true],
  ["fieldnote", "2027-02-08", "namecheap", false],
  ["palisade", "2027-02-11", "porkbun", true],
  ["ledgerly", "2027-02-17", "aliyun", true],
  ["driftline", "2027-02-24", "spaceship", true],
  ["novella", "2027-02-26", "namecheap", false],
  ["riverstone", "2027-03-02", "namecheap", true],
  ["windrow", "2027-03-09", "porkbun", true],
];

const oldNameservers = ["curitiba.ns.porkbun.com", "fortaleza.ns.porkbun.com"];
const newNameservers = ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"];

/** The sales page must receive a full page of rows; these fill the part that no picture reaches. */
const unseenNames = (count: number) => Array.from({ length: count }, (_, index) => `zz-${String(index).padStart(3, "0")}`);

const refuse = (name: string) => () => Promise.reject(new Error(`the showcase does not provide ${name}`));

export interface ShowcaseWorkspace {
  readonly presentation: Extract<DesktopPresentation, { readonly view: "workspace" }>;
  readonly ports: AuthoritativeWorkspacePorts;
}

export function createShowcaseWorkspace(locale: Locale): ShowcaseWorkspace {
  const assets = rows.map((row) => assetRow(row, locale));
  const portfolio = parseAssetLibraryViewModel({
    schemaVersion: 3, kind: "asset_library", readGeneration: generation, freshness,
    totalRows: totalAssets, totalValue: usd(1_284_600), expiringWithin60Days: 9, conflictCount: 1, listingCount: listedAssets,
    window: { startIndex: 0, size: 25, rows: assets },
  });
  const conflicts = parseConflictCenterRead({
    schemaVersion: 2, kind: "conflict_center", readGeneration: generation, candidateSetVersion: 8,
    freshness: { source: "active_local", serverRevision: freshness.serverRevision, observedAt },
    conflicts: [{
      candidateId: "c1", candidateKind: "field_conflict", entityDisplay: "crest.example", fieldPath: "targetPrice", group: "price", risk: "normal",
      localValue: usd(9800), remoteValue: usd(9200),
      comparisonServerRevision: freshness.serverRevision, currentValueHash: "c".repeat(64), status: "pending",
      resolutionAdmission: {
        state: "available", candidateId: "c1", expectedRevision: freshness.serverRevision, expectedCandidateVersion: 1,
        expectedCurrentValueHash: "c".repeat(64), choices: ["keep_local", "accept_remote"],
      },
    }],
  });
  const sync = parseSyncSnapshotViewModel({
    schemaVersion: 1, source: "active_local", readGeneration: generation, transport: "reachable", blockedReason: null,
    activity: "idle", pendingMutationCount: 0, openConflictCount: 1, rejectedMutationCount: 0, recoveryRequired: false,
    appliedThroughServerRevision: freshness.serverRevision, lastReplicationActivityAt: observedAt, transportObservedAt: observedAt,
  });
  let previewed: WorkflowPlanPreview | null = null;
  let approved: WorkflowPlanPreview | null = null;
  const presentation = adjudicateDesktopPresentation(false, {
    status: { schemaVersion: 2, state: "active", capabilities: ["local:read", "workspace:mutate"], readGeneration: generation },
    portfolio, conflicts, sync,
  } as Parameters<typeof adjudicateDesktopPresentation>[1], "authenticated");
  if (presentation.view !== "workspace") throw new Error("the showcase workspace was not admitted");

  const priceOf = new Map(rows.map(([name, , , price]) => [`${name}${showcaseDomainSuffix}`, price]));
  const ports = {
    portfolio: {
      loadAssetLibrary: async () => portfolio,
      loadDomainDetail: async (entityId: string) => {
        const asset = assets.find((row) => row.id === entityId);
        if (asset === undefined) throw new Error("unknown showcase domain");
        const price = priceOf.get(entityId) ?? null;
        return parseDomainDetailViewModel({
          schemaVersion: 3, kind: "domain_detail", readGeneration: generation, freshness, state: "normal",
          asset: { ...asset, acquiredOn: null, acquisitionCost: null, autoRenew: true, registrarLock: true, note: null, portfolioId: null },
          conflictFields: [],
          marketListings: (asset.listing?.marketplaces ?? []).map((marketplace) => ({
            marketplace, connectionId: connectionId(marketplace), listingStatus: "active",
            askingPrice: price === null ? null : usd(marketPrice(entityId, marketplace, price)),
            actions: repriceable.has(marketplace) ? ["change_price", "delist_listing"] : ["delist_listing"],
          })),
        });
      },
    },
    dns: {
      loadDnsHealth: async () => parseDnsHealthRead({
        schemaVersion: 1, kind: "dns_health", readGeneration: generation, freshness,
        totalRows: 1, assetCount: totalAssets, observedCount: 1, warningCount: 0, delegationIssueCount: 0,
        window: { startIndex: 0, size: 10, rows: [{
          entityId: switchDnsDomain, bindable: false, zoneCandidates: [],
          zoneBinding: { providerKind: "porkbun", connectionLabel: "Porkbun", zoneLabel: switchDnsDomain, validationStatus: "verified" },
          observation: {
            providerKind: "porkbun", observedAt, availability: "available", evidenceStatus: "confirmed", zoneLabel: switchDnsDomain, zoneStatus: "active",
            authoritativeNameservers: oldNameservers, dnssecStatus: "inactive", recordCounts: { a: 2, aaaa: 0, cname: 3, txt: 4, other: 3 },
          },
          delegation: { nameservers: oldNameservers, observedAt }, delegationStatus: "healthy",
        }] },
      }),
    },
    history: {
      loadHistory: async ({ startIndex, size }: { readonly startIndex: number; readonly size: number }) => parseHistoryRead({
        schemaVersion: 1, kind: "history", readGeneration: generation, freshness, totalRows: edits.length, pendingRows: 0, changesToday: 3,
        window: { startIndex, size, rows: edits.slice(startIndex, startIndex + size).map(([name, committedAt, change], index) => ({
          localRevision: freshness.serverRevision - index * 7, entityId: `${name}${showcaseDomainSuffix}`,
          operation: change === null ? "create" : "edit", committedAt, state: "acknowledged", serverRevision: freshness.serverRevision - index * 7,
          changes: change === null ? [] : [{ fieldPath: "targetPrice", previousValue: usd(change[0]), value: usd(change[1]) }],
        })) },
      }),
    },
    sales: {
      loadSales: async ({ startIndex, size }: { readonly startIndex: number; readonly size: number }) => {
        const shown = assets.flatMap((asset) => asset.listing === null ? [] : [{
          entityId: asset.id, ...asset.listing,
          actions: asset.syncStatus === "conflicted" ? [] : asset.listing.marketplaces.flatMap((marketplace) => [
            ...(repriceable.has(marketplace) ? [{ marketplace, action: "change_price" }] : []),
            { marketplace, action: "delist_listing" },
          ]),
        }]);
        const listed = [...shown, ...unseenNames(listedAssets - shown.length).map((name) => ({
          entityId: `${name}${showcaseDomainSuffix}`, marketplaces: ["sedo"], listingStatus: "active", askingPrice: usd(1200), actions: [],
        }))];
        return parseSalesRead({
          schemaVersion: 1, kind: "sales", readGeneration: generation, freshness,
          totalRows: listed.length, activeListingCount: listed.length, listedValue: usd(1_196_400),
          window: { startIndex, size, rows: listed.slice(startIndex, startIndex + size) },
        });
      },
    },
    renewals: {
      loadRenewals: async ({ startIndex, size }: { readonly startIndex: number; readonly size: number }) => parseRenewalsRead({
        schemaVersion: 1, kind: "renewals", readGeneration: generation, freshness, asOfDate: observedAt.slice(0, 10), totalRows: renewals.length,
        autoRenewEnabledCount: renewals.filter((row) => row[3] === true).length, autoRenewDisabledCount: renewals.filter((row) => row[3] === false).length,
        window: { startIndex, size, rows: renewals.slice(startIndex, startIndex + size).map(([name, expiresOn, registrar, autoRenew]) => ({
          entityId: `${name}${showcaseDomainSuffix}`, expiresOn, autoRenew, registrarName: launchPlatformNames[registrar],
        })) },
      }),
    },
    batches: {
      loadBatchOperations: async ({ startIndex, size }: { readonly startIndex: number; readonly size: number }) => parseBatchOperationsRead({
        schemaVersion: 1, kind: "batch_operations", readGeneration: generation, freshness, totalRows: 0, window: { startIndex, size, rows: [] },
      }),
    },
    providerConnections: {
      status: async () => parseProviderConnectionStatusResponse({
        schemaVersion: 2, laneState: "ready", lastOperation: null, captureSupported: true, readGeneration: generation,
        connections: [],
      }),
    },
    workflows: {
      readCapabilities: async () => ({
        schemaVersion: 2, marketplaces: marketplaceCapabilityDescriptors, dnsProviders: dnsProviderCapabilityDescriptors,
        registrarNameservers: registrarNameserverCapabilityDescriptors,
      }),
      previewPlan: async (request) => (previewed = await previewPlan(request)),
      readStatus: async () => parseWorkflowPlanStatusResponse({
        schemaVersion: 2, plans: approved === null ? [] : [planStatus(approved)], openManualTasks: [], readGeneration: generation,
      }),
      approvePlan: async ({ planId, expectedPlanHash }) => {
        if (previewed?.planId !== planId || previewed.planHash !== expectedPlanHash) throw new Error("the showcase approves only the plan it previewed");
        approved = previewed;
        return parseWorkflowPlanApproveResponse({
          schemaVersion: 2, receipt: { planId, operationId: uuid(101), approvedOperationId: uuid(101), phase: "queued", manualTasksOpened: 0 },
        });
      },
      cancelPlan: refuse("plan cancellation"),
      recheckManualTask: refuse("manual task checks"),
    } satisfies WorkflowsPort,
    settings: {
      loadSettings: async () => parseSettingsRead({
        schemaVersion: 2, kind: "settings", readGeneration: generation, freshness, connections: [],
        storageIntegrity: { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 },
      }),
    },
    // Every device port production composes, at rest: leaving one out would photograph a shorter page than people get.
    devices: { read: async () => devices, reportSelf: refuse("device names") },
    deviceSwitch: {
      status: async () => ({ kind: "idle", frozenUnresolved: 0 }),
      request: refuse("device handoff"), advance: refuse("device handoff"), cancel: refuse("device handoff"),
    },
    targetBootstrap: { status: async () => ({ kind: "idle" }), cancel: refuse("device setup") },
    targetInstallation: { status: async () => ({ kind: "idle" }), start: refuse("device setup") },
    forcedTakeover: {
      status: async () => ({ kind: "idle" }),
      reauthenticate: refuse("takeover"), preview: refuse("takeover"), confirm: refuse("takeover"), cancel: refuse("takeover"),
    },
    business: {},
  } as unknown as AuthoritativeWorkspacePorts;
  return { presentation, ports };
}
