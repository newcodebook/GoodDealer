//! Host-owned Provider execution admission.
//!
//! The local authority is the only issuer. Secure Host transports verify this opaque capability
//! before any Provider request; it cannot be serialized or manufactured by a dependent crate.

use std::{
    fmt,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use crate::active_workspace::{
    capability_qualification::{
        AFTERNIC_MARKETPLACE_OBSERVE, AFTERNIC_MARKETPLACE_WRITE, AFTERNIC_OWNERSHIP_REVIEW,
        ALIYUN_DNS_OBSERVE, ALIYUN_DNS_WRITE, ALIYUN_REGISTRAR_OBSERVE, ALIYUN_REGISTRAR_WRITE,
        ATOM_MARKETPLACE_OBSERVE, ATOM_MARKETPLACE_WRITE, CLOUDFLARE_DNS_OBSERVE,
        CLOUDFLARE_DNS_VERIFICATION_WRITE, CLOUDFLARE_DNS_WRITE, CLOUDFLARE_REGISTRAR_OBSERVE,
        ENAME_DNS_OBSERVE, ENAME_DNS_WRITE, ENAME_MARKETPLACE_OBSERVE, ENAME_MARKETPLACE_WRITE,
        ENAME_REGISTRAR_OBSERVE, ENAME_REGISTRAR_WRITE, GODADDY_DNS_OBSERVE, GODADDY_DNS_WRITE,
        GODADDY_REGISTRAR_OBSERVE, GODADDY_REGISTRAR_WRITE, NAMECHEAP_DNS_OBSERVE,
        NAMECHEAP_DNS_WRITE, NAMECHEAP_REGISTRAR_OBSERVE, NAMECHEAP_REGISTRAR_WRITE,
        PORKBUN_DNS_OBSERVE, PORKBUN_DNS_WRITE, PORKBUN_REGISTRAR_OBSERVE, PORKBUN_REGISTRAR_WRITE,
        SEDO_MARKETPLACE_OBSERVE, SEDO_MARKETPLACE_WRITE, SPACESHIP_DNS_OBSERVE,
        SPACESHIP_DNS_WRITE, SPACESHIP_MARKETPLACE_CREATE, SPACESHIP_MARKETPLACE_OBSERVE,
        SPACESHIP_MARKETPLACE_WRITE, SPACESHIP_REGISTRAR_OBSERVE, SPACESHIP_REGISTRAR_WRITE,
        TWENTY_TWO_CN_DNS_OBSERVE, TWENTY_TWO_CN_DNS_WRITE, TWENTY_TWO_CN_MARKETPLACE_OBSERVE,
        TWENTY_TWO_CN_MARKETPLACE_WRITE, TWENTY_TWO_CN_REGISTRAR_OBSERVE,
        TWENTY_TWO_CN_REGISTRAR_WRITE,
    },
    launch_platforms::LAUNCH_PLATFORMS,
};

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// ADR-0027's twelve launch platforms, in protocol order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum ProviderPlatform {
    TwentyTwoCn,
    Afternic,
    Aliyun,
    Atom,
    Cloudflare,
    Dynadot,
    Ename,
    Godaddy,
    Namecheap,
    Porkbun,
    Sedo,
    Spaceship,
}

const _: () = assert!(ProviderPlatform::ALL.len() == LAUNCH_PLATFORMS.len());

impl ProviderPlatform {
    pub const ALL: [Self; 12] = [
        Self::TwentyTwoCn,
        Self::Afternic,
        Self::Aliyun,
        Self::Atom,
        Self::Cloudflare,
        Self::Dynadot,
        Self::Ename,
        Self::Godaddy,
        Self::Namecheap,
        Self::Porkbun,
        Self::Sedo,
        Self::Spaceship,
    ];

    #[must_use]
    pub const fn kind(self) -> &'static str {
        LAUNCH_PLATFORMS[self as usize]
    }
}

/// The four roles a stored Provider connection may declare.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderRole {
    Registrar,
    Dns,
    Marketplace,
    Acquisition,
}

/// One exact technical execution, narrower than a catalog capability where necessary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderExecution {
    RegistrarObserve,
    RegistrarDelegationRead,
    RegistrarNameserverRead,
    RegistrarNameserverWrite,
    ZoneObserve,
    DnsObserve,
    DnsVerificationTxtWrite,
    DnsZoneProvision,
    DnsRecordImport,
    DnsZoneDelete,
    MarketplaceObserve,
    MarketplacePriceWrite,
    MarketplaceListingCreate,
    MarketplaceListingDelist,
    MarketplaceListingWrite,
    MarketplaceOwnershipChallengeRead,
    MarketplaceOwnershipReview,
}

