//! Private GoodDealer-owned Cloudflare provider protocol.
//!
//! This module is the source of truth for the closed Zone/DNS endpoint set and Provider wire
//! definitions. It grants no generic HTTP, credential, environment, or raw error authority.

use std::{
    collections::HashSet,
    fmt,
    future::Future,
    net::{Ipv4Addr, Ipv6Addr},
    pin::Pin,
    time::Duration,
};

use futures_util::StreamExt;
use gooddealer_local_storage::{
    ProviderAdmission, ProviderExecution, ProviderStoredCredentialBinding,
};
use reqwest::{Client, StatusCode, header};
use serde::Deserialize;
use serde_json::Value;
use zeroize::Zeroizing;

use crate::{
    cloudflare_capture::CloudflareCandidate, cloudflare_keychain::CloudflareCredentialState,
    provider_services::admit_provider_execution,
};

#[path = "cloudflare_registrar.rs"]
mod registrar;
#[path = "cloudflare_registrar_credential.rs"]
mod registrar_credential;
#[path = "cloudflare_verification_txt.rs"]
mod verification_txt;
pub use registrar::{
    CloudflareAccountZoneObservation, CloudflareAccountZonesInventory, CloudflareRegistration,
    CloudflareRegistrationInventory, CloudflareRegistrationStanding,
};
pub use registrar_credential::{
    CloudflareRegistrarCredential, CloudflareRegistrarCredentialError,
    CloudflareRegistrarCredentialGuard, CloudflareRegistrarCredentialPlan,
    load_cloudflare_registrar_credential, publish_cloudflare_registrar_credential,
    purge_cloudflare_registrar_credential,
};
pub use verification_txt::{
    CloudflareVerificationDelegation, CloudflareVerificationTxt, CloudflareVerificationTxtPresence,
};

const API_PREFIX: &str = "/client/v4";
const ORIGIN: &str = "https://api.cloudflare.com";
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_RECORDS: usize = 1024;
const MAX_PAGES_PER_TYPE: u16 = 9;
const MAX_REQUESTS: usize = 37;
const MAX_JSON_DEPTH: usize = 32;
const MAX_JSON_NODES: usize = 65_536;

pub(super) fn admit_cloudflare_execution(
    admission: &ProviderAdmission,
    execution: ProviderExecution,
    expected_binding: Option<&ProviderStoredCredentialBinding>,
) -> Result<(), CloudflareProviderError> {
    admit_provider_execution(
        crate::provider_services::ProviderPlatform::Cloudflare,
        execution,
        admission,
        expected_binding,
    )
    .map_err(|_| CloudflareProviderError::AuthorityStale)
}

/// Closed Cloudflare endpoint set for Zone details and DNS record listing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CloudflareEndpoint {
    ZoneDetails,
    ListDnsRecords {
        record_type: CloudflareRecordType,
        page: u16,
    },
}

impl CloudflareEndpoint {
    pub(super) fn path_and_query(self, zone_id: &str) -> String {
        match self {
            Self::ZoneDetails => format!("{API_PREFIX}/zones/{zone_id}"),
            Self::ListDnsRecords { record_type, page } => format!(
                "{API_PREFIX}/zones/{zone_id}/dns_records?type={}&page={page}&per_page=100&order=name&direction=asc",
                record_type.as_str()
            ),
        }
    }
}

/// A request emitted by the closed Cloudflare Provider client.
///
/// The method and endpoint are not caller supplied. The token is present only in the private
/// Authorization header and never in this type's formatting implementations.
pub(crate) struct CloudflareProviderRequest {
    origin: &'static str,
    operation: CloudflareProviderOperation,
    path: String,
    query: String,
    accept: &'static str,
    authorization: Zeroizing<String>,
}

impl fmt::Debug for CloudflareProviderRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.path.ends_with("/registrar/registrations") {
            return formatter.write_str("CloudflareRegistrarRequest([REDACTED])");
        }
        if self.query.contains("account.id=") {
            return formatter.write_str("CloudflareAccountZonesRequest([REDACTED])");
        }
        formatter
            .debug_struct("CloudflareProviderRequest")
            .field("origin", &self.origin)
            .field("method", &self.operation.method())
            .field("path", &self.path)
            .field("query", &self.query)
            .field("accept", &self.accept)
            .field("authorization", &"[REDACTED]")
            .finish()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CloudflareProviderMethod {
    Get,
    Post,
}

enum CloudflareProviderOperation {
    Get,
    CreateVerificationTxt(Zeroizing<Vec<u8>>),
}

impl CloudflareProviderOperation {
    const fn method(&self) -> CloudflareProviderMethod {
        match self {
            Self::Get => CloudflareProviderMethod::Get,
            Self::CreateVerificationTxt(_) => CloudflareProviderMethod::Post,
        }
    }
}

impl CloudflareProviderRequest {
    #[cfg(test)]
    #[must_use]
    pub(crate) const fn origin(&self) -> &'static str {
        self.origin
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) const fn method(&self) -> CloudflareProviderMethod {
        self.operation.method()
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) fn path(&self) -> &str {
        &self.path
    }

    /// Returns the bearer value for the transport implementation. Callers must not persist or
    /// format this value; the production transport consumes it immediately.
    pub(crate) fn authorization(&self) -> &str {
        &self.authorization
    }
}

#[derive(Clone)]
pub(crate) struct CloudflareProviderResponse {
    pub(crate) status: u16,
    pub(crate) content_type: Option<String>,
    pub(crate) body: Vec<u8>,
}

pub(crate) trait CloudflareProviderTransport: Send + Sync {
    fn execute<'a>(
        &'a mut self,
        request: CloudflareProviderRequest,
        guard: &'a mut CloudflareProviderGuard<'a>,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<CloudflareProviderResponse, CloudflareProviderError>>
                + Send
                + 'a,
        >,
    >;

    fn execute_concurrent<'a>(
        &'a self,
        request: CloudflareProviderRequest,
        check_guard: &'a (dyn Fn() -> Result<(), CloudflareProviderError> + Send + Sync),
    ) -> Pin<
        Box<
            dyn Future<Output = Result<CloudflareProviderResponse, CloudflareProviderError>>
                + Send
                + 'a,
        >,
    >;
}

/// Cloudflare Zone/DNS client with fixed endpoints and verification TXT creation.
///
/// Provider transport and wire types are deliberately not part of the crate's public API:
///
/// ```compile_fail
/// use gooddealer_secure_host_core::{
///     CloudflareProviderMethod, CloudflareProviderRequest, CloudflareProviderResponse,
///     CloudflareProviderTransport,
/// };
/// ```
pub struct CloudflareProviderClient {
    transport: Box<dyn CloudflareProviderTransport>,
}

/// Host authority/deadline check injected by the owning runtime.
///
/// The callback is deliberately synchronous and non-secret: it is evaluated immediately before
/// and after every provider await, so a revoked or expired Host cannot publish a late result.
pub type CloudflareProviderGuard<'a> =
    dyn FnMut() -> Result<(), CloudflareProviderError> + Send + 'a;

/// Borrowed Host-owned identity for one stored-credential observation.
pub trait CloudflareCredentialObservationPlan {
    fn connection_incarnation(&self) -> &str;
    fn connection_digest(&self) -> &str;
    fn generation(&self) -> u64;
    fn scope_digest(&self) -> &str;
    fn zone_digest(&self) -> &str;
    fn public_proof(&self) -> &str;
}

