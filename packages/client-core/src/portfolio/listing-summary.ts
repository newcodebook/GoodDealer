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
