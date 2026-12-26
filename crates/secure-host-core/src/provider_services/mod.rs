//! ADR-0027 platform Services: one private Service per launch platform behind one admission entry.
//!
//! Each platform's Service owns that platform's endpoints, wire parsing, authentication and
//! network authority. Native transports reach it only through [`admit_provider_execution`], which
//! verifies the local authority's opaque admission immediately before Provider I/O. Nothing here is
//! a generic Provider proxy.
//!
//! The catalog manifest and the exact execution boundary are deliberately separate. A transport may
//! implement one narrow execution while the complete catalog capability remains unavailable; for
//! example Cloudflare verification TXT writes do not implement `dns.records.manage`, and Afternic
//! ownership review does not implement `marketplace.ownership.verify`.
//!
//! The catalog and the platforms mirror `@gooddealer/protocol/domain-providers`; the protocol test
//! `domain-provider-host-mirror.test.ts` pins ids, roles, effects, platforms, implemented lists and
//! every unavailable reason.

mod afternic;
mod aliyun;
mod atom;
mod cloudflare;
mod dynadot;
mod ename;
mod godaddy;
mod namecheap;
mod porkbun;
mod sedo;
mod spaceship;
mod twenty_two_cn;

pub(crate) use gooddealer_local_storage::{
    ProviderAdmission, ProviderExecution, ProviderPlatform, ProviderRole,
    ProviderStoredCredentialBinding,
};

/// What running a capability does. Every financial capability needs the user's per-item
/// confirmation of a Host quote (ADR-0024, ADR-0027 section 7); no standing authorisation replaces it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderEffect {
    Read,
    Write,
    Financial,
}

/// Every catalog capability that has a role. `connection.manage` is the Host's local credential
/// management, has no role, and is never admitted through a platform Service.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderCapability {
    RegistrarDomainObserve,
    RegistrarRegister,
    RegistrarRenew,
    RegistrarRestore,
    RegistrarTransferIn,
    RegistrarTransferOut,
    RegistrarAuthCodeRequest,
    RegistrarLockManage,
    RegistrarAutoRenewManage,
    RegistrarContactManage,
    RegistrarPrivacyManage,
    NameserversManage,
    RegistrarGlueManage,
    RegistrarMonitor,
    ZoneObserve,
    DnsZoneProvision,
    DnsRecordsObserve,
    DnsRecordsManage,
    DnssecManage,
    DnsMonitor,
    MarketplaceListingObserve,
    MarketplaceListingManage,
    MarketplacePriceManage,
    MarketplaceSalesObserve,
    MarketplaceSaleAuthCodeDeliver,
    MarketplaceOwnershipVerify,
    MarketplaceMonitor,
    AcquisitionSearch,
    AcquisitionOfferObserve,
    AcquisitionBid,
    AcquisitionBackorder,
    AcquisitionPurchase,
    AcquisitionArrivalReconcile,
    AcquisitionMonitor,
}

use ProviderCapability as C;
use ProviderEffect::{Financial, Read, Write};
use ProviderRole::{Acquisition, Dns, Marketplace, Registrar};

/// The number of `ProviderCapability` variants. The match is exhaustive, so adding a variant
/// without listing it here (and so without lengthening the catalog to match) fails to compile.
const VARIANT_COUNT: usize = match ProviderCapability::AcquisitionMonitor {
    C::RegistrarDomainObserve
    | C::RegistrarRegister
    | C::RegistrarRenew
    | C::RegistrarRestore
    | C::RegistrarTransferIn
    | C::RegistrarTransferOut
    | C::RegistrarAuthCodeRequest
    | C::RegistrarLockManage
    | C::RegistrarAutoRenewManage
    | C::RegistrarContactManage
    | C::RegistrarPrivacyManage
    | C::NameserversManage
    | C::RegistrarGlueManage
    | C::RegistrarMonitor
    | C::ZoneObserve
    | C::DnsZoneProvision
    | C::DnsRecordsObserve
    | C::DnsRecordsManage
    | C::DnssecManage
    | C::DnsMonitor
    | C::MarketplaceListingObserve
    | C::MarketplaceListingManage
    | C::MarketplacePriceManage
    | C::MarketplaceSalesObserve
    | C::MarketplaceSaleAuthCodeDeliver
    | C::MarketplaceOwnershipVerify
    | C::MarketplaceMonitor
    | C::AcquisitionSearch
    | C::AcquisitionOfferObserve
    | C::AcquisitionBid
    | C::AcquisitionBackorder
    | C::AcquisitionPurchase
    | C::AcquisitionArrivalReconcile
    | C::AcquisitionMonitor => C::AcquisitionMonitor as usize + 1,
};

