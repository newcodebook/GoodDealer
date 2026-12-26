//! The private 易名 (eName) registrar, DNS, and marketplace Service (ADR-0027).
//! Uses the verified session-cookie private protocol on `www.ename.net` and `auction.ename.com`.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability, ProviderUnavailableReason as Reason};

pub(super) struct EnameService;

impl PlatformService for EnameService {
    const IMPLEMENTED: &'static [ProviderCapability] = &[
        ProviderCapability::RegistrarDomainObserve,
        ProviderCapability::ZoneObserve,
        ProviderCapability::DnsRecordsObserve,
        ProviderCapability::MarketplaceListingObserve,
        ProviderCapability::MarketplacePriceManage,
    ];
    const DEFAULT_REASON: Reason = Reason::OfficialApiAbsent;
}