impl CloudflareProviderClient {
    #[must_use]
    pub fn production() -> Self {
        Self {
            transport: Box::new(CloudflareProductionTransport::new()),
        }
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_transport(transport: impl CloudflareProviderTransport + 'static) -> Self {
        Self {
            transport: Box::new(transport),
        }
    }

    /// Reads the selected Zone and all supported DNS records.
    ///
    /// # Errors
    ///
    /// Returns a closed classification when input, transport, status, size, pagination, JSON, or
    /// Provider field validation fails. Provider bodies and credentials are never attached.
    async fn observe(
        &mut self,
        zone_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareProviderObservation, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        guard()?;
        if !is_lower_hex_id(zone_id) || token.is_empty() || token.len() > 4096 {
            return Err(CloudflareProviderError::InvalidInput);
        }
        guard()?;
        let zone = self
            .request_zone(
                zone_id,
                token,
                ProviderExecution::DnsObserve,
                admission,
                expected_binding,
                guard,
            )
            .await?;
        guard()?;
        let mut records = Vec::new();
        let mut identities = HashSet::new();
        let mut requests = 1usize;
        for record_type in CloudflareRecordType::ALL {
            let mut page = 1u16;
            let mut expected_total = None;
            loop {
                if requests >= MAX_REQUESTS {
                    return Err(CloudflareProviderError::ResponseLimit);
                }
                guard()?;
                let envelope = self
                    .request_records(
                        zone_id,
                        token,
                        record_type,
                        page,
                        ProviderExecution::DnsObserve,
                        admission,
                        expected_binding,
                        guard,
                    )
                    .await?;
                guard()?;
                requests += 1;
                validate_page(&envelope, page, expected_total)?;
                expected_total = Some(envelope.result_info.total_count);
                for raw in envelope.result {
                    if records.len() >= MAX_RECORDS {
                        return Err(CloudflareProviderError::ResponseLimit);
                    }
                    let record = validate_record(raw, record_type, &zone.name)?;
                    if !identities.insert((record.id.clone(), record.record_type)) {
                        return Err(CloudflareProviderError::InvalidResponse);
                    }
                    records.push(record);
                }
                if page >= envelope.result_info.total_pages {
                    break;
                }
                page = page
                    .checked_add(1)
                    .ok_or(CloudflareProviderError::ResponseLimit)?;
            }
        }
        records.sort_by(|a, b| {
            (a.name.as_bytes(), a.record_type, a.id.as_bytes()).cmp(&(
                b.name.as_bytes(),
                b.record_type,
                b.id.as_bytes(),
            ))
        });
        Ok(CloudflareProviderObservation { zone, records })
    }

    /// Observes a candidate while checking the Host authority/deadline around every await.
    ///
    /// # Errors
    ///
    /// Returns a closed classification when Host authority, transport, pagination, or Provider
    /// validation fails. Provider bodies and credentials are never attached.
    pub async fn observe_candidate_guarded(
        &mut self,
        candidate: &CloudflareCandidate,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareProviderObservation, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        self.observe(
            candidate.zone_id(),
            candidate.token(),
            admission,
            expected_binding,
            guard,
        )
        .await
    }

    /// Loads and observes a credential with an injected Host authority/deadline guard.
    ///
    /// # Errors
    ///
    /// Returns a closed classification when Host authority, credential custody, transport,
    /// pagination, or Provider validation fails.
    pub async fn observe_stored_credential_guarded<Plan>(
        &mut self,
        plan: &Plan,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareProviderObservation, CloudflareProviderError>
    where
        Plan: CloudflareCredentialObservationPlan + ?Sized,
    {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        let credential = load_observation_credential(plan, guard)?;
        let token = credential
            .token()
            .ok_or(CloudflareProviderError::InvalidInput)?;
        self.observe(
            credential.zone_id(),
            token,
            admission,
            expected_binding,
            guard,
        )
        .await
    }

    async fn request_zone(
        &mut self,
        zone_id: &str,
        token: &str,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareProviderZone, CloudflareProviderError> {
        let zone = self
            .request_raw_zone::<Value>(zone_id, token, execution, admission, expected_binding, guard)
            .await?;
        project_zone(zone)
    }

    async fn request_raw_zone<Account: for<'de> Deserialize<'de>>(
        &mut self,
        zone_id: &str,
        token: &str,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<RawZone<Account>, CloudflareProviderError> {
        guard()?;
        let body = self
            .request(
                CloudflareEndpoint::ZoneDetails,
                zone_id,
                token,
                execution,
                admission,
                expected_binding,
                guard,
            )
            .await?;
        guard()?;
        let envelope: ZoneEnvelope<Account> = parse_bounded_json(&body)?;
        if !envelope.success
            || !envelope.errors.is_empty()
            || !envelope.result.id.eq_ignore_ascii_case(zone_id)
        {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        let _ = &envelope.messages;
        Ok(envelope.result)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare request"
    )]
    async fn request_records(
        &mut self,
        zone_id: &str,
        token: &str,
        record_type: CloudflareRecordType,
        page: u16,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<RecordsEnvelope, CloudflareProviderError> {
        guard()?;
        let body = self
            .request(
                CloudflareEndpoint::ListDnsRecords { record_type, page },
                zone_id,
                token,
                execution,
                admission,
                expected_binding,
                guard,
            )
            .await?;
        guard()?;
        parse_bounded_json(&body)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare request"
    )]
    async fn request(
        &mut self,
        endpoint: CloudflareEndpoint,
        zone_id: &str,
        token: &str,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<Vec<u8>, CloudflareProviderError> {
        let path_and_query = endpoint.path_and_query(zone_id);
        let (path, query) = path_and_query
            .split_once('?')
            .map_or((path_and_query.as_str(), ""), |(p, q)| (p, q));
        self.request_at_provider(
            path,
            query,
            token,
            execution,
            admission,
            expected_binding,
            guard,
        )
        .await
    }

    fn build_get_request(path: &str, query: &str, token: &str) -> CloudflareProviderRequest {
        CloudflareProviderRequest {
            origin: ORIGIN,
            operation: CloudflareProviderOperation::Get,
            path: path.to_owned(),
            query: query.to_owned(),
            accept: "application/json",
            authorization: Zeroizing::new(format!("Bearer {token}")),
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare request"
    )]
    async fn request_at_provider(
        &mut self,
        path: &str,
        query: &str,
        token: &str,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<Vec<u8>, CloudflareProviderError> {
        guard()?;
        admit_cloudflare_execution(admission, execution, expected_binding)?;
        let response = self
            .transport
            .execute(Self::build_get_request(path, query, token), guard)
            .await?;
        guard()?;
        checked_response(response)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare request"
    )]
    pub(crate) async fn request_at_provider_concurrent(
        &self,
        path: &str,
        query: &str,
        token: &str,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        check_guard: &(dyn Fn() -> Result<(), CloudflareProviderError> + Send + Sync),
    ) -> Result<Vec<u8>, CloudflareProviderError> {
        check_guard()?;
        admit_cloudflare_execution(admission, execution, expected_binding)?;
        let response = self
            .transport
            .execute_concurrent(Self::build_get_request(path, query, token), check_guard)
            .await?;
        check_guard()?;
        checked_response(response)
    }
}

fn load_observation_credential(
    plan: &(impl CloudflareCredentialObservationPlan + ?Sized),
    guard: &mut CloudflareProviderGuard<'_>,
) -> Result<crate::cloudflare_keychain::CloudflareCredentialEnvelope, CloudflareProviderError> {
    guard()?;
    let credential = crate::cloudflare_keychain::load(plan.connection_digest())
        .map_err(|_| CloudflareProviderError::InvalidInput)?
        .ok_or(CloudflareProviderError::InvalidInput)?;
    if credential.state() != CloudflareCredentialState::Active
        || credential.connection_incarnation() != plan.connection_incarnation()
        || credential.connection_digest() != plan.connection_digest()
        || credential.generation() != plan.generation()
        || credential.scope_digest() != plan.scope_digest()
        || credential.zone_digest() != plan.zone_digest()
        || credential.public_proof() != plan.public_proof()
    {
        return Err(CloudflareProviderError::InvalidInput);
    }
    guard()?;
    Ok(credential)
}

pub(super) fn project_zone<Account>(
    zone: RawZone<Account>,
) -> Result<CloudflareProviderZone, CloudflareProviderError> {
    let id = zone.id.to_ascii_lowercase();
    let name = zone.name.to_ascii_lowercase();
    if name.is_empty() || name.len() > 253 || name.ends_with('.') {
        return Err(CloudflareProviderError::InvalidResponse);
    }
    let status = match zone.status.as_str() {
        "active" => CloudflareProviderZoneStatus::Active,
        "pending" | "initializing" => CloudflareProviderZoneStatus::Pending,
        _ => return Err(CloudflareProviderError::InvalidResponse),
    };
    let mut authoritative_nameservers = Vec::new();
    if let Some(names) = zone.name_servers {
        if names.len() > 32 {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        for value in names {
            let lower = value.to_ascii_lowercase();
            let Some(fqdn) = normalize_fqdn(&lower) else {
                return Err(CloudflareProviderError::InvalidResponse);
            };
            authoritative_nameservers.push(fqdn);
        }
    }
    authoritative_nameservers.sort();
    authoritative_nameservers.dedup();
    Ok(CloudflareProviderZone {
        id,
        name,
        status,
        authoritative_nameservers,
    })
}

fn cloudflare_error_codes(body: &[u8]) -> Vec<u64> {
    #[derive(Deserialize)]
    struct ErrorChain {
        code: Option<u64>,
    }
    #[derive(Deserialize)]
    struct ErrorItem {
        code: Option<u64>,
        #[serde(default)]
        error_chain: Vec<ErrorChain>,
    }
    #[derive(Deserialize)]
    struct ErrorEnvelope {
        #[serde(default)]
        errors: Vec<ErrorItem>,
    }
    let Ok(parsed) = serde_json::from_slice::<ErrorEnvelope>(body) else {
        return Vec::new();
    };
    let mut codes = Vec::new();
    for item in parsed.errors {
        if let Some(code) = item.code {
            codes.push(code);
        }
        for inner in item.error_chain {
            if let Some(code) = inner.code {
                codes.push(code);
            }
        }
    }
    codes
}

fn is_cloudflare_auth_400(codes: &[u64]) -> bool {
    const AUTH_CODES: [u64; 6] = [6003, 6111, 9103, 9106, 9109, 10_000];
    codes.iter().any(|code| AUTH_CODES.contains(code))
}

fn checked_response(
    response: CloudflareProviderResponse,
) -> Result<Vec<u8>, CloudflareProviderError> {
    if response.body.len() > MAX_RESPONSE_BYTES {
        return Err(CloudflareProviderError::ResponseLimit);
    }
    match StatusCode::from_u16(response.status) {
        Ok(StatusCode::OK)
            if response
                .content_type
                .as_deref()
                .is_some_and(is_json_content_type) =>
        {
            Ok(response.body)
        }
        Ok(StatusCode::OK) => Err(CloudflareProviderError::Deterministic),
        // RFC 9110 defines these two as authentication and authorization refusals. Cloudflare's
        // documentation does not say which one an invalid token and which a missing
        // permission produces (ADR-0027 fact snapshot), so they stay one credential refusal.
        Ok(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) => {
            Err(CloudflareProviderError::CredentialRefused)
        }
        Ok(StatusCode::BAD_REQUEST) => {
            if is_cloudflare_auth_400(&cloudflare_error_codes(&response.body)) {
                Err(CloudflareProviderError::CredentialRefused)
            } else {
                Err(CloudflareProviderError::Deterministic)
            }
        }
        Ok(StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_EARLY | StatusCode::TOO_MANY_REQUESTS) => {
            Err(CloudflareProviderError::Retryable)
        }
        Ok(status) if status.is_server_error() => Err(CloudflareProviderError::Retryable),
        Ok(_) => Err(CloudflareProviderError::Deterministic),
        Err(_) => Err(CloudflareProviderError::InvalidResponse),
    }
}

/// DNS record kinds supported by the fixed Provider reader.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CloudflareRecordType {
    A,
    AAAA,
    CNAME,
    TXT,
}

impl CloudflareRecordType {
    const ALL: [Self; 4] = [Self::A, Self::AAAA, Self::CNAME, Self::TXT];

    const fn as_str(self) -> &'static str {
        match self {
            Self::A => "A",
            Self::AAAA => "AAAA",
            Self::CNAME => "CNAME",
            Self::TXT => "TXT",
        }
    }
}

impl fmt::Debug for CloudflareRecordType {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloudflareProviderZoneStatus {
    Active,
    Pending,
}

#[derive(Clone, PartialEq, Eq)]
pub struct CloudflareProviderZone {
    pub id: String,
    pub name: String,
    pub status: CloudflareProviderZoneStatus,
    pub authoritative_nameservers: Vec<String>,
}

impl fmt::Debug for CloudflareProviderZone {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareProviderZone([REDACTED])")
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct CloudflareProviderRecord {
    pub id: String,
    pub name: String,
    pub record_type: CloudflareRecordType,
    pub content: String,
    pub ttl: u32,
    pub proxied: bool,
    pub modified_on: String,
}

impl fmt::Debug for CloudflareProviderRecord {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareProviderRecord([REDACTED])")
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct CloudflareProviderObservation {
    pub zone: CloudflareProviderZone,
    pub records: Vec<CloudflareProviderRecord>,
}

impl fmt::Debug for CloudflareProviderObservation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareProviderObservation([REDACTED])")
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CloudflareProviderError {
    AuthorityStale,
    InvalidInput,
    InvalidResponse,
    ResponseLimit,
    Retryable,
    /// 401 or 403: the credential was refused.
    CredentialRefused,
    Deterministic,
    Transport,
}

impl fmt::Debug for CloudflareProviderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::AuthorityStale => "AuthorityStale",
            Self::InvalidInput => "InvalidInput",
            Self::InvalidResponse => "InvalidResponse",
            Self::ResponseLimit => "ResponseLimit",
            Self::Retryable => "Retryable",
            Self::CredentialRefused => "CredentialRefused",
            Self::Deterministic => "Deterministic",
            Self::Transport => "Transport",
        })
    }
}
impl fmt::Display for CloudflareProviderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("cloudflare provider request failed")
    }
}
impl std::error::Error for CloudflareProviderError {}

impl CloudflareProviderError {
    #[must_use]
    pub const fn is_retryable(self) -> bool {
        matches!(self, Self::Retryable | Self::Transport)
    }
}

struct CloudflareProductionTransport {
    client: Option<Client>,
}
impl CloudflareProductionTransport {
    fn new() -> Self {
        Self {
            client: Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(30))
                .build()
                .ok(),
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "shared pagination invariant check parameterizes per_page, max_total, and max_pages across zone and DNS endpoints"
)]
pub(super) fn validate_page_info(
    success: bool,
    errors_empty: bool,
    info: &ResultInfo,
    result_len: usize,
    page: u16,
    expected_per_page: u16,
    max_total: usize,
    max_pages: u16,
    expected_total: Option<usize>,
) -> Result<(), CloudflareProviderError> {
    if !success
        || !errors_empty
        || info.page != page
        || info.per_page != expected_per_page
        || info.count != result_len
        || info.count > usize::from(expected_per_page)
        || info.total_count > max_total
        || info.total_pages > max_pages
        || expected_total.is_some_and(|total| total != info.total_count)
    {
        return Err(CloudflareProviderError::InvalidResponse);
    }
    if info.total_count == 0 {
        if page != 1 || info.count != 0 || info.total_pages > 1 {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        return Ok(());
    }
    if info.total_pages == 0
        || page > info.total_pages
        || (page < info.total_pages && info.count != usize::from(expected_per_page))
        || (page == info.total_pages
            && info.total_count
                != (usize::from(page - 1) * usize::from(expected_per_page) + info.count))
    {
        return Err(CloudflareProviderError::InvalidResponse);
    }
    Ok(())
}

fn validate_page(
    envelope: &RecordsEnvelope,
    page: u16,
    expected_total: Option<usize>,
) -> Result<(), CloudflareProviderError> {
    let _ = &envelope.messages;
    validate_page_info(
        envelope.success,
        envelope.errors.is_empty(),
        &envelope.result_info,
        envelope.result.len(),
        page,
        100,
        MAX_RECORDS,
        MAX_PAGES_PER_TYPE,
        expected_total,
    )
}

pub(super) fn validate_record(
    raw: RawRecord,
    expected_type: CloudflareRecordType,
    zone_name: &str,
) -> Result<CloudflareProviderRecord, CloudflareProviderError> {
    let id = raw.id.to_ascii_lowercase();
    let name = raw.name.to_ascii_lowercase();
    if !is_lower_hex_id(&id)
        || raw.record_type != expected_type.as_str()
        || raw.ttl == 0
        || raw.ttl > 2_147_483_647
        || raw.content.len() > 4096
        || name.is_empty()
        || name.len() > 253
        || name.ends_with('.')
    {
        return Err(CloudflareProviderError::InvalidResponse);
    }
    if name != zone_name
        && !name
            .strip_suffix(zone_name)
            .is_some_and(|prefix| prefix.ends_with('.') && prefix.len() > 1)
    {
        return Err(CloudflareProviderError::InvalidResponse);
    }
    let content = match expected_type {
        CloudflareRecordType::A => {
            if raw
                .content
                .parse::<Ipv4Addr>()
                .is_ok_and(|v| v.to_string() == raw.content)
            {
                Some(raw.content)
            } else {
                None
            }
        }
        CloudflareRecordType::AAAA => raw.content.parse::<Ipv6Addr>().ok().map(|v| v.to_string()),
        CloudflareRecordType::CNAME => {
            let trimmed = raw
                .content
                .strip_suffix('.')
                .unwrap_or(&raw.content)
                .to_ascii_lowercase();
            normalize_fqdn(&trimmed)
        }
        CloudflareRecordType::TXT => {
            if raw.content.chars().any(is_control_or_format) {
                None
            } else {
                Some(raw.content)
            }
        }
    };
    if content.is_none() || (expected_type == CloudflareRecordType::TXT && raw.proxied) {
        return Err(CloudflareProviderError::InvalidResponse);
    }
    let modified_on =
        canonicalize_timestamp(&raw.modified_on).ok_or(CloudflareProviderError::InvalidResponse)?;
    Ok(CloudflareProviderRecord {
        id,
        name,
        record_type: expected_type,
        content: content.unwrap_or_default(),
        ttl: raw.ttl,
        proxied: raw.proxied,
        modified_on,
    })
}

fn parse_bounded_json<T: for<'de> Deserialize<'de>>(
    body: &[u8],
) -> Result<T, CloudflareProviderError> {
    let value: Value =
        serde_json::from_slice(body).map_err(|_| CloudflareProviderError::InvalidResponse)?;
    let mut stack = vec![(&value, 1usize)];
    let mut nodes = 0usize;
    while let Some((node, depth)) = stack.pop() {
        nodes += 1;
        if nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH {
            return Err(CloudflareProviderError::ResponseLimit);
        }
        match node {
            Value::Array(values) => stack.extend(values.iter().map(|v| (v, depth + 1))),
            Value::Object(values) => stack.extend(values.values().map(|v| (v, depth + 1))),
            _ => {}
        }
    }
    // Deserialize the original bytes so duplicate fields cannot select a different scope.
    serde_json::from_slice(body).map_err(|_| CloudflareProviderError::InvalidResponse)
}

fn is_lower_hex_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn normalize_fqdn(value: &str) -> Option<String> {
    if value.is_empty()
        || value.len() > 253
        || value.ends_with('.')
        || !value.contains('.')
        || value.bytes().any(|byte| byte.is_ascii_uppercase())
    {
        return None;
    }
    value
        .split('.')
        .all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        })
        .then(|| value.to_owned())
}