impl ProviderExecution {
    #[must_use]
    pub const fn role(self) -> ProviderRole {
        match self {
            Self::RegistrarObserve
            | Self::RegistrarDelegationRead
            | Self::RegistrarNameserverRead
            | Self::RegistrarNameserverWrite => ProviderRole::Registrar,
            Self::ZoneObserve
            | Self::DnsObserve
            | Self::DnsVerificationTxtWrite
            | Self::DnsZoneProvision
            | Self::DnsRecordImport
            | Self::DnsZoneDelete => ProviderRole::Dns,
            Self::MarketplaceObserve
            | Self::MarketplacePriceWrite
            | Self::MarketplaceListingCreate
            | Self::MarketplaceListingDelist
            | Self::MarketplaceListingWrite
            | Self::MarketplaceOwnershipChallengeRead
            | Self::MarketplaceOwnershipReview => ProviderRole::Marketplace,
        }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "closed platform-by-execution table mapping each technical operation to ADR-0027 qualifications"
    )]
    pub(crate) fn qualifications(
        self,
        platform: ProviderPlatform,
    ) -> Option<&'static [&'static str]> {
        let required: &[&str] = match (platform, self) {
            (ProviderPlatform::Cloudflare, Self::RegistrarObserve) => {
                &[CLOUDFLARE_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Cloudflare, Self::ZoneObserve | Self::DnsObserve) => {
                &[CLOUDFLARE_DNS_OBSERVE]
            }
            (ProviderPlatform::Cloudflare, Self::DnsVerificationTxtWrite) => {
                &[CLOUDFLARE_DNS_OBSERVE, CLOUDFLARE_DNS_VERIFICATION_WRITE]
            }
            (
                ProviderPlatform::Cloudflare,
                Self::DnsZoneProvision | Self::DnsRecordImport | Self::DnsZoneDelete,
            ) => &[CLOUDFLARE_DNS_OBSERVE, CLOUDFLARE_DNS_WRITE],
            (
                ProviderPlatform::Spaceship,
                Self::RegistrarObserve | Self::RegistrarNameserverRead,
            ) => &[SPACESHIP_REGISTRAR_OBSERVE],
            (ProviderPlatform::Spaceship, Self::RegistrarNameserverWrite) => {
                &[SPACESHIP_REGISTRAR_OBSERVE, SPACESHIP_REGISTRAR_WRITE]
            }
            (
                ProviderPlatform::Spaceship,
                Self::MarketplaceObserve | Self::MarketplaceOwnershipChallengeRead,
            ) => &[SPACESHIP_MARKETPLACE_OBSERVE],
            (
                ProviderPlatform::Spaceship,
                Self::MarketplacePriceWrite | Self::MarketplaceListingDelist,
            ) => &[SPACESHIP_MARKETPLACE_OBSERVE, SPACESHIP_MARKETPLACE_WRITE],
            (ProviderPlatform::Spaceship, Self::MarketplaceListingCreate) => {
                &[SPACESHIP_MARKETPLACE_OBSERVE, SPACESHIP_MARKETPLACE_CREATE]
            }
            (ProviderPlatform::Spaceship, Self::DnsObserve) => &[SPACESHIP_DNS_OBSERVE],
            (ProviderPlatform::Spaceship, Self::DnsVerificationTxtWrite) => {
                &[SPACESHIP_DNS_OBSERVE, SPACESHIP_DNS_WRITE]
            }
            (ProviderPlatform::Afternic, Self::MarketplaceObserve) => {
                &[AFTERNIC_MARKETPLACE_OBSERVE]
            }
            (
                ProviderPlatform::Afternic,
                Self::MarketplacePriceWrite
                | Self::MarketplaceListingCreate
                | Self::MarketplaceListingDelist
                | Self::MarketplaceListingWrite,
            ) => &[AFTERNIC_MARKETPLACE_OBSERVE, AFTERNIC_MARKETPLACE_WRITE],
            (ProviderPlatform::Afternic, Self::MarketplaceOwnershipReview) => &[
                AFTERNIC_MARKETPLACE_OBSERVE,
                AFTERNIC_MARKETPLACE_WRITE,
                AFTERNIC_OWNERSHIP_REVIEW,
            ],
            (ProviderPlatform::Atom, Self::MarketplaceObserve) => &[ATOM_MARKETPLACE_OBSERVE],
            (
                ProviderPlatform::Atom,
                Self::MarketplaceListingDelist | Self::MarketplaceListingWrite,
            ) => &[ATOM_MARKETPLACE_OBSERVE, ATOM_MARKETPLACE_WRITE],
            (ProviderPlatform::Sedo, Self::MarketplaceObserve) => &[SEDO_MARKETPLACE_OBSERVE],
            (ProviderPlatform::Sedo, Self::MarketplaceListingWrite) => {
                &[SEDO_MARKETPLACE_OBSERVE, SEDO_MARKETPLACE_WRITE]
            }
            (ProviderPlatform::Aliyun, Self::RegistrarObserve | Self::RegistrarNameserverRead) => {
                &[ALIYUN_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Aliyun, Self::RegistrarNameserverWrite) => {
                &[ALIYUN_REGISTRAR_OBSERVE, ALIYUN_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Aliyun, Self::ZoneObserve | Self::DnsObserve) => {
                &[ALIYUN_DNS_OBSERVE]
            }
            (
                ProviderPlatform::Aliyun,
                Self::DnsVerificationTxtWrite
                | Self::DnsZoneProvision
                | Self::DnsRecordImport
                | Self::DnsZoneDelete,
            ) => &[ALIYUN_DNS_OBSERVE, ALIYUN_DNS_WRITE],
            (ProviderPlatform::Godaddy, Self::RegistrarObserve | Self::RegistrarNameserverRead) => {
                &[GODADDY_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Godaddy, Self::RegistrarNameserverWrite) => {
                &[GODADDY_REGISTRAR_OBSERVE, GODADDY_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Godaddy, Self::DnsObserve) => &[GODADDY_DNS_OBSERVE],
            (ProviderPlatform::Godaddy, Self::DnsVerificationTxtWrite) => {
                &[GODADDY_DNS_OBSERVE, GODADDY_DNS_WRITE]
            }
            (
                ProviderPlatform::Namecheap,
                Self::RegistrarObserve | Self::RegistrarNameserverRead,
            ) => &[NAMECHEAP_REGISTRAR_OBSERVE],
            (ProviderPlatform::Namecheap, Self::RegistrarNameserverWrite) => {
                &[NAMECHEAP_REGISTRAR_OBSERVE, NAMECHEAP_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Namecheap, Self::DnsObserve) => &[NAMECHEAP_DNS_OBSERVE],
            (ProviderPlatform::Namecheap, Self::DnsVerificationTxtWrite) => {
                &[NAMECHEAP_DNS_OBSERVE, NAMECHEAP_DNS_WRITE]
            }
            (ProviderPlatform::Ename, Self::RegistrarObserve | Self::RegistrarNameserverRead) => {
                &[ENAME_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Ename, Self::RegistrarNameserverWrite) => {
                &[ENAME_REGISTRAR_OBSERVE, ENAME_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Ename, Self::ZoneObserve | Self::DnsObserve) => &[ENAME_DNS_OBSERVE],
            (ProviderPlatform::Ename, Self::DnsVerificationTxtWrite) => {
                &[ENAME_DNS_OBSERVE, ENAME_DNS_WRITE]
            }
            (ProviderPlatform::Ename, Self::MarketplaceObserve) => &[ENAME_MARKETPLACE_OBSERVE],
            (
                ProviderPlatform::Ename,
                Self::MarketplacePriceWrite
                | Self::MarketplaceListingDelist
                | Self::MarketplaceListingWrite,
            ) => &[ENAME_MARKETPLACE_OBSERVE, ENAME_MARKETPLACE_WRITE],
            (
                ProviderPlatform::TwentyTwoCn,
                Self::RegistrarObserve | Self::RegistrarNameserverRead,
            ) => &[TWENTY_TWO_CN_REGISTRAR_OBSERVE],
            (ProviderPlatform::TwentyTwoCn, Self::RegistrarNameserverWrite) => &[
                TWENTY_TWO_CN_REGISTRAR_OBSERVE,
                TWENTY_TWO_CN_REGISTRAR_WRITE,
            ],
            (ProviderPlatform::TwentyTwoCn, Self::DnsObserve) => &[TWENTY_TWO_CN_DNS_OBSERVE],
            (ProviderPlatform::TwentyTwoCn, Self::DnsVerificationTxtWrite) => {
                &[TWENTY_TWO_CN_DNS_OBSERVE, TWENTY_TWO_CN_DNS_WRITE]
            }
            (ProviderPlatform::TwentyTwoCn, Self::MarketplaceObserve) => {
                &[TWENTY_TWO_CN_MARKETPLACE_OBSERVE]
            }
            (
                ProviderPlatform::TwentyTwoCn,
                Self::MarketplacePriceWrite | Self::MarketplaceListingWrite,
            ) => &[
                TWENTY_TWO_CN_MARKETPLACE_OBSERVE,
                TWENTY_TWO_CN_MARKETPLACE_WRITE,
            ],
            (
                ProviderPlatform::Porkbun,
                Self::RegistrarObserve
                | Self::RegistrarDelegationRead
                | Self::RegistrarNameserverRead,
            ) => &[PORKBUN_REGISTRAR_OBSERVE],
            (ProviderPlatform::Porkbun, Self::RegistrarNameserverWrite) => {
                &[PORKBUN_REGISTRAR_OBSERVE, PORKBUN_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Porkbun, Self::DnsObserve) => &[PORKBUN_DNS_OBSERVE],
            (ProviderPlatform::Porkbun, Self::DnsVerificationTxtWrite) => {
                &[PORKBUN_DNS_OBSERVE, PORKBUN_DNS_WRITE]
            }
            _ => return None,
        };
        Some(required)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "closed platform-by-execution table mapping each technical operation to signed commercial capabilities"
    )]
    pub(crate) fn signed_capabilities(
        self,
        platform: ProviderPlatform,
    ) -> Option<&'static [&'static str]> {
        let required: &[&str] = match (platform, self) {
            (ProviderPlatform::Cloudflare, Self::RegistrarObserve) => {
                &[CLOUDFLARE_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Cloudflare, Self::ZoneObserve | Self::DnsObserve) => {
                &[CLOUDFLARE_DNS_OBSERVE]
            }
            (
                ProviderPlatform::Cloudflare,
                Self::DnsVerificationTxtWrite
                | Self::DnsZoneProvision
                | Self::DnsRecordImport
                | Self::DnsZoneDelete,
            ) => &[CLOUDFLARE_DNS_OBSERVE, CLOUDFLARE_DNS_WRITE],
            (
                ProviderPlatform::Spaceship,
                Self::RegistrarObserve | Self::RegistrarNameserverRead,
            ) => &[SPACESHIP_REGISTRAR_OBSERVE],
            (ProviderPlatform::Spaceship, Self::RegistrarNameserverWrite) => {
                &[SPACESHIP_REGISTRAR_OBSERVE, SPACESHIP_REGISTRAR_WRITE]
            }
            (
                ProviderPlatform::Spaceship,
                Self::MarketplaceObserve | Self::MarketplaceOwnershipChallengeRead,
            ) => &[SPACESHIP_MARKETPLACE_OBSERVE],
            (
                ProviderPlatform::Spaceship,
                Self::MarketplacePriceWrite
                | Self::MarketplaceListingDelist
                | Self::MarketplaceListingCreate,
            ) => &[SPACESHIP_MARKETPLACE_OBSERVE, SPACESHIP_MARKETPLACE_WRITE],
            (ProviderPlatform::Spaceship, Self::DnsObserve) => &[SPACESHIP_DNS_OBSERVE],
            (ProviderPlatform::Spaceship, Self::DnsVerificationTxtWrite) => {
                &[SPACESHIP_DNS_OBSERVE, SPACESHIP_DNS_WRITE]
            }
            (
                ProviderPlatform::Afternic,
                Self::MarketplacePriceWrite
                | Self::MarketplaceListingCreate
                | Self::MarketplaceListingDelist
                | Self::MarketplaceListingWrite
                | Self::MarketplaceOwnershipReview,
            ) => &[AFTERNIC_MARKETPLACE_OBSERVE, AFTERNIC_MARKETPLACE_WRITE],
            (ProviderPlatform::Afternic, Self::MarketplaceObserve) => {
                &[AFTERNIC_MARKETPLACE_OBSERVE]
            }
            (ProviderPlatform::Atom, Self::MarketplaceObserve) => &[ATOM_MARKETPLACE_OBSERVE],
            (
                ProviderPlatform::Atom,
                Self::MarketplaceListingDelist | Self::MarketplaceListingWrite,
            ) => &[ATOM_MARKETPLACE_OBSERVE, ATOM_MARKETPLACE_WRITE],
            (ProviderPlatform::Sedo, Self::MarketplaceObserve) => &[SEDO_MARKETPLACE_OBSERVE],
            (ProviderPlatform::Sedo, Self::MarketplaceListingWrite) => {
                &[SEDO_MARKETPLACE_OBSERVE, SEDO_MARKETPLACE_WRITE]
            }
            (ProviderPlatform::Aliyun, Self::RegistrarObserve | Self::RegistrarNameserverRead) => {
                &[ALIYUN_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Aliyun, Self::RegistrarNameserverWrite) => {
                &[ALIYUN_REGISTRAR_OBSERVE, ALIYUN_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Aliyun, Self::ZoneObserve | Self::DnsObserve) => {
                &[ALIYUN_DNS_OBSERVE]
            }
            (
                ProviderPlatform::Aliyun,
                Self::DnsVerificationTxtWrite
                | Self::DnsZoneProvision
                | Self::DnsRecordImport
                | Self::DnsZoneDelete,
            ) => &[ALIYUN_DNS_OBSERVE, ALIYUN_DNS_WRITE],
            (ProviderPlatform::Godaddy, Self::RegistrarObserve | Self::RegistrarNameserverRead) => {
                &[GODADDY_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Godaddy, Self::RegistrarNameserverWrite) => {
                &[GODADDY_REGISTRAR_OBSERVE, GODADDY_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Godaddy, Self::DnsObserve) => &[GODADDY_DNS_OBSERVE],
            (ProviderPlatform::Godaddy, Self::DnsVerificationTxtWrite) => {
                &[GODADDY_DNS_OBSERVE, GODADDY_DNS_WRITE]
            }
            (
                ProviderPlatform::Namecheap,
                Self::RegistrarObserve | Self::RegistrarNameserverRead,
            ) => &[NAMECHEAP_REGISTRAR_OBSERVE],
            (ProviderPlatform::Namecheap, Self::RegistrarNameserverWrite) => {
                &[NAMECHEAP_REGISTRAR_OBSERVE, NAMECHEAP_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Namecheap, Self::DnsObserve) => &[NAMECHEAP_DNS_OBSERVE],
            (ProviderPlatform::Namecheap, Self::DnsVerificationTxtWrite) => {
                &[NAMECHEAP_DNS_OBSERVE, NAMECHEAP_DNS_WRITE]
            }
            (ProviderPlatform::Ename, Self::RegistrarObserve | Self::RegistrarNameserverRead) => {
                &[ENAME_REGISTRAR_OBSERVE]
            }
            (ProviderPlatform::Ename, Self::RegistrarNameserverWrite) => {
                &[ENAME_REGISTRAR_OBSERVE, ENAME_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Ename, Self::ZoneObserve | Self::DnsObserve) => &[ENAME_DNS_OBSERVE],
            (ProviderPlatform::Ename, Self::DnsVerificationTxtWrite) => {
                &[ENAME_DNS_OBSERVE, ENAME_DNS_WRITE]
            }
            (ProviderPlatform::Ename, Self::MarketplaceObserve) => &[ENAME_MARKETPLACE_OBSERVE],
            (
                ProviderPlatform::Ename,
                Self::MarketplacePriceWrite
                | Self::MarketplaceListingDelist
                | Self::MarketplaceListingWrite,
            ) => &[ENAME_MARKETPLACE_OBSERVE, ENAME_MARKETPLACE_WRITE],
            (
                ProviderPlatform::TwentyTwoCn,
                Self::RegistrarObserve | Self::RegistrarNameserverRead,
            ) => &[TWENTY_TWO_CN_REGISTRAR_OBSERVE],
            (ProviderPlatform::TwentyTwoCn, Self::RegistrarNameserverWrite) => &[
                TWENTY_TWO_CN_REGISTRAR_OBSERVE,
                TWENTY_TWO_CN_REGISTRAR_WRITE,
            ],
            (ProviderPlatform::TwentyTwoCn, Self::DnsObserve) => &[TWENTY_TWO_CN_DNS_OBSERVE],
            (ProviderPlatform::TwentyTwoCn, Self::DnsVerificationTxtWrite) => {
                &[TWENTY_TWO_CN_DNS_OBSERVE, TWENTY_TWO_CN_DNS_WRITE]
            }
            (ProviderPlatform::TwentyTwoCn, Self::MarketplaceObserve) => {
                &[TWENTY_TWO_CN_MARKETPLACE_OBSERVE]
            }
            (
                ProviderPlatform::TwentyTwoCn,
                Self::MarketplacePriceWrite | Self::MarketplaceListingWrite,
            ) => &[
                TWENTY_TWO_CN_MARKETPLACE_OBSERVE,
                TWENTY_TWO_CN_MARKETPLACE_WRITE,
            ],
            (
                ProviderPlatform::Porkbun,
                Self::RegistrarObserve
                | Self::RegistrarDelegationRead
                | Self::RegistrarNameserverRead,
            ) => &[PORKBUN_REGISTRAR_OBSERVE],
            (ProviderPlatform::Porkbun, Self::RegistrarNameserverWrite) => {
                &[PORKBUN_REGISTRAR_OBSERVE, PORKBUN_REGISTRAR_WRITE]
            }
            (ProviderPlatform::Porkbun, Self::DnsObserve) => &[PORKBUN_DNS_OBSERVE],
            (ProviderPlatform::Porkbun, Self::DnsVerificationTxtWrite) => {
                &[PORKBUN_DNS_OBSERVE, PORKBUN_DNS_WRITE]
            }
            _ => return None,
        };
        Some(required)
    }
}

/// Non-secret identity of the exact stored credential generation admitted for one execution.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderStoredCredentialBinding {
    pub connection_incarnation: String,
    pub connection_digest: String,
    pub generation: Option<u64>,
    pub public_proof: String,
}

impl ProviderStoredCredentialBinding {
    /// Validates a Host-issued stored slot identity.
    ///
    /// # Errors
    /// Rejects malformed identifiers, generations, or public proofs.
    pub fn new(
        connection_incarnation: String,
        connection_digest: String,
        generation: Option<u64>,
        public_proof: String,
    ) -> Result<Self, ProviderAdmissionError> {
        let valid_incarnation = (1..=160).contains(&connection_incarnation.len())
            && connection_incarnation
                .bytes()
                .all(|byte| byte.is_ascii_graphic());
        let valid_digest = connection_digest.len() == 64
            && connection_digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
        let valid_generation =
            generation.is_none_or(|value| (1..=MAX_SAFE_INTEGER).contains(&value));
        let valid_proof = (32..=160).contains(&public_proof.len())
            && public_proof
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
        if !valid_incarnation || !valid_digest || !valid_generation || !valid_proof {
            return Err(ProviderAdmissionError::CredentialBindingRejected);
        }
        Ok(Self {
            connection_incarnation,
            connection_digest,
            generation,
            public_proof,
        })
    }
}

/// Closed admission failures. Transports map every variant to their existing stale-authority error.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderAdmissionError {
    AuthorityStale,
    RoleNotDeclared,
    CapabilityUnqualified,
    NotExecutable,
    CredentialScopeMismatch,
    CredentialBindingMismatch,
    CredentialBindingRejected,
}

impl fmt::Display for ProviderAdmissionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("PROVIDER_ADMISSION_REJECTED")
    }
}

impl std::error::Error for ProviderAdmissionError {}

#[derive(Clone)]
pub(crate) struct ProviderLiveness {
    authority_epoch: Arc<AtomicU64>,
    connection_generation: Arc<AtomicU64>,
}

impl ProviderLiveness {
    pub(crate) fn new(
        authority_epoch: Arc<AtomicU64>,
        connection_generation: Arc<AtomicU64>,
    ) -> Self {
        Self {
            authority_epoch,
            connection_generation,
        }
    }

    pub(crate) fn snapshot(&self) -> (u64, u64) {
        (
            self.authority_epoch.load(Ordering::Acquire),
            self.connection_generation.load(Ordering::Acquire),
        )
    }

    fn is_current(&self, authority_epoch: u64, connection_generation: u64) -> bool {
        self.authority_epoch.load(Ordering::Acquire) == authority_epoch
            && self.connection_generation.load(Ordering::Acquire) == connection_generation
    }
}

/// Opaque Native-only proof that the local authority admitted one exact Provider execution.
pub struct ProviderAdmission {
    platform: ProviderPlatform,
    execution: ProviderExecution,
    authority_epoch: u64,
    connection_generation: u64,
    liveness: ProviderLiveness,
    credential_binding: Option<ProviderStoredCredentialBinding>,
}

impl fmt::Debug for ProviderAdmission {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ProviderAdmission([REDACTED])")
    }
}

impl ProviderAdmission {
    pub(crate) fn issue(
        platform: ProviderPlatform,
        execution: ProviderExecution,
        authority_epoch: u64,
        connection_generation: u64,
        liveness: ProviderLiveness,
        credential_binding: Option<ProviderStoredCredentialBinding>,
    ) -> Self {
        Self {
            platform,
            execution,
            authority_epoch,
            connection_generation,
            liveness,
            credential_binding,
        }
    }

    /// Verifies the exact platform, execution, live authority, and candidate/stored credential scope.
    ///
    /// # Errors
    /// Rejects any mismatch or a superseded authority/connection generation.
    pub fn verify(
        &self,
        platform: ProviderPlatform,
        execution: ProviderExecution,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
    ) -> Result<(), ProviderAdmissionError> {
        if self.platform != platform || self.execution != execution {
            return Err(ProviderAdmissionError::NotExecutable);
        }
        if !self
            .liveness
            .is_current(self.authority_epoch, self.connection_generation)
        {
            return Err(ProviderAdmissionError::AuthorityStale);
        }
        match (&self.credential_binding, expected_binding) {
            (None, None) => Ok(()),
            (Some(admitted), Some(expected)) if admitted == expected => Ok(()),
            (None, Some(_)) | (Some(_), None) => {
                Err(ProviderAdmissionError::CredentialScopeMismatch)
            }
            (Some(_), Some(_)) => Err(ProviderAdmissionError::CredentialBindingMismatch),
        }
    }

    #[must_use]
    pub fn is_stored(&self) -> bool {
        self.credential_binding.is_some()
    }

    #[cfg(all(feature = "provider-admission-test-support", debug_assertions))]
    #[must_use]
    pub fn for_test(
        platform: ProviderPlatform,
        execution: ProviderExecution,
        credential_binding: Option<ProviderStoredCredentialBinding>,
    ) -> Self {
        Self::issue(
            platform,
            execution,
            0,
            0,
            ProviderLiveness::new(Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0))),
            credential_binding,
        )
    }
}

#[cfg(all(feature = "provider-admission-test-support", not(debug_assertions)))]
compile_error!("provider-admission-test-support is limited to debug builds");

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::capability_qualification::capability_qualified;

    fn binding() -> ProviderStoredCredentialBinding {
        ProviderStoredCredentialBinding::new(
            "connection-incarnation".to_owned(),
            "a".repeat(64),
            Some(1),
            "proof".repeat(10),
        )
        .unwrap()
    }

    fn admission(
        platform: ProviderPlatform,
        execution: ProviderExecution,
        credential_binding: Option<ProviderStoredCredentialBinding>,
    ) -> ProviderAdmission {
        ProviderAdmission::issue(
            platform,
            execution,
            0,
            0,
            ProviderLiveness::new(Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0))),
            credential_binding,
        )
    }

    #[test]
    fn verification_rejects_platform_execution_and_binding_substitution() {
        let stored = admission(
            ProviderPlatform::Spaceship,
            ProviderExecution::MarketplaceObserve,
            Some(binding()),
        );
        stored
            .verify(
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceObserve,
                Some(&binding()),
            )
            .unwrap();
        assert!(
            stored
                .verify(
                    ProviderPlatform::Spaceship,
                    ProviderExecution::MarketplaceObserve,
                    None,
                )
                .is_err()
        );
        assert!(
            stored
                .verify(
                    ProviderPlatform::Atom,
                    ProviderExecution::MarketplaceObserve,
                    Some(&binding()),
                )
                .is_err()
        );
        assert!(
            stored
                .verify(
                    ProviderPlatform::Spaceship,
                    ProviderExecution::MarketplaceListingDelist,
                    Some(&binding()),
                )
                .is_err()
        );
    }

    #[test]
    fn candidate_admission_cannot_be_used_for_a_stored_credential() {
        let candidate = admission(
            ProviderPlatform::Aliyun,
            ProviderExecution::RegistrarObserve,
            None,
        );
        candidate
            .verify(
                ProviderPlatform::Aliyun,
                ProviderExecution::RegistrarObserve,
                None,
            )
            .unwrap();
        assert!(
            candidate
                .verify(
                    ProviderPlatform::Aliyun,
                    ProviderExecution::RegistrarObserve,
                    Some(&binding()),
                )
                .is_err()
        );
    }

    #[test]
    fn stored_binding_validation_is_closed() {
        assert!(
            ProviderStoredCredentialBinding::new(
                "connection".to_owned(),
                "A".repeat(64),
                Some(1),
                "proof".repeat(10),
            )
            .is_err()
        );
        assert!(
            ProviderStoredCredentialBinding::new(
                "connection".to_owned(),
                "a".repeat(64),
                Some(0),
                "proof".repeat(10),
            )
            .is_err()
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies cross-platform execution admission isolation across all platforms"
    )]
    fn execution_qualifications_do_not_cross_platforms() {
        assert!(
            ProviderExecution::MarketplaceObserve
                .qualifications(ProviderPlatform::Cloudflare)
                .is_none()
        );
        assert!(
            ProviderExecution::DnsVerificationTxtWrite
                .qualifications(ProviderPlatform::Cloudflare)
                .is_some()
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingCreate.qualifications(ProviderPlatform::Afternic),
            Some(&[AFTERNIC_MARKETPLACE_OBSERVE, AFTERNIC_MARKETPLACE_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingCreate
                .signed_capabilities(ProviderPlatform::Afternic),
            Some(&[AFTERNIC_MARKETPLACE_OBSERVE, AFTERNIC_MARKETPLACE_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingCreate.qualifications(ProviderPlatform::Spaceship),
            Some(&[SPACESHIP_MARKETPLACE_OBSERVE, SPACESHIP_MARKETPLACE_CREATE][..])
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingCreate
                .signed_capabilities(ProviderPlatform::Spaceship),
            Some(&[SPACESHIP_MARKETPLACE_OBSERVE, SPACESHIP_MARKETPLACE_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingWrite.qualifications(ProviderPlatform::Sedo),
            Some(&[SEDO_MARKETPLACE_OBSERVE, SEDO_MARKETPLACE_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingWrite.signed_capabilities(ProviderPlatform::Sedo),
            Some(&[SEDO_MARKETPLACE_OBSERVE, SEDO_MARKETPLACE_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::DnsZoneProvision.signed_capabilities(ProviderPlatform::Cloudflare),
            Some(&[CLOUDFLARE_DNS_OBSERVE, CLOUDFLARE_DNS_WRITE][..])
        );
        assert!(
            ProviderExecution::RegistrarNameserverWrite
                .qualifications(ProviderPlatform::Cloudflare)
                .is_none()
        );
        assert_eq!(
            ProviderExecution::RegistrarNameserverWrite
                .signed_capabilities(ProviderPlatform::Spaceship),
            Some(&[SPACESHIP_REGISTRAR_OBSERVE, SPACESHIP_REGISTRAR_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::RegistrarNameserverWrite
                .signed_capabilities(ProviderPlatform::Aliyun),
            Some(&[ALIYUN_REGISTRAR_OBSERVE, ALIYUN_REGISTRAR_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::RegistrarNameserverWrite
                .signed_capabilities(ProviderPlatform::Godaddy),
            Some(&[GODADDY_REGISTRAR_OBSERVE, GODADDY_REGISTRAR_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::RegistrarNameserverWrite
                .signed_capabilities(ProviderPlatform::Porkbun),
            Some(&[PORKBUN_REGISTRAR_OBSERVE, PORKBUN_REGISTRAR_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::DnsVerificationTxtWrite
                .signed_capabilities(ProviderPlatform::Porkbun),
            Some(&[PORKBUN_DNS_OBSERVE, PORKBUN_DNS_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::RegistrarNameserverWrite
                .signed_capabilities(ProviderPlatform::Namecheap),
            Some(&[NAMECHEAP_REGISTRAR_OBSERVE, NAMECHEAP_REGISTRAR_WRITE][..])
        );
        assert_eq!(
            ProviderExecution::DnsVerificationTxtWrite
                .signed_capabilities(ProviderPlatform::Namecheap),
            Some(&[NAMECHEAP_DNS_OBSERVE, NAMECHEAP_DNS_WRITE][..])
        );
        assert!(
            ProviderExecution::DnsZoneProvision
                .qualifications(ProviderPlatform::Namecheap)
                .is_none()
        );
        assert_eq!(
            ProviderExecution::MarketplaceListingDelist
                .signed_capabilities(ProviderPlatform::Ename),
            Some(&[ENAME_MARKETPLACE_OBSERVE, ENAME_MARKETPLACE_WRITE][..])
        );
        assert!(
            ProviderExecution::MarketplaceListingCreate
                .qualifications(ProviderPlatform::Ename)
                .is_none()
        );
        assert_eq!(
            ProviderExecution::MarketplacePriceWrite
                .signed_capabilities(ProviderPlatform::TwentyTwoCn),
            Some(
                &[
                    TWENTY_TWO_CN_MARKETPLACE_OBSERVE,
                    TWENTY_TWO_CN_MARKETPLACE_WRITE
                ][..]
            )
        );
        assert!(
            ProviderExecution::MarketplaceListingDelist
                .qualifications(ProviderPlatform::TwentyTwoCn)
                .is_none()
        );
        assert!(
            ProviderExecution::ZoneObserve
                .qualifications(ProviderPlatform::TwentyTwoCn)
                .is_none()
        );
    }

    #[test]
    fn provider_platform_kind_matches_launch_platforms_in_order() {
        for (index, platform) in ProviderPlatform::ALL.iter().enumerate() {
            assert_eq!(*platform as usize, index);
        }
        assert_eq!(
            ProviderPlatform::ALL.map(ProviderPlatform::kind),
            LAUNCH_PLATFORMS
        );
    }

    #[test]
    fn production_register_remains_closed() {
        assert!(!capability_qualified(SPACESHIP_MARKETPLACE_OBSERVE));
    }
}
