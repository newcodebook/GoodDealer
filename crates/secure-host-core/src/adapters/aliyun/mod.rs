//! Alibaba Cloud (Aliyun) Domain 2018-01-29 capability adapter covering Registrar inventory
//! and Registrar nameserver reads/updates signed with ACS3-HMAC-SHA256 (`ADR-0036`).

pub(crate) mod registrar_wire;
pub(crate) mod signing;

use gooddealer_local_storage::{ProviderExecution, ProviderPlatform, RegistrarScanItem};
use reqwest::{StatusCode, header};
use serde::Deserialize;
use time::OffsetDateTime;
use zeroize::Zeroizing;

use super::http::{
    HttpClient, canonical_domain, canonical_nameservers, is_json_content_type, read_bounded_body,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, NameserverUpdateReceipt,
    RegistrarInventoryAdapter, RegistrarNameserverAdapter,
};
use crate::credentials::ProviderSecret;
use registrar_wire::InventoryScan;
use signing::{SignedRequest, lower_hex};

pub(super) type AliyunError = AdapterError;
const ORIGIN: &str = "https://domain.aliyuncs.com";
pub(super) const PAGE_SIZE: usize = 50;
pub(super) const MAX_REGISTRATIONS: usize = 10_000;
const MAX_BODY: usize = 512 * 1024;
const USER_AGENT: &str = "GoodDealer/0.1 (Aliyun Adapter)";

pub(super) struct AliyunCredential<'a> {
    pub(super) key: &'a Zeroizing<String>,
    pub(super) secret: &'a Zeroizing<String>,
}

pub(super) struct AliyunRegistration {
    pub(super) domain: String,
    pub(super) registered_on: String,
    pub(super) expires_on: String,
    pub(super) auto_renew: Option<bool>,
    pub(super) active: bool,
}

/// Outcome of an Alibaba Cloud asynchronous domain task checked via `QueryTaskDetailList`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AliyunTaskStatus {
    Pending,
    Succeeded,
    Failed,
}

/// Production adapter for Alibaba Cloud Domain `2018-01-29` RPC/ACS3 endpoints.
#[derive(Clone)]
pub(crate) struct AliyunAdapter {
    client: HttpClient,
}

impl AliyunAdapter {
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

