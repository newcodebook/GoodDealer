//! The private Sedo marketplace Service (ADR-0027).
//! Its Native transport is `crate::sedo` (official seller API); this module holds only the Service manifest.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability, ProviderUnavailableReason as Reason};

pub(super) struct SedoService;

impl PlatformService for SedoService {
    const IMPLEMENTED: &'static [ProviderCapability] =
        &[ProviderCapability::MarketplaceListingObserve];
    const DEFAULT_REASON: Reason = Reason::OfficialApiAbsent;
    const CHECKED_FACTS: &'static [(ProviderCapability, Reason)] = &[
        (
            ProviderCapability::MarketplaceListingManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::MarketplacePriceManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::MarketplaceMonitor,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::AcquisitionSearch,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::AcquisitionOfferObserve,
            Reason::ImplementationPending,
        ),
    ];
}