fn is_control_or_format(character: char) -> bool {
    character.is_control()
        || matches!(character as u32, 0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x180E | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB | 0x110BD | 0x110CD | 0x13430..=0x1343F | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

fn is_json_content_type(value: &str) -> bool {
    let mut parts = value.split(';').map(str::trim);
    if !parts
        .next()
        .is_some_and(|media_type| media_type.eq_ignore_ascii_case("application/json"))
    {
        return false;
    }
    match (parts.next(), parts.next()) {
        (None, None) => true,
        (Some(parameter), None) => parameter.eq_ignore_ascii_case("charset=utf-8"),
        _ => false,
    }
}

fn canonicalize_timestamp(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() < 20 || bytes.last() != Some(&b'Z') {
        return None;
    }
    let shape = bytes.get(4) == Some(&b'-')
        && bytes.get(7) == Some(&b'-')
        && bytes.get(10) == Some(&b'T')
        && bytes.get(13) == Some(&b':')
        && bytes.get(16) == Some(&b':')
        && bytes[..4]
            .iter()
            .chain(&bytes[5..7])
            .chain(&bytes[8..10])
            .chain(&bytes[11..13])
            .chain(&bytes[14..16])
            .chain(&bytes[17..19])
            .all(u8::is_ascii_digit)
        && (bytes.len() == 20
            || (bytes[19] == b'.'
                && (1..=9).contains(&(bytes.len() - 21))
                && bytes[20..bytes.len() - 1].iter().all(u8::is_ascii_digit)
                && bytes.len() > 21));
    if !shape {
        return None;
    }
    let parse = |range: std::ops::Range<usize>| {
        std::str::from_utf8(&bytes[range]).ok()?.parse::<u32>().ok()
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        parse(0..4),
        parse(5..7),
        parse(8..10),
        parse(11..13),
        parse(14..16),
        parse(17..19),
    ) else {
        return None;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return None,
    };
    if !(1..=max_day).contains(&day) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let milliseconds = if bytes.len() == 20 {
        "000".to_owned()
    } else {
        let fraction = &value[20..value.len() - 1];
        format!("{fraction:0<3}").chars().take(3).collect()
    };
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{milliseconds}Z"
    ))
}
impl CloudflareProductionTransport {
    async fn send_cloudflare_http<F>(
        &self,
        request: CloudflareProviderRequest,
        mut check_guard: F,
    ) -> Result<CloudflareProviderResponse, CloudflareProviderError>
    where
        F: FnMut() -> Result<(), CloudflareProviderError> + Send,
    {
        check_guard()?;
        let client = self
            .client
            .as_ref()
            .ok_or(CloudflareProviderError::Transport)?;
        let url = if request.query.is_empty() {
            format!("{}{}", request.origin, request.path)
        } else {
            format!("{}{}?{}", request.origin, request.path, request.query)
        };
        let mut auth = header::HeaderValue::from_str(request.authorization())
            .map_err(|_| CloudflareProviderError::Transport)?;
        auth.set_sensitive(true);
        let request_builder = match request.operation {
            CloudflareProviderOperation::Get => client.get(url),
            CloudflareProviderOperation::CreateVerificationTxt(mut body) => client
                .post(url)
                .header(header::CONTENT_TYPE, "application/json")
                .body(std::mem::take(&mut *body)),
        };
        let response = request_builder
            .header(header::AUTHORIZATION, auth)
            .header(header::ACCEPT, request.accept)
            .send()
            .await
            .map_err(|_| CloudflareProviderError::Transport)?;
        check_guard()?;
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let mut body = Vec::new();
        let mut stream = response.bytes_stream();
        loop {
            check_guard()?;
            let next = stream.next().await;
            check_guard()?;
            let Some(chunk) = next else {
                break;
            };
            let chunk = chunk
                .map_err(|_| CloudflareProviderError::Transport)?;
            if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                return Err(CloudflareProviderError::ResponseLimit);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(CloudflareProviderResponse {
            status,
            content_type,
            body,
        })
    }
}

impl CloudflareProviderTransport for CloudflareProductionTransport {
    fn execute<'a>(
        &'a mut self,
        request: CloudflareProviderRequest,
        guard: &'a mut CloudflareProviderGuard<'a>,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<CloudflareProviderResponse, CloudflareProviderError>>
                + Send
                + 'a,
        >,
    > {
        Box::pin(async move { self.send_cloudflare_http(request, guard).await })
    }

    fn execute_concurrent<'a>(
        &'a self,
        request: CloudflareProviderRequest,
        check_guard: &'a (dyn Fn() -> Result<(), CloudflareProviderError> + Send + Sync),
    ) -> Pin<
        Box<
            dyn Future<Output = Result<CloudflareProviderResponse, CloudflareProviderError>>
                + Send
                + 'a,
        >,
    > {
        Box::pin(async move { self.send_cloudflare_http(request, check_guard).await })
    }
}

/// Strict `GoodDealer` projection of Cloudflare's success envelope.
#[derive(Deserialize)]
pub(crate) struct ZoneEnvelope<Account = Value> {
    pub(crate) success: bool,
    pub(crate) result: RawZone<Account>,
    #[serde(default)]
    pub(crate) errors: Vec<Value>,
    #[serde(default)]
    pub(crate) messages: Vec<Value>,
}

/// Zone fields used by v1 plus named Provider fields returned in the same object.
/// Unknown additive provider fields are ignored and discarded within Native.
#[derive(Deserialize)]
pub(crate) struct RawZone<Account = Value> {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) status: String,
    pub(super) account: Option<Account>,
    #[serde(default, rename = "activated_on")]
    _activated_on: Option<Value>,
    #[serde(default, rename = "betas")]
    _betas: Option<Value>,
    #[serde(default, rename = "cname_suffix")]
    _cname_suffix: Option<Value>,
    #[serde(default, rename = "created_on")]
    _created_on: Option<Value>,
    #[serde(default, rename = "deactivation_reason")]
    _deactivation_reason: Option<Value>,
    #[serde(default, rename = "development_mode")]
    _development_mode: Option<Value>,
    #[serde(default, rename = "host")]
    _host: Option<Value>,
    #[serde(default, rename = "meta")]
    _meta: Option<Value>,
    #[serde(default, rename = "modified_on")]
    _modified_on: Option<Value>,
    #[serde(default)]
    name_servers: Option<Vec<String>>,
    #[serde(default, rename = "original_dnshost")]
    _original_dnshost: Option<Value>,
    #[serde(default, rename = "original_name_servers")]
    _original_name_servers: Option<Value>,
    #[serde(default, rename = "original_registrar")]
    _original_registrar: Option<Value>,
    #[serde(default, rename = "owner")]
    _owner: Option<Value>,
    #[serde(default, rename = "paused")]
    _paused: Option<Value>,
    #[serde(default, rename = "permissions")]
    _permissions: Option<Value>,
    #[serde(default, rename = "plan")]
    _plan: Option<Value>,
    #[serde(default, rename = "plan_pending")]
    _plan_pending: Option<Value>,
    #[serde(default, rename = "tenant")]
    _tenant: Option<Value>,
    #[serde(default, rename = "tenant_unit")]
    _tenant_unit: Option<Value>,
    #[serde(default, rename = "type")]
    _zone_type: Option<Value>,
    #[serde(default, rename = "vanity_name_servers")]
    _vanity_name_servers: Option<Value>,
    #[serde(default, rename = "verification_key")]
    _verification_key: Option<Value>,
}