    /// Queries the status of an asynchronous Domain API task (`SaveBatchTaskForModifyingDomainDns`).
    pub(crate) async fn query_dns_task_status(
        &self,
        ctx: AdapterContext<'_>,
        secret: &ProviderSecret,
        task_no: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<AliyunTaskStatus, AdapterError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct TaskDetail {
            task_status_code: i64,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct DataList {
            #[serde(default)]
            task_detail: Vec<TaskDetail>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct TaskListReply {
            #[serde(default)]
            data: Option<DataList>,
        }

        ctx.admit(
            ProviderPlatform::Aliyun,
            ProviderExecution::RegistrarNameserverRead,
        )?;
        let cred = extract_aliyun_secret(secret)?;
        let clean_task = task_no.trim();
        if clean_task.is_empty()
            || clean_task.len() > 128
            || !clean_task.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(AdapterError::InputRejected);
        }
        guard()?;

        let query = build_sorted_query(&[
            ("PageNum".to_owned(), "1".to_owned()),
            ("PageSize".to_owned(), "10".to_owned()),
            ("TaskNo".to_owned(), clean_task.to_owned()),
        ]);
        let body = self
            .send_acs3("QueryTaskDetailList", &query, &cred, false, guard)
            .await?;
        let reply: TaskListReply =
            serde_json::from_slice(&body).map_err(|_| AdapterError::ProtocolRejected)?;
        let details = reply.data.map(|d| d.task_detail).unwrap_or_default();
        if details.is_empty() {
            return Ok(AliyunTaskStatus::Pending);
        }
        let mut any_pending = false;
        for item in details {
            match item.task_status_code {
                3 => return Ok(AliyunTaskStatus::Failed),
                0 | 1 => any_pending = true,
                2 => {}
                _ => return Err(AdapterError::ProtocolRejected),
            }
        }
        Ok(if any_pending {
            AliyunTaskStatus::Pending
        } else {
            AliyunTaskStatus::Succeeded
        })
    }

    async fn send_acs3(
        &self,
        action: &str,
        canonical_query: &str,
        cred: &AliyunCredential<'_>,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
        guard()?;
        let mut nonce = [0_u8; 16];
        getrandom::fill(&mut nonce).map_err(|_| AdapterError::Unavailable)?;
        let now = OffsetDateTime::now_utc();
        let date = format!(
            "{}T{:02}:{:02}:{:02}Z",
            now.date(),
            now.hour(),
            now.minute(),
            now.second()
        );
        let nonce_hex = lower_hex(&nonce);
        let signed = SignedRequest::for_domain_action(action, canonical_query, &date, &nonce_hex);
        let headers = signed.headers(cred)?;
        let path = if canonical_query.is_empty() {
            "/".to_owned()
        } else {
            format!("/?{canonical_query}")
        };
        let request = self
            .client
            .inner()
            .post(self.client.url(&path))
            .headers(headers)
            .header(header::ACCEPT, "application/json")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let resp_headers = response.headers().clone();

        match status {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED => return Err(AdapterError::AuthenticationRequired),
            StatusCode::FORBIDDEN => return Err(AdapterError::Forbidden),
            StatusCode::TOO_MANY_REQUESTS => {
                return Err(AdapterError::RateLimited {
                    retry_after_seconds: 60,
                });
            }
            StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND => {
                let err_body = read_bounded_body(response, 16 * 1024, false, guard).await?;
                return Err(classify_error_response(&err_body, mutation));
            }
            s if s.is_server_error() => {
                return Err(if mutation {
                    AdapterError::OutcomeUnknown
                } else {
                    AdapterError::Unavailable
                });
            }
            _ => {
                return Err(if mutation {
                    AdapterError::OutcomeUnknown
                } else {
                    AdapterError::ProtocolRejected
                });
            }
        }
        if !is_json_content_type(&resp_headers, true) {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        read_bounded_body(response, MAX_BODY, mutation, guard).await
    }
}

impl RegistrarInventoryAdapter for AliyunAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Aliyun,
                ProviderExecution::RegistrarObserve,
            )?;
            let cred = extract_aliyun_secret(secret)?;
            guard()?;

            let mut scan = InventoryScan::default();
            loop {
                let query = format!("PageNum={}&PageSize={PAGE_SIZE}", scan.next_page());
                let body = self
                    .send_acs3("QueryDomainList", &query, &cred, false, guard)
                    .await?;
                if scan.accept(&body)? {
                    return Ok(scan
                        .into_registrations()
                        .into_iter()
                        .map(project_registrar_item)
                        .collect());
                }
            }
        })
    }
}

impl RegistrarNameserverAdapter for AliyunAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct DnsListWire {
            #[serde(default)]
            dns: Vec<String>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct DomainDetailWire {
            #[serde(default)]
            domain_name: Option<String>,
            #[serde(default)]
            dns_list: Option<DnsListWire>,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Aliyun,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let cred = extract_aliyun_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let query = build_sorted_query(&[("DomainName".to_owned(), clean.clone())]);
            let body = self
                .send_acs3("QueryDomainByDomainName", &query, &cred, false, guard)
                .await?;
            let wire: DomainDetailWire =
                serde_json::from_slice(&body).map_err(|_| AdapterError::ProtocolRejected)?;
            if let Some(ref returned_domain) = wire.domain_name
                && canonical_domain(returned_domain)? != clean
            {
                return Err(AdapterError::ProtocolRejected);
            }
            let mut out = Vec::new();
            if let Some(list) = wire.dns_list {
                if list.dns.len() > 16 {
                    return Err(AdapterError::ProtocolRejected);
                }
                for raw in list.dns {
                    out.push(canonical_domain(&raw).map_err(|_| AdapterError::ProtocolRejected)?);
                }
            }
            out.sort();
            out.dedup();
            Ok(out)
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
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct BatchTaskReply {
            #[serde(default)]
            task_no: Option<String>,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Aliyun,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let cred = extract_aliyun_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let hosts = canonical_nameservers(nameservers)?;
            guard()?;

            let mut params = vec![
                ("AliyunDns".to_owned(), "false".to_owned()),
                ("DomainName.1".to_owned(), clean),
            ];
            for (idx, host) in hosts.iter().enumerate() {
                params.push((format!("DomainNameServer.{}", idx + 1), host.clone()));
            }
            let query = build_sorted_query(&params);
            let body = self
                .send_acs3(
                    "SaveBatchTaskForModifyingDomainDns",
                    &query,
                    &cred,
                    true,
                    guard,
                )
                .await?;
            let reply: BatchTaskReply =
                serde_json::from_slice(&body).map_err(|_| AdapterError::OutcomeUnknown)?;
            let task_no = reply
                .task_no
                .map(|s| s.trim().to_owned())
                .filter(|s| {
                    !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_graphic())
                })
                .ok_or(AdapterError::OutcomeUnknown)?;
            Ok(NameserverUpdateReceipt {
                nameservers: hosts,
                provider_request_id: Some(task_no),
                reconcile_required: true,
            })
        })
    }
}

