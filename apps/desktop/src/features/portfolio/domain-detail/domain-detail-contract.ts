import type { CanonicalMoneyView, DomainDetailViewModel, PortfolioReadState } from "@gooddealer/client-core";

export type DomainDetailPresentation = PortfolioReadState<DomainDetailViewModel>;

/**
 * Sections the Host detail projection does not carry yet. Production omits each one and its panel
 * stays hidden; the mock design host supplies them to design the complete detail page.
 */
export interface DomainListing {
  readonly platform: string;
  /** `unconfirmed`: the Host merge could not confirm one state (unknown, conflicting or held). */
  readonly status: "active" | "pending" | "sold" | "unconfirmed";
  readonly price: CanonicalMoneyView | null;
  readonly updatedLabel: string;
  /** The market and connection this row is, as `repriceKey` names it; absent on design rows. */
  readonly marketKey?: string;
  /** The Host admits a price change on this market now (ADR-0034). */
  readonly canReprice?: boolean;
}

export interface DomainDnsRecord {
  readonly type: string;
  readonly host: string;
  readonly value: string;
  readonly ttl: string;
}

export interface DomainDnsSummary {
  readonly provider: string;
  readonly nameservers: readonly string[];
  readonly records: readonly DomainDnsRecord[];
}

export interface DomainOwnership {
  readonly verified: boolean;
  readonly txtHost: string;
  readonly lastVerifiedLabel: string | null;
}

export interface DomainHistoryEntry {
  readonly revision: string;
  readonly whenLabel: string;
  readonly label: string;
  readonly field: string;
}

export interface DomainDetailSections {
  readonly listings?: readonly DomainListing[];
  readonly dns?: DomainDnsSummary;
  readonly ownership?: DomainOwnership;
  readonly history?: readonly DomainHistoryEntry[];
}