#[derive(Deserialize)]
pub(crate) struct RecordsEnvelope {
    pub(crate) success: bool,
    pub(crate) result: Vec<RawRecord>,
    pub(crate) result_info: ResultInfo,
    #[serde(default)]
    pub(crate) errors: Vec<Value>,
    #[serde(default)]
    pub(crate) messages: Vec<Value>,
}

#[derive(Deserialize)]
pub(crate) struct ResultInfo {
    pub(crate) page: u16,
    pub(crate) per_page: u16,
    pub(crate) count: usize,
    pub(crate) total_count: usize,
    pub(crate) total_pages: u16,
}

/// DNS record payloads do not carry a trusted Zone binding. `GoodDealer` binds each record to the
/// selected Zone through the fixed endpoint context and an apex-or-subdomain FQDN check.
#[derive(Deserialize)]
pub(crate) struct RawRecord {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(rename = "type")]
    pub(crate) record_type: String,
    pub(crate) content: String,
    pub(crate) ttl: u32,
    pub(crate) proxied: bool,
    pub(crate) modified_on: String,
    #[serde(default, rename = "comment")]
    _comment: Option<Value>,
    #[serde(default, rename = "comment_modified_on")]
    _comment_modified_on: Option<Value>,
    #[serde(default, rename = "created_on")]
    _created_on: Option<Value>,
    #[serde(default, rename = "meta")]
    _meta: Option<Value>,
    #[serde(default, rename = "priority")]
    _priority: Option<Value>,
    #[serde(default, rename = "proxiable")]
    _proxiable: Option<Value>,
    #[serde(default, rename = "settings")]
    _settings: Option<Value>,
    #[serde(default, rename = "tags")]
    _tags: Option<Value>,
    #[serde(default, rename = "tags_modified_on")]
    _tags_modified_on: Option<Value>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use gooddealer_local_storage::ProviderPlatform;
    use std::sync::{Arc, Mutex};
    use tokio::runtime::Builder;

    fn runtime() -> tokio::runtime::Runtime {
        Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
    }

    #[test]
    fn endpoint_specs_match_cloudflare_v4_paths() {
        let zone_id = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            CloudflareEndpoint::ZoneDetails.path_and_query(zone_id),
            format!("/client/v4/zones/{zone_id}")
        );
        assert_eq!(
            CloudflareEndpoint::ListDnsRecords {
                record_type: CloudflareRecordType::TXT,
                page: 7,
            }
            .path_and_query(zone_id),
            format!(
                "/client/v4/zones/{zone_id}/dns_records?type=TXT&page=7&per_page=100&order=name&direction=asc"
            )
        );
    }

    struct ScriptTransport {
        responses: Mutex<Vec<CloudflareProviderResponse>>,
        requests: Arc<Mutex<Vec<CloudflareProviderRequest>>>,
    }

    impl CloudflareProviderTransport for ScriptTransport {
        fn execute<'a>(
            &'a mut self,
            request: CloudflareProviderRequest,
            _guard: &'a mut CloudflareProviderGuard<'a>,
        ) -> Pin<
            Box<
                dyn Future<Output = Result<CloudflareProviderResponse, CloudflareProviderError>>
                    + Send
                    + 'a,
            >,
        > {
            self.requests.lock().expect("lock").push(request);
            let response = self.responses.lock().expect("lock").remove(0);
            Box::pin(async move { Ok(response) })
        }

        fn execute_concurrent<'a>(
            &'a self,
            request: CloudflareProviderRequest,
            check_guard: &'a (dyn Fn() -> Result<(), CloudflareProviderError> + Send + Sync),
        ) -> Pin<
            Box<
                dyn Future<Output = Result<CloudflareProviderResponse, CloudflareProviderError>>
                    + Send
                    + 'a,
            >,
        > {
            let guard_result = check_guard();
            self.requests.lock().expect("lock").push(request);
            let response = self.responses.lock().expect("lock").remove(0);
            Box::pin(async move {
                guard_result?;
                Ok(response)
            })
        }
    }

    fn zone_body() -> Vec<u8> {
        br#"{"success":true,"result":{"id":"0123456789abcdef0123456789abcdef","name":"example.com","status":"active"},"errors":[],"messages":[]}"#.to_vec()
    }

    const ZONE_ID: &str = "0123456789abcdef0123456789abcdef";
    const ACCOUNT_ID: &str = "fedcba9876543210fedcba9876543210";
    const REGISTRAR_CONNECTION: &str = "fixture-registrar-connection";

    fn registrar_zone_body(account: &str) -> Vec<u8> {
        format!(r#"{{"success":true,"result":{{"id":"{ZONE_ID}","name":"example.com","status":"active","account":{account}}},"errors":[],"messages":[]}}"#).into_bytes()
    }

    fn registrar_registration(domain: &str) -> Value {
        serde_json::json!({
            "domain_name": domain,
            "created_at": "2025-07-02T00:00:00Z",
            "expires_at": "2026-07-02T00:00:00Z",
            "auto_renew": true,
            "locked": false,
            "privacy_mode": "redaction",
            "status": "active",
        })
    }

    fn registrar_page(registrations: &[Value], cursor: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "success": true,
            "result": registrations,
            "errors": [],
            "messages": [],
            "result_info": {"count": registrations.len(), "cursor": cursor, "per_page": 25},
        }))
        .expect("page JSON")
    }

    fn registrar_client(
        account: &str,
        pages: Vec<Vec<u8>>,
    ) -> (
        CloudflareProviderClient,
        Arc<Mutex<Vec<CloudflareProviderRequest>>>,
    ) {
        registrar_response_client(std::iter::once(registrar_zone_body(account)).chain(pages))
    }

    fn registrar_response_client(
        pages: impl IntoIterator<Item = Vec<u8>>,
    ) -> (
        CloudflareProviderClient,
        Arc<Mutex<Vec<CloudflareProviderRequest>>>,
    ) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let responses = pages
            .into_iter()
            .map(|body| CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body,
            })
            .collect();
        let client = CloudflareProviderClient::with_transport(ScriptTransport {
            requests: Arc::clone(&requests),
            responses: Mutex::new(responses),
        });
        (client, requests)
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "end-to-end verification TXT claim and readback scenario"
    )]
    fn cloudflare_verification_txt_claimed_post_and_get_have_distinct_effects() {
        let account_value = "fixture-challenge";
        let record =
            CloudflareVerificationTxt::new("example.com", "_proof", account_value).unwrap();
        let nameservers = [
            "one.ns.example.com".to_owned(),
            "two.ns.example.com".to_owned(),
        ];
        let zone = serde_json::json!({
            "success": true,
            "result": {"id": ZONE_ID, "name": "example.com", "status": "active", "name_servers": nameservers},
            "errors": [],
            "messages": [],
        });
        let observed = serde_json::json!({
            "id": ACCOUNT_ID,
            "name": "_proof.example.com",
            "type": "TXT",
            "ttl": 1,
            "proxied": false,
            "content": format!("\"{account_value}\""),
            "modified_on": "2026-11-20T01:00:00Z",
        });
        let mut other = observed.clone();
        other["content"] = serde_json::json!("someone-else");
        let existing = serde_json::json!({
            "success":true,"errors":[],"messages":[],
            "result":[other],
            "result_info":{"page":1,"per_page":100,"count":1,"total_count":1,"total_pages":1},
        });
        let mut present = existing.clone();
        present["result"][0] = observed.clone();
        let receipt =
            serde_json::json!({"success":true,"errors":[],"messages":[],"result":observed});
        let (mut client, requests) = registrar_response_client(
            [existing, zone.clone(), zone, receipt, present]
                .map(|response| serde_json::to_vec(&response).unwrap()),
        );
        let rt = runtime();
        let read_admission =
            ProviderAdmission::for_test(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve, None);
        let write_admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsVerificationTxtWrite,
            None,
        );
        let mut guard = || Ok(());
        assert_eq!(
            rt.block_on(client.read_verification_txt_records(
                ZONE_ID,
                "fixture-key",
                &read_admission,
                None,
                &record,
                &mut guard
            )),
            Ok(CloudflareVerificationTxtPresence::Absent)
        );
        let other_delegation = ["elsewhere.ns.example.com".to_owned()];
        assert_eq!(
            rt.block_on(client.add_verification_txt_for_zone(
                ZONE_ID,
                "fixture-key",
                &write_admission,
                None,
                &record,
                &other_delegation,
                &mut guard,
            )),
            Err(CloudflareProviderError::InvalidInput)
        );
        rt.block_on(client.add_verification_txt_for_zone(
            ZONE_ID,
            "fixture-key",
            &write_admission,
            None,
            &record,
            &nameservers,
            &mut guard,
        ))
        .unwrap();
        assert_eq!(
            rt.block_on(client.read_verification_txt_records(
                ZONE_ID,
                "fixture-key",
                &read_admission,
                None,
                &record,
                &mut guard
            )),
            Ok(CloudflareVerificationTxtPresence::Present)
        );
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 5);
        let post = &requests[3];
        assert!(matches!(
            &post.operation,
            CloudflareProviderOperation::CreateVerificationTxt(_)
        ));
        let path = format!("/client/v4/zones/{ZONE_ID}/dns_records");
        assert_eq!(post.path(), path);
        assert_eq!(post.query.len(), 0);
        assert!(!format!("{post:?}").contains(account_value));
        assert_eq!(requests[0].method(), CloudflareProviderMethod::Get);
        assert_eq!(requests[1].method(), CloudflareProviderMethod::Get);
        assert_eq!(requests[4].method(), CloudflareProviderMethod::Get);
    }

    #[test]
    fn registrar_direct_account_needs_no_zone_and_refuses_a_scope_change_before_io() {
        let credential = CloudflareRegistrarCredential::decode_capture(
            format!("{ACCOUNT_ID}\nfixture-token").as_bytes(),
        )
        .unwrap();
        let other = CloudflareRegistrarCredential::decode_capture(
            format!("{ZONE_ID}\nfixture-token").as_bytes(),
        )
        .unwrap();
        let (mut client, requests) = registrar_response_client([registrar_page(&[], "")]);
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::RegistrarObserve,
            None,
        );
        let inventory = runtime()
            .block_on(client.scan_account_registrations_guarded(
                &credential,
                &admission,
                None,
                REGISTRAR_CONNECTION,
                None,
                &mut || Ok(()),
            ))
            .unwrap();
        assert!(inventory.registrations.is_empty());
        let result = runtime().block_on(client.scan_account_registrations_guarded(
            &other,
            &admission,
            None,
            REGISTRAR_CONNECTION,
            Some(&inventory.account_digest),
            &mut || Ok(()),
        ));
        assert!(matches!(
            result,
            Err(CloudflareProviderError::InvalidResponse)
        ));
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(
            requests[0].path(),
            format!("/client/v4/accounts/{ACCOUNT_ID}/registrar/registrations")
        );
        assert_eq!(requests[0].origin(), ORIGIN);
        assert_eq!(requests[0].method(), CloudflareProviderMethod::Get);
    }

    #[test]
    fn registrar_reads_the_exact_zone_account_to_the_terminal_cursor() {
        let account = format!(r#"{{"id":"{ACCOUNT_ID}","name":"private account"}}"#);
        let cursor = "private=/+&per_page=50#";
        let mut pending = registrar_registration("example.net");
        pending["status"] = "transfer_pending".into();
        pending["expires_at"] = Value::Null;
        let pages = vec![
            registrar_page(&[registrar_registration("example.com")], cursor),
            registrar_page(&[pending], ""),
        ];
        let (mut client, requests) = registrar_client(&account, pages);
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::RegistrarObserve,
            None,
        );
        let inventory = runtime()
            .block_on(client.scan_registrations(
                ZONE_ID,
                "private-token",
                &admission,
                None,
                REGISTRAR_CONNECTION,
                None,
                &mut || Ok(()),
            ))
            .expect("complete inventory");
        assert_eq!(inventory.account_digest.len(), 64);
        assert_eq!(inventory.registrations.len(), 2);
        assert!(inventory.registrations[0].auto_renew);
        assert!(inventory.registrations[0].standing == CloudflareRegistrationStanding::Active);
        assert!(inventory.registrations[1].standing == CloudflareRegistrationStanding::Pending);
        assert!(inventory.registrations[1].expires_on.is_none());
        assert_eq!(
            inventory.registrations[0].expires_on.as_deref(),
            Some("2026-07-02")
        );
        assert_eq!(
            format!("{inventory:?}"),
            "CloudflareRegistrationInventory([REDACTED])"
        );
        let requests = requests.lock().expect("requests");
        assert_eq!(requests.len(), 3);
        let path = format!("/client/v4/accounts/{ACCOUNT_ID}/registrar/registrations");
        for request in &requests[1..] {
            assert_eq!(request.origin(), ORIGIN);
            assert_eq!(request.method(), CloudflareProviderMethod::Get);
            assert_eq!(request.path(), path);
            assert_eq!(
                format!("{request:?}"),
                "CloudflareRegistrarRequest([REDACTED])"
            );
        }
        let pairs = url::form_urlencoded::parse(requests[2].query.as_bytes())
            .into_owned()
            .collect::<Vec<_>>();
        assert_eq!(pairs.len(), 4);
        assert_eq!(pairs[0], ("per_page".to_owned(), "25".to_owned()));
        assert_eq!(pairs[3], ("cursor".to_owned(), cursor.to_owned()));
    }

    #[test]
    fn registrar_rejects_account_change_and_duplicate_account_keys_before_inventory() {
        let zero_digest = "0".repeat(64);
        let account = format!(r#"{{"id":"{ACCOUNT_ID}"}}"#);
        let duplicate = format!(r#"{{"id":"{ZONE_ID}","id":"{ACCOUNT_ID}"}}"#);
        for (zone_account, expected) in [(account, Some(zero_digest.as_str())), (duplicate, None)] {
            let (mut client, requests) = registrar_client(&zone_account, vec![]);
            let admission = ProviderAdmission::for_test(
                ProviderPlatform::Cloudflare,
                ProviderExecution::RegistrarObserve,
                None,
            );
            let result = runtime().block_on(client.scan_registrations(
                ZONE_ID,
                "private-token",
                &admission,
                None,
                REGISTRAR_CONNECTION,
                expected,
                &mut || Ok(()),
            ));
            assert_eq!(
                result.unwrap_err(),
                CloudflareProviderError::InvalidResponse
            );
            assert_eq!(requests.lock().expect("requests").len(), 1);
        }
    }

    #[test]
    fn registrar_rejects_incomplete_inconsistent_or_untrusted_inventory() {
        let account = format!(r#"{{"id":"{ACCOUNT_ID}"}}"#);
        let item = registrar_registration("example.com");
        let next = registrar_page(std::slice::from_ref(&item), "next");
        let other = registrar_registration("example.net");
        let mut bad_status = item.clone();
        bad_status["status"] = "unknown".into();
        let mut null_expiry = item.clone();
        null_expiry["expires_at"] = Value::Null;
        let mut missing_expiry = item.clone();
        missing_expiry["status"] = "registration_pending".into();
        missing_expiry.as_object_mut().unwrap().remove("expires_at");
        let oversized: Vec<_> = (0..26)
            .map(|index| registrar_registration(&format!("{index}.example.com")))
            .collect();
        for pages in [
            vec![registrar_page(&[], "next")],
            vec![registrar_page(&[bad_status], "")],
            vec![registrar_page(&[null_expiry], "")],
            vec![registrar_page(&[missing_expiry], "")],
            vec![registrar_page(&oversized, "")],
            vec![next.clone(), registrar_page(&[item], "")],
            vec![next, registrar_page(&[other], "next")],
        ] {
            let (mut client, _) = registrar_client(&account, pages);
            let admission = ProviderAdmission::for_test(
                ProviderPlatform::Cloudflare,
                ProviderExecution::RegistrarObserve,
                None,
            );
            let result = runtime().block_on(client.scan_registrations(
                ZONE_ID,
                "private-token",
                &admission,
                None,
                REGISTRAR_CONNECTION,
                None,
                &mut || Ok(()),
            ));
            assert_eq!(
                result.unwrap_err(),
                CloudflareProviderError::InvalidResponse
            );
        }
    }

    #[test]
    fn registrar_checks_admission_after_the_last_response_before_returning_inventory() {
        let account = format!(r#"{{"id":"{ACCOUNT_ID}"}}"#);
        let (mut client, requests) = registrar_client(&account, vec![registrar_page(&[], "")]);
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::RegistrarObserve,
            None,
        );
        let mut guard = || {
            if requests.lock().expect("requests").len() < 2 {
                Ok(())
            } else {
                Err(CloudflareProviderError::AuthorityStale)
            }
        };
        let result = runtime().block_on(client.scan_registrations(
            ZONE_ID,
            "private-token",
            &admission,
            None,
            REGISTRAR_CONNECTION,
            None,
            &mut guard,
        ));
        assert_eq!(result.unwrap_err(), CloudflareProviderError::AuthorityStale);
    }

    fn records_body(record_type: &str, page: u16) -> Vec<u8> {
        format!(r#"{{"success":true,"result":[{{"id":"0123456789abcdef0123456789abcde{page}","name":"example.com","type":"{record_type}","content":"{}","ttl":120,"proxied":false,"modified_on":"2026-01-01T00:00:00Z"}}],"result_info":{{"page":{page},"per_page":100,"count":1,"total_count":1,"total_pages":1}},"errors":[],"messages":[]}}"#, match record_type { "A" => "192.0.2.1", "AAAA" => "2001:db8::1", "CNAME" => "target.example.com", _ => "txt" }).into_bytes()
    }

    fn records_page_body(record_type: &str, page: u16, total_pages: u16, count: usize) -> Vec<u8> {
        let content = match record_type {
            "A" => "192.0.2.1",
            "AAAA" => "2001:db8::1",
            "CNAME" => "target.example.com",
            _ => "txt",
        };
        let records = (0..count)
            .map(|index| {
                format!(
                    r#"{{"id":"{page:027x}{index:05x}","name":"example.com","type":"{record_type}","content":"{content}","ttl":120,"proxied":false,"modified_on":"2026-01-01T00:00:00Z"}}"#
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!(
            r#"{{"success":true,"result":[{records}],"result_info":{{"page":{page},"per_page":100,"count":{count},"total_count":{},"total_pages":{total_pages}}},"errors":[],"messages":[]}}"#,
            usize::from(total_pages.saturating_sub(1)) * 100 + count
        )
        .into_bytes()
    }

    #[test]
    fn client_is_closed_get_only_and_returns_complete_observation() {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let responses = vec![
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: zone_body(),
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json; charset=utf-8".to_owned()),
                body: records_body("A", 1),
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: records_body("AAAA", 1),
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: records_body("CNAME", 1),
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: records_body("TXT", 1),
            },
        ];
        let transport = ScriptTransport {
            responses: Mutex::new(responses),
            requests: Arc::clone(&requests),
        };
        let mut client = CloudflareProviderClient::with_transport(transport);
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );
        let mut guard = || Ok(());
        let observation = runtime()
            .block_on(client.observe(
                "0123456789abcdef0123456789abcdef",
                "super-secret-token",
                &admission,
                None,
                &mut guard,
            ))
            .expect("observation");
        assert_eq!(observation.records.len(), 4);
        let diagnostics = format!("{observation:?}");
        assert_eq!(diagnostics, "CloudflareProviderObservation([REDACTED])");
        assert!(!diagnostics.contains("example.com"));
        assert!(!diagnostics.contains("192.0.2.1"));
        let captured = requests.lock().expect("lock");
        assert_eq!(captured.len(), 5);
        assert!(
            captured
                .iter()
                .all(|request| request.method() == CloudflareProviderMethod::Get)
        );
        assert!(captured.iter().all(|request| request.origin() == ORIGIN));
        assert_eq!(
            captured[0].path(),
            "/client/v4/zones/0123456789abcdef0123456789abcdef"
        );
        assert!(format!("{:#?}", captured[0]).contains("REDACTED"));
        assert!(!format!("{:#?}", captured[0]).contains("super-secret-token"));
    }

    #[test]
    fn status_and_size_failures_are_closed_and_classified() {
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );
        for status in [408, 425, 429, 500, 503] {
            let transport = ScriptTransport {
                responses: Mutex::new(vec![CloudflareProviderResponse {
                    status,
                    content_type: None,
                    body: Vec::new(),
                }]),
                requests: Arc::new(Mutex::new(Vec::new())),
            };
            let mut client = CloudflareProviderClient::with_transport(transport);
            let mut guard = || Ok(());
            let error = runtime()
                .block_on(client.observe("0123456789abcdef0123456789abcdef", "token", &admission, None, &mut guard))
                .expect_err("status should fail");
            assert_eq!(error, CloudflareProviderError::Retryable);
        }
        // Only 401 and 403 are credential refusals; every other non-retryable status, including
        // a redirect or a missing zone, stays a generic deterministic failure.
        for (status, expected) in [
            (401, CloudflareProviderError::CredentialRefused),
            (403, CloudflareProviderError::CredentialRefused),
            (301, CloudflareProviderError::Deterministic),
            (400, CloudflareProviderError::Deterministic),
            (404, CloudflareProviderError::Deterministic),
            (409, CloudflareProviderError::Deterministic),
        ] {
            let transport = ScriptTransport {
                responses: Mutex::new(vec![CloudflareProviderResponse {
                    status,
                    content_type: Some("application/json".to_owned()),
                    body: Vec::new(),
                }]),
                requests: Arc::new(Mutex::new(Vec::new())),
            };
            let mut client = CloudflareProviderClient::with_transport(transport);
            let mut guard = || Ok(());
            let error = runtime()
                .block_on(client.observe("0123456789abcdef0123456789abcdef", "token", &admission, None, &mut guard))
                .expect_err("status should fail");
            assert_eq!(error, expected);
        }
        let transport = ScriptTransport {
            responses: Mutex::new(vec![CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: vec![0; MAX_RESPONSE_BYTES + 1],
            }]),
            requests: Arc::new(Mutex::new(Vec::new())),
        };
        let mut client = CloudflareProviderClient::with_transport(transport);
        let mut guard = || Ok(());
        let error = runtime()
            .block_on(client.observe(
                "0123456789abcdef0123456789abcdef",
                "token",
                &admission,
                None,
                &mut guard,
            ))
            .expect_err("oversized response should fail");
        assert_eq!(error, CloudflareProviderError::ResponseLimit);

        for content_type in [
            None,
            Some("text/json"),
            Some("application/json; charset=utf-16"),
            Some("application/json; charset=utf-8; q=1"),
        ] {
            let transport = ScriptTransport {
                responses: Mutex::new(vec![CloudflareProviderResponse {
                    status: 200,
                    content_type: content_type.map(str::to_owned),
                    body: zone_body(),
                }]),
                requests: Arc::new(Mutex::new(Vec::new())),
            };
            let mut client = CloudflareProviderClient::with_transport(transport);
            let mut guard = || Ok(());
            let error = runtime()
                .block_on(client.observe("0123456789abcdef0123456789abcdef", "token", &admission, None, &mut guard))
                .expect_err("wrong or missing content type should fail");
            assert_eq!(error, CloudflareProviderError::Deterministic);
        }
    }

    #[test]
    fn authority_guard_after_provider_await_stops_pagination_immediately() {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let transport = ScriptTransport {
            responses: Mutex::new(vec![
                CloudflareProviderResponse {
                    status: 200,
                    content_type: Some("application/json".to_owned()),
                    body: zone_body(),
                },
                CloudflareProviderResponse {
                    status: 200,
                    content_type: Some("application/json".to_owned()),
                    body: records_page_body("A", 1, 2, 100),
                },
            ]),
            requests: Arc::clone(&requests),
        };
        let mut guard = || {
            if requests.lock().unwrap().len() >= 2 {
                Err(CloudflareProviderError::AuthorityStale)
            } else {
                Ok(())
            }
        };
        let mut client = CloudflareProviderClient::with_transport(transport);
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );
        let error = runtime()
            .block_on(client.observe(
                "0123456789abcdef0123456789abcdef",
                "token",
                &admission,
                None,
                &mut guard,
            ))
            .expect_err("stale authority after the record await must stop observation");
        assert_eq!(error, CloudflareProviderError::AuthorityStale);
        assert_eq!(requests.lock().unwrap().len(), 2);
    }

    #[test]
    fn zone_accepts_empty_record_types_unknown_fields_and_http400_auth_codes() {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let zone_with_extra = br#"{"success":true,"result":{"id":"0123456789abcdef0123456789abcdef","name":"Example.COM","status":"initializing","name_servers":["NS1.cloudflare.com"],"future_zone_field":"ignored"},"errors":[],"messages":[{"code":1000,"message":"info"}],"future_envelope_field":true}"#.to_vec();
        let a_page = br#"{"success":true,"result":[{"id":"0123456789abcdef0123456789abcde1","name":"WWW.example.com","type":"A","content":"192.0.2.1","ttl":1,"proxied":true,"modified_on":"2026-01-01T00:00:00Z","future_rec_field":42}],"result_info":{"page":1,"per_page":100,"count":1,"total_count":1,"total_pages":1,"cursor":"c1"},"errors":[],"messages":[]}"#.to_vec();
        let aaaa_empty = br#"{"success":true,"result":[],"result_info":{"page":1,"per_page":100,"count":0,"total_count":0,"total_pages":0},"errors":[],"messages":[]}"#.to_vec();
        let cname_trailing_dot = br#"{"success":true,"result":[{"id":"0123456789abcdef0123456789abcde2","name":"blog.example.com","type":"CNAME","content":"TARGET.Example.com.","ttl":300,"proxied":false,"modified_on":"2026-01-01T00:00:00Z"}],"result_info":{"page":1,"per_page":100,"count":1,"total_count":1,"total_pages":1},"errors":[],"messages":[]}"#.to_vec();
        let txt_empty = br#"{"success":true,"result":[],"result_info":{"page":1,"per_page":100,"count":0,"total_count":0,"total_pages":0},"errors":[],"messages":[]}"#.to_vec();
        let responses = vec![
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: zone_with_extra,
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: a_page,
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: aaaa_empty,
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: cname_trailing_dot,
            },
            CloudflareProviderResponse {
                status: 200,
                content_type: Some("application/json".to_owned()),
                body: txt_empty,
            },
        ];
        let mut client = CloudflareProviderClient::with_transport(ScriptTransport {
            requests: Arc::clone(&requests),
            responses: Mutex::new(responses),
        });
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );
        let obs = runtime()
            .block_on(client.observe(
                "0123456789abcdef0123456789abcdef",
                "token",
                &admission,
                None,
                &mut || Ok(()),
            ))
            .expect("zone with empty AAAA/TXT types and additive fields should succeed");
        assert_eq!(obs.zone.name, "example.com");
        assert_eq!(obs.zone.status, CloudflareProviderZoneStatus::Pending);
        assert_eq!(obs.zone.authoritative_nameservers, vec!["ns1.cloudflare.com"]);
        assert_eq!(obs.records.len(), 2);
        assert_eq!(obs.records[0].name, "blog.example.com");
        assert_eq!(obs.records[0].content, "target.example.com");
        assert_eq!(obs.records[1].name, "www.example.com");

        for (body, expected) in [
            (
                br#"{"success":false,"errors":[{"code":9106,"message":"Authentication failed (status: 400)"}],"messages":[]}"#.as_slice(),
                CloudflareProviderError::CredentialRefused,
            ),
            (
                br#"{"success":false,"errors":[{"code":6003,"error_chain":[{"code":6111}]}],"messages":[]}"#.as_slice(),
                CloudflareProviderError::CredentialRefused,
            ),
            (
                br#"{"success":false,"errors":[{"code":7003,"message":"Could not route"}],"messages":[]}"#.as_slice(),
                CloudflareProviderError::Deterministic,
            ),
            (b"".as_slice(), CloudflareProviderError::Deterministic),
        ] {
            let mut client = CloudflareProviderClient::with_transport(ScriptTransport {
                requests: Arc::new(Mutex::new(Vec::new())),
                responses: Mutex::new(vec![CloudflareProviderResponse {
                    status: 400,
                    content_type: Some("application/json".to_owned()),
                    body: body.to_vec(),
                }]),
            });
            let error = runtime()
                .block_on(client.observe(
                    "0123456789abcdef0123456789abcdef",
                    "token",
                    &admission,
                    None,
                    &mut || Ok(()),
                ))
                .expect_err("400 must fail");
            assert_eq!(error, expected);
        }
    }

    #[test]
    fn registrar_accepts_default_per_page_omitted_cursor_messages_and_unknown_fields() {
        let credential = CloudflareRegistrarCredential::decode_capture(
            format!("{ACCOUNT_ID}\nfixture-token").as_bytes(),
        )
        .unwrap();
        let page = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [{"code": 1, "message": "beta"}],
            "result": [{
                "id": "reg-1",
                "domain_name": "Example.COM",
                "created_at": "2025-07-02T00:00:00Z",
                "expires_at": "2026-07-02T00:00:00Z",
                "auto_renew": true,
                "locked": false,
                "status": "active",
                "registry_created_at": "2025-07-02T00:00:00Z"
            }],
            "result_info": {
                "count": 1,
                "per_page": 20,
                "total_count": 1
            }
        }))
        .unwrap();
        let (mut client, _requests) = registrar_response_client([page]);
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::RegistrarObserve,
            None,
        );
        let inventory = runtime()
            .block_on(client.scan_account_registrations_guarded(
                &credential,
                &admission,
                None,
                REGISTRAR_CONNECTION,
                None,
                &mut || Ok(()),
            ))
            .expect("registrar page with per_page=20 and omitted cursor should succeed");
        assert_eq!(inventory.registrations.len(), 1);
        assert_eq!(inventory.registrations[0].domain, "example.com");
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies multi-zone pagination, record filtering, redaction, and cross-role digest parity in one fixture"
    )]
    fn account_dns_scan_handles_pagination_skipped_statuses_records_and_digest_parity() {
        let connection_digest = "a".repeat(64);
        let credential = CloudflareRegistrarCredential::decode_capture(
            format!("{ACCOUNT_ID}\nfixture-token").as_bytes(),
        )
        .unwrap();
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );

        let zones_page = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [
                {
                    "id": ZONE_ID,
                    "name": "Example.COM",
                    "status": "active",
                    "account": { "id": ACCOUNT_ID, "name": "Owner" },
                    "name_servers": ["ns2.cloudflare.com", "ns1.cloudflare.com"]
                },
                {
                    "id": "11111111111111111111111111111111",
                    "name": "moved.example",
                    "status": "moved",
                    "account": { "id": ACCOUNT_ID }
                },
                {
                    "id": "22222222222222222222222222222222",
                    "name": "pending.example",
                    "status": "initializing",
                    "account": { "id": ACCOUNT_ID }
                }
            ],
            "result_info": {
                "page": 1,
                "per_page": 50,
                "count": 3,
                "total_count": 3,
                "total_pages": 1
            }
        }))
        .unwrap();

        let rec = |idx: u32, rtype: &str, name: &str, content: &str, proxied: bool| {
            serde_json::json!({
                "id": format!("{idx:032x}"),
                "name": name,
                "type": rtype,
                "content": content,
                "ttl": 300,
                "proxied": proxied,
                "modified_on": "2026-10-01T00:00:00Z"
            })
        };
        let mut page1_records: Vec<Value> = (1..=99)
            .map(|i| rec(i, "A", "www.example.com", "192.0.2.1", true))
            .collect();
        // Unsupported record types (even without content/modified_on like SRV) are skipped cleanly.
        page1_records.push(serde_json::json!({
            "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "name": "_sip._tcp.example.com",
            "type": "SRV"
        }));
        let z1_page1 = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": page1_records,
            "result_info": { "page": 1, "per_page": 100, "count": 100, "total_count": 102, "total_pages": 2 }
        }))
        .unwrap();
        let z1_page2 = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [
                rec(200, "TXT", "_dmarc.example.com", "v=DMARC1; p=none", false),
                serde_json::json!({
                    "id": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "name": "example.com",
                    "type": "MX",
                    "content": "mail.example.com",
                    "ttl": 300,
                    "modified_on": "2026-10-01T00:00:00Z"
                })
            ],
            "result_info": { "page": 2, "per_page": 100, "count": 2, "total_count": 102, "total_pages": 2 }
        }))
        .unwrap();
        let z2_empty = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [],
            "result_info": { "page": 1, "per_page": 100, "count": 0, "total_count": 0, "total_pages": 0 }
        }))
        .unwrap();

        let (mut client, requests) =
            registrar_response_client([zones_page, z1_page1, z1_page2, z2_empty]);
        let inventory = runtime()
            .block_on(client.scan_account_dns_guarded(
                &credential,
                &admission,
                None,
                &connection_digest,
                None,
                &mut || Ok(()),
            ))
            .expect("multi-zone DNS scan should succeed");
        assert_eq!(
            format!("{inventory:?}"),
            "CloudflareAccountZonesInventory([REDACTED])"
        );
        assert_eq!(inventory.zones.len(), 2);
        assert_eq!(inventory.zones[0].zone_name, "example.com");
        assert_eq!(
            inventory.zones[0].status,
            CloudflareProviderZoneStatus::Active
        );
        assert_eq!(
            inventory.zones[0].authoritative_nameservers,
            vec!["ns1.cloudflare.com", "ns2.cloudflare.com"]
        );
        // 99 A + 1 TXT supported records; SRV and MX omitted cleanly.
        assert_eq!(inventory.zones[0].records.len(), 100);
        assert_eq!(inventory.zones[1].zone_name, "pending.example");
        assert_eq!(
            inventory.zones[1].status,
            CloudflareProviderZoneStatus::Pending
        );
        assert_eq!(inventory.zones[1].records.len(), 0);
        assert_eq!(
            format!("{:?}", inventory.zones[0]),
            "CloudflareAccountZoneObservation([REDACTED])"
        );
        {
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 4);
            assert_eq!(
                format!("{:?}", requests[0]),
                "CloudflareAccountZonesRequest([REDACTED])"
            );
            assert!(!format!("{:?}", requests[0]).contains(ACCOUNT_ID));
        }

        // Registrar and Account DNS derive the identical account_scope_digest for the same slot+token.
        let reg_page = registrar_page(&[], "");
        let (mut reg_client, _) = registrar_response_client([reg_page]);
        let reg_admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::RegistrarObserve,
            None,
        );
        let reg_inv = runtime()
            .block_on(reg_client.scan_account_registrations_guarded(
                &credential,
                &reg_admission,
                None,
                &connection_digest,
                Some(&inventory.account_digest),
                &mut || Ok(()),
            ))
            .expect("matching account digest must be accepted across both roles");
        assert_eq!(reg_inv.account_digest, inventory.account_digest);

        // Empty zone list (total_pages = 0) returns empty zones cleanly.
        let empty_zones = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [],
            "result_info": { "page": 1, "per_page": 50, "count": 0, "total_count": 0, "total_pages": 0 }
        }))
        .unwrap();
        let (mut client, _) = registrar_response_client([empty_zones]);
        let empty = runtime()
            .block_on(client.scan_account_dns_guarded(
                &credential,
                &admission,
                None,
                &connection_digest,
                None,
                &mut || Ok(()),
            ))
            .expect("empty zones account scan should succeed");
        assert_eq!(empty.zones.len(), 0);
    }

    #[test]
    fn account_dns_scan_fails_closed_on_wrong_account_403_and_mismatched_digest() {
        let connection_digest = "a".repeat(64);
        let credential = CloudflareRegistrarCredential::decode_capture(
            format!("{ACCOUNT_ID}\nfixture-token").as_bytes(),
        )
        .unwrap();
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );
        let wrong_account = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [{
                "id": ZONE_ID,
                "name": "example.com",
                "status": "active",
                "account": { "id": "99999999999999999999999999999999" }
            }],
            "result_info": { "page": 1, "per_page": 50, "count": 1, "total_count": 1, "total_pages": 1 }
        }))
        .unwrap();
        let (mut client, _) = registrar_response_client([wrong_account]);
        assert_eq!(
            runtime()
                .block_on(client.scan_account_dns_guarded(
                    &credential,
                    &admission,
                    None,
                    &connection_digest,
                    None,
                    &mut || Ok(()),
                ))
                .unwrap_err(),
            CloudflareProviderError::InvalidResponse
        );

        let single_zone = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [{
                "id": ZONE_ID,
                "name": "example.com",
                "status": "active",
                "account": { "id": ACCOUNT_ID }
            }],
            "result_info": { "page": 1, "per_page": 50, "count": 1, "total_count": 1, "total_pages": 1 }
        }))
        .unwrap();
        let mut client = CloudflareProviderClient::with_transport(ScriptTransport {
            requests: Arc::new(Mutex::new(Vec::new())),
            responses: Mutex::new(vec![
                CloudflareProviderResponse {
                    status: 200,
                    content_type: Some("application/json".to_owned()),
                    body: single_zone,
                },
                CloudflareProviderResponse {
                    status: 403,
                    content_type: Some("application/json".to_owned()),
                    body: br#"{"success":false,"errors":[{"code":10000}],"messages":[]}"#.to_vec(),
                },
            ]),
        });
        assert_eq!(
            runtime()
                .block_on(client.scan_account_dns_guarded(
                    &credential,
                    &admission,
                    None,
                    &connection_digest,
                    None,
                    &mut || Ok(()),
                ))
                .unwrap_err(),
            CloudflareProviderError::CredentialRefused
        );

        let wrong_digest = "b".repeat(64);
        assert_eq!(
            runtime()
                .block_on(client.scan_account_dns_guarded(
                    &credential,
                    &admission,
                    None,
                    &connection_digest,
                    Some(&wrong_digest),
                    &mut || Ok(()),
                ))
                .unwrap_err(),
            CloudflareProviderError::InvalidInput
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies account TXT read, digest read, delegation mismatch, guarded write, and scan exclusion"
    )]
    fn account_verification_txt_operations_bind_digests_and_exclude_verification_records() {
        let connection_digest = "c".repeat(64);
        let token = "fixture-token";
        let credential = CloudflareRegistrarCredential::decode_capture(
            format!("{ACCOUNT_ID}\n{token}").as_bytes(),
        )
        .unwrap();
        let expected_account_digest =
            registrar::account_scope_digest(token, &connection_digest, ACCOUNT_ID);
        let expected_zone_digest = registrar::account_zone_digest(&connection_digest, ZONE_ID);
        let nameservers = vec![
            "ns1.cloudflare.com".to_owned(),
            "ns2.cloudflare.com".to_owned(),
        ];
        let delegation = CloudflareVerificationDelegation::for_test("example.com", nameservers.clone());
        let txt = CloudflareVerificationTxt::new("example.com", "_proof", "fixture-challenge").unwrap();
        let digest_hex: String = txt
            .plan_digest()
            .iter()
            .fold(String::with_capacity(64), |mut out, byte| {
                use std::fmt::Write as _;
                write!(&mut out, "{byte:02x}").expect("hex");
                out
            });

        let active_zone_page = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [{
                "id": ZONE_ID,
                "name": "example.com",
                "status": "active",
                "name_servers": ["ns2.cloudflare.com", "ns1.cloudflare.com"],
                "account": { "id": ACCOUNT_ID }
            }],
            "result_info": { "page": 1, "per_page": 5, "count": 1, "total_count": 1, "total_pages": 1 }
        }))
        .unwrap();
        let empty_txt_page = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [],
            "result_info": { "page": 1, "per_page": 100, "count": 0, "total_count": 0, "total_pages": 0 }
        }))
        .unwrap();
        let created_txt = serde_json::json!({
            "id": "1234567890abcdef1234567890abcdef",
            "name": "_proof.example.com",
            "type": "TXT",
            "ttl": 1,
            "proxied": false,
            "content": "\"fixture-challenge\"",
            "modified_on": "2026-12-09T10:00:00Z",
        });
        let post_receipt = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": created_txt,
        }))
        .unwrap();
        let present_txt_page = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": [created_txt],
            "result_info": { "page": 1, "per_page": 100, "count": 1, "total_count": 1, "total_pages": 1 }
        }))
        .unwrap();

        let (mut client, requests) = registrar_response_client([
            active_zone_page.clone(),
            empty_txt_page,
            active_zone_page.clone(),
            post_receipt,
            active_zone_page.clone(),
            present_txt_page,
            active_zone_page.clone(),
        ]);
        let rt = runtime();
        let read_admission =
            ProviderAdmission::for_test(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve, None);
        let write_admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsVerificationTxtWrite,
            None,
        );
        let mut guard = || Ok(());

        // 1. Read finds Absent cleanly.
        assert_eq!(
            rt.block_on(client.read_account_verification_txt_guarded(
                &credential,
                &read_admission,
                None,
                &connection_digest,
                &expected_account_digest,
                &expected_zone_digest,
                &txt,
                &delegation,
                &mut guard,
            )),
            Ok(CloudflareVerificationTxtPresence::Absent)
        );
        // 2. Write succeeds when account, zone digest, and delegation all match.
        rt.block_on(client.add_account_verification_txt_guarded(
            &credential,
            &write_admission,
            None,
            &connection_digest,
            &expected_account_digest,
            &expected_zone_digest,
            &txt,
            &delegation,
            &mut guard,
        ))
        .expect("account verification TXT write should succeed");
        // 3. Digest readback finds Present cleanly.
        assert_eq!(
            rt.block_on(client.read_account_verification_digest_guarded(
                &credential,
                &read_admission,
                None,
                &connection_digest,
                &expected_account_digest,
                &expected_zone_digest,
                "example.com",
                "_proof.example.com",
                &digest_hex,
                &delegation,
                &mut guard,
            )),
            Ok(CloudflareVerificationTxtPresence::Present)
        );
        // 4. Delegation mismatch returns DelegationMismatch without listing records.
        let bad_delegation =
            CloudflareVerificationDelegation::for_test("example.com", vec!["else.ns.example".to_owned()]);
        assert_eq!(
            rt.block_on(client.read_account_verification_txt_guarded(
                &credential,
                &read_admission,
                None,
                &connection_digest,
                &expected_account_digest,
                &expected_zone_digest,
                &txt,
                &bad_delegation,
                &mut guard,
            )),
            Ok(CloudflareVerificationTxtPresence::DelegationMismatch)
        );
        assert_eq!(requests.lock().unwrap().len(), 7);
        assert_eq!(
            requests.lock().unwrap()[3].method(),
            CloudflareProviderMethod::Post
        );

        // 5. Wrong account digest or zone digest rejects before POST.
        let wrong_digest = "d".repeat(64);
        assert_eq!(
            rt.block_on(client.add_account_verification_txt_guarded(
                &credential,
                &write_admission,
                None,
                &connection_digest,
                &wrong_digest,
                &expected_zone_digest,
                &txt,
                &delegation,
                &mut guard,
            )),
            Err(CloudflareProviderError::InvalidInput)
        );
        let (mut zone_mismatch_client, zone_mismatch_reqs) =
            registrar_response_client([active_zone_page.clone()]);
        assert_eq!(
            rt.block_on(zone_mismatch_client.add_account_verification_txt_guarded(
                &credential,
                &write_admission,
                None,
                &connection_digest,
                &expected_account_digest,
                &wrong_digest,
                &txt,
                &delegation,
                &mut guard,
            )),
            Err(CloudflareProviderError::InvalidInput)
        );
        assert_eq!(zone_mismatch_reqs.lock().unwrap().len(), 1);

        // 6. 403 maps to CredentialRefused.
        let mut forbidden_client = CloudflareProviderClient::with_transport(ScriptTransport {
            requests: Arc::new(Mutex::new(Vec::new())),
            responses: Mutex::new(vec![
                CloudflareProviderResponse {
                    status: 200,
                    content_type: Some("application/json".to_owned()),
                    body: active_zone_page,
                },
                CloudflareProviderResponse {
                    status: 403,
                    content_type: Some("application/json".to_owned()),
                    body: br#"{"success":false,"errors":[{"code":10000}],"messages":[]}"#.to_vec(),
                },
            ]),
        });
        assert_eq!(
            rt.block_on(forbidden_client.add_account_verification_txt_guarded(
                &credential,
                &write_admission,
                None,
                &connection_digest,
                &expected_account_digest,
                &expected_zone_digest,
                &txt,
                &delegation,
                &mut guard,
            )),
            Err(CloudflareProviderError::CredentialRefused)
        );

        // 7. Account zone DNS scan filter strips matching verification TXT while keeping others.
        let mut zone_obs = CloudflareAccountZoneObservation {
            zone_digest: expected_zone_digest,
            zone_name: "example.com".to_owned(),
            status: CloudflareProviderZoneStatus::Active,
            authoritative_nameservers: nameservers,
            records: vec![
                CloudflareProviderRecord {
                    id: "1".repeat(32),
                    name: "_proof.example.com".to_owned(),
                    record_type: CloudflareRecordType::TXT,
                    content: "\"fixture-challenge\"".to_owned(),
                    ttl: 1,
                    proxied: false,
                    modified_on: "2026-12-09T10:00:00Z".to_owned(),
                },
                CloudflareProviderRecord {
                    id: "2".repeat(32),
                    name: "example.com".to_owned(),
                    record_type: CloudflareRecordType::TXT,
                    content: "v=spf1 ~all".to_owned(),
                    ttl: 300,
                    proxied: false,
                    modified_on: "2026-12-09T10:00:00Z".to_owned(),
                },
                CloudflareProviderRecord {
                    id: "3".repeat(32),
                    name: "example.com".to_owned(),
                    record_type: CloudflareRecordType::A,
                    content: "192.0.2.1".to_owned(),
                    ttl: 300,
                    proxied: true,
                    modified_on: "2026-12-09T10:00:00Z".to_owned(),
                },
            ],
        };
        let known = std::collections::BTreeSet::from([digest_hex]);
        zone_obs.exclude_verification_txt(&known);
        assert_eq!(zone_obs.records.len(), 2);
        assert_eq!(zone_obs.records[0].content, "v=spf1 ~all");
        assert_eq!(zone_obs.records[1].record_type, CloudflareRecordType::A);
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies 6-way concurrent zone DNS scan, deterministic sorting, request quota, and single-zone fail-closed"
    )]
    fn account_dns_scan_runs_up_to_six_zones_concurrently_sorts_deterministically_and_fails_closed()
    {
        use std::collections::HashMap;
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct ConcurrentZoneTransport {
            zones_pages: Mutex<Vec<Vec<u8>>>,
            dns_responses: HashMap<String, CloudflareProviderResponse>,
            active_dns: Arc<AtomicUsize>,
            peak_dns: Arc<AtomicUsize>,
            entered_dns: Arc<AtomicUsize>,
            first_batch_barrier: Option<Arc<tokio::sync::Barrier>>,
        }

        impl CloudflareProviderTransport for ConcurrentZoneTransport {
            fn execute<'a>(
                &'a mut self,
                _request: CloudflareProviderRequest,
                _guard: &'a mut CloudflareProviderGuard<'a>,
            ) -> Pin<
                Box<
                    dyn Future<
                            Output = Result<CloudflareProviderResponse, CloudflareProviderError>,
                        > + Send
                        + 'a,
                >,
            > {
                let body = self.zones_pages.lock().expect("lock").remove(0);
                Box::pin(async move {
                    Ok(CloudflareProviderResponse {
                        status: 200,
                        content_type: Some("application/json".to_owned()),
                        body,
                    })
                })
            }

            fn execute_concurrent<'a>(
                &'a self,
                request: CloudflareProviderRequest,
                check_guard: &'a (dyn Fn() -> Result<(), CloudflareProviderError> + Send + Sync),
            ) -> Pin<
                Box<
                    dyn Future<
                            Output = Result<CloudflareProviderResponse, CloudflareProviderError>,
                        > + Send
                        + 'a,
                >,
            > {
                Box::pin(async move {
                    check_guard()?;
                    let entry_index = self.entered_dns.fetch_add(1, Ordering::SeqCst);
                    let current = self.active_dns.fetch_add(1, Ordering::SeqCst) + 1;
                    self.peak_dns.fetch_max(current, Ordering::SeqCst);
                    if let Some(barrier) = &self.first_batch_barrier
                        && entry_index < 6
                    {
                        barrier.wait().await;
                    } else {
                        tokio::task::yield_now().await;
                    }
                    self.active_dns.fetch_sub(1, Ordering::SeqCst);
                    check_guard()?;
                    let key = format!("{}?{}", request.path, request.query);
                    let response = self
                        .dns_responses
                        .get(&key)
                        .or_else(|| self.dns_responses.get(&request.path))
                        .expect("mock DNS response for zone")
                        .clone();
                    Ok(response)
                })
            }
        }

        let connection_digest = "a".repeat(64);
        let credential = CloudflareRegistrarCredential::decode_capture(
            format!("{ACCOUNT_ID}\nfixture-token").as_bytes(),
        )
        .unwrap();
        let admission = ProviderAdmission::for_test(
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            None,
        );

        let mut zone_entries = Vec::new();
        let mut dns_responses = HashMap::new();
        // Provide zones in reverse name order to verify deterministic ascending sort.
        for idx in (1..=10).rev() {
            let zone_id = format!("{idx:032x}");
            let zone_name = format!("z{idx:02}.example.com");
            let record_id = format!("{idx:032x}");
            zone_entries.push(serde_json::json!({
                "id": zone_id,
                "name": zone_name,
                "status": "active",
                "account": { "id": ACCOUNT_ID },
                "name_servers": ["ns1.cloudflare.com", "ns2.cloudflare.com"],
            }));
            let dns_body = serde_json::to_vec(&serde_json::json!({
                "success": true,
                "errors": [],
                "messages": [],
                "result": [{
                    "id": record_id,
                    "name": zone_name,
                    "type": "A",
                    "content": format!("192.0.2.{idx}"),
                    "ttl": 300,
                    "proxied": false,
                    "modified_on": "2026-12-09T10:00:00Z"
                }],
                "result_info": { "page": 1, "per_page": 100, "count": 1, "total_count": 1, "total_pages": 1 }
            }))
            .unwrap();
            dns_responses.insert(
                format!("{API_PREFIX}/zones/{zone_id}/dns_records"),
                CloudflareProviderResponse {
                    status: 200,
                    content_type: Some("application/json".to_owned()),
                    body: dns_body,
                },
            );
        }
        let zones_page = serde_json::to_vec(&serde_json::json!({
            "success": true,
            "errors": [],
            "messages": [],
            "result": zone_entries,
            "result_info": { "page": 1, "per_page": 50, "count": 10, "total_count": 10, "total_pages": 1 }
        }))
        .unwrap();

        let active_dns = Arc::new(AtomicUsize::new(0));
        let peak_dns = Arc::new(AtomicUsize::new(0));
        let mut client = CloudflareProviderClient::with_transport(ConcurrentZoneTransport {
            zones_pages: Mutex::new(vec![zones_page.clone()]),
            dns_responses: dns_responses.clone(),
            active_dns: Arc::clone(&active_dns),
            peak_dns: Arc::clone(&peak_dns),
            entered_dns: Arc::new(AtomicUsize::new(0)),
            first_batch_barrier: Some(Arc::new(tokio::sync::Barrier::new(6))),
        });

        let inventory = runtime()
            .block_on(client.scan_account_dns_guarded(
                &credential,
                &admission,
                None,
                &connection_digest,
                None,
                &mut || Ok(()),
            ))
            .expect("10-zone concurrent scan must succeed");
        let peak = peak_dns.load(Ordering::SeqCst);
        assert!(peak > 1 && peak <= 6, "unexpected peak concurrency: {peak}");
        assert_eq!(peak, 6);
        let sorted_names: Vec<_> = inventory
            .zones
            .iter()
            .map(|zone| zone.zone_name.as_str())
            .collect();
        let expected_names: Vec<_> = (1..=10).map(|idx| format!("z{idx:02}.example.com")).collect();
        assert_eq!(
            sorted_names,
            expected_names.iter().map(String::as_str).collect::<Vec<_>>()
        );

        // Any single zone failing in a concurrent batch fails the whole scan closed.
        let mut failing_responses = dns_responses;
        failing_responses.insert(
            format!("{API_PREFIX}/zones/{:032x}/dns_records", 7usize),
            CloudflareProviderResponse {
                status: 500,
                content_type: Some("application/json".to_owned()),
                body: br#"{"success":false,"errors":[{"code":999}],"messages":[]}"#.to_vec(),
            },
        );
        let mut failing_client = CloudflareProviderClient::with_transport(ConcurrentZoneTransport {
            zones_pages: Mutex::new(vec![zones_page]),
            dns_responses: failing_responses,
            active_dns: Arc::new(AtomicUsize::new(0)),
            peak_dns: Arc::new(AtomicUsize::new(0)),
            entered_dns: Arc::new(AtomicUsize::new(0)),
            first_batch_barrier: Some(Arc::new(tokio::sync::Barrier::new(6))),
        });
        assert!(
            runtime()
                .block_on(failing_client.scan_account_dns_guarded(
                    &credential,
                    &admission,
                    None,
                    &connection_digest,
                    None,
                    &mut || Ok(()),
                ))
                .is_err()
        );

        // Shared MAX_ACCOUNT_DNS_REQUESTS quota holds under concurrent multi-page zone scans.
        let mut quota_zones = Vec::new();
        let mut quota_dns = HashMap::new();
        for idx in 1..=110usize {
            let zone_id = format!("{idx:032x}");
            let zone_name = format!("q{idx:03}.example.com");
            quota_zones.push(serde_json::json!({
                "id": zone_id,
                "name": zone_name,
                "status": "active",
                "account": { "id": ACCOUNT_ID },
                "name_servers": ["ns1.cloudflare.com", "ns2.cloudflare.com"],
            }));
            for page in 1..=10u16 {
                let page_count = if page < 10 { 100 } else { 1 };
                let page_records: Vec<_> = (0..page_count)
                    .map(|rec_idx| {
                        serde_json::json!({
                            "id": format!("{idx:024x}{page:04x}{rec_idx:04x}"),
                            "name": zone_name,
                            "type": "A",
                            "content": "192.0.2.1",
                            "ttl": 300,
                            "proxied": false,
                            "modified_on": "2026-12-09T10:00:00Z"
                        })
                    })
                    .collect();
                quota_dns.insert(
                    format!("{API_PREFIX}/zones/{zone_id}/dns_records?page={page}&per_page=100&order=name&direction=asc"),
                    CloudflareProviderResponse {
                        status: 200,
                        content_type: Some("application/json".to_owned()),
                        body: serde_json::to_vec(&serde_json::json!({
                            "success": true,
                            "errors": [],
                            "messages": [],
                            "result": page_records,
                            "result_info": { "page": page, "per_page": 100, "count": page_count, "total_count": 901, "total_pages": 10 }
                        }))
                        .unwrap(),
                    },
                );
            }
        }
        let quota_pages: Vec<Vec<u8>> = quota_zones
            .chunks(50)
            .enumerate()
            .map(|(page_idx, chunk)| {
                serde_json::to_vec(&serde_json::json!({
                    "success": true,
                    "errors": [],
                    "messages": [],
                    "result": chunk,
                    "result_info": {
                        "page": page_idx + 1,
                        "per_page": 50,
                        "count": chunk.len(),
                        "total_count": 110,
                        "total_pages": 3
                    }
                }))
                .unwrap()
            })
            .collect();
        let mut quota_client = CloudflareProviderClient::with_transport(ConcurrentZoneTransport {
            zones_pages: Mutex::new(quota_pages),
            dns_responses: quota_dns,
            active_dns: Arc::new(AtomicUsize::new(0)),
            peak_dns: Arc::new(AtomicUsize::new(0)),
            entered_dns: Arc::new(AtomicUsize::new(0)),
            first_batch_barrier: None,
        });
        assert_eq!(
            runtime()
                .block_on(quota_client.scan_account_dns_guarded(
                    &credential,
                    &admission,
                    None,
                    &connection_digest,
                    None,
                    &mut || Ok(()),
                ))
                .unwrap_err(),
            CloudflareProviderError::ResponseLimit
        );
    }
}
