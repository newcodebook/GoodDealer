import type { ListingRowActionView, ListingView } from "@gooddealer/client-core";

/**
 * Which batch panel a sales-desk row action opens, and what it is prefilled with (ADR-0034). A
 * prefill only fills the form: the panel still reads its connection, previews a durable plan and
 * asks for one approval, so a row action never writes on its own.
 */
export type ListingActionPrefill =
  | { readonly panel: "sellerhub_price" | "sellerhub_delist" | "afternic_delist" | "atom_delist"; readonly text: string; readonly seq: number }
  | { readonly panel: "afternic_update"; readonly domains: string; readonly seq: number };

// The SellerHub price form takes whole USD with up to two decimals; anything else is left for the
// person to type rather than rounded.
const usdPrice = /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,2})?$/u;

export function listingActionPrefill(listing: ListingView, entry: ListingRowActionView, seq: number): ListingActionPrefill | null {
  const domain = listing.domain;
  switch (entry.marketplace) {
    case "spaceship":
      if (entry.action === "delist_listing") return { panel: "sellerhub_delist", text: domain, seq };
      return {
        panel: "sellerhub_price", seq,
        text: listing.bin?.currency === "USD" && usdPrice.test(listing.bin.amount) ? `${domain},${listing.bin.amount}` : `${domain},`,
      };
    case "afternic":
      return entry.action === "delist_listing" ? { panel: "afternic_delist", text: domain, seq } : { panel: "afternic_update", domains: domain, seq };
    case "atom":
      return entry.action === "delist_listing" ? { panel: "atom_delist", text: domain, seq } : null;
    default:
      return null;
  }
}