/// The catalog, in the protocol's order: capability, protocol id, role, effect.
const CATALOG: [(ProviderCapability, &str, ProviderRole, ProviderEffect); VARIANT_COUNT] = [
    (
        C::RegistrarDomainObserve,
        "registrar.domain.observe",
        Registrar,
        Read,
    ),
    (
        C::RegistrarRegister,
        "registrar.register",
        Registrar,
        Financial,
    ),
    (C::RegistrarRenew, "registrar.renew", Registrar, Financial),
    (
        C::RegistrarRestore,
        "registrar.restore",
        Registrar,
        Financial,
    ),
    (
        C::RegistrarTransferIn,
        "registrar.transfer.in",
        Registrar,
        Financial,
    ),
    (
        C::RegistrarTransferOut,
        "registrar.transfer.out",
        Registrar,
        Financial,
    ),
    (
        C::RegistrarAuthCodeRequest,
        "registrar.auth-code.request",
        Registrar,
        Write,
    ),
    (
        C::RegistrarLockManage,
        "registrar.lock.manage",
        Registrar,
        Write,
    ),
    (
        C::RegistrarAutoRenewManage,
        "registrar.auto-renew.manage",
        Registrar,
        Financial,
    ),
    (
        C::RegistrarContactManage,
        "registrar.contact.manage",
        Registrar,
        Write,
    ),
    (
        C::RegistrarPrivacyManage,
        "registrar.privacy.manage",
        Registrar,
        Write,
    ),
    (C::NameserversManage, "nameservers.manage", Registrar, Write),
    (
        C::RegistrarGlueManage,
        "registrar.glue.manage",
        Registrar,
        Write,
    ),
    (C::RegistrarMonitor, "registrar.monitor", Registrar, Read),
    (C::ZoneObserve, "zone.observe", Dns, Read),
    (C::DnsZoneProvision, "dns.zone.provision", Dns, Write),
    (C::DnsRecordsObserve, "dns.records.observe", Dns, Read),
    (C::DnsRecordsManage, "dns.records.manage", Dns, Write),
    (C::DnssecManage, "dnssec.manage", Dns, Write),
    (C::DnsMonitor, "dns.monitor", Dns, Read),
    (
        C::MarketplaceListingObserve,
        "marketplace.listing.observe",
        Marketplace,
        Read,
    ),
    (
        C::MarketplaceListingManage,
        "marketplace.listing.manage",
        Marketplace,
        Write,
    ),
    (
        C::MarketplacePriceManage,
        "marketplace.price.manage",
        Marketplace,
        Write,
    ),
    (
        C::MarketplaceSalesObserve,
        "marketplace.sales.observe",
        Marketplace,
        Read,
    ),
    (
        C::MarketplaceSaleAuthCodeDeliver,
        "marketplace.sale.auth-code.deliver",
        Marketplace,
        Write,
    ),
    (
        C::MarketplaceOwnershipVerify,
        "marketplace.ownership.verify",
        Marketplace,
        Write,
    ),
    (
        C::MarketplaceMonitor,
        "marketplace.monitor",
        Marketplace,
        Read,
    ),
    (
        C::AcquisitionSearch,
        "acquisition.search",
        Acquisition,
        Read,
    ),
    (
        C::AcquisitionOfferObserve,
        "acquisition.offer.observe",
        Acquisition,
        Read,
    ),
    (C::AcquisitionBid, "acquisition.bid", Acquisition, Financial),
    (
        C::AcquisitionBackorder,
        "acquisition.backorder",
        Acquisition,
        Financial,
    ),
    (
        C::AcquisitionPurchase,
        "acquisition.purchase",
        Acquisition,
        Financial,
    ),
    (
        C::AcquisitionArrivalReconcile,
        "acquisition.arrival.reconcile",
        Acquisition,
        Read,
    ),
    (
        C::AcquisitionMonitor,
        "acquisition.monitor",
        Acquisition,
        Read,
    ),
];

