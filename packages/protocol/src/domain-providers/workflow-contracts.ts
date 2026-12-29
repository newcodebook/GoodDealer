import { z } from "zod";

import { launchPlatformKindSchema, type LaunchPlatformKind } from "./launch-platforms";
import { domainAssetIdSchema } from "../workspace/domain-asset-fields";
import { identifier, safePositiveInteger, safeUnsignedInteger } from "../wire/index";

/**
 * Pure domain-level capability descriptors, workflow intents, and composite plan contracts shared
 * across Rust Host, `client-core`, and UI (ADR-0036). Deliberately excludes Provider wire URLs,
 * HTTP details, credentials, and raw Provider resource IDs.
 */

function deepFreeze<T extends object>(value: T): T {
  for (const nested of Object.values(value)) {
    if (typeof nested === "object" && nested !== null && !Object.isFrozen(nested)) {
      deepFreeze(nested);
    }
  }
  return Object.freeze(value);
}

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const controlCharPattern = /[\p{Cc}\p{Cf}]/u;
const safeText = (maxLength: number) =>
  z.string().min(1).max(maxLength).refine((value) => !controlCharPattern.test(value), "rejects control characters");

/** Normalized FQDN hostname for nameserver targets (lowercase labels, no trailing dot). */
export const nameserverHostSchema = z
  .string()
  .min(3)
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u);

export const marketplaceCurrencySchema = z.enum(["USD", "EUR", "GBP", "CNY"]);
export const marketplaceDomainLanguageSchema = z.string().regex(/^[a-z]{2}$/u);

export const marketplaceActionKindSchema = z.enum([
  "create_listing",
  "reprice_listing",
  "update_terms",
  "delist_listing",
  "reactivate_ownership_review",
]);

export const marketplacePriceGranularitySchema = z.enum(["whole_dollars", "cents"]);

export const marketplaceDisclosureCodeSchema = z.enum(["sedo_domain_insert"]);

export const marketplaceFieldSupportSchema = z
  .object({
    buyNowPrice: z.boolean(),
    minOfferPrice: z.boolean(),
    floorPrice: z.boolean(),
    leaseToOwn: z.boolean(),
    autoAccept: z.boolean(),
    hidePrice: z.boolean(),
    forSaleStatus: z.boolean(),
    fixedPrice: z.boolean(),
    domainLanguage: z.boolean(),
  })
  .strict();

export const marketplaceCapabilityDescriptorSchema = z
  .object({
    platform: launchPlatformKindSchema,
    supportedCurrencies: z.array(marketplaceCurrencySchema).min(1).max(4),
    priceGranularity: marketplacePriceGranularitySchema,
    minPriceCents: safeUnsignedInteger,
    minOfferMinCents: safePositiveInteger.nullable(),
    maxPriceCents: safePositiveInteger,
    maxBatchSize: safePositiveInteger,
    supportsDecimalCents: z.boolean(),
    supportsZeroClearingPrice: z.boolean(),
    supportsImmediateAnchor: z.boolean(),
    requiresOwnershipVerification: z.boolean(),
    requiresExplicitDisclosure: z.boolean(),
    disclosureCode: marketplaceDisclosureCodeSchema.nullable(),
    supportedActions: z.array(marketplaceActionKindSchema).min(1).max(5),
    supportedFields: marketplaceFieldSupportSchema,
  })
  .strict()
  .superRefine((descriptor, ctx) => {
    if (descriptor.minPriceCents > descriptor.maxPriceCents) {
      ctx.addIssue({ code: "custom", path: ["minPriceCents"], message: "minPriceCents exceeds maxPriceCents" });
    }
    if ((descriptor.priceGranularity === "cents") !== descriptor.supportsDecimalCents) {
      ctx.addIssue({
        code: "custom",
        path: ["supportsDecimalCents"],
        message: "priceGranularity and supportsDecimalCents must agree",
      });
    }
    if (descriptor.requiresExplicitDisclosure !== (descriptor.disclosureCode !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["disclosureCode"],
        message: "disclosureCode must match requiresExplicitDisclosure",
      });
    }
  });

