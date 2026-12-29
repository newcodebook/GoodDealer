//! Cloudflare capability adapter covering Registrar inventory, DNS zone/record observation,
//! verification TXT provisioning, and Zone provisioning/import/teardown (`ADR-0036`).

pub(crate) mod wire;

use std::collections::{BTreeSet, HashSet};

use gooddealer_local_storage::{
    DnsRecordScanItem, DnsZoneScanItem, ProviderExecution, ProviderPlatform, RegistrarScanItem,
};
use reqwest::{Method, StatusCode, header};
use serde::Serialize;

use super::http::{
    HttpClient, canonical_domain, classify_standard_status, is_json_content_type,
    read_bounded_body, sensitive_header,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsImportReceipt, DnsImportRecord,
    DnsRecordReadAdapter, DnsVerificationTxtAdapter, DnsZoneInventoryAdapter,
    DnsZoneProvisionAdapter, ProvisionedDnsZone, RegistrarInventoryAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;
use wire::{
    AccountRecordsEnvelope, AccountZonesEnvelope, DeleteZoneEnvelope, MAX_ACCOUNT_DNS_REQUESTS,
    MAX_ACCOUNT_ZONE_PAGES, MAX_ACCOUNT_ZONES, MAX_CURSOR_BYTES, MAX_RECORDS, MAX_REGISTRATIONS,
    MAX_RESPONSE_BYTES, MAX_ZONE_RECORD_PAGES, PAGE_SIZE_REGISTRAR, RawZone, RegistrationPage,
    RegistrationStatus, RegistrationWire, SingleRecordEnvelope, SingleZoneEnvelope, ZONE_PAGE_SIZE,
    canonicalize_timestamp, cloudflare_auth_400, encode_txt_chunks, is_control_or_format,
    is_lower_hex_id, parse_bounded_json, unquote_txt_content, validate_dns_record,
    validate_page_info,
};

const ORIGIN: &str = "https://api.cloudflare.com";
const API_PREFIX: &str = "/client/v4";
const USER_AGENT: &str = "GoodDealer/0.1 (Cloudflare Adapter)";

/// Production adapter for Cloudflare Registrar (read-only) and Cloudflare DNS/Zone capabilities.
///
/// Cloudflare Registrar exposes no public API for updating registry nameservers
/// (`OfficialApiAbsent`), so [`AdapterRegistry`](super::AdapterRegistry) intentionally returns
/// `None` for [`RegistrarNameserverAdapter`](super::RegistrarNameserverAdapter).
#[derive(Clone)]
pub(crate) struct CloudflareAdapter {
    client: HttpClient,
}

impl CloudflareAdapter {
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

    async fn send_json<B: Serialize + Sync>(
        &self,
        method: Method,
        path_and_query: &str,
        token: &str,
        body: Option<&B>,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<zeroize::Zeroizing<Vec<u8>>, AdapterError> {
        guard()?;
        let mut builder = self
            .client
            .inner()
            .request(method, self.client.url(path_and_query))
            .header(header::ACCEPT, "application/json")
            .header(
                header::AUTHORIZATION,
                sensitive_header(&format!("Bearer {token}"))?,
            );
        if let Some(payload) = body {
            let encoded = serde_json::to_vec(payload).map_err(|_| AdapterError::InputRejected)?;
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(encoded);
        }
        let request = builder.build().map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();

        if status == StatusCode::BAD_REQUEST {
            let err_body = read_bounded_body(response, 32 * 1024, false, guard).await?;
            if is_json_content_type(&headers, false) && cloudflare_auth_400(&err_body) {
                return Err(AdapterError::AuthenticationRequired);
            }
            return Err(if mutation {
                AdapterError::ProviderRejected
            } else {
                AdapterError::ProtocolRejected
            });
        }
        classify_standard_status(status, &headers, mutation)?;
        if !is_json_content_type(&headers, true) {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        read_bounded_body(response, MAX_RESPONSE_BYTES, mutation, guard).await
    }

    async fn lookup_zone(
        &self,
        account_id: &str,
        token: &str,
        domain: &str,
        explicit_zone_id: Option<&str>,
        allow_pending: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<(String, &'static str, Vec<String>), AdapterError> {
        if let Some(raw_id) = explicit_zone_id {
            let zone_id = raw_id.to_ascii_lowercase();
            if !is_lower_hex_id(&zone_id) {
                return Err(AdapterError::InputRejected);
            }
            let body = self
                .send_json::<()>(
                    Method::GET,
                    &format!("{API_PREFIX}/zones/{zone_id}"),
                    token,
                    None,
                    false,
                    guard,
                )
                .await?;
            let env: SingleZoneEnvelope = parse_bounded_json(&body)?;
            let _ = &env.messages;
            if !env.success || !env.errors.is_empty() {
                return Err(AdapterError::ProtocolRejected);
            }
            return validate_zone_match(env.result, account_id, domain, allow_pending);
        }

        let query = format!("{API_PREFIX}/zones?account.id={account_id}&name={domain}&per_page=5");
        let body = self
            .send_json::<()>(Method::GET, &query, token, None, false, guard)
            .await?;
        let env: AccountZonesEnvelope = parse_bounded_json(&body)?;
        let _ = &env.messages;
        validate_page_info(
            env.success,
            env.errors.is_empty(),
            &env.result_info,
            env.result.len(),
            1,
            5,
            5,
            1,
            None,
        )?;
        let mut seen_ids = HashSet::new();
        let mut matched = None;
        for raw in env.result {
            let Some(ref account) = raw.account else {
                return Err(AdapterError::ProtocolRejected);
            };
            if !account.id.eq_ignore_ascii_case(account_id) {
                return Err(AdapterError::ProtocolRejected);
            }
            let raw_id = raw.id.to_ascii_lowercase();
            if !is_lower_hex_id(&raw_id) || !seen_ids.insert(raw_id) {
                return Err(AdapterError::ProtocolRejected);
            }
            if matches!(
                raw.status.as_str(),
                "moved" | "deactivated" | "deleted" | "read only"
            ) {
                continue;
            }
            if let Ok(found) = validate_zone_match(raw, account_id, domain, allow_pending) {
                if matched.is_some() {
                    return Err(AdapterError::ProtocolRejected);
                }
                matched = Some(found);
            }
        }
        matched.ok_or(AdapterError::NotFound)
    }

    async fn read_zone_records_by_id(
        &self,
        zone_id: &str,
        zone_name: &str,
        token: &str,
        requests_used: &mut usize,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<DnsRecordScanItem>, AdapterError> {
        let mut records = Vec::new();
        let mut seen_keys = HashSet::new();
        let mut expected_total = None;
        for page in 1..=MAX_ZONE_RECORD_PAGES {
            *requests_used += 1;
            if *requests_used > MAX_ACCOUNT_DNS_REQUESTS {
                return Err(AdapterError::ProtocolRejected);
            }
            let path = format!(
                "{API_PREFIX}/zones/{zone_id}/dns_records?page={page}&per_page=100&order=name&direction=asc"
            );
            let body = self
                .send_json::<()>(Method::GET, &path, token, None, false, guard)
                .await?;
            let env: AccountRecordsEnvelope = parse_bounded_json(&body)?;
            let _ = &env.messages;
            validate_page_info(
                env.success,
                env.errors.is_empty(),
                &env.result_info,
                env.result.len(),
                page,
                100,
                usize::from(MAX_ZONE_RECORD_PAGES) * 100,
                MAX_ZONE_RECORD_PAGES,
                expected_total,
            )?;
            expected_total = Some(env.result_info.total_count);
            if env.result_info.total_count == 0 {
                break;
            }
            for raw in env.result {
                let Some((id, rtype, name, raw_content, ttl, priority, proxied, _mod_on)) =
                    validate_dns_record(raw, zone_name)?
                else {
                    continue;
                };
                if records.len() >= MAX_RECORDS || !seen_keys.insert((id.clone(), rtype.clone())) {
                    return Err(AdapterError::ProtocolRejected);
                }
                let canonical_value = if rtype == "TXT" {
                    unquote_txt_content(&raw_content)
                } else {
                    raw_content
                };
                records.push(DnsRecordScanItem {
                    record_key: id,
                    record_type: rtype,
                    owner_name_ascii: name,
                    ttl_seconds: Some(i64::from(ttl)),
                    priority: priority.map(i64::from),
                    canonical_value,
                    proxied,
                });
            }
            if page >= env.result_info.total_pages {
                break;
            }
        }
        records.sort_unstable_by(|a, b| {
            (&a.record_type, &a.owner_name_ascii, &a.record_key).cmp(&(
                &b.record_type,
                &b.owner_name_ascii,
                &b.record_key,
            ))
        });
        Ok(records)
    }

    async fn read_txt_page_matches(
        &self,
        zone_id: &str,
        zone_name: &str,
        owner_ascii: &str,
        token: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<VerificationTxtSpec>, AdapterError> {
        let mut seen = HashSet::new();
        let mut matches = Vec::new();
        let mut expected_total = None;
        for page in 1..=MAX_ZONE_RECORD_PAGES {
            let path = format!(
                "{API_PREFIX}/zones/{zone_id}/dns_records?type=TXT&page={page}&per_page=100&order=name&direction=asc"
            );
            let body = self
                .send_json::<()>(Method::GET, &path, token, None, false, guard)
                .await?;
            let env: AccountRecordsEnvelope = parse_bounded_json(&body)?;
            let _ = &env.messages;
            validate_page_info(
                env.success,
                env.errors.is_empty(),
                &env.result_info,
                env.result.len(),
                page,
                100,
                usize::from(MAX_ZONE_RECORD_PAGES) * 100,
                MAX_ZONE_RECORD_PAGES,
                expected_total,
            )?;
            expected_total = Some(env.result_info.total_count);
            if env.result_info.total_count == 0 {
                break;
            }
            for raw in env.result {
                let Some((id, rtype, name, raw_content, _ttl, _prio, _prox, _mod)) =
                    validate_dns_record(raw, zone_name)?
                else {
                    continue;
                };
                if rtype != "TXT" || !seen.insert(id) {
                    return Err(AdapterError::ProtocolRejected);
                }
                if name == owner_ascii {
                    matches.push(VerificationTxtSpec {
                        owner_name_ascii: name,
                        txt_value: unquote_txt_content(&raw_content),
                    });
                }
            }
            if page >= env.result_info.total_pages {
                break;
            }
        }
        Ok(matches)
    }

    async fn create_single_record(
        &self,
        zone_id: &str,
        zone_name: &str,
        token: &str,
        record: &DnsImportRecord,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<(), AdapterError> {
        #[derive(Serialize)]
        struct CreateRecordBody<'a> {
            #[serde(rename = "type")]
            record_type: &'a str,
            name: &'a str,
            content: &'a str,
            ttl: u32,
            #[serde(skip_serializing_if = "Option::is_none")]
            priority: Option<u16>,
            #[serde(skip_serializing_if = "Option::is_none")]
            proxied: Option<bool>,
        }

        let owner = normalize_zone_owner(&record.owner_name_ascii, zone_name)?;
        let encoded_txt = if record.record_type == "TXT" {
            Some(encode_txt_chunks(&record.content)?)
        } else {
            None
        };
        let content_ref = encoded_txt.as_deref().unwrap_or(record.content.as_str());
        let ttl = match record.ttl_seconds {
            0 | 1 => 1,
            2..=59 => 60,
            other => other.min(86_400),
        };
        let (priority, proxied) = match record.record_type.as_str() {
            "MX" => (Some(record.priority.unwrap_or(10)), None),
            "A" | "AAAA" | "CNAME" => (None, Some(record.proxied.unwrap_or(false))),
            _ => (None, None),
        };
        let payload = CreateRecordBody {
            record_type: &record.record_type,
            name: &owner,
            content: content_ref,
            ttl,
            priority,
            proxied,
        };
        let path = format!("{API_PREFIX}/zones/{zone_id}/dns_records");
        let body = self
            .send_json(Method::POST, &path, token, Some(&payload), true, guard)
            .await?;
        let env: SingleRecordEnvelope = parse_bounded_json(&body)?;
        let _ = &env.messages;
        if !env.success || !env.errors.is_empty() {
            return Err(AdapterError::ProviderRejected);
        }
        let Some((_id, rtype, name, _content, _ttl, _prio, _prox, _mod)) =
            validate_dns_record(env.result, zone_name)?
        else {
            return Err(AdapterError::ProtocolRejected);
        };
        if rtype != record.record_type || name != owner {
            return Err(AdapterError::ProtocolRejected);
        }
        Ok(())
    }
}

impl RegistrarInventoryAdapter for CloudflareAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Cloudflare,
                ProviderExecution::RegistrarObserve,
            )?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            guard()?;

            let path = format!("{API_PREFIX}/accounts/{account_id}/registrar/registrations");
            let mut cursor = String::new();
            let mut cursors = BTreeSet::new();
            let mut domains = BTreeSet::new();
            let mut items = Vec::new();

            for _ in 0..=MAX_REGISTRATIONS.div_ceil(PAGE_SIZE_REGISTRAR) {
                let mut query =
                    format!("per_page={PAGE_SIZE_REGISTRAR}&sort_by=name&direction=asc");
                if !cursor.is_empty() {
                    query = url::form_urlencoded::Serializer::new(query)
                        .append_pair("cursor", &cursor)
                        .finish();
                }
                let body = self
                    .send_json::<()>(
                        Method::GET,
                        &format!("{path}?{query}"),
                        token,
                        None,
                        false,
                        guard,
                    )
                    .await?;
                let page: RegistrationPage = parse_bounded_json(&body)?;
                let _ = &page.messages;
                let count = page.result.len();
                let per_page = page.result_info.per_page.unwrap_or(PAGE_SIZE_REGISTRAR);
                if !page.success
                    || !page.errors.is_empty()
                    || per_page == 0
                    || per_page > 100
                    || count > per_page
                    || count != page.result_info.count
                {
                    return Err(AdapterError::ProtocolRejected);
                }
                if items.len() + count > MAX_REGISTRATIONS {
                    return Err(AdapterError::ProtocolRejected);
                }
                for wire in page.result {
                    let item = project_registration(wire)?;
                    if !domains.insert(item.domain.clone()) {
                        return Err(AdapterError::ProtocolRejected);
                    }
                    items.push(item);
                }
                cursor = page.result_info.cursor.unwrap_or_default();
                if cursor.is_empty() {
                    items.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
                    return Ok(items);
                }
                if count == 0
                    || cursor.len() > MAX_CURSOR_BYTES
                    || cursor.chars().any(is_control_or_format)
                    || !cursors.insert(cursor.clone())
                {
                    return Err(AdapterError::ProtocolRejected);
                }
            }
            Err(AdapterError::ProtocolRejected)
        })
    }
}

impl DnsZoneInventoryAdapter for CloudflareAdapter {
    fn scan_zones<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsZoneScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve)?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            guard()?;

            let mut requests_used = 0usize;
            let mut zone_ids = HashSet::new();
            let mut zone_names = HashSet::new();
            let mut expected_total = None;
            let mut candidates = Vec::new();

            for page in 1..=MAX_ACCOUNT_ZONE_PAGES {
                requests_used += 1;
                if requests_used > MAX_ACCOUNT_DNS_REQUESTS {
                    return Err(AdapterError::ProtocolRejected);
                }
                let path = format!(
                    "{API_PREFIX}/zones?account.id={account_id}&page={page}&per_page={ZONE_PAGE_SIZE}&order=name&direction=asc"
                );
                let body = self
                    .send_json::<()>(Method::GET, &path, token, None, false, guard)
                    .await?;
                let env: AccountZonesEnvelope = parse_bounded_json(&body)?;
                let _ = &env.messages;
                validate_page_info(
                    env.success,
                    env.errors.is_empty(),
                    &env.result_info,
                    env.result.len(),
                    page,
                    ZONE_PAGE_SIZE,
                    MAX_ACCOUNT_ZONES,
                    MAX_ACCOUNT_ZONE_PAGES,
                    expected_total,
                )?;
                expected_total = Some(env.result_info.total_count);
                if env.result_info.total_count == 0 {
                    return Ok(Vec::new());
                }
                for raw in env.result {
                    let raw_id = raw.id.to_ascii_lowercase();
                    if !is_lower_hex_id(&raw_id) || !zone_ids.insert(raw_id) {
                        return Err(AdapterError::ProtocolRejected);
                    }
                    if matches!(
                        raw.status.as_str(),
                        "moved" | "deactivated" | "deleted" | "read only"
                    ) {
                        continue;
                    }
                    let (id, domain, zone_status, nameservers) = parse_raw_zone(raw, account_id)?;
                    if !zone_names.insert(domain.clone()) {
                        return Err(AdapterError::ProtocolRejected);
                    }
                    candidates.push((id, domain, zone_status, nameservers));
                }
                if page >= env.result_info.total_pages {
                    break;
                }
            }

            let mut zones = Vec::with_capacity(candidates.len());
            for (zone_id, domain, zone_status, nameservers) in candidates {
                let records = self
                    .read_zone_records_by_id(&zone_id, &domain, token, &mut requests_used, guard)
                    .await?;
                zones.push(build_zone_scan_item(
                    &zone_id,
                    domain,
                    zone_status,
                    nameservers,
                    records,
                ));
            }
            zones.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
            Ok(zones)
        })
    }
}

