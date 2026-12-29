//! Porkbun capability adapter covering Registrar inventory, authoritative nameserver updates,
//! DNS zone record observation, and verification TXT creation (`ADR-0036`).
//!
//! Security invariant: Porkbun API credentials are transmitted **exclusively** in sensitive HTTP
//! request headers (`x-api-key`, `x-secret-api-key`) and NEVER inside any JSON request body.

pub(crate) mod delegation_wire;
pub(crate) mod dns_wire;
pub(crate) mod registrar_wire;

use gooddealer_local_storage::{
    DnsRecordScanItem, ProviderExecution, ProviderPlatform, RegistrarScanItem,
};
use reqwest::{Method, StatusCode, header};
use serde::{Deserialize, Serialize};

use super::http::{
    HttpClient, canonical_domain, canonical_nameservers, classify_standard_status,
    is_json_content_type, read_bounded_body, sensitive_header,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, NameserverUpdateReceipt, RegistrarInventoryAdapter,
    RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;
use registrar_wire::InventoryScan;

pub(super) type PorkbunError = AdapterError;
pub(super) const PAGE_SIZE: usize = 1000;
pub(super) const MAX_DOMAINS: usize = 10_000;
const MAX_PAGES: usize = MAX_DOMAINS / PAGE_SIZE + 1;
const MAX_BODY: usize = 4 * 1024 * 1024;
const ORIGIN: &str = "https://api.porkbun.com";
const LIST_PATH: &str = "/api/json/v3/domain/listAll";
const DNS_RETRIEVE_PATH: &str = "/api/json/v3/dns/retrieve";
const DNS_CREATE_PATH: &str = "/api/json/v3/dns/create";
const GET_NS_PATH: &str = "/api/json/v3/domain/getNs";
const UPDATE_NS_PATH: &str = "/api/json/v3/domain/updateNs";
const USER_AGENT: &str = "GoodDealer/0.1 (Porkbun Adapter)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PorkbunRegistrationStanding {
    Active,
    Pending,
    Inactive,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct PorkbunRegistration {
    pub(super) domain: String,
    pub(super) registered_on: String,
    pub(super) expires_on: Option<String>,
    pub(super) auto_renew: bool,
    pub(super) transfer_locked: bool,
    pub(super) api_access: bool,
    pub(super) standing: PorkbunRegistrationStanding,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(clippy::upper_case_acronyms)]
pub(super) enum PorkbunDnsRecordType {
    A,
    AAAA,
    MX,
    CNAME,
    ALIAS,
    TXT,
    NS,
    SRV,
    TLSA,
    CAA,
    SSHFP,
    HTTPS,
    SVCB,
    DS,
    SMIMEA,
    OPENPGPKEY,
}

impl PorkbunDnsRecordType {
    const ALL: [Self; 16] = [
        Self::A,
        Self::AAAA,
        Self::MX,
        Self::CNAME,
        Self::ALIAS,
        Self::TXT,
        Self::NS,
        Self::SRV,
        Self::TLSA,
        Self::CAA,
        Self::SSHFP,
        Self::HTTPS,
        Self::SVCB,
        Self::DS,
        Self::SMIMEA,
        Self::OPENPGPKEY,
    ];

    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::A => "A",
            Self::AAAA => "AAAA",
            Self::MX => "MX",
            Self::CNAME => "CNAME",
            Self::ALIAS => "ALIAS",
            Self::TXT => "TXT",
            Self::NS => "NS",
            Self::SRV => "SRV",
            Self::TLSA => "TLSA",
            Self::CAA => "CAA",
            Self::SSHFP => "SSHFP",
            Self::HTTPS => "HTTPS",
            Self::SVCB => "SVCB",
            Self::DS => "DS",
            Self::SMIMEA => "SMIMEA",
            Self::OPENPGPKEY => "OPENPGPKEY",
        }
    }

    pub(super) fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct PorkbunDnsRecord {
    pub(super) record_id: String,
    pub(super) owner_name_ascii: String,
    pub(super) record_type: PorkbunDnsRecordType,
    pub(super) content: String,
    pub(super) ttl_seconds: u32,
    pub(super) priority: Option<u16>,
}

