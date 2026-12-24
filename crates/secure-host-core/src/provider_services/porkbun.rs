//! The private Porkbun registrar and marketplace Service (ADR-0027).
//! Its Native transport is `crate::porkbun` (official API v3: account inventory and one Zone's
//! records, both read-only); this module
//! holds only the Service manifest.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability, ProviderUnavailableReason as Reason};

pub(super) struct PorkbunService;

impl PlatformService for PorkbunService {
    const IMPLEMENTED: &'static [ProviderCapability] = &[
        ProviderCapability::RegistrarDomainObserve,
        ProviderCapability::DnsRecordsObserve,
    ];
    const DEFAULT_REASON: Reason = Reason::OfficialApiAbsent;
    const CHECKED_FACTS: &'static [(ProviderCapability, Reason)] = &[
        (
            ProviderCapability::RegistrarRegister,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::RegistrarRenew,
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
            ProviderCapability::RegistrarContactManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::NameserversManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::RegistrarGlueManage,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::RegistrarMonitor,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::ZoneObserve,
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
            ProviderCapability::AcquisitionPurchase,
            Reason::ImplementationPending,
        ),
        (
            ProviderCapability::AcquisitionArrivalReconcile,
            Reason::ImplementationPending,
        ),
    ];
}