impl DnsRecordReadAdapter for CloudflareAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve)?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let zone_name = canonical_domain(domain)?;
            guard()?;

            let (zone_id, _status, _ns) = self
                .lookup_zone(account_id, token, &zone_name, external_zone_id, true, guard)
                .await?;
            let mut requests_used = 0usize;
            self.read_zone_records_by_id(&zone_id, &zone_name, token, &mut requests_used, guard)
                .await
        })
    }
}

impl DnsVerificationTxtAdapter for CloudflareAdapter {
    fn read_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        owner_name_ascii: &'a str,
        external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<VerificationTxtSpec>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve)?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let zone_name = canonical_domain(domain)?;
            let owner = normalize_zone_owner(owner_name_ascii, &zone_name)?;
            guard()?;

            let (zone_id, _status, _ns) = self
                .lookup_zone(
                    account_id,
                    token,
                    &zone_name,
                    external_zone_id,
                    false,
                    guard,
                )
                .await?;
            self.read_txt_page_matches(&zone_id, &zone_name, &owner, token, guard)
                .await
        })
    }

    fn create_verification_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        record: &'a VerificationTxtSpec,
        external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<(), AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let zone_name = canonical_domain(domain)?;
            let owner = normalize_zone_owner(&record.owner_name_ascii, &zone_name)?;
            guard()?;

            let (zone_id, _status, _ns) = self
                .lookup_zone(
                    account_id,
                    token,
                    &zone_name,
                    external_zone_id,
                    false,
                    guard,
                )
                .await?;
            let import = DnsImportRecord {
                owner_name_ascii: owner,
                record_type: "TXT".to_owned(),
                content: record.txt_value.clone(),
                ttl_seconds: 1,
                priority: None,
                proxied: None,
            };
            self.create_single_record(&zone_id, &zone_name, token, &import, guard)
                .await
        })
    }
}