impl std::fmt::Debug for PorkbunDnsRecord {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PorkbunDnsRecord")
            .field("record_id", &self.record_id)
            .field("owner_name_ascii", &self.owner_name_ascii)
            .field("record_type", &self.record_type)
            .field("content", &"[REDACTED]")
            .field("ttl_seconds", &self.ttl_seconds)
            .field("priority", &self.priority)
            .finish()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum PorkbunDnsZone {
    Records {
        records: Vec<PorkbunDnsRecord>,
        answered_elsewhere: bool,
    },
    ApiAccessDisabled,
    NotInAccount,
    DomainNotActive,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum PorkbunDelegation {
    Nameservers(Vec<String>),
    ApiAccessDisabled,
    NotInAccount,
    DomainNotActive,
}

pub(super) fn status_class(status: StatusCode) -> Result<(), AdapterError> {
    match status {
        StatusCode::OK => Ok(()),
        StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            Err(AdapterError::AuthenticationRequired)
        }
        StatusCode::TOO_MANY_REQUESTS => Err(AdapterError::RateLimited {
            retry_after_seconds: 60,
        }),
        s if s.is_server_error() => Err(AdapterError::Unavailable),
        _ => Err(AdapterError::ProtocolRejected),
    }
}

/// Bounded request descriptor for [`PorkbunAdapter::send`].
struct PorkbunRequest<'a> {
    method: Method,
    path: &'a str,
    allow_400_body: bool,
    mutation: bool,
}

/// Production adapter for Porkbun v3 JSON endpoints.
#[derive(Clone)]
pub(crate) struct PorkbunAdapter {
    client: HttpClient,
}

impl PorkbunAdapter {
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

