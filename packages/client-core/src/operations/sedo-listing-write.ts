import { z } from "zod";
import { canonicalUtcTimestamp } from "@gooddealer/protocol/wire";
import { connectionLabelSchema } from "../connections/connection-label";
import { canonicalDomainNameSchema, copyPlainData } from "../portfolio/index";

const reference = z.uuidv4().refine(value => value === value.toLowerCase());
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const version = z.literal(1);
export const MAX_SEDO_BATCH_ITEMS = 50;
export const SEDO_CURRENCIES = ["EUR", "USD", "GBP"] as const;
export const SEDO_WRITE_ACTIONS = ["domain_insert", "domain_edit", "domain_delete"] as const;

export const sedoCurrencySchema = z.enum(SEDO_CURRENCIES);
export const sedoWriteActionSchema = z.enum(SEDO_WRITE_ACTIONS);
const languageCodeSchema = z.string().regex(/^[a-z]{2}$/u);
const safeMoneyCentsSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

function validPricing(
  forSale: boolean,
  fixedPrice: boolean,
  priceCents: number | null | undefined,
  minimumPriceCents: number | null | undefined,
): boolean {
  for (const amount of [priceCents, minimumPriceCents]) {
    if (amount !== undefined && amount !== null && (!Number.isSafeInteger(amount) || amount < 1)) {
      return false;
    }
  }
  if (!forSale && (fixedPrice || priceCents != null || minimumPriceCents != null)) {
    return false;
  }
  if (fixedPrice && (!forSale || priceCents == null)) {
    return false;
  }
  if (priceCents != null && minimumPriceCents != null && minimumPriceCents > priceCents) {
    return false;
  }
  return true;
}

const sedoWriteItemInputSchema = z.object({
  domain: canonicalDomainNameSchema,
  forSale: z.boolean().nullable().optional(),
  fixedPrice: z.boolean().nullable().optional(),
  priceCents: safeMoneyCentsSchema.nullable().optional(),
  minimumPriceCents: safeMoneyCentsSchema.nullable().optional(),
  currency: sedoCurrencySchema.nullable().optional(),
  domainLanguage: languageCodeSchema.nullable().optional(),
}).strict();

export const sedoListingWritePreviewRequestSchema = z.object({
  schemaVersion: version,
  connectionId: reference,
  action: sedoWriteActionSchema,
  parkingDisclosureAcknowledged: z.boolean(),
  items: z.array(sedoWriteItemInputSchema).min(1).max(MAX_SEDO_BATCH_ITEMS),
}).strict().superRefine(({ action, parkingDisclosureAcknowledged, items }, ctx) => {
  if (new Set(items.map(item => item.domain)).size !== items.length) {
    ctx.addIssue({ code: "custom", path: ["items"], message: "domains must be unique" });
  }
  if ((action === "domain_insert") !== parkingDisclosureAcknowledged) {
    ctx.addIssue({
      code: "custom",
      path: ["parkingDisclosureAcknowledged"],
      message: "parking disclosure acknowledgement must match DomainInsert only",
    });
  }
  items.forEach((item, index) => {
    if (action === "domain_delete") {
      if (
        item.forSale !== undefined && item.forSale !== null
        || item.fixedPrice !== undefined && item.fixedPrice !== null
        || item.priceCents !== undefined && item.priceCents !== null
        || item.minimumPriceCents !== undefined && item.minimumPriceCents !== null
        || item.currency !== undefined && item.currency !== null
        || item.domainLanguage !== undefined && item.domainLanguage !== null
      ) {
        ctx.addIssue({ code: "custom", path: ["items", index], message: "domain_delete forbids pricing or language fields" });
      }
      return;
    }
    if (typeof item.forSale !== "boolean" || typeof item.fixedPrice !== "boolean" || item.currency == null) {
      ctx.addIssue({ code: "custom", path: ["items", index], message: "forSale, fixedPrice, and currency are required" });
      return;
    }
    if (action === "domain_insert" && typeof item.domainLanguage !== "string") {
      ctx.addIssue({ code: "custom", path: ["items", index, "domainLanguage"], message: "domainLanguage is required for domain_insert" });
    }
    if (!validPricing(item.forSale, item.fixedPrice, item.priceCents, item.minimumPriceCents)) {
      ctx.addIssue({ code: "custom", path: ["items", index], message: "invalid Sedo pricing/sale combination" });
    }
  });
});

const pricingRefine = (
  value: { forSale: boolean; fixedPrice: boolean; priceCents: number | null; minimumPriceCents: number | null },
) => validPricing(value.forSale, value.fixedPrice, value.priceCents, value.minimumPriceCents);

const insertTermsSchema = z.object({
  action: z.literal("domain_insert"),
  domain: canonicalDomainNameSchema,
  forSale: z.boolean(),
  fixedPrice: z.boolean(),
  priceCents: safeMoneyCentsSchema.nullable(),
  minimumPriceCents: safeMoneyCentsSchema.nullable(),
  currency: sedoCurrencySchema,
  domainLanguage: languageCodeSchema,
  parkingDisclosureAcknowledged: z.literal(true),
}).strict().refine(pricingRefine);