export type MarketplaceCurrency = z.infer<typeof marketplaceCurrencySchema>;
export type MarketplaceActionKind = z.infer<typeof marketplaceActionKindSchema>;
export type MarketplaceCapabilityDescriptor = z.infer<typeof marketplaceCapabilityDescriptorSchema>;

export const marketplaceCapabilityDescriptors: readonly MarketplaceCapabilityDescriptor[] = deepFreeze([
  marketplaceCapabilityDescriptorSchema.parse({
    platform: "afternic",
    supportedCurrencies: ["USD"],
    priceGranularity: "whole_dollars",
    minPriceCents: 0,
    minOfferMinCents: 2_000,
    maxPriceCents: 4_999_999_900,
    maxBatchSize: 500,
    supportsDecimalCents: false,
    supportsZeroClearingPrice: true,
    supportsImmediateAnchor: true,
    requiresOwnershipVerification: false,
    requiresExplicitDisclosure: false,
    disclosureCode: null,
    supportedActions: [
      "create_listing",
      "reprice_listing",
      "update_terms",
      "delist_listing",
      "reactivate_ownership_review",
    ],
    supportedFields: {
      buyNowPrice: true,
      minOfferPrice: true,
      floorPrice: true,
      leaseToOwn: true,
      autoAccept: false,
      hidePrice: true,
      forSaleStatus: false,
      fixedPrice: false,
      domainLanguage: false,
    },
  }),
  marketplaceCapabilityDescriptorSchema.parse({
    platform: "spaceship",
    supportedCurrencies: ["USD"],
    priceGranularity: "cents",
    minPriceCents: 100,
    minOfferMinCents: null,
    maxPriceCents: 9_007_199_254_740_991,
    maxBatchSize: 500,
    supportsDecimalCents: true,
    supportsZeroClearingPrice: false,
    supportsImmediateAnchor: true,
    requiresOwnershipVerification: true,
    requiresExplicitDisclosure: false,
    disclosureCode: null,
    supportedActions: ["create_listing", "reprice_listing", "delist_listing"],
    supportedFields: {
      buyNowPrice: true,
      minOfferPrice: false,
      floorPrice: false,
      leaseToOwn: false,
      autoAccept: false,
      hidePrice: false,
      forSaleStatus: false,
      fixedPrice: false,
      domainLanguage: false,
    },
  }),
  marketplaceCapabilityDescriptorSchema.parse({
    platform: "atom",
    supportedCurrencies: ["USD"],
    priceGranularity: "whole_dollars",
    minPriceCents: 100,
    minOfferMinCents: null,
    maxPriceCents: 4_999_999_900,
    maxBatchSize: 500,
    supportsDecimalCents: false,
    supportsZeroClearingPrice: false,
    supportsImmediateAnchor: true,
    requiresOwnershipVerification: false,
    requiresExplicitDisclosure: false,
    disclosureCode: null,
    supportedActions: ["create_listing", "delist_listing"],
    supportedFields: {
      buyNowPrice: true,
      minOfferPrice: false,
      floorPrice: false,
      leaseToOwn: false,
      autoAccept: false,
      hidePrice: false,
      forSaleStatus: true,
      fixedPrice: false,
      domainLanguage: false,
    },
  }),
  marketplaceCapabilityDescriptorSchema.parse({
    platform: "sedo",
    supportedCurrencies: ["USD", "EUR", "GBP"],
    priceGranularity: "cents",
    minPriceCents: 1,
    minOfferMinCents: 1,
    maxPriceCents: 9_007_199_254_740_991,
    maxBatchSize: 50,
    supportsDecimalCents: true,
    supportsZeroClearingPrice: false,
    supportsImmediateAnchor: true,
    requiresOwnershipVerification: false,
    requiresExplicitDisclosure: true,
    disclosureCode: "sedo_domain_insert",
    supportedActions: ["create_listing", "reprice_listing", "update_terms", "delist_listing"],
    supportedFields: {
      buyNowPrice: true,
      minOfferPrice: true,
      floorPrice: false,
      leaseToOwn: false,
      autoAccept: false,
      hidePrice: false,
      forSaleStatus: true,
      fixedPrice: true,
      domainLanguage: true,
    },
  }),
  marketplaceCapabilityDescriptorSchema.parse({
    platform: "ename",
    supportedCurrencies: ["CNY"],
    priceGranularity: "whole_dollars",
    minPriceCents: 100,
    minOfferMinCents: null,
    maxPriceCents: 4_999_999_900,
    maxBatchSize: 500,
    supportsDecimalCents: false,
    supportsZeroClearingPrice: false,
    supportsImmediateAnchor: true,
    requiresOwnershipVerification: false,
    requiresExplicitDisclosure: false,
    disclosureCode: null,
    supportedActions: ["reprice_listing", "delist_listing"],
    supportedFields: {
      buyNowPrice: true,
      minOfferPrice: false,
      floorPrice: false,
      leaseToOwn: false,
      autoAccept: false,
      hidePrice: false,
      forSaleStatus: false,
      fixedPrice: false,
      domainLanguage: false,
    },
  }),
  marketplaceCapabilityDescriptorSchema.parse({
    platform: "22cn",
    supportedCurrencies: ["CNY"],
    priceGranularity: "whole_dollars",
    minPriceCents: 100,
    minOfferMinCents: null,
    maxPriceCents: 4_999_999_900,
    maxBatchSize: 500,
    supportsDecimalCents: false,
    supportsZeroClearingPrice: false,
    supportsImmediateAnchor: true,
    requiresOwnershipVerification: false,
    requiresExplicitDisclosure: false,
    disclosureCode: null,
    supportedActions: ["reprice_listing"],
    supportedFields: {
      buyNowPrice: true,
      minOfferPrice: false,
      floorPrice: false,
      leaseToOwn: false,
      autoAccept: false,
      hidePrice: false,
      forSaleStatus: false,
      fixedPrice: false,
      domainLanguage: false,
    },
  }),
]);

