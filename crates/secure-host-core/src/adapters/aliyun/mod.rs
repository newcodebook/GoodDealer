//! Alibaba Cloud (Aliyun) Domain `2018-01-29` and `Alidns` `2015-01-09` capability adapter
//! covering Registrar inventory, nameserver reads/updates, DNS zone inventory/provisioning,
//! record reads/imports, and verification TXT records signed with ACS3-HMAC-SHA256 (`ADR-0036`).

pub(crate) mod dns_wire;
pub(crate) mod registrar_wire;
pub(crate) mod signing;

use gooddealer_local_storage::{
    DnsRecordScanItem, DnsZoneScanItem, ProviderExecution, ProviderPlatform, RegistrarScanItem,
};
use reqwest::{StatusCode, header};
use serde::Deserialize;
use time::OffsetDateTime;
use zeroize::Zeroizing;

use super::http::{
    HttpClient, canonical_domain, canonical_nameservers, is_json_content_type, read_bounded_body,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsImportReceipt, DnsImportRecord,
    DnsRecordReadAdapter, DnsVerificationTxtAdapter, DnsZoneInventoryAdapter,
    DnsZoneProvisionAdapter, NameserverUpdateReceipt, ProvisionedDnsZone,
    RegistrarInventoryAdapter, RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;
use dns_wire::{
    ALIDNS_RECORD_PAGE_SIZE, ALIDNS_ZONE_PAGE_SIZE, DomainScan, MAX_ALIDNS_REQUESTS, RecordScan,
    build_zone_scan_item, clamp_alidns_ttl, existing_value_matches, normalize_alidns_rr,
    parse_add_domain, parse_add_record_id, parse_delete_domain, parse_domain_info,
};
use registrar_wire::InventoryScan;
use signing::{SignedRequest, lower_hex};

pub(super) type AliyunError = AdapterError;
const ORIGIN: &str = "https://domain.aliyuncs.com";
const ALIDNS_ORIGIN: &str = "https://alidns.aliyuncs.com";
pub(super) const PAGE_SIZE: usize = 50;
pub(super) const MAX_REGISTRATIONS: usize = 10_000;
const MAX_BODY: usize = 512 * 1024;
const MAX_ALIDNS_BODY: usize = 4 * 1024 * 1024;
const USER_AGENT: &str = "GoodDealer/0.1 (Aliyun Adapter)";

#[derive(Clone, Copy)]
enum AliyunServiceKind {
    Domain,
    Alidns,
}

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

/// Production adapter for Alibaba Cloud Domain `2018-01-29` and `Alidns` `2015-01-09` RPC/ACS3 endpoints.
#[derive(Clone)]
pub(crate) struct AliyunAdapter {
    client: HttpClient,
    alidns_client: HttpClient,
}

impl AliyunAdapter {
    pub(crate) fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            client: HttpClient::production(ORIGIN, USER_AGENT)?,
            alidns_client: HttpClient::production(ALIDNS_ORIGIN, USER_AGENT)?,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_test_origin(
        origin: &str,
        cert: reqwest::Certificate,
    ) -> Result<Self, AdapterError> {
        Ok(Self {
            client: HttpClient::with_custom_root(origin, cert.clone(), USER_AGENT)?,
            alidns_client: HttpClient::with_custom_root(origin, cert, USER_AGENT)?,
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
        self.send_acs3_service(
            AliyunServiceKind::Domain,
            action,
            canonical_query,
            cred,
            mutation,
            guard,
        )
        .await
    }

    async fn send_acs3_service(
        &self,
        service: AliyunServiceKind,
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
        let (client, signed, max_body) = match service {
            AliyunServiceKind::Domain => (
                &self.client,
                SignedRequest::for_domain_action(action, canonical_query, &date, &nonce_hex),
                MAX_BODY,
            ),
            AliyunServiceKind::Alidns => (
                &self.alidns_client,
                SignedRequest::for_alidns_action(action, canonical_query, &date, &nonce_hex),
                MAX_ALIDNS_BODY,
            ),
        };
        let headers = signed.headers(cred)?;
        let path = if canonical_query.is_empty() {
            "/".to_owned()
        } else {
            format!("/?{canonical_query}")
        };
        let request = client
            .inner()
            .post(client.url(&path))
            .headers(headers)
            .header(header::ACCEPT, "application/json")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = client.send_raw(request, mutation, guard).await?;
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
        read_bounded_body(response, max_body, mutation, guard).await
    }

    async fn fetch_alidns_domain_info(
        &self,
        cred: &AliyunCredential<'_>,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<dns_wire::AlidnsDomainInfo, AdapterError> {
        let query = build_sorted_query(&[("DomainName".to_owned(), domain.to_owned())]);
        let body = self
            .send_acs3_service(
                AliyunServiceKind::Alidns,
                "DescribeDomainInfo",
                &query,
                cred,
                false,
                guard,
            )
            .await?;
        parse_domain_info(&body, domain)
    }

    async fn fetch_alidns_records(
        &self,
        cred: &AliyunCredential<'_>,
        zone: &str,
        rr_keyword: Option<&str>,
        type_keyword: Option<&str>,
        requests_used: &mut usize,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<DnsRecordScanItem>, AdapterError> {
        let mut scan = RecordScan::new(zone.to_owned());
        loop {
            *requests_used += 1;
            if *requests_used > MAX_ALIDNS_REQUESTS {
                return Err(AdapterError::ProtocolRejected);
            }
            let mut params = vec![
                ("DomainName".to_owned(), zone.to_owned()),
                ("PageNumber".to_owned(), scan.next_page().to_string()),
                ("PageSize".to_owned(), ALIDNS_RECORD_PAGE_SIZE.to_string()),
            ];
            if let Some(rr) = rr_keyword {
                params.push(("RRKeyWord".to_owned(), rr.to_owned()));
            }
            if let Some(ty) = type_keyword {
                params.push(("TypeKeyWord".to_owned(), ty.to_owned()));
            }
            let query = build_sorted_query(&params);
            let body = self
                .send_acs3_service(
                    AliyunServiceKind::Alidns,
                    "DescribeDomainRecords",
                    &query,
                    cred,
                    false,
                    guard,
                )
                .await?;
            if scan.accept(&body)? {
                return Ok(scan.into_records());
            }
        }
    }

    async fn add_alidns_record(
        &self,
        cred: &AliyunCredential<'_>,
        zone: &str,
        record: &DnsImportRecord,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<(), AdapterError> {
        let (_full_owner, rr) = normalize_alidns_rr(&record.owner_name_ascii, zone)?;
        if record.content.is_empty()
            || record.content.len() > 2048
            || record.content.chars().any(char::is_control)
        {
            return Err(AdapterError::InputRejected);
        }
        let ttl = clamp_alidns_ttl(record.ttl_seconds);
        let mut params = vec![
            ("DomainName".to_owned(), zone.to_owned()),
            ("RR".to_owned(), rr),
            ("TTL".to_owned(), ttl.to_string()),
            ("Type".to_owned(), record.record_type.clone()),
            ("Value".to_owned(), record.content.clone()),
        ];
        if record.record_type == "MX" {
            let prio = record.priority.unwrap_or(10).clamp(1, 50);
            params.push(("Priority".to_owned(), prio.to_string()));
        }
        let query = build_sorted_query(&params);
        let body = self
            .send_acs3_service(
                AliyunServiceKind::Alidns,
                "AddDomainRecord",
                &query,
                cred,
                true,
                guard,
            )
            .await?;
        let _record_id = parse_add_record_id(&body)?;
        Ok(())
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

impl DnsZoneInventoryAdapter for AliyunAdapter {
    fn scan_zones<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsZoneScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Aliyun, ProviderExecution::DnsObserve)?;
            let cred = extract_aliyun_secret(secret)?;
            guard()?;

            let mut requests_used = 0usize;
            let mut scan = DomainScan::default();
            loop {
                requests_used += 1;
                if requests_used > MAX_ALIDNS_REQUESTS {
                    return Err(AdapterError::ProtocolRejected);
                }
                let query = build_sorted_query(&[
                    ("PageNumber".to_owned(), scan.next_page().to_string()),
                    ("PageSize".to_owned(), ALIDNS_ZONE_PAGE_SIZE.to_string()),
                ]);
                let body = self
                    .send_acs3_service(
                        AliyunServiceKind::Alidns,
                        "DescribeDomains",
                        &query,
                        &cred,
                        false,
                        guard,
                    )
                    .await?;
                if scan.accept(&body)? {
                    break;
                }
            }
            let domains = scan.into_domains();
            let mut zones = Vec::with_capacity(domains.len());
            for info in domains {
                let records = self
                    .fetch_alidns_records(
                        &cred,
                        &info.domain,
                        None,
                        None,
                        &mut requests_used,
                        guard,
                    )
                    .await?;
                zones.push(build_zone_scan_item(&info, records));
            }
            zones.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
            Ok(zones)
        })
    }
}

impl DnsRecordReadAdapter for AliyunAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Aliyun, ProviderExecution::DnsObserve)?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(domain)?;
            guard()?;

            let mut requests_used = 0usize;
            self.fetch_alidns_records(&cred, &zone, None, None, &mut requests_used, guard)
                .await
        })
    }
}

