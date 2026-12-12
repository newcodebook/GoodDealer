//! Closed account-level Cloudflare Registrar reads within the existing Provider service.

use super::{
    API_PREFIX, CloudflareCredentialObservationPlan, CloudflareProviderClient,
    CloudflareProviderError, CloudflareProviderGuard, CloudflareProviderRecord,
    CloudflareProviderZoneStatus, CloudflareRecordType, CloudflareRegistrarCredential, MAX_RECORDS,
    RawRecord, RawZone, ResultInfo, admit_cloudflare_execution, canonicalize_timestamp,
    is_control_or_format, is_lower_hex_id, load_observation_credential, normalize_fqdn,
    parse_bounded_json, project_zone, validate_page_info, validate_record,
};
use futures_util::future::try_join_all;
use gooddealer_local_storage::{ProviderAdmission, ProviderExecution, ProviderStoredCredentialBinding};
use ring::hmac;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashSet},
    fmt,
    fmt::Write as _,
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

const PAGE_SIZE: usize = 25;
const MAX_REGISTRATIONS: usize = 10_000;
const MAX_CURSOR_BYTES: usize = 256;
const ZONE_PAGE_SIZE: u16 = 50;
const MAX_ACCOUNT_ZONE_PAGES: u16 = 5;
const MAX_ACCOUNT_ZONES: usize = 250;
const MAX_ZONE_RECORD_PAGES: u16 = 10;
const MAX_ACCOUNT_DNS_REQUESTS: usize = 1024;
const MAX_CONCURRENT_ZONE_SCANS: usize = 6;

fn reserve_account_dns_request(requests: &AtomicUsize) -> Result<(), CloudflareProviderError> {
    requests
        .try_update(Ordering::AcqRel, Ordering::Acquire, |current| {
            (current < MAX_ACCOUNT_DNS_REQUESTS).then_some(current + 1)
        })
        .map(|_| ())
        .map_err(|_| CloudflareProviderError::ResponseLimit)
}

/// The account-scoped facts returned only after all pages were accepted.
pub struct CloudflareRegistrationInventory {
    pub account_digest: String,
    pub registrations: Vec<CloudflareRegistration>,
}

impl fmt::Debug for CloudflareRegistrationInventory {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareRegistrationInventory([REDACTED])")
    }
}

/// Local Registrar facts. Pending registrations are represented separately from confirmed ones.
pub struct CloudflareRegistration {
    pub domain: String,
    pub registered_on: String,
    pub expires_on: Option<String>,
    pub auto_renew: bool,
    pub locked: bool,
    pub standing: CloudflareRegistrationStanding,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CloudflareRegistrationStanding {
    Active,
    Pending,
    Inactive,
}

impl fmt::Debug for CloudflareRegistration {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareRegistration([REDACTED])")
    }
}

/// Account-wide DNS Zone inventory returned only after all Zone pages and records pass checks.
pub struct CloudflareAccountZonesInventory {
    pub account_digest: String,
    pub zones: Vec<CloudflareAccountZoneObservation>,
}

impl fmt::Debug for CloudflareAccountZonesInventory {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareAccountZonesInventory([REDACTED])")
    }
}

/// One active/pending Cloudflare Zone and its supported DNS records (`A`, `AAAA`, `CNAME`, `TXT`),
/// carrying only a slot-bound `zone_digest` rather than the raw Provider zone ID.
pub struct CloudflareAccountZoneObservation {
    pub zone_digest: String,
    pub zone_name: String,
    pub status: CloudflareProviderZoneStatus,
    pub authoritative_nameservers: Vec<String>,
    pub records: Vec<CloudflareProviderRecord>,
}

impl fmt::Debug for CloudflareAccountZoneObservation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CloudflareAccountZoneObservation([REDACTED])")
    }
}

impl CloudflareAccountZoneObservation {
    /// Drops saved verification values before an ordinary DNS observation crosses the Native boundary.
    pub fn exclude_verification_txt(&mut self, known_digests: &BTreeSet<String>) {
        super::verification_txt::exclude_verification_txt_records(
            &self.zone_name,
            &mut self.records,
            known_digests,
        );
    }
}