export function marketplaceCapabilityDescriptorFor(
  platform: LaunchPlatformKind,
): MarketplaceCapabilityDescriptor | null {
  return marketplaceCapabilityDescriptors.find((entry) => entry.platform === platform) ?? null;
}

export const dnsProviderCapabilityDescriptorSchema = z
  .object({
    platform: launchPlatformKindSchema,
    supportsZoneProvision: z.boolean(),
    supportsRecordImport: z.boolean(),
    supportsVerificationTxtWrite: z.boolean(),
    supportsDnssecManage: z.boolean(),
    authoritativeNameserverPatternHint: safeText(120),
  })
  .strict();

export type DnsProviderCapabilityDescriptor = z.infer<typeof dnsProviderCapabilityDescriptorSchema>;

export const dnsProviderCapabilityDescriptors: readonly DnsProviderCapabilityDescriptor[] = deepFreeze([
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "cloudflare",
    supportsZoneProvision: true,
    supportsRecordImport: true,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: true,
    authoritativeNameserverPatternHint: "*.ns.cloudflare.com",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "porkbun",
    supportsZoneProvision: false,
    supportsRecordImport: false,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.porkbun.com",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "godaddy",
    supportsZoneProvision: false,
    supportsRecordImport: false,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.domaincontrol.com",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "aliyun",
    supportsZoneProvision: true,
    supportsRecordImport: true,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.hichina.com / *.alidns.com",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "spaceship",
    supportsZoneProvision: false,
    supportsRecordImport: false,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.spaceship.net",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "namecheap",
    supportsZoneProvision: false,
    supportsRecordImport: false,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.registrar-servers.com",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "ename",
    supportsZoneProvision: false,
    supportsRecordImport: false,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.ename.net",
  }),
  dnsProviderCapabilityDescriptorSchema.parse({
    platform: "22cn",
    supportsZoneProvision: false,
    supportsRecordImport: false,
    supportsVerificationTxtWrite: true,
    supportsDnssecManage: false,
    authoritativeNameserverPatternHint: "*.22.cn",
  }),
]);

