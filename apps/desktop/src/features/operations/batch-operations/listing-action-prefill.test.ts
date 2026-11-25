import { describe, expect, it } from "vitest";

import { listingActionPrefill } from "./listing-action-prefill";

const listing = (bin: { currency: string; amount: string } | null) => ({
  id: "one.io", domain: "one.io", platforms: ["Spaceship"], bin, views: null, offerCount: null, status: "active" as const, listedAtLabel: null,
});

describe("listing action prefill", () => {
  it("routes each admitted action to its platform panel with the domain", () => {
    expect(listingActionPrefill(listing(null), { marketplace: "spaceship", platform: "Spaceship", action: "delist_listing" }, 1))
      .toEqual({ panel: "sellerhub_delist", text: "one.io", seq: 1 });
    expect(listingActionPrefill(listing(null), { marketplace: "afternic", platform: "Afternic", action: "change_price" }, 2))
      .toEqual({ panel: "afternic_update", domains: "one.io", seq: 2 });
    expect(listingActionPrefill(listing(null), { marketplace: "afternic", platform: "Afternic", action: "delist_listing" }, 3))
      .toEqual({ panel: "afternic_delist", text: "one.io", seq: 3 });
    expect(listingActionPrefill(listing(null), { marketplace: "atom", platform: "Atom", action: "delist_listing" }, 4))
      .toEqual({ panel: "atom_delist", text: "one.io", seq: 4 });
  });

  it("prefills the current USD price exactly and leaves any other price for the person", () => {
    const price = { marketplace: "spaceship" as const, platform: "Spaceship", action: "change_price" as const };
    expect(listingActionPrefill(listing({ currency: "USD", amount: "120.5" }), price, 1)).toMatchObject({ text: "one.io,120.5" });
    expect(listingActionPrefill(listing({ currency: "USD", amount: "120.125" }), price, 1)).toMatchObject({ text: "one.io," });
    expect(listingActionPrefill(listing({ currency: "EUR", amount: "120" }), price, 1)).toMatchObject({ text: "one.io," });
    expect(listingActionPrefill(listing(null), price, 1)).toMatchObject({ panel: "sellerhub_price", text: "one.io," });
  });

  it("refuses an action with no plan flow", () => {
    expect(listingActionPrefill(listing(null), { marketplace: "atom", platform: "Atom", action: "change_price" }, 1)).toBeNull();
    expect(listingActionPrefill(listing(null), { marketplace: "sedo", platform: "Sedo", action: "delist_listing" }, 1)).toBeNull();
  });
});
