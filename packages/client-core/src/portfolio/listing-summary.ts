import { z } from "zod";

import { launchPlatformKindSchema } from "../connections/launch-platforms";
import { commerceMoneySchema } from "../pricing/index";

/**
 * One domain's listing merged by the Host across its markets (ADR-0034): `unknown` when a market
 * has not confirmed its state, `conflict` when two markets report different definite states, and
 * no price unless every market agrees on one. The asset library, domain detail and sales desk all
 * read this one merge, so they never disagree about a listing.
 */
export const listingSummarySchema = z.object({
  marketplaces: z.array(launchPlatformKindSchema).min(1).max(launchPlatformKindSchema.options.length).readonly()
    .refine((kinds) => kinds.every((kind, index) => index === 0 || kinds[index - 1]! < kind), "marketplaces must be unique and ordered"),
  listingStatus: z.enum(["draft", "active", "reserved", "sold", "suspended", "unknown", "conflict"]),
  askingPrice: commerceMoneySchema.nullable(),
}).strict().refine((row) => row.listingStatus !== "conflict" || row.marketplaces.length > 1, {
  path: ["listingStatus"], message: "markets can only disagree when there are two of them",
});

export type ListingSummary = z.infer<typeof listingSummarySchema>;

/** A listing write the Host admits now on one market's own listing (ADR-0034). */
export const marketListingActionSchema = z.enum(["change_price", "delist_listing"]);

/**
 * One market's own listing of a domain, read by domain detail beside the merged summary so each
 * market's price stays visible when the markets disagree. `connectionId` is the account whose
 * observation this is; a write previews against exactly that connection.
 */
export const marketListingSchema = z.object({
  marketplace: launchPlatformKindSchema,
  connectionId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u),
  listingStatus: z.enum(["draft", "active", "reserved", "sold", "suspended", "unknown"]),
  askingPrice: commerceMoneySchema.nullable(),
  actions: z.array(marketListingActionSchema).max(marketListingActionSchema.options.length).readonly(),
}).strict().refine((row) => new Set(row.actions).size === row.actions.length
  && (row.actions.length === 0 || row.listingStatus === "active"), {
  path: ["actions"], message: "actions must be unique and only on an active listing",
});

export type MarketListing = z.infer<typeof marketListingSchema>;
export type MarketListingAction = z.infer<typeof marketListingActionSchema>;