#[derive(Deserialize)]
struct ZoneAccount {
    id: String,
    #[serde(default, rename = "name")]
    _name: Option<String>,
}

#[derive(Deserialize)]
struct AccountZonesEnvelope {
    success: bool,
    result: Vec<RawZone<ZoneAccount>>,
    result_info: ResultInfo,
    #[serde(default)]
    errors: Vec<Value>,
    #[serde(default)]
    messages: Vec<Value>,
}

#[derive(Deserialize)]
struct RawAccountDnsRecord {
    id: String,
    name: String,
    #[serde(rename = "type")]
    record_type: String,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    ttl: Option<u32>,
    #[serde(default)]
    proxied: Option<bool>,
    #[serde(default)]
    modified_on: Option<String>,
}

#[derive(Deserialize)]
struct AccountRecordsEnvelope {
    success: bool,
    result: Vec<RawAccountDnsRecord>,
    result_info: ResultInfo,
    #[serde(default)]
    errors: Vec<Value>,
    #[serde(default)]
    messages: Vec<Value>,
}

#[derive(Deserialize)]
struct RegistrationPage {
    success: bool,
    #[serde(default)]
    errors: Vec<serde::de::IgnoredAny>,
    #[serde(default)]
    messages: Vec<serde::de::IgnoredAny>,
    result: Vec<RegistrationWire>,
    result_info: CursorPage,
}

#[derive(Deserialize)]
struct CursorPage {
    count: usize,
    #[serde(default)]
    per_page: Option<usize>,
    #[serde(default)]
    cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum RegistrationStatus {
    Active,
    RegistrationPending,
    TransferPending,
    Expired,
    Suspended,
    RedemptionPeriod,
    PendingDelete,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum PrivacyMode {
    Off,
    Redaction,
}

#[derive(Deserialize)]
struct RegistrationWire {
    domain_name: String,
    created_at: String,
    // Required field, nullable only for the two pending states.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    expires_at: Option<String>,
    auto_renew: bool,
    locked: bool,
    #[serde(default, rename = "privacy_mode")]
    _privacy_mode: Option<PrivacyMode>,
    status: RegistrationStatus,
}

fn project_registration(
    registration: RegistrationWire,
) -> Result<CloudflareRegistration, CloudflareProviderError> {
    let invalid = CloudflareProviderError::InvalidResponse;
    let standing = match registration.status {
        RegistrationStatus::Active => CloudflareRegistrationStanding::Active,
        RegistrationStatus::RegistrationPending | RegistrationStatus::TransferPending => {
            CloudflareRegistrationStanding::Pending
        }
        RegistrationStatus::Expired
        | RegistrationStatus::Suspended
        | RegistrationStatus::RedemptionPeriod
        | RegistrationStatus::PendingDelete => CloudflareRegistrationStanding::Inactive,
    };
    let domain = normalize_fqdn(&registration.domain_name.to_ascii_lowercase()).ok_or_else(|| {
        #[cfg(debug_assertions)]
        eprintln!("[gooddealer::cloudflare::registrar] project_registration invalid_domain");
        invalid
    })?;
    let registered_at = canonicalize_timestamp(&registration.created_at).ok_or_else(|| {
        #[cfg(debug_assertions)]
        eprintln!("[gooddealer::cloudflare::registrar] project_registration invalid_created_at");
        invalid
    })?;
    let expires_at = match registration.expires_at {
        Some(value) => Some(canonicalize_timestamp(&value).ok_or_else(|| {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::cloudflare::registrar] project_registration invalid_expires_at");
            invalid
        })?),
        None if standing == CloudflareRegistrationStanding::Pending => None,
        None => {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::cloudflare::registrar] project_registration missing_expires_at");
            return Err(invalid);
        }
    };
    if expires_at
        .as_ref()
        .is_some_and(|expiry| expiry < &registered_at)
    {
        #[cfg(debug_assertions)]
        eprintln!("[gooddealer::cloudflare::registrar] project_registration expires_before_created");
        return Err(invalid);
    }
    Ok(CloudflareRegistration {
        domain,
        registered_on: registered_at[..10].to_owned(),
        expires_on: expires_at.map(|expiry| expiry[..10].to_owned()),
        auto_renew: registration.auto_renew,
        locked: registration.locked,
        standing,
    })
}