impl ProviderCapability {
    /// Every capability, in catalog order.
    pub(crate) const ALL: [Self; CATALOG.len()] = {
        // Every variant is listed, so a variant added without a catalog entry fails to compile.
        let mut all = [Self::RegistrarDomainObserve; CATALOG.len()];
        let mut index = 0;
        while index < CATALOG.len() {
            all[index] = CATALOG[index].0;
            index += 1;
        }
        all
    };

    fn entry(
        self,
    ) -> (
        ProviderCapability,
        &'static str,
        ProviderRole,
        ProviderEffect,
    ) {
        // The catalog lists every variant exactly once (checked by the tests below).
        CATALOG[self as usize]
    }

    /// The protocol catalog id.
    #[must_use]
    pub(crate) fn id(self) -> &'static str {
        self.entry().1
    }

    /// The one role that may run this capability.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn role(self) -> ProviderRole {
        self.entry().2
    }

    /// What running it does.
    #[must_use]
    pub(crate) fn effect(self) -> ProviderEffect {
        self.entry().3
    }

    /// The capability for a protocol catalog id; `None` for `connection.manage` and unknown ids.
    #[must_use]
    pub(crate) fn from_id(id: &str) -> Option<Self> {
        CATALOG
            .iter()
            .find(|entry| entry.1 == id)
            .map(|entry| entry.0)
    }
}

/// Why a platform capability cannot run, as the per-platform manifest states it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderUnavailableReason {
    /// The platform's facts for this capability are not yet checked in its ADR-0027 phase.
    PlatformFactsPending,
    /// The official API offers the complete capability; it is not implemented locally.
    ImplementationPending,
    /// The official API has no endpoint for the complete capability on the checked date.
    OfficialApiAbsent,
    /// The complete capability is implemented locally; awaiting its ADR-0024 qualification.
    QualificationPending,
}

/// Why a Service refused one exact Provider execution. Closed: no credential detail escapes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderAdmissionRefusal {
    /// The exact execution has no reviewed Service entry on this platform.
    NotExecutable(ProviderUnavailableReason),
    /// The local authority's admission was absent, stale, or for another execution/credential.
    AdmissionRejected,
}

/// One platform's private Service and its manifest.
trait PlatformService {
    /// Complete catalog capabilities implemented locally on this platform.
    const IMPLEMENTED: &'static [ProviderCapability];

    /// Manifest reason when a checked platform has no more specific override.
    const DEFAULT_REASON: ProviderUnavailableReason =
        ProviderUnavailableReason::PlatformFactsPending;

    /// Checked official facts that differ from the platform default.
    const CHECKED_FACTS: &'static [(ProviderCapability, ProviderUnavailableReason)] = &[];

    fn manifest(capability: ProviderCapability) -> ProviderUnavailableReason {
        if Self::IMPLEMENTED.contains(&capability) {
            ProviderUnavailableReason::QualificationPending
        } else {
            Self::CHECKED_FACTS
                .iter()
                .find(|(candidate, _)| *candidate == capability)
                .map_or(Self::DEFAULT_REASON, |(_, reason)| *reason)
        }
    }
}

fn manifest(
    platform: ProviderPlatform,
    capability: ProviderCapability,
) -> ProviderUnavailableReason {
    match platform {
        ProviderPlatform::TwentyTwoCn => twenty_two_cn::TwentyTwoCnService::manifest(capability),
        ProviderPlatform::Afternic => afternic::AfternicService::manifest(capability),
        ProviderPlatform::Aliyun => aliyun::AliyunService::manifest(capability),
        ProviderPlatform::Atom => atom::AtomService::manifest(capability),
        ProviderPlatform::Cloudflare => cloudflare::CloudflareService::manifest(capability),
        ProviderPlatform::Dynadot => dynadot::DynadotService::manifest(capability),
        ProviderPlatform::Ename => ename::EnameService::manifest(capability),
        ProviderPlatform::Godaddy => godaddy::GodaddyService::manifest(capability),
        ProviderPlatform::Namecheap => namecheap::NamecheapService::manifest(capability),
        ProviderPlatform::Porkbun => porkbun::PorkbunService::manifest(capability),
        ProviderPlatform::Sedo => sedo::SedoService::manifest(capability),
        ProviderPlatform::Spaceship => spaceship::SpaceshipService::manifest(capability),
    }
}

