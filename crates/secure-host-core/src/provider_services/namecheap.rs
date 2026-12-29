//! The private Namecheap registrar and DNS Service (`ADR-0027`, `ADR-0036`).
//! Its Native transport is `crate::adapters::namecheap` (official XML API over HTTPS POST);
//! this module holds only the Service manifest.
//!
//! `IMPLEMENTED` must equal the protocol manifest's locally implemented capabilities for this
//! platform; the protocol test `domain-provider-host-mirror.test.ts` holds the two together.

use super::{PlatformService, ProviderCapability};

pub(super) struct NamecheapService;

impl PlatformService for NamecheapService {
    const IMPLEMENTED: &'static [ProviderCapability] = &[
        ProviderCapability::RegistrarDomainObserve,
        ProviderCapability::DnsRecordsObserve,
    ];
}