export const registrarNameserverModeSchema = z.enum([
  "automatic_api",
  "official_api_absent",
  "manual_required",
]);

export const registrarNameserverCapabilityDescriptorSchema = z
  .object({
    platform: launchPlatformKindSchema,
    mode: registrarNameserverModeSchema,
    minNameservers: safePositiveInteger,
    maxNameservers: safePositiveInteger,
    pollingIntervalSeconds: safePositiveInteger,
  })
  .strict()
  .superRefine((descriptor, ctx) => {
    if (descriptor.minNameservers > descriptor.maxNameservers) {
      ctx.addIssue({
        code: "custom",
        path: ["minNameservers"],
        message: "minNameservers exceeds maxNameservers",
      });
    }
  });

export type RegistrarNameserverCapabilityDescriptor = z.infer<
  typeof registrarNameserverCapabilityDescriptorSchema
>;

export const registrarNameserverCapabilityDescriptors: readonly RegistrarNameserverCapabilityDescriptor[] =
  deepFreeze([
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "spaceship",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 13,
      pollingIntervalSeconds: 65,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "porkbun",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 13,
      pollingIntervalSeconds: 15,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "godaddy",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 13,
      pollingIntervalSeconds: 15,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "aliyun",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 13,
      pollingIntervalSeconds: 15,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "namecheap",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 12,
      pollingIntervalSeconds: 20,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "ename",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 6,
      pollingIntervalSeconds: 20,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "22cn",
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 6,
      pollingIntervalSeconds: 20,
    }),
    registrarNameserverCapabilityDescriptorSchema.parse({
      platform: "cloudflare",
      mode: "official_api_absent",
      minNameservers: 2,
      maxNameservers: 2,
      pollingIntervalSeconds: 30,
    }),
  ]);

