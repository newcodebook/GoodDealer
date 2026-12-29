//! `GoDaddy` Domains v3 capability adapter covering Registrar inventory, nameserver reads/updates,
//! DNS zone resource record reads, and verification TXT creation (`ADR-0036`).

pub(crate) mod dns_wire;
pub(crate) mod registrar_wire;

use gooddealer_local_storage::{
    DnsRecordScanItem, ProviderExecution, ProviderPlatform, RegistrarScanItem,
};
use reqwest::{Method, StatusCode, header};
use serde::Serialize;
use zeroize::Zeroizing;

use super::http::{
    HttpClient, canonical_domain, canonical_nameservers, classify_standard_status,
    is_json_content_type, read_bounded_body, sensitive_header,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, NameserverUpdateReceipt, RegistrarInventoryAdapter,
    RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::{MAX_GODADDY_PAT_BYTES, ProviderSecret};
use dns_wire::{ZoneScan, parse_created_txt_record, parse_relative_owner};
use registrar_wire::{InventoryScan, parse_optional_operation_id, parse_single_domain_nameservers};

pub(super) type GoDaddyError = AdapterError;
pub(super) const ORIGIN: &str = "https://api.godaddy.com";
pub(super) const DOMAINS_PATH: &str = "/v3/domains/domain-names";
pub(super) const PAGE_SIZE: usize = 100;
pub(super) const MAX_DOMAINS: usize = 10_000;
const MAX_PAGES: usize = 1024;
const MAX_BODY: usize = 2 * 1024 * 1024;
const DNS_ZONES_PATH: &str = "/v3/domains/zones";
pub(super) const DNS_PAGE_SIZE: usize = 100;
pub(super) const MAX_DNS_RECORDS: usize = 1024;
const MAX_DNS_PAGES: u64 = MAX_DNS_RECORDS.div_ceil(DNS_PAGE_SIZE) as u64;
const USER_AGENT: &str = "GoodDealer/0.1 (GoDaddy Adapter)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum GoDaddyRegistrationStanding {
    Active,
    PendingTransfer,
    Inactive,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct GoDaddyRegistration {
    pub(super) domain: String,
    pub(super) registered_on: String,
    pub(super) expires_on: String,
    pub(super) auto_renew: bool,
    pub(super) transfer_locked: Option<bool>,
    pub(super) standing: GoDaddyRegistrationStanding,
    pub(super) authoritative_nameservers: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(clippy::upper_case_acronyms)]
pub(super) enum GoDaddyDnsRecordType {
    A,
    AAAA,
    CNAME,
    MX,
    TXT,
    NS,
    SRV,
    SOA,
    CAA,
}

impl GoDaddyDnsRecordType {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::A => "A",
            Self::AAAA => "AAAA",
            Self::CNAME => "CNAME",
            Self::MX => "MX",
            Self::TXT => "TXT",
            Self::NS => "NS",
            Self::SRV => "SRV",
            Self::SOA => "SOA",
            Self::CAA => "CAA",
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct GoDaddyDnsRecord {
    pub(super) record_id: Option<String>,
    pub(super) owner_name_ascii: String,
    pub(super) record_type: GoDaddyDnsRecordType,
    pub(super) data: String,
    pub(super) ttl_seconds: u32,
    pub(super) priority: Option<u16>,
    #[allow(dead_code)]
    pub(super) weight: Option<u16>,
    #[allow(dead_code)]
    pub(super) port: Option<u16>,
    #[allow(dead_code)]
    pub(super) service: Option<String>,
    #[allow(dead_code)]
    pub(super) protocol: Option<String>,
    #[allow(dead_code)]
    pub(super) flag: Option<u8>,
    #[allow(dead_code)]
    pub(super) tag: Option<String>,
}

impl std::fmt::Debug for GoDaddyDnsRecord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GoDaddyDnsRecord")
            .field("record_id", &self.record_id)
            .field("owner_name_ascii", &self.owner_name_ascii)
            .field("record_type", &self.record_type)
            .field("data", &"[REDACTED]")
            .field("ttl_seconds", &self.ttl_seconds)
            .field("priority", &self.priority)
            .finish_non_exhaustive()
    }
}

pub(super) fn dns_records_path(zone: &str) -> Result<String, AdapterError> {
    dns_wire::canonical_zone(zone)
        .filter(|canonical| canonical == zone)
        .map(|zone| format!("{DNS_ZONES_PATH}/{zone}/dns-records"))
        .ok_or(AdapterError::InputRejected)
}

/// Production adapter for `GoDaddy` Domains v3 REST API endpoints.
#[derive(Clone)]
pub(crate) struct GoDaddyAdapter {
    client: HttpClient,
}

impl GoDaddyAdapter {
    pub(crate) fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            client: HttpClient::production(ORIGIN, USER_AGENT)?,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_test_origin(
        origin: &str,
        cert: reqwest::Certificate,
    ) -> Result<Self, AdapterError> {
        Ok(Self {
            client: HttpClient::with_custom_root(origin, cert, USER_AGENT)?,
        })
    }

