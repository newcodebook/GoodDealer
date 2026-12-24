//! The private Cloudflare Registrar and DNS Service (ADR-0027).
//! Its Native transport is `crate::cloudflare_provider` (Zone/DNS) and `crate::cloudflare_registrar`; this module holds only the Service manifest.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability, ProviderUnavailableReason as Reason};

pub(super) struct CloudflareService;

impl PlatformService for CloudflareService {
    const IMPLEMENTED: &'static [ProviderCapability] = &[
        ProviderCapability::RegistrarDomainObserve,
        ProviderCapability::ZoneObserve,
        ProviderCapability::DnsRecordsObserve,
    ];
    const DEFAULT_REASON: Reason = Reason::OfficialApiAbsent;
    const CHECKED_FACTS: &'static [(ProviderCapability, Reason)] = &[
        (
            ProviderCapability::RegistrarRegister,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::RegistrarTransferIn,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::RegistrarAutoRenewManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::RegistrarMonitor,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::DnsZoneProvision,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::DnsRecordsManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::DnssecManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::DnsMonitor,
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
        (
            ProviderCapability::AcquisitionArrivalReconcile,
            Reason::ImplementationPending,
        ),
    ];
}
