//! The private Atom marketplace Service (ADR-0027).
//! Its Native transport is `crate::atom` (official Seller API; the token travels in the query string, so URLs never leave that module); this module holds only the Service manifest.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability, ProviderUnavailableReason as Reason};

pub(super) struct AtomService;

impl PlatformService for AtomService {
    const IMPLEMENTED: &'static [ProviderCapability] =
        &[ProviderCapability::MarketplaceListingObserve];
    const DEFAULT_REASON: Reason = Reason::ImplementationPending;
    const CHECKED_FACTS: &'static [(ProviderCapability, Reason)] = &[
        (
            ProviderCapability::RegistrarRestore,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::RegistrarTransferOut,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::RegistrarAuthCodeRequest,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::RegistrarGlueManage,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::DnsZoneProvision,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::MarketplaceSaleAuthCodeDeliver,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::AcquisitionBid,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::AcquisitionBackorder,
            Reason::OfficialApiAbsent,
        ),
        (
            ProviderCapability::AcquisitionMonitor,
            Reason::OfficialApiAbsent,
        ),
    ];
}