    async fn send_get(
        &self,
        path_and_query: &str,
        pat: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
        guard()?;
        let request = self
            .client
            .inner()
            .get(self.client.url(path_and_query))
            .header(
                header::AUTHORIZATION,
                sensitive_header(&format!("Bearer {pat}"))?,
            )
            .header(header::ACCEPT, "application/json")
            .header(header::CACHE_CONTROL, "no-store")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, false, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();
        classify_standard_status(status, &headers, false)?;
        if !is_json_content_type(&headers, true) {
            return Err(AdapterError::ProtocolRejected);
        }
        read_bounded_body(response, MAX_BODY, false, guard).await
    }
    async fn fetch_zone_records(
        &self,
        pat: &str,
        zone: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<GoDaddyDnsRecord>, AdapterError> {
        let base_path = dns_records_path(zone)?;
        let mut scan = ZoneScan::new(zone.to_owned());
        for page in 1..=MAX_DNS_PAGES {
            let path =
                format!("{base_path}?page={page}&pageSize={DNS_PAGE_SIZE}&totalRequired=true");
            let body = self.send_get(&path, pat, guard).await?;
            if !scan.accept(&body)? {
                return Ok(scan.into_records());
            }
        }
        Err(AdapterError::ProtocolRejected)
    }
}

impl RegistrarInventoryAdapter for GoDaddyAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Godaddy,
                ProviderExecution::RegistrarObserve,
            )?;
            let pat = extract_godaddy_pat(secret)?;
            guard()?;

            let mut scan = InventoryScan::default();
            let mut cursor: Option<Zeroizing<String>> = None;
            for _ in 0..MAX_PAGES {
                let query = encode_domains_query(PAGE_SIZE, cursor.as_deref().map(String::as_str));
                let path = format!("{DOMAINS_PATH}?{query}");
                let body = self.send_get(&path, pat, guard).await?;
                cursor = scan.accept(&body)?;
                if cursor.is_none() {
                    return Ok(scan
                        .into_registrations()
                        .into_iter()
                        .map(project_registrar_item)
                        .collect());
                }
            }
            Err(AdapterError::ProtocolRejected)
        })
    }
}

impl RegistrarNameserverAdapter for GoDaddyAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Godaddy,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let pat = extract_godaddy_pat(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let path = format!("{DOMAINS_PATH}/{clean}");
            let body = self.send_get(&path, pat, guard).await?;
            parse_single_domain_nameservers(&body, &clean)
        })
    }

    fn update_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        nameservers: &'a [String],
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<NameserverUpdateReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Godaddy,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let pat = extract_godaddy_pat(secret)?;
            let clean = canonical_domain(domain)?;
            let hosts = canonical_nameservers(nameservers)?;
            if !(2..=13).contains(&hosts.len()) {
                return Err(AdapterError::InputRejected);
            }
            guard()?;

            let path = format!("{DOMAINS_PATH}/{clean}/nameservers");
            let body_bytes = serde_json::to_vec(&hosts).map_err(|_| AdapterError::InputRejected)?;
            let request = self
                .client
                .inner()
                .request(Method::PUT, self.client.url(&path))
                .header(
                    header::AUTHORIZATION,
                    sensitive_header(&format!("Bearer {pat}"))?,
                )
                .header(header::ACCEPT, "application/json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(body_bytes)
                .build()
                .map_err(|_| AdapterError::InputRejected)?;
            let response = self.client.send_raw(request, true, guard).await?;
            let status = response.status();
            let headers = response.headers().clone();
            classify_standard_status(status, &headers, true)?;
            if !matches!(
                status,
                StatusCode::OK | StatusCode::ACCEPTED | StatusCode::NO_CONTENT
            ) {
                return Err(AdapterError::ProtocolRejected);
            }
            let body = read_bounded_body(response, 64 * 1024, true, guard).await?;
            let op_id = if !body.is_empty() && is_json_content_type(&headers, true) {
                parse_optional_operation_id(&body)?
            } else {
                None
            };
            Ok(NameserverUpdateReceipt {
                nameservers: hosts,
                provider_request_id: op_id,
                reconcile_required: true,
            })
        })
    }
}

impl DnsRecordReadAdapter for GoDaddyAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Godaddy, ProviderExecution::DnsObserve)?;
            let pat = extract_godaddy_pat(secret)?;
            let zone = dns_wire::canonical_zone(domain).ok_or(AdapterError::InputRejected)?;
            guard()?;

            let records = self.fetch_zone_records(pat, &zone, guard).await?;
            Ok(records
                .into_iter()
                .map(|rec| DnsRecordScanItem {
                    record_key: rec.record_id.unwrap_or_else(|| {
                        format!(
                            "{}:{}:{}",
                            rec.record_type.as_str(),
                            rec.owner_name_ascii,
                            rec.data
                        )
                    }),
                    record_type: rec.record_type.as_str().to_owned(),
                    owner_name_ascii: rec.owner_name_ascii,
                    ttl_seconds: Some(i64::from(rec.ttl_seconds)),
                    priority: rec.priority.map(i64::from),
                    canonical_value: rec.data,
                    proxied: None,
                })
                .collect())
        })
    }
}