impl DnsZoneProvisionAdapter for CloudflareAdapter {
    fn ensure_zone<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<ProvisionedDnsZone, AdapterError>> {
        #[derive(Serialize)]
        struct AccountObj<'a> {
            id: &'a str,
        }
        #[derive(Serialize)]
        struct CreateZoneBody<'a> {
            name: &'a str,
            account: AccountObj<'a>,
            jump_start: bool,
            #[serde(rename = "type")]
            zone_type: &'static str,
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsZoneProvision,
            )?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let zone_name = canonical_domain(domain)?;
            guard()?;

            match self
                .lookup_zone(account_id, token, &zone_name, None, true, guard)
                .await
            {
                Ok((zone_id, zone_status, authoritative_nameservers)) => {
                    return Ok(ProvisionedDnsZone {
                        zone_id,
                        domain: zone_name,
                        zone_status: zone_status.to_owned(),
                        authoritative_nameservers,
                        created_new: false,
                    });
                }
                Err(AdapterError::NotFound) => {}
                Err(err) => return Err(err),
            }

            let payload = CreateZoneBody {
                name: &zone_name,
                account: AccountObj { id: account_id },
                jump_start: false,
                zone_type: "full",
            };
            let body = self
                .send_json(
                    Method::POST,
                    &format!("{API_PREFIX}/zones"),
                    token,
                    Some(&payload),
                    true,
                    guard,
                )
                .await?;
            let env: SingleZoneEnvelope = parse_bounded_json(&body)?;
            let _ = &env.messages;
            if !env.success || !env.errors.is_empty() {
                return Err(AdapterError::ProviderRejected);
            }
            let (zone_id, parsed_name, zone_status, authoritative_nameservers) =
                parse_raw_zone(env.result, account_id)?;
            if parsed_name != zone_name {
                return Err(AdapterError::ProtocolRejected);
            }
            Ok(ProvisionedDnsZone {
                zone_id,
                domain: zone_name,
                zone_status: zone_status.to_owned(),
                authoritative_nameservers,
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
            ctx.admit(
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsRecordImport,
            )?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let zone_name = canonical_domain(domain)?;
            let (verified_zone_id, _status, _ns) = self
                .lookup_zone(account_id, token, &zone_name, Some(zone_id), true, guard)
                .await?;
            let mut requests_used = 0usize;
            let existing = self
                .read_zone_records_by_id(
                    &verified_zone_id,
                    &zone_name,
                    token,
                    &mut requests_used,
                    guard,
                )
                .await?;

            let mut imported_count = 0usize;
            let mut skipped_count = 0usize;
            let mut imported_records: Vec<(String, String, String)> = Vec::new();
            for record in records {
                if !matches!(
                    record.record_type.as_str(),
                    "A" | "AAAA" | "CNAME" | "TXT" | "MX"
                ) {
                    skipped_count += 1;
                    continue;
                }
                let Ok(owner) = normalize_zone_owner(&record.owner_name_ascii, &zone_name) else {
                    skipped_count += 1;
                    continue;
                };
                let already_present =
                    existing.iter().any(|item| {
                        item.record_type == record.record_type
                            && item.owner_name_ascii == owner
                            && existing_value_matches(
                                &record.record_type,
                                &item.canonical_value,
                                &record.content,
                            )
                    }) || imported_records.iter().any(|(rtype, rec_owner, val)| {
                        rtype == &record.record_type
                            && rec_owner == &owner
                            && existing_value_matches(&record.record_type, val, &record.content)
                    });
                if already_present {
                    skipped_count += 1;
                    continue;
                }
                self.create_single_record(&verified_zone_id, &zone_name, token, record, guard)
                    .await?;
                imported_records.push((record.record_type.clone(), owner, record.content.clone()));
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
        zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<DnsZoneScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve)?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let zone_name = canonical_domain(domain)?;
            guard()?;

            match self
                .lookup_zone(account_id, token, &zone_name, zone_id, true, guard)
                .await
            {
                Ok((id, zone_status, authoritative_nameservers)) => {
                    let mut requests_used = 0usize;
                    let records = self
                        .read_zone_records_by_id(&id, &zone_name, token, &mut requests_used, guard)
                        .await?;
                    Ok(Some(build_zone_scan_item(
                        &id,
                        zone_name,
                        zone_status,
                        authoritative_nameservers,
                        records,
                    )))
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
            ctx.admit(
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsZoneDelete,
            )?;
            let (account_id, token) = extract_cloudflare_secret(secret)?;
            let clean_id = zone_id.to_ascii_lowercase();
            if !is_lower_hex_id(&clean_id) {
                return Err(AdapterError::InputRejected);
            }
            guard()?;

            // Verify ownership under this account before deleting.
            let zone_body = self
                .send_json::<()>(
                    Method::GET,
                    &format!("{API_PREFIX}/zones/{clean_id}"),
                    token,
                    None,
                    false,
                    guard,
                )
                .await?;
            let zone_env: SingleZoneEnvelope = parse_bounded_json(&zone_body)?;
            let _ = &zone_env.messages;
            if !zone_env.success || !zone_env.errors.is_empty() {
                return Err(AdapterError::ProtocolRejected);
            }
            let (_id, _name, _status, _ns) = parse_raw_zone(zone_env.result, account_id)?;

            let del_body = self
                .send_json::<()>(
                    Method::DELETE,
                    &format!("{API_PREFIX}/zones/{clean_id}"),
                    token,
                    None,
                    true,
                    guard,
                )
                .await?;
            let del_env: DeleteZoneEnvelope = parse_bounded_json(&del_body)?;
            let _ = &del_env.messages;
            if !del_env.success || !del_env.errors.is_empty() {
                return Err(AdapterError::ProviderRejected);
            }
            Ok(())
        })
    }
}

