import type { ListingView } from "@gooddealer/client-core";
import { describe, expect, it } from "vitest";

import { listingActionPrefill } from "./listing-action-prefill";

function sampleListing(overrides: Partial<ListingView> = {}): ListingView {
  return {
    id: "biteyou.com",
    domain: "biteyou.com",
    bin: { currency: "USD", amount: "1200" },
    platforms: ["Spaceship", "Afternic"],
    views: null,
    offerCount: null,
    listedAtLabel: null,
    status: "active",
    actions: [
      { marketplace: "spaceship", platform: "Spaceship", action: "change_price" },
      { marketplace: "afternic", platform: "Afternic", action: "delist_listing" },
    ],
    ...overrides,
  };
}

describe("V2 listingActionPrefill", () => {
  it("maps change_price and delist_listing cleanly to V2 workflow intents", () => {
    const listing = sampleListing();
    expect(listingActionPrefill(listing, { marketplace: "spaceship", platform: "Spaceship", action: "change_price" }, 1)).toEqual({
      intentKind: "reprice_listings",
      domainsText: "biteyou.com",
      platform: "spaceship",
      priceInput: "1200",
      seq: 1,
    });
    expect(listingActionPrefill(listing, { marketplace: "afternic", platform: "Afternic", action: "delist_listing" }, 2)).toEqual({
      intentKind: "delist_listings",
      domainsText: "biteyou.com",
      platform: "afternic",
      seq: 2,
    });
  });
});