impl DnsVerificationTxtAdapter for GoDaddyAdapter {
    fn read_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        owner_name_ascii: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<VerificationTxtSpec>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Godaddy, ProviderExecution::DnsObserve)?;
            let pat = extract_godaddy_pat(secret)?;
            let zone = dns_wire::canonical_zone(domain).ok_or(AdapterError::InputRejected)?;
            let (full_owner, _rel) = parse_relative_owner(owner_name_ascii, &zone)?;
            guard()?;

            let records = self.fetch_zone_records(pat, &zone, guard).await?;
            Ok(records
                .into_iter()
                .filter(|rec| {
                    rec.record_type == GoDaddyDnsRecordType::TXT
                        && rec.owner_name_ascii == full_owner
                })
                .map(|rec| VerificationTxtSpec {
                    owner_name_ascii: rec.owner_name_ascii,
                    txt_value: rec.data,
                })
                .collect())
        })
    }

    fn create_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        record: &'a VerificationTxtSpec,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<(), AdapterError>> {
        #[derive(Serialize)]
        struct CreateTxtBody<'a> {
            name: &'a str,
            #[serde(rename = "type")]
            record_type: &'static str,
            data: &'a str,
            ttl: u32,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Godaddy,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let pat = extract_godaddy_pat(secret)?;
            let zone = dns_wire::canonical_zone(domain).ok_or(AdapterError::InputRejected)?;
            let (full_owner, relative_name) =
                parse_relative_owner(&record.owner_name_ascii, &zone)?;
            if record.txt_value.is_empty()
                || record.txt_value.chars().count() > 512
                || record.txt_value.chars().any(char::is_control)
            {
                return Err(AdapterError::InputRejected);
            }
            let path = dns_records_path(&zone)?;
            let body_bytes = serde_json::to_vec(&CreateTxtBody {
                name: &relative_name,
                record_type: "TXT",
                data: &record.txt_value,
                ttl: 600,
            })
            .map_err(|_| AdapterError::InputRejected)?;
            guard()?;

            let request = self
                .client
                .inner()
                .request(Method::POST, self.client.url(&path))
                .header(
                    header::AUTHORIZATION,
                    sensitive_header(&format!("Bearer {pat}"))?,
                )
                .header(header::ACCEPT, "application/json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(body_bytes)
                .build()
                .map_err(|_| AdapterError::InputRejected)?;
            let response = self.client.send_raw(request, true, guard).await?;
            let status = response.status();
            let headers = response.headers().clone();
            if matches!(
                status,
                StatusCode::BAD_REQUEST | StatusCode::CONFLICT | StatusCode::UNPROCESSABLE_ENTITY
            ) {
                return Err(AdapterError::ProviderRejected);
            }
            classify_standard_status(status, &headers, true)?;
            if !matches!(status, StatusCode::CREATED | StatusCode::OK) {
                return Err(AdapterError::ProtocolRejected);
            }
            let body = read_bounded_body(response, 64 * 1024, true, guard).await?;
            if !body.is_empty() {
                if !is_json_content_type(&headers, true) {
                    return Err(AdapterError::OutcomeUnknown);
                }
                parse_created_txt_record(&body, &zone, &full_owner)?;
            }
            Ok(())
        })
    }
}

fn encode_domains_query(page_size: usize, cursor: Option<&str>) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    serializer.append_pair("pageSize", &page_size.to_string());
    if let Some(token) = cursor {
        serializer.append_pair("pageToken", token);
    }
    serializer.finish()
}

fn extract_godaddy_pat(secret: &ProviderSecret) -> Result<&str, AdapterError> {
    let ProviderSecret::GoDaddy { pat } = secret else {
        return Err(AdapterError::InputRejected);
    };
    if pat.is_empty() || pat.len() > MAX_GODADDY_PAT_BYTES {
        return Err(AdapterError::InputRejected);
    }
    Ok(pat.as_str())
}

fn project_registrar_item(reg: GoDaddyRegistration) -> RegistrarScanItem {
    let is_active_registration = reg.standing != GoDaddyRegistrationStanding::Inactive;
    let token = format!(
        "gd-reg:{}:{}:{}:{:?}",
        reg.registered_on, reg.expires_on, reg.auto_renew, reg.standing
    );
    RegistrarScanItem {
        domain: reg.domain,
        registrar_name: Some("godaddy".to_owned()),
        registered_on: Some(reg.registered_on),
        expires_on: Some(reg.expires_on),
        auto_renew: Some(reg.auto_renew),
        registrar_lock: reg.transfer_locked,
        authoritative_nameservers: reg.authoritative_nameservers,
        provider_version_token: token,
        is_active_registration,
    }
}