fn extract_cloudflare_secret(secret: &ProviderSecret) -> Result<(&str, &str), AdapterError> {
    let ProviderSecret::Cloudflare { account_id, token } = secret else {
        return Err(AdapterError::InputRejected);
    };
    if !is_lower_hex_id(account_id) || token.is_empty() || token.len() > 4096 {
        return Err(AdapterError::InputRejected);
    }
    Ok((account_id.as_str(), token.as_str()))
}

fn normalize_zone_owner(owner: &str, zone_name: &str) -> Result<String, AdapterError> {
    let trimmed = owner.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "@" {
        return Ok(zone_name.to_owned());
    }
    if trimmed == zone_name {
        return Ok(trimmed);
    }
    let Some(prefix) = trimmed
        .strip_suffix(zone_name)
        .and_then(|rest| rest.strip_suffix('.'))
    else {
        return Err(AdapterError::InputRejected);
    };
    if prefix.is_empty()
        || !prefix.split('.').all(|label| {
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
    Ok(trimmed)
}

fn existing_value_matches(record_type: &str, existing: &str, requested: &str) -> bool {
    if matches!(record_type, "CNAME" | "MX" | "AAAA") {
        existing
            .trim_end_matches('.')
            .eq_ignore_ascii_case(requested.trim_end_matches('.'))
    } else {
        existing == requested
    }
}

fn parse_raw_zone(
    raw: RawZone,
    account_id: &str,
) -> Result<(String, String, &'static str, Vec<String>), AdapterError> {
    let Some(ref account) = raw.account else {
        return Err(AdapterError::ProtocolRejected);
    };
    if !account.id.eq_ignore_ascii_case(account_id) {
        return Err(AdapterError::ProtocolRejected);
    }
    let id = raw.id.to_ascii_lowercase();
    if !is_lower_hex_id(&id) {
        return Err(AdapterError::ProtocolRejected);
    }
    let domain = canonical_domain(&raw.name).map_err(|_| AdapterError::ProtocolRejected)?;
    let status = match raw.status.as_str() {
        "active" => "active",
        "pending" | "initializing" => "pending",
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let mut nameservers = Vec::new();
    if let Some(ns_list) = raw.name_servers {
        if ns_list.len() > 16 {
            return Err(AdapterError::ProtocolRejected);
        }
        for entry in ns_list {
            let fqdn = canonical_domain(&entry).map_err(|_| AdapterError::ProtocolRejected)?;
            nameservers.push(fqdn);
        }
    }
    nameservers.sort();
    nameservers.dedup();
    Ok((id, domain, status, nameservers))
}

fn validate_zone_match(
    raw: RawZone,
    account_id: &str,
    expected_domain: &str,
    allow_pending: bool,
) -> Result<(String, &'static str, Vec<String>), AdapterError> {
    let (id, name, status, nameservers) = parse_raw_zone(raw, account_id)?;
    if name != expected_domain || (!allow_pending && status != "active") {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok((id, status, nameservers))
}

fn build_zone_scan_item(
    zone_id: &str,
    domain: String,
    zone_status: &str,
    authoritative_nameservers: Vec<String>,
    records: Vec<DnsRecordScanItem>,
) -> DnsZoneScanItem {
    let token = format!("cf-zone:{zone_id}:{zone_status}:{}", records.len());
    DnsZoneScanItem {
        domain,
        zone_status: zone_status.to_owned(),
        authoritative_nameservers,
        dnssec_status: "unknown".to_owned(),
        availability: "available".to_owned(),
        records,
        provider_version_token: token,
        external_zone_id: Some(zone_id.to_owned()),
    }
}

fn project_registration(wire: RegistrationWire) -> Result<RegistrarScanItem, AdapterError> {
    let is_pending = matches!(
        wire.status,
        RegistrationStatus::RegistrationPending | RegistrationStatus::TransferPending
    );
    let is_active_registration = !matches!(
        wire.status,
        RegistrationStatus::Expired
            | RegistrationStatus::Suspended
            | RegistrationStatus::RedemptionPeriod
            | RegistrationStatus::PendingDelete
    );
    let domain = canonical_domain(&wire.domain_name).map_err(|_| AdapterError::ProtocolRejected)?;
    let registered_at =
        canonicalize_timestamp(&wire.created_at).ok_or(AdapterError::ProtocolRejected)?;
    let expires_at = match wire.expires_at {
        Some(value) => Some(canonicalize_timestamp(&value).ok_or(AdapterError::ProtocolRejected)?),
        None if is_pending => None,
        None => return Err(AdapterError::ProtocolRejected),
    };
    if expires_at
        .as_ref()
        .is_some_and(|expiry| expiry < &registered_at)
    {
        return Err(AdapterError::ProtocolRejected);
    }
    let expires_on = expires_at.map(|expiry| expiry[..10].to_owned());
    let token = format!(
        "cf-reg:{registered_at}:{}:{}:{}",
        expires_on.as_deref().unwrap_or("none"),
        wire.auto_renew,
        wire.locked
    );
    Ok(RegistrarScanItem {
        domain,
        registrar_name: Some("cloudflare".to_owned()),
        registered_on: Some(registered_at[..10].to_owned()),
        expires_on,
        auto_renew: Some(wire.auto_renew),
        registrar_lock: Some(wire.locked),
        authoritative_nameservers: Vec::new(),
        provider_version_token: token,
        is_active_registration,
    })
}
