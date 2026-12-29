//! Orthogonal Domain & Marketplace capability traits, shared errors, and DTOs (ADR-0036).

use std::fmt;
use std::future::Future;
use std::pin::Pin;

use gooddealer_local_storage::{
    DnsRecordScanItem, DnsZoneScanItem, MarketplaceListingScanItem, MarketplaceListingTermsSpec,
    ProviderAdmission, ProviderExecution, ProviderPlatform, ProviderStoredCredentialBinding,
    RegistrarScanItem,
};

use crate::credentials::ProviderSecret;
use crate::provider_services::admit_provider_execution;

/// Object-safe boxed future type used by `AdapterRegistry` capability trait objects.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Liveness and stale-authority cancellation hook polled before and during network I/O.
pub type AdapterGuard<'a> = dyn FnMut() -> Result<(), AdapterError> + Send + 'a;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdapterError {
    AuthorityStale,
    InputRejected,
    AuthenticationRequired,
    Forbidden,
    NotFound,
    RateLimited { retry_after_seconds: u32 },
    ProviderRejected,
    ProtocolRejected,
    OutcomeUnknown,
    Unavailable,
    OfficialApiAbsent,
    CaptureCancelled,
}

impl AdapterError {
    /// Whether this closed failure represents a transient condition safe to retry with backoff.
    #[must_use]
    pub const fn is_retryable(self) -> bool {
        matches!(
            self,
            Self::RateLimited { .. } | Self::Unavailable | Self::OutcomeUnknown
        )
    }
}

impl fmt::Display for AdapterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AuthorityStale => formatter.write_str("provider_authority_stale"),
            Self::InputRejected => formatter.write_str("provider_input_rejected"),
            Self::AuthenticationRequired => formatter.write_str("provider_authentication_required"),
            Self::Forbidden => formatter.write_str("provider_forbidden"),
            Self::NotFound => formatter.write_str("provider_not_found"),
            Self::RateLimited {
                retry_after_seconds,
            } => write!(formatter, "provider_rate_limited:{retry_after_seconds}"),
            Self::ProviderRejected => formatter.write_str("provider_rejected"),
            Self::ProtocolRejected => formatter.write_str("provider_protocol_rejected"),
            Self::OutcomeUnknown => formatter.write_str("provider_outcome_unknown"),
            Self::Unavailable => formatter.write_str("provider_unavailable"),
            Self::OfficialApiAbsent => formatter.write_str("provider_official_api_absent"),
            Self::CaptureCancelled => formatter.write_str("provider_capture_cancelled"),
        }
    }
}

impl std::error::Error for AdapterError {}

/// Execution authority and connection identity passed into every capability adapter method.
#[derive(Clone, Copy)]
pub struct AdapterContext<'a> {
    pub admission: &'a ProviderAdmission,
    pub expected_binding: Option<&'a ProviderStoredCredentialBinding>,
    pub connection_id: &'a str,
    pub connection_digest: &'a str,
}

impl AdapterContext<'_> {
    /// Verifies that Host authority permits `(platform, execution)` for the exact bound
    /// credential generation before dispatching any network call.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::OfficialApiAbsent`] or [`AdapterError::AuthorityStale`] when
    /// platform admission or binding proof does not match.
    pub fn admit(
        &self,
        platform: ProviderPlatform,
        execution: ProviderExecution,
    ) -> Result<(), AdapterError> {
        admit_provider_execution(platform, execution, self.admission, self.expected_binding)
            .map_err(|_| AdapterError::AuthorityStale)
    }
}

/// Receipt returned after updating authoritative nameservers at a Registrar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NameserverUpdateReceipt {
    pub nameservers: Vec<String>,
    pub provider_request_id: Option<String>,
    pub reconcile_required: bool,
}

/// TXT ownership challenge or verification record payload.
#[derive(Clone, PartialEq, Eq)]
pub struct VerificationTxtSpec {
    pub owner_name_ascii: String,
    pub txt_value: String,
}

impl fmt::Debug for VerificationTxtSpec {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VerificationTxtSpec")
            .field("owner_name_ascii", &self.owner_name_ascii)
            .field("txt_value", &"[REDACTED]")
            .finish()
    }
}