impl DnsVerificationTxtAdapter for AliyunAdapter {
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
            ctx.admit(ProviderPlatform::Aliyun, ProviderExecution::DnsObserve)?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let (full_owner, rr) = normalize_alidns_rr(owner_name_ascii, &zone)?;
            guard()?;

            let mut requests_used = 0usize;
            let records = self
                .fetch_alidns_records(
                    &cred,
                    &zone,
                    Some(&rr),
                    Some("TXT"),
                    &mut requests_used,
                    guard,
                )
                .await?;
            Ok(records
                .into_iter()
                .filter(|r| r.record_type == "TXT" && r.owner_name_ascii == full_owner)
                .map(|r| VerificationTxtSpec {
                    owner_name_ascii: r.owner_name_ascii,
                    txt_value: r.canonical_value,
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
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Aliyun,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let (full_owner, _rr) = normalize_alidns_rr(&record.owner_name_ascii, &zone)?;
            guard()?;

            let import = DnsImportRecord {
                owner_name_ascii: full_owner,
                record_type: "TXT".to_owned(),
                content: record.txt_value.clone(),
                ttl_seconds: 600,
                priority: None,
                proxied: None,
            };
            self.add_alidns_record(&cred, &zone, &import, guard).await
        })
    }
}

impl DnsZoneProvisionAdapter for AliyunAdapter {
    fn ensure_zone<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<ProvisionedDnsZone, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Aliyun,
                ProviderExecution::DnsZoneProvision,
            )?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(domain)?;
            guard()?;

            match self.fetch_alidns_domain_info(&cred, &zone, guard).await {
                Ok(info) => {
                    return Ok(ProvisionedDnsZone {
                        zone_id: info.domain.clone(),
                        domain: info.domain,
                        zone_status: info.zone_status.to_owned(),
                        authoritative_nameservers: info.authoritative_nameservers,
                        created_new: false,
                    });
                }
                Err(AdapterError::NotFound) => {}
                Err(err) => return Err(err),
            }

            let query = build_sorted_query(&[("DomainName".to_owned(), zone.clone())]);
            let body = self
                .send_acs3_service(
                    AliyunServiceKind::Alidns,
                    "AddDomain",
                    &query,
                    &cred,
                    true,
                    guard,
                )
                .await?;
            let mut info = parse_add_domain(&body, &zone)?;
            if info.authoritative_nameservers.is_empty()
                && let Ok(refreshed) = self.fetch_alidns_domain_info(&cred, &zone, guard).await
            {
                info.authoritative_nameservers = refreshed.authoritative_nameservers;
            }
            Ok(ProvisionedDnsZone {
                zone_id: info.domain.clone(),
                domain: info.domain,
                zone_status: info.zone_status.to_owned(),
                authoritative_nameservers: info.authoritative_nameservers,
                created_new: true,
            })
        })
    }

    fn import_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        zone_id: &'a str,
        records: &'a [DnsImportRecord],
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<DnsImportReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Aliyun, ProviderExecution::DnsRecordImport)?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let requested_zone = canonical_domain(zone_id)?;
            if requested_zone != zone {
                return Err(AdapterError::InputRejected);
            }
            guard()?;

            let _info = self.fetch_alidns_domain_info(&cred, &zone, guard).await?;
            let mut requests_used = 0usize;
            let existing = self
                .fetch_alidns_records(&cred, &zone, None, None, &mut requests_used, guard)
                .await?;

            let mut imported_count = 0usize;
            let mut skipped_count = 0usize;
            let mut added: Vec<(String, String, String)> = Vec::new();
            for record in records {
                if !matches!(
                    record.record_type.as_str(),
                    "A" | "AAAA" | "CNAME" | "TXT" | "MX"
                ) {
                    skipped_count += 1;
                    continue;
                }
                let Ok((owner, _rr)) = normalize_alidns_rr(&record.owner_name_ascii, &zone) else {
                    skipped_count += 1;
                    continue;
                };
                let already_present = existing.iter().any(|item| {
                    item.record_type == record.record_type
                        && item.owner_name_ascii == owner
                        && existing_value_matches(
                            &record.record_type,
                            &item.canonical_value,
                            &record.content,
                        )
                }) || added.iter().any(|(rtype, rec_owner, val)| {
                    rtype == &record.record_type
                        && rec_owner == &owner
                        && existing_value_matches(&record.record_type, val, &record.content)
                });
                if already_present {
                    skipped_count += 1;
                    continue;
                }
                self.add_alidns_record(&cred, &zone, record, guard).await?;
                added.push((record.record_type.clone(), owner, record.content.clone()));
                imported_count += 1;
            }
            Ok(DnsImportReceipt {
                imported_count,
                skipped_count,
            })
        })
    }

    fn observe_zone_activation<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<DnsZoneScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Aliyun, ProviderExecution::DnsObserve)?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(domain)?;
            guard()?;

            match self.fetch_alidns_domain_info(&cred, &zone, guard).await {
                Ok(info) => {
                    let mut requests_used = 0usize;
                    let records = self
                        .fetch_alidns_records(&cred, &zone, None, None, &mut requests_used, guard)
                        .await?;
                    Ok(Some(build_zone_scan_item(&info, records)))
                }
                Err(AdapterError::NotFound) => Ok(None),
                Err(err) => Err(err),
            }
        })
    }

    fn delete_zone<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        zone_id: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<(), AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Aliyun, ProviderExecution::DnsZoneDelete)?;
            let cred = extract_aliyun_secret(secret)?;
            let zone = canonical_domain(zone_id)?;
            guard()?;

            let _info = self.fetch_alidns_domain_info(&cred, &zone, guard).await?;
            let query = build_sorted_query(&[("DomainName".to_owned(), zone.clone())]);
            let body = self
                .send_acs3_service(
                    AliyunServiceKind::Alidns,
                    "DeleteDomain",
                    &query,
                    &cred,
                    true,
                    guard,
                )
                .await?;
            parse_delete_domain(&body, &zone)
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
        Some("DomainNotExist" | "InvalidDomainName.NoExist") => AdapterError::NotFound,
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