fn is_lower_hex_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(super) fn account_scope_digest(
    token: &str,
    connection_digest: &str,
    account_id: &str,
) -> String {
    // The receipt stores a slot-specific commitment, not a reusable account identifier.
    let key = hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes());
    let mut digest = hmac::Context::with_key(&key);
    digest.update(b"GoodDealer/Cloudflare/RegistrarAccount/v1\0");
    digest.update(connection_digest.as_bytes());
    digest.update(account_id.as_bytes());
    digest
        .sign()
        .as_ref()
        .iter()
        .fold(String::with_capacity(64), |mut hex, byte| {
            write!(hex, "{byte:02x}").expect("format into a string");
            hex
        })
}

pub(super) fn account_zone_digest(connection_digest: &str, zone_id: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, connection_digest.as_bytes());
    let mut digest = hmac::Context::with_key(&key);
    digest.update(b"GoodDealer/Cloudflare/AccountZone/v1\0");
    digest.update(zone_id.as_bytes());
    digest
        .sign()
        .as_ref()
        .iter()
        .fold(String::with_capacity(64), |mut hex, byte| {
            write!(hex, "{byte:02x}").expect("format into a string");
            hex
        })
}

fn try_validate_account_record(
    raw: RawAccountDnsRecord,
    zone_name: &str,
) -> Result<Option<CloudflareProviderRecord>, CloudflareProviderError> {
    let expected_type = match raw.record_type.as_str() {
        "A" => CloudflareRecordType::A,
        "AAAA" => CloudflareRecordType::AAAA,
        "CNAME" => CloudflareRecordType::CNAME,
        "TXT" => CloudflareRecordType::TXT,
        _ => return Ok(None),
    };
    let (Some(content), Some(ttl), Some(proxied), Some(modified_on)) =
        (raw.content, raw.ttl, raw.proxied, raw.modified_on)
    else {
        return Err(CloudflareProviderError::InvalidResponse);
    };
    let raw_record = RawRecord {
        id: raw.id,
        name: raw.name,
        record_type: raw.record_type,
        content,
        ttl,
        proxied,
        modified_on,
        _comment: None,
        _comment_modified_on: None,
        _created_on: None,
        _meta: None,
        _priority: None,
        _proxiable: None,
        _settings: None,
        _tags: None,
        _tags_modified_on: None,
    };
    validate_record(raw_record, expected_type, zone_name).map(Some)
}