fn extract_aliyun_secret(secret: &ProviderSecret) -> Result<AliyunCredential<'_>, AdapterError> {
    let ProviderSecret::Aliyun {
        access_key_id,
        access_key_secret,
    } = secret
    else {
        return Err(AdapterError::InputRejected);
    };
    if access_key_id.is_empty()
        || access_key_id.len() > 512
        || access_key_secret.is_empty()
        || access_key_secret.len() > 512
    {
        return Err(AdapterError::InputRejected);
    }
    Ok(AliyunCredential {
        key: access_key_id,
        secret: access_key_secret,
    })
}

fn classify_error_response(body: &[u8], mutation: bool) -> AdapterError {
    #[derive(Deserialize)]
    struct ErrorWire {
        #[serde(rename = "Code")]
        code: Option<String>,
    }
    let code = serde_json::from_slice::<ErrorWire>(body)
        .ok()
        .and_then(|wire| wire.code);
    match code.as_deref() {
        Some(c)
            if c == "InvalidAccessKeyId.NotFound"
                || c.starts_with("InvalidAccessKeyId")
                || c == "SignatureDoesNotMatch"
                || c == "IncompleteSignature"
                || c.starts_with("InvalidSecurityToken") =>
        {
            AdapterError::AuthenticationRequired
        }
        Some(c)
            if c.starts_with("Forbidden")
                || c.starts_with("NoPermission")
                || c.starts_with("Unauthorized") =>
        {
            AdapterError::Forbidden
        }
        Some(c) if c.starts_with("Throttling") => AdapterError::RateLimited {
            retry_after_seconds: 60,
        },
        Some("DomainNotExist") => AdapterError::NotFound,
        _ => {
            if mutation {
                AdapterError::ProviderRejected
            } else {
                AdapterError::ProtocolRejected
            }
        }
    }
}

fn build_sorted_query(pairs: &[(String, String)]) -> String {
    let mut sorted: Vec<(String, String)> = pairs
        .iter()
        .map(|(k, v)| (rfc3986_encode(k), rfc3986_encode(v)))
        .collect();
    sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    sorted
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

fn rfc3986_encode(input: &str) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(*byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn project_registrar_item(reg: AliyunRegistration) -> RegistrarScanItem {
    let token = format!(
        "ali-reg:{}:{}:{}:{}",
        reg.registered_on,
        reg.expires_on,
        reg.auto_renew.map_or("none", |b| if b { "1" } else { "0" }),
        reg.active
    );
    RegistrarScanItem {
        domain: reg.domain,
        registrar_name: Some("aliyun".to_owned()),
        registered_on: Some(reg.registered_on),
        expires_on: Some(reg.expires_on),
        auto_renew: reg.auto_renew,
        registrar_lock: None,
        authoritative_nameservers: Vec::new(),
        provider_version_token: token,
        is_active_registration: reg.active,
    }
}