const editTermsSchema = z.object({
  action: z.literal("domain_edit"),
  domain: canonicalDomainNameSchema,
  forSale: z.boolean(),
  fixedPrice: z.boolean(),
  priceCents: safeMoneyCentsSchema.nullable(),
  minimumPriceCents: safeMoneyCentsSchema.nullable(),
  currency: sedoCurrencySchema,
  domainLanguage: languageCodeSchema.nullable(),
}).strict().refine(pricingRefine);

const deleteTermsSchema = z.object({
  action: z.literal("domain_delete"),
  domain: canonicalDomainNameSchema,
}).strict();

const termsSchema = z.discriminatedUnion("action", [
  insertTermsSchema,
  editTermsSchema,
  deleteTermsSchema,
]);

const orderedDomains = <T extends { readonly domain: string }>(values: readonly T[]) =>
  values.every((value, index) => index === 0 || values[index - 1]!.domain < value.domain);

const planHeader = {
  planId: reference,
  connectionId: reference,
  action: sedoWriteActionSchema,
  planHash: hash,
  expiresAt: canonicalUtcTimestamp,
};

const previewSchema = z.object({
  schemaVersion: version,
  ...planHeader,
  items: z.array(termsSchema).min(1).max(MAX_SEDO_BATCH_ITEMS),
}).strict().refine(preview =>
  orderedDomains(preview.items)
  && preview.items.every(item => item.action === preview.action),
);

export const sedoListingWriteApproveRequestSchema = z.object({
  schemaVersion: version,
  planId: reference,
  planHash: hash,
}).strict();

export const sedoListingWriteStatusRequestSchema = z.object({
  schemaVersion: version,
  planId: reference.nullable(),
}).strict();

const refusedReasonSchema = z.enum(["precondition_changed", "connection_changed", "provider_state_blocked", "provider_rejected"]);
const planStateSchema = z.enum(["awaiting_approval", "expired", "executing", "completed", "partially_failed"]);

const itemStatusSchema = z.discriminatedUnion("state", [
  z.object({ terms: termsSchema, state: z.literal("awaiting_approval"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("expired"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("queued"), reason: z.literal("read_failed").nullable(), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("reconciling"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("pending_review"), reason: z.literal("postcondition_pending"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("different"), reason: z.literal("postcondition_pending"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("read_failed"), reason: z.literal("read_failed"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("matched"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ terms: termsSchema, state: z.literal("failed_final"), reason: refusedReasonSchema, retryAt: z.null() }).strict(),
]);

const planSchema = z.object({
  ...planHeader,
  state: planStateSchema,
  items: z.array(itemStatusSchema).min(1).max(MAX_SEDO_BATCH_ITEMS),
}).strict().refine(({ action, state, items }) => {
  if (!orderedDomains(items.map(item => item.terms))) return false;
  if (!items.every(item => item.terms.action === action)) return false;
  if (action !== "domain_insert" && items.some(item => item.state === "pending_review")) {
    return false;
  }
  if (state === "awaiting_approval" || state === "expired") {
    return items.every(entry => entry.state === state);
  }
  if (state === "completed") {
    return items.every(entry => entry.state === "matched");
  }
  if (state === "partially_failed") {
    return items.every(entry => entry.state === "matched" || entry.state === "failed_final")
      && items.some(entry => entry.state === "failed_final");
  }
  return items.every(entry => entry.state !== "awaiting_approval" && entry.state !== "expired")
    && items.some(entry => entry.state !== "matched" && entry.state !== "failed_final");
});

const statusSchema = z.object({
  schemaVersion: version,
  writeQualified: z.boolean(),
  writeEntitled: z.boolean(),
  executionAvailable: z.boolean(),
  recent: z.array(z.object({
    planId: reference,
    connectionLabel: connectionLabelSchema,
    action: sedoWriteActionSchema,
    createdAt: canonicalUtcTimestamp,
    phase: z.enum(["awaiting_approval", "expired", "executing", "completed"]),
    count: z.number().int().min(1).max(MAX_SEDO_BATCH_ITEMS),
  }).strict()).max(20),
  plan: planSchema.nullable(),
}).strict().refine(({ writeQualified, writeEntitled, executionAvailable, recent }) =>
  (!executionAvailable || (writeQualified && writeEntitled))
  && new Set(recent.map(entry => entry.planId)).size === recent.length,
);

export type SedoCurrency = z.infer<typeof sedoCurrencySchema>;
export type SedoWriteAction = z.infer<typeof sedoWriteActionSchema>;
export type SedoListingWriteTerms = z.infer<typeof termsSchema>;
export type SedoListingWritePreview = z.infer<typeof previewSchema>;
export type SedoListingWriteStatus = z.infer<typeof statusSchema>;
export type SedoListingWritePlanStatus = z.infer<typeof planSchema>;

export interface SedoListingWritePort {
  preview(request: z.input<typeof sedoListingWritePreviewRequestSchema>): Promise<SedoListingWritePreview>;
  approve(request: z.infer<typeof sedoListingWriteApproveRequestSchema>): Promise<string>;
  status(request: z.infer<typeof sedoListingWriteStatusRequestSchema>): Promise<SedoListingWriteStatus>;
}

export const parseSedoListingWritePreview = (wire: unknown) => previewSchema.parse(copyPlainData(wire));
export const parseSedoListingWriteApproval = (wire: unknown) => reference.parse(wire);
export const parseSedoListingWriteStatus = (wire: unknown) => statusSchema.parse(copyPlainData(wire));
