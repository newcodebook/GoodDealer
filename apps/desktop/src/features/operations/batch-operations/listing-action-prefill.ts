import type {
  ImplementedProviderPlatform,
  ListingRowActionView,
  ListingView,
} from "@gooddealer/client-core";

/**
 * Maps a sales-desk row action to a V2 workflow workbench prefill (ADR-0036).
 * Prefills only populate the intent form; preview and approval always stay explicit.
 */
export interface ListingActionPrefill {
  readonly intentKind: "reprice_listings" | "delist_listings";
  readonly domainsText: string;
  readonly platform: ImplementedProviderPlatform;
  readonly priceInput?: string | undefined;
  readonly seq: number;
}

const usdPrice = /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,2})?$/u;

export function listingActionPrefill(
  listing: ListingView,
  entry: ListingRowActionView,
  seq: number,
): ListingActionPrefill | null {
  const domain = listing.domain;
  const platform = entry.marketplace as ImplementedProviderPlatform;
  if (entry.action === "delist_listing") {
    return {
      intentKind: "delist_listings",
      domainsText: domain,
      platform,
      seq,
    };
  }
  const priceInput =
    listing.bin?.currency === "USD" && usdPrice.test(listing.bin.amount)
      ? listing.bin.amount
      : undefined;
  return {
    intentKind: "reprice_listings",
    domainsText: domain,
    platform,
    priceInput,
    seq,
  };
}