    async fn send<B: Serialize + Sync>(
        &self,
        req: PorkbunRequest<'_>,
        api_key: &str,
        api_secret: &str,
        json_body: Option<&B>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<(StatusCode, zeroize::Zeroizing<Vec<u8>>), AdapterError> {
        guard()?;
        let mut builder = self
            .client
            .inner()
            .request(req.method, self.client.url(req.path))
            .header("x-api-key", sensitive_header(api_key)?)
            .header("x-secret-api-key", sensitive_header(api_secret)?)
            .header(header::ACCEPT, "application/json")
            .header(header::CACHE_CONTROL, "no-store");
        if let Some(payload) = json_body {
            let bytes = serde_json::to_vec(payload).map_err(|_| AdapterError::InputRejected)?;
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(bytes);
        }
        let request = builder.build().map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, req.mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();

        if status != StatusCode::OK && !(req.allow_400_body && status == StatusCode::BAD_REQUEST) {
            if status == StatusCode::BAD_REQUEST {
                return Err(AdapterError::AuthenticationRequired);
            }
            classify_standard_status(status, &headers, req.mutation)?;
            return Err(AdapterError::ProtocolRejected);
        }
        if !is_json_content_type(&headers, true) {
            return Err(if req.mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        let body = read_bounded_body(response, MAX_BODY, req.mutation, guard).await?;
        Ok((status, body))
    }

    async fn fetch_dns_zone(
        &self,
        api_key: &str,
        api_secret: &str,
        zone: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<PorkbunDnsRecord>, AdapterError> {
        let path = format!("{DNS_RETRIEVE_PATH}/{zone}");
        let (status, body) = self
            .send::<()>(
                PorkbunRequest {
                    method: Method::GET,
                    path: &path,
                    allow_400_body: true,
                    mutation: false,
                },
                api_key,
                api_secret,
                None,
                guard,
            )
            .await?;
        match dns_wire::classify(status, zone, &body)? {
            PorkbunDnsZone::Records { records, .. } => Ok(records),
            PorkbunDnsZone::ApiAccessDisabled => Err(AdapterError::Forbidden),
            PorkbunDnsZone::NotInAccount => Err(AdapterError::NotFound),
            PorkbunDnsZone::DomainNotActive => Err(AdapterError::ProviderRejected),
        }
    }
}

impl RegistrarInventoryAdapter for PorkbunAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct ListAllBody {
            start: usize,
            sort_name: &'static str,
            sort_direction: &'static str,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Porkbun,
                ProviderExecution::RegistrarObserve,
            )?;
            let (api_key, api_secret) = extract_porkbun_secret(secret)?;
            guard()?;

            let mut scan = InventoryScan::default();
            for page in 0..MAX_PAGES {
                let body_req = ListAllBody {
                    start: page * PAGE_SIZE,
                    sort_name: "domain",
                    sort_direction: "asc",
                };
                let (_status, body) = self
                    .send(
                        PorkbunRequest {
                            method: Method::POST,
                            path: LIST_PATH,
                            allow_400_body: false,
                            mutation: false,
                        },
                        api_key,
                        api_secret,
                        Some(&body_req),
                        guard,
                    )
                    .await?;
                if !scan.accept(&body)? {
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

impl RegistrarNameserverAdapter for PorkbunAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Porkbun,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let (api_key, api_secret) = extract_porkbun_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let path = format!("{GET_NS_PATH}/{clean}");
            let (status, body) = self
                .send::<()>(
                    PorkbunRequest {
                        method: Method::GET,
                        path: &path,
                        allow_400_body: true,
                        mutation: false,
                    },
                    api_key,
                    api_secret,
                    None,
                    guard,
                )
                .await?;
            match delegation_wire::classify(status, &body)? {
                PorkbunDelegation::Nameservers(ns) => Ok(ns),
                PorkbunDelegation::ApiAccessDisabled => Err(AdapterError::Forbidden),
                PorkbunDelegation::NotInAccount => Err(AdapterError::NotFound),
                PorkbunDelegation::DomainNotActive => Err(AdapterError::ProviderRejected),
            }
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
        #[derive(Serialize)]
        struct UpdateNsBody<'a> {
            ns: &'a [String],
        }
        #[derive(Deserialize)]
        struct StatusReply {
            status: String,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Porkbun,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let (api_key, api_secret) = extract_porkbun_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let hosts = canonical_nameservers(nameservers)?;
            guard()?;

            let path = format!("{UPDATE_NS_PATH}/{clean}");
            let req_body = UpdateNsBody { ns: &hosts };
            let (status, body) = self
                .send(
                    PorkbunRequest {
                        method: Method::POST,
                        path: &path,
                        allow_400_body: true,
                        mutation: true,
                    },
                    api_key,
                    api_secret,
                    Some(&req_body),
                    guard,
                )
                .await?;
            if status == StatusCode::BAD_REQUEST {
                return Err(map_porkbun_400(&body));
            }
            let reply: StatusReply =
                serde_json::from_slice(&body).map_err(|_| AdapterError::ProtocolRejected)?;
            if reply.status != "SUCCESS" {
                return Err(AdapterError::ProviderRejected);
            }
            Ok(NameserverUpdateReceipt {
                nameservers: hosts,
                provider_request_id: None,
                reconcile_required: true,
            })
        })
    }
}

impl DnsRecordReadAdapter for PorkbunAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Porkbun, ProviderExecution::DnsObserve)?;
            let (api_key, api_secret) = extract_porkbun_secret(secret)?;
            let zone = dns_wire::canonical_zone(domain).ok_or(AdapterError::InputRejected)?;
            guard()?;

            let records = self
                .fetch_dns_zone(api_key, api_secret, &zone, guard)
                .await?;
            Ok(records
                .into_iter()
                .map(|rec| DnsRecordScanItem {
                    record_key: rec.record_id,
                    record_type: rec.record_type.as_str().to_owned(),
                    owner_name_ascii: rec.owner_name_ascii,
                    ttl_seconds: Some(i64::from(rec.ttl_seconds)),
                    priority: rec.priority.map(i64::from),
                    canonical_value: rec.content,
                    proxied: None,
                })
                .collect())
        })
    }
}

impl DnsVerificationTxtAdapter for PorkbunAdapter {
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
            ctx.admit(ProviderPlatform::Porkbun, ProviderExecution::DnsObserve)?;
            let (api_key, api_secret) = extract_porkbun_secret(secret)?;
            let zone = dns_wire::canonical_zone(domain).ok_or(AdapterError::InputRejected)?;
            let (full_owner, _relative) = parse_relative_owner(owner_name_ascii, &zone)?;
            guard()?;