/// Provisioned DNS Zone summary returned by `DnsZoneProvisionAdapter::ensure_zone`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProvisionedDnsZone {
    pub zone_id: String,
    pub domain: String,
    pub zone_status: String,
    pub authoritative_nameservers: Vec<String>,
    pub created_new: bool,
}

/// Normalized DNS record payload for idempotent zone migration (`SwitchDnsProvider`).
#[derive(Clone, PartialEq, Eq)]
pub struct DnsImportRecord {
    pub owner_name_ascii: String,
    pub record_type: String,
    pub content: String,
    pub ttl_seconds: u32,
    pub priority: Option<u16>,
    pub proxied: Option<bool>,
}

impl fmt::Debug for DnsImportRecord {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("DnsImportRecord")
            .field("owner_name_ascii", &self.owner_name_ascii)
            .field("record_type", &self.record_type)
            .field("content", &"[REDACTED]")
            .field("ttl_seconds", &self.ttl_seconds)
            .field("priority", &self.priority)
            .field("proxied", &self.proxied)
            .finish()
    }
}

/// Result count after importing safe records into a newly provisioned DNS zone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DnsImportReceipt {
    pub imported_count: usize,
    pub skipped_count: usize,
}

/// Outcome of a marketplace listing mutation or single-domain observation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketplaceWriteReceipt {
    pub listing_status: String,
    pub currency: Option<String>,
    pub amount: Option<String>,
    pub for_sale: Option<bool>,
    pub fixed_price: Option<bool>,
    pub provider_version_token: String,
    pub external_listing_id: Option<String>,
    pub ownership_challenge_required: bool,
    pub async_reconcile_required: bool,
}

/// Scans account-level domain registrations across registrar platforms.
pub trait RegistrarInventoryAdapter: Send + Sync {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>>;
}

/// Reads and updates registry authoritative nameservers for domains under management.
pub trait RegistrarNameserverAdapter: Send + Sync {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>>;

    fn update_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        nameservers: &'a [String],
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<NameserverUpdateReceipt, AdapterError>>;
}

/// Enumerates hosted DNS zones across DNS platforms.
pub trait DnsZoneInventoryAdapter: Send + Sync {
    fn scan_zones<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsZoneScanItem>, AdapterError>>;
}

/// Reads DNS resource records for one canonical zone.
pub trait DnsRecordReadAdapter: Send + Sync {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>>;
}

/// Reads and creates ownership verification TXT records on managed DNS hosts.
pub trait DnsVerificationTxtAdapter: Send + Sync {
    fn read_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        owner_name_ascii: &'a str,
        external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<VerificationTxtSpec>, AdapterError>>;

    fn create_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        record: &'a VerificationTxtSpec,
        external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<(), AdapterError>>;
}

/// Provisions, imports non-verification records into, reconciles, and cleans up target DNS zones.
pub trait DnsZoneProvisionAdapter: Send + Sync {
    fn ensure_zone<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<ProvisionedDnsZone, AdapterError>>;

    fn import_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        zone_id: &'a str,
        records: &'a [DnsImportRecord],
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<DnsImportReceipt, AdapterError>>;

    fn observe_zone_activation<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<DnsZoneScanItem>, AdapterError>>;

    fn delete_zone<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        zone_id: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<(), AdapterError>>;
}

/// Scans marketplace seller portfolio listings.
pub trait MarketplaceInventoryAdapter: Send + Sync {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>>;
}

/// Executes marketplace listing mutations and single-domain confirmation reads.
pub trait MarketplaceListingWriteAdapter: Send + Sync {
    fn create_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>>;

    fn update_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>>;

    fn reprice_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>>;

    fn delist_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>>;

    fn observe_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<MarketplaceListingScanItem>, AdapterError>>;

    fn reactivate_ownership_review<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>>;
}

/// Fetches ownership verification TXT challenges after listing creation.
pub trait MarketplaceOwnershipChallengeAdapter: Send + Sync {
    fn read_ownership_challenge<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<VerificationTxtSpec>, AdapterError>>;
}

/// Queries authoritatively or via public DNS-over-HTTPS (`DoH`) delegation/TXT records.
pub trait PublicDelegationProbe: Send + Sync {
    fn observe_public_ns<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        platform: ProviderPlatform,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>>;

    fn observe_public_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        platform: ProviderPlatform,
        owner_fqdn: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>>;
}
