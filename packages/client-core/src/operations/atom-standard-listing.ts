import { z } from "zod";
import { canonicalUtcTimestamp } from "@gooddealer/protocol/wire";
import { connectionLabelSchema } from "../connections/connection-label";
import { canonicalDomainNameSchema, copyPlainData } from "../portfolio/index";

const reference = z.uuidv4().refine(value => value === value.toLowerCase());
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const version = z.literal(1);
export const MAX_ATOM_STANDARD_WHOLE_USD = 49_999_999;

const listingItemInputSchema = z.object({
  domain: canonicalDomainNameSchema,
  priceWholeUsd: z.number().int().min(1).max(MAX_ATOM_STANDARD_WHOLE_USD),
}).strict();

export const atomStandardListingPreviewRequestSchema = z.object({
  schemaVersion: version,
  connectionId: reference,
  items: z.array(listingItemInputSchema).min(1).max(500),
}).strict().refine(({ items }) => new Set(items.map(item => item.domain)).size === items.length, {
  message: "domains must be unique",
});

const termsSchema = z.object({
  domain: canonicalDomainNameSchema,
  action: z.literal("add_standard"),
  listingType: z.literal("standard"),
  currency: z.literal("USD"),
  priceWholeUsd: z.number().int().min(1).max(MAX_ATOM_STANDARD_WHOLE_USD),
}).strict();

const orderedDomains = <T extends { readonly domain: string }>(values: readonly T[]) =>
  values.every((value, index) => index === 0 || values[index - 1]!.domain < value.domain);

const planHeader = {
  planId: reference,
  connectionId: reference,
  planHash: hash,
  expiresAt: canonicalUtcTimestamp,
};

const previewSchema = z.object({
  schemaVersion: version,
  ...planHeader,
  items: z.array(termsSchema).min(1).max(500),
}).strict().refine(preview => orderedDomains(preview.items));

export const atomStandardListingApproveRequestSchema = z.object({
  schemaVersion: version,
  planId: reference,
  planHash: hash,
}).strict();

export const atomStandardListingStatusRequestSchema = z.object({
  schemaVersion: version,
  planId: reference.nullable(),
}).strict();

const refusedReasonSchema = z.enum(["precondition_changed", "connection_changed", "provider_state_blocked"]);
const planStateSchema = z.enum(["awaiting_approval", "expired", "executing", "completed", "partially_failed"]);
const wholePrice = z.number().int().min(1).max(MAX_ATOM_STANDARD_WHOLE_USD);

const itemStatusSchema = z.discriminatedUnion("state", [
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("awaiting_approval"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("expired"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("queued"), reason: z.literal("read_failed").nullable(), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("reconciling"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("verification_pending"), reason: z.literal("ownership_verifying"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("terms_unconfirmed"), reason: z.literal("postcondition_pending"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("state_blocked"), reason: z.literal("not_on_sale"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("read_failed"), reason: z.literal("read_failed"), retryAt: canonicalUtcTimestamp.nullable() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("listed"), reason: z.null(), retryAt: z.null() }).strict(),
  z.object({ domain: canonicalDomainNameSchema, priceWholeUsd: wholePrice, state: z.literal("failed_final"), reason: refusedReasonSchema, retryAt: z.null() }).strict(),
]);

const planSchema = z.object({
  ...planHeader,
  state: planStateSchema,
  items: z.array(itemStatusSchema).min(1).max(500),
}).strict().refine(({ state, items }) => {
  if (!orderedDomains(items)) return false;
  if (state === "awaiting_approval" || state === "expired") {
    return items.every(entry => entry.state === state);
  }
  if (state === "completed") {
    return items.every(entry => entry.state === "listed");
  }
  if (state === "partially_failed") {
    return items.every(entry => entry.state === "listed" || entry.state === "failed_final")
      && items.some(entry => entry.state === "failed_final");
  }
  return items.every(entry => entry.state !== "awaiting_approval" && entry.state !== "expired")
    && items.some(entry => entry.state !== "listed" && entry.state !== "failed_final");
});

const statusSchema = z.object({
  schemaVersion: version,
  writeQualified: z.boolean(),
  writeEntitled: z.boolean(),
  executionAvailable: z.boolean(),
  recent: z.array(z.object({
    planId: reference,
    connectionLabel: connectionLabelSchema,
    createdAt: canonicalUtcTimestamp,
    phase: z.enum(["awaiting_approval", "expired", "executing", "completed"]),
    count: z.number().int().min(1).max(500),
  }).strict()).max(20),
  plan: planSchema.nullable(),
}).strict().refine(({ writeQualified, writeEntitled, executionAvailable, recent }) =>
  (!executionAvailable || (writeQualified && writeEntitled))
  && new Set(recent.map(entry => entry.planId)).size === recent.length,
);

export type AtomStandardListingPreview = z.infer<typeof previewSchema>;
export type AtomStandardListingStatus = z.infer<typeof statusSchema>;
export type AtomStandardListingPlanStatus = z.infer<typeof planSchema>;

export interface AtomStandardListingPort {
  preview(request: z.infer<typeof atomStandardListingPreviewRequestSchema>): Promise<AtomStandardListingPreview>;
  approve(request: z.infer<typeof atomStandardListingApproveRequestSchema>): Promise<string>;
  status(request: z.infer<typeof atomStandardListingStatusRequestSchema>): Promise<AtomStandardListingStatus>;
}

export const parseAtomStandardListingPreview = (wire: unknown) => previewSchema.parse(copyPlainData(wire));
export const parseAtomStandardListingApproval = (wire: unknown) => reference.parse(wire);
export const parseAtomStandardListingStatus = (wire: unknown) => statusSchema.parse(copyPlainData(wire));
