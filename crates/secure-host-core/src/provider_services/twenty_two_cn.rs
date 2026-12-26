//! The private 22.cn (爱名网) registrar, DNS, and marketplace Service (ADR-0027).
//! Uses the verified session-cookie private protocol on `i.22.cn`.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability};

pub(super) struct TwentyTwoCnService;

impl PlatformService for TwentyTwoCnService {
    const IMPLEMENTED: &'static [ProviderCapability] = &[
        ProviderCapability::RegistrarDomainObserve,
        ProviderCapability::DnsRecordsObserve,
        ProviderCapability::MarketplaceListingObserve,
        ProviderCapability::MarketplacePriceManage,
    ];
}