impl CloudflareProviderClient {
    /// Reads all active/pending Zones and their DNS records for the exact account entered through Native.
    ///
    /// # Errors
    /// Refuses stale admission, digest/account mismatch, untrusted pages, or incomplete observations.
    pub async fn scan_account_dns_guarded(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: Option<&str>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareAccountZonesInventory, CloudflareProviderError> {
        admit_cloudflare_execution(admission, ProviderExecution::DnsObserve, expected_binding)?;
        guard()?;
        let account_id = credential.account_id();
        let token = credential.token();
        if !is_lower_hex_digest(connection_digest)
            || !is_lower_hex_id(account_id)
            || token.is_empty()
            || token.len() > 4096
        {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let account_digest = account_scope_digest(token, connection_digest, account_id);
        if expected_account_digest.is_some_and(|expected| expected != account_digest) {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let requests = AtomicUsize::new(0);
        let discovered_zones = self
            .read_account_zones(
                account_id,
                token,
                admission,
                expected_binding,
                connection_digest,
                &requests,
                guard,
            )
            .await?;
        let guard_mutex = Mutex::new(guard);
        let check_guard = || -> Result<(), CloudflareProviderError> {
            let mut locked = guard_mutex
                .lock()
                .map_err(|_| CloudflareProviderError::AuthorityStale)?;
            (*locked)()
        };
        let client: &CloudflareProviderClient = &*self;
        let mut observations = Vec::with_capacity(discovered_zones.len());
        let mut remaining = discovered_zones.into_iter();
        loop {
            check_guard()?;
            let batch: Vec<_> = remaining.by_ref().take(MAX_CONCURRENT_ZONE_SCANS).collect();
            if batch.is_empty() {
                break;
            }
            let batch_results = try_join_all(batch.into_iter().map(|(zone, zone_digest)| {
                let check_guard = &check_guard;
                let requests = &requests;
                async move {
                    let records = client
                        .read_zone_dns_records_concurrent(
                            &zone.id,
                            &zone.name,
                            token,
                            admission,
                            expected_binding,
                            requests,
                            check_guard,
                        )
                        .await?;
                    Ok::<_, CloudflareProviderError>(CloudflareAccountZoneObservation {
                        zone_digest,
                        zone_name: zone.name,
                        status: zone.status,
                        authoritative_nameservers: zone.authoritative_nameservers,
                        records,
                    })
                }
            }))
            .await?;
            observations.extend(batch_results);
        }
        observations.sort_unstable_by(|left, right| left.zone_name.cmp(&right.zone_name));
        check_guard()?;
        Ok(CloudflareAccountZonesInventory {
            account_digest,
            zones: observations,
        })
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "bounded pagination keeps ProviderAdmission, account scope, and shared request quota explicit"
    )]
    async fn read_account_zones(
        &mut self,
        account_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        requests: &AtomicUsize,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<Vec<(super::CloudflareProviderZone, String)>, CloudflareProviderError> {
        let zones_path = format!("{API_PREFIX}/zones");
        let mut zone_ids = HashSet::new();
        let mut zone_names = HashSet::new();
        let mut expected_total = None;
        let mut discovered = Vec::new();
        for page in 1..=MAX_ACCOUNT_ZONE_PAGES {
            reserve_account_dns_request(requests)?;
            guard()?;
            let query = format!(
                "account.id={account_id}&page={page}&per_page={ZONE_PAGE_SIZE}&order=name&direction=asc"
            );
            let body = self
                .request_at_provider(
                    &zones_path,
                    &query,
                    token,
                    ProviderExecution::DnsObserve,
                    admission,
                    expected_binding,
                    guard,
                )
                .await?;
            let envelope: AccountZonesEnvelope = parse_bounded_json(&body)?;
            let _ = &envelope.messages;
            validate_page_info(
                envelope.success,
                envelope.errors.is_empty(),
                &envelope.result_info,
                envelope.result.len(),
                page,
                ZONE_PAGE_SIZE,
                MAX_ACCOUNT_ZONES,
                MAX_ACCOUNT_ZONE_PAGES,
                expected_total,
            )?;
            expected_total = Some(envelope.result_info.total_count);
            if envelope.result_info.total_count == 0 {
                return Ok(discovered);
            }
            for raw_zone in envelope.result {
                let Some(ref account) = raw_zone.account else {
                    return Err(CloudflareProviderError::InvalidResponse);
                };
                if !account.id.eq_ignore_ascii_case(account_id) {
                    return Err(CloudflareProviderError::InvalidResponse);
                }
                let raw_id = raw_zone.id.to_ascii_lowercase();
                if !is_lower_hex_id(&raw_id) || !zone_ids.insert(raw_id) {
                    return Err(CloudflareProviderError::InvalidResponse);
                }
                match raw_zone.status.as_str() {
                    "moved" | "deactivated" | "deleted" | "read only" => continue,
                    "active" | "pending" | "initializing" => {}
                    _ => return Err(CloudflareProviderError::InvalidResponse),
                }
                let zone = project_zone(raw_zone)?;
                if !zone_names.insert(zone.name.clone()) {
                    return Err(CloudflareProviderError::InvalidResponse);
                }
                let zone_digest = account_zone_digest(connection_digest, &zone.id);
                discovered.push((zone, zone_digest));
            }
            if page >= envelope.result_info.total_pages {
                return Ok(discovered);
            }
        }
        Err(CloudflareProviderError::ResponseLimit)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "bounded pagination keeps ProviderAdmission, zone identity, and shared request quota explicit"
    )]
    async fn read_zone_dns_records_concurrent(
        &self,
        zone_id: &str,
        zone_name: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        requests: &AtomicUsize,
        check_guard: &(dyn Fn() -> Result<(), CloudflareProviderError> + Send + Sync),
    ) -> Result<Vec<CloudflareProviderRecord>, CloudflareProviderError> {
        let path = format!("{API_PREFIX}/zones/{zone_id}/dns_records");
        let mut records = Vec::new();
        let mut identities = HashSet::new();
        let mut expected_total = None;
        for page in 1..=MAX_ZONE_RECORD_PAGES {
            reserve_account_dns_request(requests)?;
            check_guard()?;
            let query = format!("page={page}&per_page=100&order=name&direction=asc");
            let body = self
                .request_at_provider_concurrent(
                    &path,
                    &query,
                    token,
                    ProviderExecution::DnsObserve,
                    admission,
                    expected_binding,
                    check_guard,
                )
                .await?;
            let envelope: AccountRecordsEnvelope = parse_bounded_json(&body)?;
            let _ = &envelope.messages;
            validate_page_info(
                envelope.success,
                envelope.errors.is_empty(),
                &envelope.result_info,
                envelope.result.len(),
                page,
                100,
                usize::from(MAX_ZONE_RECORD_PAGES) * 100,
                MAX_ZONE_RECORD_PAGES,
                expected_total,
            )?;
            expected_total = Some(envelope.result_info.total_count);
            if envelope.result_info.total_count == 0 {
                break;
            }
            for raw in envelope.result {
                let Some(record) = try_validate_account_record(raw, zone_name)? else {
                    continue;
                };
                if records.len() >= MAX_RECORDS {
                    return Err(CloudflareProviderError::ResponseLimit);
                }
                if !identities.insert((record.id.clone(), record.record_type)) {
                    return Err(CloudflareProviderError::InvalidResponse);
                }
                records.push(record);
            }
            if page >= envelope.result_info.total_pages {
                break;
            }
        }
        records.sort_unstable_by(|left, right| {
            (left.record_type, left.name.as_bytes(), left.id.as_bytes()).cmp(&(
                right.record_type,
                right.name.as_bytes(),
                right.id.as_bytes(),
            ))
        });
        Ok(records)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission, account/zone digests, and guard travel explicitly with each verification request"
    )]
    pub(super) async fn resolve_account_verification_zone(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        execution: ProviderExecution,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: &str,
        expected_zone_digest: &str,
        zone_name: &str,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<super::CloudflareProviderZone, CloudflareProviderError> {
        admit_cloudflare_execution(admission, execution, expected_binding)?;
        guard()?;
        if normalize_fqdn(zone_name).as_deref() != Some(zone_name) {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let account_id = credential.account_id();
        let token = credential.token();
        if !is_lower_hex_digest(connection_digest)
            || !is_lower_hex_digest(expected_account_digest)
            || !is_lower_hex_digest(expected_zone_digest)
            || !is_lower_hex_id(account_id)
            || token.is_empty()
            || token.len() > 4096
            || account_scope_digest(token, connection_digest, account_id) != expected_account_digest
        {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let zones_path = format!("{API_PREFIX}/zones");
        let query = format!("account.id={account_id}&name={zone_name}&per_page=5");
        let body = self
            .request_at_provider(
                &zones_path,
                &query,
                token,
                execution,
                admission,
                expected_binding,
                guard,
            )
            .await?;
        let envelope: AccountZonesEnvelope = parse_bounded_json(&body)?;
        let _ = &envelope.messages;
        validate_page_info(
            envelope.success,
            envelope.errors.is_empty(),
            &envelope.result_info,
            envelope.result.len(),
            1,
            5,
            5,
            1,
            None,
        )?;
        let mut zone_ids = HashSet::new();
        let mut matched: Option<super::CloudflareProviderZone> = None;
        for raw_zone in envelope.result {
            let Some(ref account) = raw_zone.account else {
                return Err(CloudflareProviderError::InvalidResponse);
            };
            if !account.id.eq_ignore_ascii_case(account_id) {
                return Err(CloudflareProviderError::InvalidResponse);
            }
            let raw_id = raw_zone.id.to_ascii_lowercase();
            if !is_lower_hex_id(&raw_id) || !zone_ids.insert(raw_id) {
                return Err(CloudflareProviderError::InvalidResponse);
            }
            match raw_zone.status.as_str() {
                "moved" | "deactivated" | "deleted" | "read only" | "pending" | "initializing" => {
                    continue;
                }
                "active" => {}
                _ => return Err(CloudflareProviderError::InvalidResponse),
            }
            let zone = project_zone(raw_zone)?;
            if zone.name == zone_name
                && account_zone_digest(connection_digest, &zone.id) == expected_zone_digest
            {
                if matched.is_some() {
                    return Err(CloudflareProviderError::InvalidResponse);
                }
                matched = Some(zone);
            }
        }
        guard()?;
        matched.ok_or(CloudflareProviderError::InvalidInput)
    }

    /// Reads the complete Registrar inventory for the exact account entered through Native.
    ///
    /// # Errors
    /// Refuses stale admission, scope mismatch, untrusted pages, or incomplete inventory.
    pub async fn scan_account_registrations_guarded(
        &mut self,
        credential: &CloudflareRegistrarCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: Option<&str>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareRegistrationInventory, CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::RegistrarObserve,
            expected_binding,
        )?;
        self.scan_account_registrations(
            credential.account_id(),
            credential.token(),
            admission,
            expected_binding,
            connection_digest,
            expected_account_digest,
            guard,
        )
        .await
    }

    /// Reads the complete Registrar inventory of the account owning the exact stored Zone.
    /// The calling Host must grant a separate Registrar read admission and bind its account digest.
    ///
    /// # Errors
    ///
    /// Rejects stale admission, credential or account mismatch, repeated cursors, malformed
    /// responses and incomplete or excessive inventories. No Provider account ID is returned.
    pub async fn scan_registrations_guarded(
        &mut self,
        plan: &(impl CloudflareCredentialObservationPlan + ?Sized),
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        expected_account_digest: Option<&str>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareRegistrationInventory, CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::RegistrarObserve,
            expected_binding,
        )?;
        let credential = load_observation_credential(plan, guard)?;
        let token = credential
            .token()
            .ok_or(CloudflareProviderError::InvalidInput)?;
        self.scan_registrations(
            credential.zone_id(),
            token,
            admission,
            expected_binding,
            plan.connection_digest(),
            expected_account_digest,
            guard,
        )
        .await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare request"
    )]
    pub(super) async fn scan_registrations(
        &mut self,
        zone_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: Option<&str>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareRegistrationInventory, CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::RegistrarObserve,
            expected_binding,
        )?;
        let invalid = CloudflareProviderError::InvalidResponse;
        guard()?;
        if !is_lower_hex_id(zone_id) || token.is_empty() || token.len() > 4096 {
            return Err(CloudflareProviderError::InvalidInput);
        }
        let zone = self
            .request_raw_zone::<ZoneAccount>(
                zone_id,
                token,
                ProviderExecution::RegistrarObserve,
                admission,
                expected_binding,
                guard,
            )
            .await?;
        let account = zone.account.ok_or(invalid)?;
        if !is_lower_hex_id(&account.id) {
            return Err(invalid);
        }
        self.scan_account_registrations(
            &account.id,
            token,
            admission,
            expected_binding,
            connection_digest,
            expected_account_digest,
            guard,
        )
        .await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "ProviderAdmission and expected credential binding travel explicitly with each Cloudflare request"
    )]
    async fn scan_account_registrations(
        &mut self,
        account_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        connection_digest: &str,
        expected_account_digest: Option<&str>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<CloudflareRegistrationInventory, CloudflareProviderError> {
        admit_cloudflare_execution(
            admission,
            ProviderExecution::RegistrarObserve,
            expected_binding,
        )?;
        guard()?;
        let account_digest = account_scope_digest(token, connection_digest, account_id);
        if expected_account_digest.is_some_and(|expected| expected != account_digest) {
            return Err(CloudflareProviderError::InvalidResponse);
        }
        let mut registrations = self
            .read_registration_pages(account_id, token, admission, expected_binding, guard)
            .await?;
        registrations.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
        guard()?;
        Ok(CloudflareRegistrationInventory {
            account_digest,
            registrations,
        })
    }

    async fn read_registration_pages(
        &mut self,
        account_id: &str,
        token: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut CloudflareProviderGuard<'_>,
    ) -> Result<Vec<CloudflareRegistration>, CloudflareProviderError> {
        let invalid = CloudflareProviderError::InvalidResponse;
        let path = format!("{API_PREFIX}/accounts/{account_id}/registrar/registrations");
        let mut cursor = String::new();
        let mut cursors = BTreeSet::new();
        let mut domains = BTreeSet::new();
        let mut registrations = Vec::new();

        for _ in 0..=MAX_REGISTRATIONS.div_ceil(PAGE_SIZE) {
            let mut query = format!("per_page={PAGE_SIZE}&sort_by=name&direction=asc");
            if !cursor.is_empty() {
                query = url::form_urlencoded::Serializer::new(query)
                    .append_pair("cursor", &cursor)
                    .finish();
            }
            let body = self
                .request_at_provider(
                    &path,
                    &query,
                    token,
                    ProviderExecution::RegistrarObserve,
                    admission,
                    expected_binding,
                    guard,
                )
                .await?;
            let page: RegistrationPage = parse_bounded_json(&body)?;
            let _ = &page.messages;
            let count = page.result.len();
            let per_page = page.result_info.per_page.unwrap_or(PAGE_SIZE);
            if !page.success
                || !page.errors.is_empty()
                || per_page == 0
                || per_page > 100
                || count > per_page
                || count != page.result_info.count
            {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[gooddealer::cloudflare::registrar] rejected page success={} errors={} per_page={} count={} result_info_count={}",
                    page.success,
                    page.errors.len(),
                    per_page,
                    count,
                    page.result_info.count
                );
                return Err(invalid);
            }
            if registrations.len() + count > MAX_REGISTRATIONS {
                return Err(CloudflareProviderError::ResponseLimit);
            }
            for wire in page.result {
                let registration = project_registration(wire)?;
                if !domains.insert(registration.domain.clone()) {
                    #[cfg(debug_assertions)]
                    eprintln!("[gooddealer::cloudflare::registrar] rejected duplicate domain");
                    return Err(invalid);
                }
                registrations.push(registration);
            }
            cursor = page.result_info.cursor.unwrap_or_default();
            if cursor.is_empty() {
                return Ok(registrations);
            }
            if count == 0
                || cursor.len() > MAX_CURSOR_BYTES
                || cursor.chars().any(is_control_or_format)
                || !cursors.insert(cursor.clone())
            {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[gooddealer::cloudflare::registrar] rejected cursor count={} cursor_len={}",
                    count,
                    cursor.len()
                );
                return Err(invalid);
            }
        }
        Err(CloudflareProviderError::ResponseLimit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wire(expires_at: Option<&str>) -> RegistrationWire {
        RegistrationWire {
            domain_name: "example.com".to_owned(),
            created_at: "2025-06-11T12:00:00Z".to_owned(),
            expires_at: expires_at.map(str::to_owned),
            auto_renew: true,
            locked: true,
            _privacy_mode: Some(PrivacyMode::Redaction),
            status: RegistrationStatus::Active,
        }
    }

    /// Renewal windows count UTC days: only UTC (`Z`) timestamps are accepted and the stored
    /// expiry is their UTC date, even one second before midnight.
    #[test]
    fn expiry_is_the_utc_date_and_offset_timestamps_are_refused() {
        let projected = project_registration(wire(Some("2027-06-11T23:59:59Z"))).unwrap();
        assert_eq!(projected.expires_on.as_deref(), Some("2027-06-11"));
        assert!(project_registration(wire(Some("2027-06-12T01:00:00+05:00"))).is_err());
        assert!(project_registration(wire(None)).is_err());
    }
}