/// Why `capability` cannot run on `platform`, as that platform's Service manifest states it.
#[must_use]
pub(crate) fn provider_capability_unavailable_reason(
    platform: ProviderPlatform,
    capability: ProviderCapability,
) -> ProviderUnavailableReason {
    manifest(platform, capability)
}

fn capability_for_execution(execution: ProviderExecution) -> ProviderCapability {
    match execution {
        ProviderExecution::RegistrarObserve
        | ProviderExecution::RegistrarDelegationRead
        | ProviderExecution::RegistrarNameserverRead => C::RegistrarDomainObserve,
        ProviderExecution::RegistrarNameserverWrite => C::NameserversManage,
        ProviderExecution::ZoneObserve => C::ZoneObserve,
        ProviderExecution::DnsObserve => C::DnsRecordsObserve,
        ProviderExecution::DnsVerificationTxtWrite | ProviderExecution::DnsRecordImport => {
            C::DnsRecordsManage
        }
        ProviderExecution::DnsZoneProvision | ProviderExecution::DnsZoneDelete => {
            C::DnsZoneProvision
        }
        ProviderExecution::MarketplaceObserve => C::MarketplaceListingObserve,
        ProviderExecution::MarketplacePriceWrite => C::MarketplacePriceManage,
        ProviderExecution::MarketplaceListingCreate
        | ProviderExecution::MarketplaceListingDelist
        | ProviderExecution::MarketplaceListingWrite => C::MarketplaceListingManage,
        ProviderExecution::MarketplaceOwnershipChallengeRead
        | ProviderExecution::MarketplaceOwnershipReview => C::MarketplaceOwnershipVerify,
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "closed platform-by-execution allowlist matching ADR-0027 services"
)]
fn execution_unavailable_reason(
    platform: ProviderPlatform,
    execution: ProviderExecution,
) -> Option<ProviderUnavailableReason> {
    use ProviderExecution::{
        DnsObserve, DnsRecordImport, DnsVerificationTxtWrite, DnsZoneDelete, DnsZoneProvision,
        MarketplaceListingCreate, MarketplaceListingDelist, MarketplaceListingWrite,
        MarketplaceObserve, MarketplaceOwnershipChallengeRead, MarketplaceOwnershipReview,
        MarketplacePriceWrite, RegistrarDelegationRead, RegistrarNameserverRead,
        RegistrarNameserverWrite, RegistrarObserve, ZoneObserve,
    };
    let executable = match platform {
        ProviderPlatform::Cloudflare => matches!(
            execution,
            RegistrarObserve
                | ZoneObserve
                | DnsObserve
                | DnsVerificationTxtWrite
                | DnsZoneProvision
                | DnsRecordImport
                | DnsZoneDelete
        ),
        ProviderPlatform::Spaceship => matches!(
            execution,
            RegistrarObserve
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | DnsObserve
                | DnsVerificationTxtWrite
                | MarketplaceObserve
                | MarketplacePriceWrite
                | MarketplaceListingCreate
                | MarketplaceListingDelist
                | MarketplaceOwnershipChallengeRead
        ),
        ProviderPlatform::Afternic => matches!(
            execution,
            MarketplaceObserve
                | MarketplacePriceWrite
                | MarketplaceListingCreate
                | MarketplaceListingDelist
                | MarketplaceListingWrite
                | MarketplaceOwnershipReview
        ),
        ProviderPlatform::Atom => matches!(
            execution,
            MarketplaceObserve | MarketplaceListingDelist | MarketplaceListingWrite
        ),
        ProviderPlatform::Sedo => matches!(execution, MarketplaceObserve | MarketplaceListingWrite),
        ProviderPlatform::Aliyun => matches!(
            execution,
            RegistrarObserve
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | ZoneObserve
                | DnsObserve
                | DnsVerificationTxtWrite
                | DnsZoneProvision
                | DnsRecordImport
                | DnsZoneDelete
        ),
        ProviderPlatform::Godaddy => matches!(
            execution,
            RegistrarObserve
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | DnsObserve
                | DnsVerificationTxtWrite
        ),
        ProviderPlatform::Porkbun => matches!(
            execution,
            RegistrarObserve
                | RegistrarDelegationRead
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | DnsObserve
                | DnsVerificationTxtWrite
        ),
        ProviderPlatform::Namecheap => matches!(
            execution,
            RegistrarObserve
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | DnsObserve
                | DnsVerificationTxtWrite
        ),
        ProviderPlatform::Ename => matches!(
            execution,
            RegistrarObserve
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | ZoneObserve
                | DnsObserve
                | DnsVerificationTxtWrite
                | MarketplaceObserve
                | MarketplacePriceWrite
                | MarketplaceListingDelist
                | MarketplaceListingWrite
        ),
        ProviderPlatform::TwentyTwoCn => matches!(
            execution,
            RegistrarObserve
                | RegistrarNameserverRead
                | RegistrarNameserverWrite
                | DnsObserve
                | DnsVerificationTxtWrite
                | MarketplaceObserve
                | MarketplacePriceWrite
                | MarketplaceListingWrite
        ),
        ProviderPlatform::Dynadot => false,
    };
    if executable {
        None
    } else {
        Some(manifest(platform, capability_for_execution(execution)))
    }
}