/** Strongly-typed platform extension terms to preserve 8-platform parity without silent flattening. */
export const marketplaceListingExtensionTermsSchema = z
  .object({
    sedo: z
      .object({
        fixedPrice: z.boolean(),
        domainLanguage: marketplaceDomainLanguageSchema.nullable(),
      })
      .strict()
      .optional(),
    afternic: z
      .object({
        hidden: z.boolean().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const marketplaceListingTermsSpecSchema = z
  .object({
    currency: marketplaceCurrencySchema,
    buyNowCents: safeUnsignedInteger.nullable(),
    floorPriceCents: safeUnsignedInteger.nullable(),
    minOfferCents: safeUnsignedInteger.nullable(),
    autoAcceptCents: safeUnsignedInteger.nullable(),
    hidden: z.boolean().nullable(),
    leaseToOwn: z.boolean().nullable(),
    leaseMaxMonths: z.number().int().min(1).max(60).nullable(),
    forSale: z.boolean().nullable(),
    disclosureAccepted: z.boolean(),
    extensions: marketplaceListingExtensionTermsSchema.optional(),
  })
  .strict()
  .superRefine((terms, ctx) => {
    const buyNowNonZero = terms.buyNowCents !== null && terms.buyNowCents > 0 ? terms.buyNowCents : null;
    const floorNonZero =
      terms.floorPriceCents !== null && terms.floorPriceCents > 0 ? terms.floorPriceCents : null;
    const minOfferNonZero =
      terms.minOfferCents !== null && terms.minOfferCents > 0 ? terms.minOfferCents : null;

    if (minOfferNonZero !== null && floorNonZero !== null && minOfferNonZero > floorNonZero) {
      ctx.addIssue({
        code: "custom",
        path: ["minOfferCents"],
        message: "minOfferCents cannot exceed floorPriceCents",
      });
    }
    if (floorNonZero !== null && buyNowNonZero !== null && floorNonZero > buyNowNonZero) {
      ctx.addIssue({
        code: "custom",
        path: ["floorPriceCents"],
        message: "floorPriceCents cannot exceed buyNowCents",
      });
    }
    if (minOfferNonZero !== null && buyNowNonZero !== null && minOfferNonZero > buyNowNonZero) {
      ctx.addIssue({
        code: "custom",
        path: ["minOfferCents"],
        message: "minOfferCents cannot exceed buyNowCents",
      });
    }
    if (
      terms.autoAcceptCents !== null &&
      terms.autoAcceptCents > 0 &&
      buyNowNonZero !== null &&
      terms.autoAcceptCents > buyNowNonZero
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["autoAcceptCents"],
        message: "autoAcceptCents cannot exceed buyNowCents",
      });
    }
  });

export type MarketplaceListingTermsSpec = z.infer<typeof marketplaceListingTermsSpecSchema>;

/**
 * Validates marketplace terms against targeted platform descriptors. Rejects fractional cents
 * whenever any targeted platform requires whole dollars — never silently rounds cents — and
 * checks currency support, clearing `0` semantics, Afternic minimum offer floors, and Sedo terms.
 */
export function validateMarketplaceTermsAgainstDescriptors(
  terms: MarketplaceListingTermsSpec,
  descriptors: readonly MarketplaceCapabilityDescriptor[],
  actionKind: MarketplaceActionKind,
): readonly string[] {
  const errors: string[] = [];
  if (descriptors.length === 0) {
    return ["at least one target marketplace descriptor is required"];
  }
  const priceFields = [
    ["buyNowCents", terms.buyNowCents],
    ["floorPriceCents", terms.floorPriceCents],
    ["minOfferCents", terms.minOfferCents],
    ["autoAcceptCents", terms.autoAcceptCents],
  ] as const;

  for (const descriptor of descriptors) {
    if (!descriptor.supportedActions.includes(actionKind)) {
      errors.push(`${descriptor.platform} does not support ${actionKind}`);
    }
    if (!descriptor.supportedCurrencies.includes(terms.currency)) {
      errors.push(`${descriptor.platform} does not support currency ${terms.currency}`);
    }
    if (
      actionKind === "create_listing" &&
      descriptor.requiresExplicitDisclosure &&
      !terms.disclosureAccepted
    ) {
      errors.push(`${descriptor.platform} requires explicit disclosure confirmation`);
    }
    if (descriptor.platform === "sedo" && actionKind !== "delist_listing") {
      const sedoExt = terms.extensions?.sedo;
      const forSale = terms.forSale ?? true;
      const fixedPrice = sedoExt?.fixedPrice ?? (terms.buyNowCents !== null && terms.buyNowCents > 0);
      if (actionKind === "create_listing" && !sedoExt?.domainLanguage) {
        errors.push("sedo requires a two-letter lowercase domainLanguage on create_listing");
      }
      if (!forSale && (fixedPrice || terms.buyNowCents !== null || terms.minOfferCents !== null)) {
        errors.push("sedo non-for-sale listings cannot set fixedPrice, buyNowCents, or minOfferCents");
      }
      if (fixedPrice && (!forSale || terms.buyNowCents === null || terms.buyNowCents === 0)) {
        errors.push("sedo fixedPrice listings require forSale and a positive buyNowCents");
      }
    }
    for (const [fieldName, amount] of priceFields) {
      if (amount === null) continue;
      if (amount === 0 && !descriptor.supportsZeroClearingPrice) {
        errors.push(`${fieldName} cannot be 0 on ${descriptor.platform}`);
      }
      if (!descriptor.supportsDecimalCents && amount % 100 !== 0) {
        errors.push(`${fieldName} must be whole dollars because ${descriptor.platform} does not support decimal cents`);
      }
      if (
        (fieldName === "buyNowCents" || fieldName === "floorPriceCents") &&
        (amount < descriptor.minPriceCents || amount > descriptor.maxPriceCents)
      ) {
        errors.push(`${fieldName} is outside ${descriptor.platform} bounds`);
      }
      if (fieldName === "minOfferCents") {
        if (descriptor.minOfferMinCents !== null && amount < descriptor.minOfferMinCents) {
          errors.push(`minOfferCents is below ${descriptor.platform} minimum ${descriptor.minOfferMinCents}`);
        }
        if (amount > descriptor.maxPriceCents) {
          errors.push(`minOfferCents exceeds ${descriptor.platform} maximum`);
        }
      }
    }
  }
  return errors;
}

export const dnsSwitchSpecSchema = z
  .object({
    targetDnsPlatform: launchPlatformKindSchema,
    targetDnsConnectionId: identifier.nullable(),
    migrateObservedRecords: z.boolean(),
    acknowledgedHighRisk: z.boolean(),
  })
  .strict();

export type DnsSwitchSpec = z.infer<typeof dnsSwitchSpecSchema>;

export const workflowIntentKindSchema = z.enum([
  "publish_listings",
  "reprice_listings",
  "update_listing_terms",
  "delist_listings",
  "reactivate_ownership_review",
  "switch_dns_provider",
]);

export type WorkflowIntentKind = z.infer<typeof workflowIntentKindSchema>;

export const workflowPlanRiskLevelSchema = z.enum(["low", "medium", "high"]);
export type WorkflowPlanRiskLevel = z.infer<typeof workflowPlanRiskLevelSchema>;

export const compositePlanStepModeSchema = z.enum(["automatic", "manual_fallback", "blocked"]);

export const compositePlanStepKindSchema = z.enum([
  "dns_zone_provision",
  "dns_record_import",
  "registrar_nameserver_update",
  "dns_verification_txt_publish",
  "marketplace_listing_create",
  "marketplace_listing_reprice",
  "marketplace_listing_terms_update",
  "marketplace_listing_delist",
  "marketplace_ownership_review_reactivate",
  "dns_zone_reconcile_and_succeed",
  "manual_task",
]);

export type CompositePlanStepKind = z.infer<typeof compositePlanStepKindSchema>;

export const compositePlanStepSummarySchema = z
  .object({
    stepId: identifier,
    dependsOnStepId: identifier.nullable(),
    entityId: domainAssetIdSchema,
    platform: launchPlatformKindSchema,
    capabilityId: safeText(80),
    stepKind: compositePlanStepKindSchema,
    mode: compositePlanStepModeSchema,
    blockedReason: safeText(240).nullable(),
    manualInstructionSummary: safeText(400).nullable(),
    oldNameservers: z.array(nameserverHostSchema).max(13),
    newNameservers: z.array(nameserverHostSchema).max(13),
    migratedRecordCount: safeUnsignedInteger,
    unmigratedRecordCount: safeUnsignedInteger,
    sourceObservationMissing: z.boolean(),
    unmigratedRecordWarning: safeText(240).nullable(),
  })
  .strict();

export type CompositePlanStepSummary = z.infer<typeof compositePlanStepSummarySchema>;

export const compositeOperationPlanSummarySchema = z
  .object({
    schemaVersion: z.literal(1),
    planId: identifier,
    intentKind: workflowIntentKindSchema,
    riskLevel: workflowPlanRiskLevelSchema,
    totalItems: safePositiveInteger,
    automaticStepsCount: safeUnsignedInteger,
    manualStepsCount: safeUnsignedInteger,
    blockedStepsCount: safeUnsignedInteger,
    planHash: digestSchema,
    steps: z.array(compositePlanStepSummarySchema).min(1).max(2_000),
  })
  .strict()
  .superRefine((plan, ctx) => {
    if (plan.intentKind === "switch_dns_provider" && plan.riskLevel !== "high") {
      ctx.addIssue({
        code: "custom",
        path: ["riskLevel"],
        message: "DNS provider switches must always declare high risk level",
      });
    }
    const stepIds = new Set(plan.steps.map((step) => step.stepId));
    if (stepIds.size !== plan.steps.length) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "stepId values must be unique" });
    }
    for (const [index, step] of plan.steps.entries()) {
      if (step.dependsOnStepId !== null) {
        if (step.dependsOnStepId === step.stepId || !stepIds.has(step.dependsOnStepId)) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", index, "dependsOnStepId"],
            message: "dependsOnStepId must reference another step in the same plan",
          });
        }
      }
    }
  });

export type CompositeOperationPlanSummary = z.infer<typeof compositeOperationPlanSummarySchema>;