            let records = self
                .fetch_dns_zone(api_key, api_secret, &zone, guard)
                .await?;
            Ok(records
                .into_iter()
                .filter(|rec| {
                    rec.record_type == PorkbunDnsRecordType::TXT
                        && rec.owner_name_ascii == full_owner
                })
                .map(|rec| VerificationTxtSpec {
                    owner_name_ascii: rec.owner_name_ascii,
                    txt_value: rec.content,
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
            content: &'a str,
            ttl: &'static str,
        }
        #[derive(Deserialize)]
        struct CreateReply {
            status: String,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Porkbun,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let (api_key, api_secret) = extract_porkbun_secret(secret)?;
            let zone = dns_wire::canonical_zone(domain).ok_or(AdapterError::InputRejected)?;
            let (_full_owner, relative) = parse_relative_owner(&record.owner_name_ascii, &zone)?;
            if record.txt_value.is_empty()
                || record.txt_value.len() > 2048
                || record.txt_value.chars().any(char::is_control)
            {
                return Err(AdapterError::InputRejected);
            }
            guard()?;

            let path = format!("{DNS_CREATE_PATH}/{zone}");
            let body_req = CreateTxtBody {
                name: &relative,
                record_type: "TXT",
                content: &record.txt_value,
                ttl: "600",
            };
            let (status, body) = self
                .send(
                    PorkbunRequest {
                        method: Method::POST,
                        path: &path,
                        allow_400_body: true,
                        mutation: true,
                    },
                    api_key,
                    api_secret,
                    Some(&body_req),
                    guard,
                )
                .await?;
            if status == StatusCode::BAD_REQUEST {
                return Err(map_porkbun_400(&body));
            }
            let reply: CreateReply =
                serde_json::from_slice(&body).map_err(|_| AdapterError::ProtocolRejected)?;
            if reply.status != "SUCCESS" {
                return Err(AdapterError::ProviderRejected);
            }
            Ok(())
        })
    }
}

fn extract_porkbun_secret(secret: &ProviderSecret) -> Result<(&str, &str), AdapterError> {
    let ProviderSecret::Porkbun {
        api_key,
        api_secret,
    } = secret
    else {
        return Err(AdapterError::InputRejected);
    };
    if api_key.is_empty() || api_key.len() > 512 || api_secret.is_empty() || api_secret.len() > 512
    {
        return Err(AdapterError::InputRejected);
    }
    Ok((api_key.as_str(), api_secret.as_str()))
}

fn map_porkbun_400(body: &[u8]) -> AdapterError {
    match dns_wire::rejection(body) {
        Ok(PorkbunDnsZone::ApiAccessDisabled) => AdapterError::Forbidden,
        Ok(PorkbunDnsZone::NotInAccount) => AdapterError::NotFound,
        Ok(PorkbunDnsZone::DomainNotActive) => AdapterError::ProviderRejected,
        Ok(PorkbunDnsZone::Records { .. }) => AdapterError::ProtocolRejected,
        Err(err) => err,
    }
}

fn parse_relative_owner(owner: &str, zone: &str) -> Result<(String, String), AdapterError> {
    let clean = owner.trim().trim_end_matches('.').to_ascii_lowercase();
    if clean.is_empty() || clean == "@" || clean == zone {
        return Ok((zone.to_owned(), String::new()));
    }
    let Some(relative) = clean
        .strip_suffix(zone)
        .and_then(|prefix| prefix.strip_suffix('.'))
    else {
        return Err(AdapterError::InputRejected);
    };
    if relative.is_empty()
        || !relative.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|byte| {
                    byte.is_ascii_lowercase()
                        || byte.is_ascii_digit()
                        || matches!(byte, b'-' | b'_')
                })
        })
    {
        return Err(AdapterError::InputRejected);
    }
    let rel = relative.to_owned();
    Ok((clean, rel))
}

fn project_registrar_item(reg: PorkbunRegistration) -> RegistrarScanItem {
    let is_active_registration = reg.standing != PorkbunRegistrationStanding::Inactive;
    let token = format!(
        "pb-reg:{}:{}:{}:{}:{}:{:?}",
        reg.registered_on,
        reg.expires_on.as_deref().unwrap_or("none"),
        reg.auto_renew,
        reg.transfer_locked,
        reg.api_access,
        reg.standing
    );
    RegistrarScanItem {
        domain: reg.domain,
        registrar_name: Some("porkbun".to_owned()),
        registered_on: Some(reg.registered_on),
        expires_on: reg.expires_on,
        auto_renew: Some(reg.auto_renew),
        registrar_lock: Some(reg.transfer_locked),
        authoritative_nameservers: Vec::new(),
        provider_version_token: token,
        is_active_registration,
    }
}