/// Verifies the local authority's opaque admission for one exact Service execution.
///
/// # Errors
/// Rejects an execution without a reviewed Service entry or any stale/mismatched admission.
pub(crate) fn admit_provider_execution(
    platform: ProviderPlatform,
    execution: ProviderExecution,
    admission: &ProviderAdmission,
    expected_binding: Option<&ProviderStoredCredentialBinding>,
) -> Result<(), ProviderAdmissionRefusal> {
    if let Some(reason) = execution_unavailable_reason(platform, execution) {
        return Err(ProviderAdmissionRefusal::NotExecutable(reason));
    }
    admission
        .verify(platform, execution, expected_binding)
        .map_err(|_| ProviderAdmissionRefusal::AdmissionRejected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalog_lists_every_variant_once_in_declaration_order() {
        for (index, entry) in CATALOG.iter().enumerate() {
            assert_eq!(entry.0 as usize, index, "{}", entry.1);
            assert_eq!(ProviderCapability::ALL[index], entry.0);
            assert_eq!(entry.0.role(), entry.2);
            assert_eq!(ProviderCapability::from_id(entry.1), Some(entry.0));
        }
        let mut ids = CATALOG.iter().map(|entry| entry.1).collect::<Vec<_>>();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), CATALOG.len());
        for unknown in [
            "connection.manage",
            "",
            "zone.observe ",
            "ZONE.OBSERVE",
            "acquisition.proxy-bid",
        ] {
            assert_eq!(ProviderCapability::from_id(unknown), None, "{unknown}");
        }
    }

    #[test]
    fn manifest_distinguishes_all_four_unavailable_reasons() {
        assert_eq!(
            provider_capability_unavailable_reason(ProviderPlatform::Godaddy, C::ZoneObserve),
            ProviderUnavailableReason::PlatformFactsPending
        );
        assert_eq!(
            provider_capability_unavailable_reason(ProviderPlatform::Spaceship, C::ZoneObserve),
            ProviderUnavailableReason::ImplementationPending
        );
        assert_eq!(
            provider_capability_unavailable_reason(
                ProviderPlatform::Afternic,
                C::MarketplaceOwnershipVerify
            ),
            ProviderUnavailableReason::OfficialApiAbsent
        );
        assert_eq!(
            provider_capability_unavailable_reason(
                ProviderPlatform::Atom,
                C::MarketplaceListingObserve
            ),
            ProviderUnavailableReason::QualificationPending
        );
    }

    #[test]
    fn narrow_execution_admission_does_not_mark_the_complete_capability_executable() {
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsVerificationTxtWrite,
            None,
        );
        admit_provider_execution(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsVerificationTxtWrite,
            &admission,
            None,
        )
        .unwrap();
        assert_eq!(
            provider_capability_unavailable_reason(
                ProviderPlatform::Cloudflare,
                C::DnsRecordsManage
            ),
            ProviderUnavailableReason::ImplementationPending
        );
    }

    #[test]
    fn afternic_create_is_an_exact_execution_without_completing_listing_management() {
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Afternic,
            ProviderExecution::MarketplaceListingCreate,
            None,
        );
        admit_provider_execution(
            ProviderPlatform::Afternic,
            ProviderExecution::MarketplaceListingCreate,
            &admission,
            None,
        )
        .unwrap();
        assert_eq!(
            provider_capability_unavailable_reason(
                ProviderPlatform::Afternic,
                C::MarketplaceListingManage,
            ),
            ProviderUnavailableReason::ImplementationPending
        );
    }

    #[test]
    fn execution_boundary_rejects_substitution_and_stale_or_wrong_scope_admissions() {
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Spaceship,
            ProviderExecution::MarketplaceObserve,
            None,
        );
        assert_eq!(
            admit_provider_execution(
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceListingDelist,
                &admission,
                None,
            ),
            Err(ProviderAdmissionRefusal::AdmissionRejected)
        );
        assert_eq!(
            admit_provider_execution(
                ProviderPlatform::Atom,
                ProviderExecution::MarketplaceObserve,
                &admission,
                None,
            ),
            Err(ProviderAdmissionRefusal::AdmissionRejected)
        );
        assert!(matches!(
            admit_provider_execution(
                ProviderPlatform::Sedo,
                ProviderExecution::MarketplaceListingDelist,
                &admission,
                None,
            ),
            Err(ProviderAdmissionRefusal::NotExecutable(_))
        ));
    }

    #[test]
    fn phase1_dns_executions_admit_only_reviewed_platform_actions() {
        for exec in [
            ProviderExecution::DnsObserve,
            ProviderExecution::ZoneObserve,
            ProviderExecution::DnsZoneProvision,
            ProviderExecution::DnsRecordImport,
            ProviderExecution::DnsVerificationTxtWrite,
            ProviderExecution::DnsZoneDelete,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::Aliyun, exec, None);
            admit_provider_execution(ProviderPlatform::Aliyun, exec, &adm, None).unwrap();
        }
        let ali_mkt = ProviderAdmission::for_test(
            ProviderPlatform::Aliyun,
            ProviderExecution::MarketplaceObserve,
            None,
        );
        assert_eq!(
            admit_provider_execution(
                ProviderPlatform::Aliyun,
                ProviderExecution::MarketplaceObserve,
                &ali_mkt,
                None,
            ),
            Err(ProviderAdmissionRefusal::NotExecutable(
                ProviderUnavailableReason::OfficialApiAbsent
            ))
        );

        for exec in [
            ProviderExecution::DnsObserve,
            ProviderExecution::DnsVerificationTxtWrite,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::Spaceship, exec, None);
            admit_provider_execution(ProviderPlatform::Spaceship, exec, &adm, None).unwrap();
        }
        let sp_prov = ProviderAdmission::for_test(
            ProviderPlatform::Spaceship,
            ProviderExecution::DnsZoneProvision,
            None,
        );
        assert_eq!(
            admit_provider_execution(
                ProviderPlatform::Spaceship,
                ProviderExecution::DnsZoneProvision,
                &sp_prov,
                None,
            ),
            Err(ProviderAdmissionRefusal::NotExecutable(
                ProviderUnavailableReason::OfficialApiAbsent
            ))
        );

        let gd_txt = ProviderAdmission::for_test(
            ProviderPlatform::Godaddy,
            ProviderExecution::DnsVerificationTxtWrite,
            None,
        );
        admit_provider_execution(
            ProviderPlatform::Godaddy,
            ProviderExecution::DnsVerificationTxtWrite,
            &gd_txt,
            None,
        )
        .unwrap();
        let gd_prov = ProviderAdmission::for_test(
            ProviderPlatform::Godaddy,
            ProviderExecution::DnsZoneProvision,
            None,
        );
        assert_eq!(
            admit_provider_execution(
                ProviderPlatform::Godaddy,
                ProviderExecution::DnsZoneProvision,
                &gd_prov,
                None,
            ),
            Err(ProviderAdmissionRefusal::NotExecutable(
                ProviderUnavailableReason::PlatformFactsPending
            ))
        );
    }

    #[test]
    fn namecheap_executions_admit_only_reviewed_registrar_and_dns_actions() {
        for exec in [
            ProviderExecution::RegistrarObserve,
            ProviderExecution::RegistrarNameserverRead,
            ProviderExecution::RegistrarNameserverWrite,
            ProviderExecution::DnsObserve,
            ProviderExecution::DnsVerificationTxtWrite,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::Namecheap, exec, None);
            admit_provider_execution(ProviderPlatform::Namecheap, exec, &adm, None).unwrap();
        }
        for refused in [
            ProviderExecution::DnsZoneProvision,
            ProviderExecution::MarketplaceObserve,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::Namecheap, refused, None);
            assert_eq!(
                admit_provider_execution(ProviderPlatform::Namecheap, refused, &adm, None),
                Err(ProviderAdmissionRefusal::NotExecutable(
                    ProviderUnavailableReason::PlatformFactsPending
                ))
            );
        }
        for exec in [
            ProviderExecution::RegistrarObserve,
            ProviderExecution::RegistrarNameserverRead,
            ProviderExecution::RegistrarNameserverWrite,
            ProviderExecution::ZoneObserve,
            ProviderExecution::DnsObserve,
            ProviderExecution::DnsVerificationTxtWrite,
            ProviderExecution::MarketplaceObserve,
            ProviderExecution::MarketplacePriceWrite,
            ProviderExecution::MarketplaceListingDelist,
            ProviderExecution::MarketplaceListingWrite,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::Ename, exec, None);
            admit_provider_execution(ProviderPlatform::Ename, exec, &adm, None).unwrap();
        }
        let ename_create = ProviderAdmission::for_test(
            ProviderPlatform::Ename,
            ProviderExecution::MarketplaceListingCreate,
            None,
        );
        assert_eq!(
            admit_provider_execution(
                ProviderPlatform::Ename,
                ProviderExecution::MarketplaceListingCreate,
                &ename_create,
                None
            ),
            Err(ProviderAdmissionRefusal::NotExecutable(
                ProviderUnavailableReason::OfficialApiAbsent
            ))
        );
        for exec in [
            ProviderExecution::RegistrarObserve,
            ProviderExecution::RegistrarNameserverRead,
            ProviderExecution::RegistrarNameserverWrite,
            ProviderExecution::DnsObserve,
            ProviderExecution::DnsVerificationTxtWrite,
            ProviderExecution::MarketplaceObserve,
            ProviderExecution::MarketplacePriceWrite,
            ProviderExecution::MarketplaceListingWrite,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::TwentyTwoCn, exec, None);
            admit_provider_execution(ProviderPlatform::TwentyTwoCn, exec, &adm, None).unwrap();
        }
        for refused in [
            ProviderExecution::ZoneObserve,
            ProviderExecution::MarketplaceListingDelist,
            ProviderExecution::MarketplaceListingCreate,
        ] {
            let adm = ProviderAdmission::for_test(ProviderPlatform::TwentyTwoCn, refused, None);
            assert_eq!(
                admit_provider_execution(ProviderPlatform::TwentyTwoCn, refused, &adm, None),
                Err(ProviderAdmissionRefusal::NotExecutable(
                    ProviderUnavailableReason::PlatformFactsPending
                ))
            );
        }
    }

    #[test]
    fn platform_kinds_are_the_protocol_launch_platforms_in_order() {
        assert_eq!(
            ProviderPlatform::ALL.map(ProviderPlatform::kind),
            [
                "22cn",
                "afternic",
                "aliyun",
                "atom",
                "cloudflare",
                "dynadot",
                "ename",
                "godaddy",
                "namecheap",
                "porkbun",
                "sedo",
                "spaceship",
            ]
        );
    }

    #[test]
    fn bids_backorders_purchases_and_charges_are_financial() {
        for capability in [
            C::AcquisitionBid,
            C::AcquisitionBackorder,
            C::AcquisitionPurchase,
            C::RegistrarRegister,
            C::RegistrarRenew,
            C::RegistrarRestore,
            C::RegistrarTransferIn,
            C::RegistrarAutoRenewManage,
        ] {
            assert_eq!(capability.effect(), Financial, "{}", capability.id());
        }
        assert_eq!(C::AcquisitionSearch.effect(), Read);
    }
}
