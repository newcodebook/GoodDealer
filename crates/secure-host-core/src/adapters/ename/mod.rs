//! Private protocol adapter for 易名 (eName) across `https://www.ename.net` (registrar & cloud
//! DNS) and `https://auction.ename.com` (marketplace seller inventory, reprice, and delist).
//!
//! Security invariants:
//! - Session cookies are sent solely via sensitive `Cookie` headers (never in query strings).
//! - `OperateProtection` (`code: 1111`) and transaction-password (`opPassword`) gates fail closed
//!   with `AdapterError::Forbidden` / `OfficialApiAbsent`; static fund-moving passwords are never
//!   stored.

mod signing;
mod wire;

use std::collections::BTreeMap;

use gooddealer_local_storage::{
    DnsRecordScanItem, DnsZoneScanItem, MarketplaceListingScanItem, MarketplaceListingTermsSpec,
    ProviderExecution, ProviderPlatform, RegistrarScanItem,
};
use reqwest::{StatusCode, header};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::adapters::http::{
    HttpClient, canonical_dns_owner, canonical_domain, canonical_nameservers,
    classify_standard_status, read_bounded_body, sensitive_header,
};
use crate::adapters::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, DnsZoneInventoryAdapter, MarketplaceInventoryAdapter,
    MarketplaceListingWriteAdapter, MarketplaceWriteReceipt, NameserverUpdateReceipt,
    RegistrarInventoryAdapter, RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;

use signing::{current_unix_seconds, encode_pairs, sign_auction_headers, sign_manage_params};
use wire::{
    AUCTION_PAGE_SIZE, DOMAIN_PAGE_SIZE, MAX_BODY_BYTES, MAX_PAGES, OnsaleEntry,
    parse_cloud_zone_page, parse_domain_list_page, parse_domain_records,
    parse_edit_dns_nameservers, parse_onsale_page, parse_update_buynow_meta, relative_owner,
    sorted_pairs, unwrap_auction_envelope, unwrap_manage_envelope,
};

const MANAGE_ORIGIN: &str = "https://www.ename.net";
const AUCTION_ORIGIN: &str = "https://auction.ename.com";
const USER_AGENT: &str = "GoodDealer/2.0";

struct EnameCreds<'a> {
    manage_cookie: &'a str,
    auction_cookie: &'a str,
}

fn extract_ename_secret(secret: &ProviderSecret) -> Result<EnameCreds<'_>, AdapterError> {
    match secret {
        ProviderSecret::Ename {
            manage_cookie,
            auction_cookie,
        } => Ok(EnameCreds {
            manage_cookie: manage_cookie.as_str(),
            auction_cookie: auction_cookie.as_str(),
        }),
        _ => Err(AdapterError::InputRejected),
    }
}

/// eName's `domainlist` and `domaincloudlist` endpoints return JSON labeled `text/html; charset=utf-8`.
fn is_json_or_html_content_type(headers: &header::HeaderMap) -> bool {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let Some(ct) = values.next().and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if values.next().is_some() {
        return false;
    }
    let Some(media) = ct.split(';').next().map(str::trim) else {
        return false;
    };
    media.eq_ignore_ascii_case("application/json") || media.eq_ignore_ascii_case("text/html")
}

fn whole_cny_yuan(terms: &MarketplaceListingTermsSpec) -> Result<u64, AdapterError> {
    if !terms.currency.eq_ignore_ascii_case("CNY") {
        return Err(AdapterError::InputRejected);
    }
    let cents = terms.buy_now_cents.ok_or(AdapterError::InputRejected)?;
    if cents < 100 || !cents.is_multiple_of(100) {
        return Err(AdapterError::InputRejected);
    }
    Ok(cents / 100)
}

fn json_scalar_str(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(num) => num.to_string(),
        Value::Bool(flag) => flag.to_string(),
        _ => String::new(),
    }
}

/// Private session-cookie adapter for 易名 (eName).
#[derive(Clone)]
pub(crate) struct EnameAdapter {
    manage: HttpClient,
    auction: HttpClient,
}

impl EnameAdapter {
    /// Builds the production eName adapter locked to `https://www.ename.net` and
    /// `https://auction.ename.com`.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::Unavailable`] if TLS stack initialization fails.
    pub(crate) fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            manage: HttpClient::production(MANAGE_ORIGIN, USER_AGENT)?,
            auction: HttpClient::production(AUCTION_ORIGIN, USER_AGENT)?,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_test_origins(
        manage_origin: &str,
        manage_cert: reqwest::Certificate,
        auction_origin: &str,
        auction_cert: reqwest::Certificate,
    ) -> Result<Self, AdapterError> {
        Ok(Self {
            manage: HttpClient::with_custom_root(manage_origin, manage_cert, USER_AGENT)?,
            auction: HttpClient::with_custom_root(auction_origin, auction_cert, USER_AGENT)?,
        })
    }

    async fn manage_get(
        &self,
        path: &str,
        mut params: Vec<(String, String)>,
        creds: &EnameCreds<'_>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Value, AdapterError> {
        guard()?;
        let ts = current_unix_seconds();
        sign_manage_params(&mut params, creds.manage_cookie, &ts);
        let url_path = format!("{path}?{}", encode_pairs(&params));
        let request = self
            .manage
            .inner()
            .get(self.manage.url(&url_path))
            .header(header::COOKIE, sensitive_header(creds.manage_cookie)?)
            .header("X-Requested-With", "XMLHttpRequest")
            .header(header::ACCEPT, "application/json, text/html")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.manage.send_raw(request, false, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();
        if status.is_redirection() {
            return Err(AdapterError::AuthenticationRequired);
        }
        classify_standard_status(status, &headers, false)?;
        if !is_json_or_html_content_type(&headers) {
            return Err(AdapterError::ProtocolRejected);
        }
        let body = read_bounded_body(response, MAX_BODY_BYTES, false, guard).await?;
        unwrap_manage_envelope(&body)
    }

    async fn manage_post(
        &self,
        path: &str,
        mut params: Vec<(String, String)>,
        creds: &EnameCreds<'_>,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Value, AdapterError> {
        guard()?;
        let ts = current_unix_seconds();
        sign_manage_params(&mut params, creds.manage_cookie, &ts);
        let form_body = Zeroizing::new(encode_pairs(&params));
        let request = self
            .manage
            .inner()
            .post(self.manage.url(path))
            .header(header::COOKIE, sensitive_header(creds.manage_cookie)?)
            .header("X-Requested-With", "XMLHttpRequest")
            .header(
                header::CONTENT_TYPE,
                "application/x-www-form-urlencoded; charset=UTF-8",
            )
            .header(header::ACCEPT, "application/json, text/html")
            .body(form_body.as_str().to_owned())
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.manage.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();
        if status.is_redirection() {
            return Err(AdapterError::AuthenticationRequired);
        }
        classify_standard_status(status, &headers, mutation)?;
        if !is_json_or_html_content_type(&headers) {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        let body = read_bounded_body(response, MAX_BODY_BYTES, mutation, guard).await?;
        unwrap_manage_envelope(&body)
    }

    async fn auction_get(
        &self,
        path: &str,
        params: Vec<(String, String)>,
        creds: &EnameCreds<'_>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Value, AdapterError> {
        guard()?;
        let ts = current_unix_seconds();
        let (time_str, sign) = sign_auction_headers(&params, creds.auction_cookie, &ts);
        let url_path = if params.is_empty() {
            path.to_owned()
        } else {
            format!("{path}?{}", encode_pairs(&params))
        };
        let request = self
            .auction
            .inner()
            .get(self.auction.url(&url_path))
            .header(header::COOKIE, sensitive_header(creds.auction_cookie)?)
            .header("X-Requested-With", "XMLHttpRequest")
            .header("TimeStr", time_str)
            .header("Sign", sign)
            .header(header::ACCEPT, "application/json")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.auction.send_raw(request, false, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();
        if status.is_redirection() {
            return Err(AdapterError::AuthenticationRequired);
        }
        if status == StatusCode::UNAUTHORIZED {
            return Err(AdapterError::AuthenticationRequired);
        }
        classify_standard_status(status, &headers, false)?;
        if !is_json_or_html_content_type(&headers) {
            return Err(AdapterError::ProtocolRejected);
        }
        let body = read_bounded_body(response, MAX_BODY_BYTES, false, guard).await?;
        unwrap_auction_envelope(&body)
    }

    async fn auction_post_json(
        &self,
        path: &str,
        sign_params: &[(String, String)],
        payload: &Value,
        creds: &EnameCreds<'_>,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Value, AdapterError> {
        guard()?;
        let ts = current_unix_seconds();
        let (time_str, sign) = sign_auction_headers(sign_params, creds.auction_cookie, &ts);
        let body_text = serde_json::to_string(payload).map_err(|_| AdapterError::InputRejected)?;
        let request = self
            .auction
            .inner()
            .post(self.auction.url(path))
            .header(header::COOKIE, sensitive_header(creds.auction_cookie)?)
            .header("X-Requested-With", "XMLHttpRequest")
            .header("TimeStr", time_str)
            .header("Sign", sign)
            .header(header::CONTENT_TYPE, "application/json; charset=UTF-8")
            .header(header::ACCEPT, "application/json")
            .body(body_text)
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.auction.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();
        if status.is_redirection() {
            return Err(AdapterError::AuthenticationRequired);
        }
        classify_standard_status(status, &headers, mutation)?;
        if !is_json_or_html_content_type(&headers) {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        let body = read_bounded_body(response, MAX_BODY_BYTES, mutation, guard).await?;
        unwrap_auction_envelope(&body)
    }

    async fn scan_onsale_entries(
        &self,
        creds: &EnameCreds<'_>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<OnsaleEntry>, AdapterError> {
        let mut all = Vec::new();
        for page in 1..=MAX_PAGES {
            let params = vec![
                ("transtype".to_owned(), "0".to_owned()),
                ("pagesize".to_owned(), AUCTION_PAGE_SIZE.to_string()),
                ("page".to_owned(), page.to_string()),
            ];
            let data = self
                .auction_get("/api/seller/onsale", params, creds, guard)
                .await?;
            let parsed = parse_onsale_page(&data, page)?;
            all.extend(parsed.entries);
            if parsed.done {
                return Ok(all);
            }
        }
        Err(AdapterError::ProtocolRejected)
    }

    async fn find_onsale_entry(
        &self,
        creds: &EnameCreds<'_>,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Option<OnsaleEntry>, AdapterError> {
        let target = canonical_domain(domain)?;
        let entries = self.scan_onsale_entries(creds, guard).await?;
        Ok(entries
            .into_iter()
            .find(|entry| entry.scan.domain == target))
    }

    async fn fetch_domain_records(
        &self,
        creds: &EnameCreds<'_>,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<DnsRecordScanItem>, AdapterError> {
        let zone = canonical_domain(domain)?;
        let path = format!("/api/dns/domainrecord/{zone}");
        let data = self.manage_get(&path, Vec::new(), creds, guard).await?;
        parse_domain_records(&zone, &data)
    }

    async fn reprice_listing_inner(
        &self,
        secret: &ProviderSecret,
        domain: &str,
        terms: &MarketplaceListingTermsSpec,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<MarketplaceWriteReceipt, AdapterError> {
        let creds = extract_ename_secret(secret)?;
        let yuan = whole_cny_yuan(terms)?;
        let entry = self
            .find_onsale_entry(&creds, domain, guard)
            .await?
            .ok_or(AdapterError::NotFound)?;
        if entry.type_num != 1 {
            return Err(AdapterError::ProviderRejected);
        }
        let trans_id = if !entry.tid.is_empty() {
            entry.tid.clone()
        } else if !entry.id.is_empty() {
            entry.id.clone()
        } else {
            return Err(AdapterError::ProtocolRejected);
        };
        let meta_path = format!("/api/seller/updatebuynow/{trans_id}");
        let meta_data = self
            .auction_get(
                &meta_path,
                vec![("transId".to_owned(), trans_id.clone())],
                &creds,
                guard,
            )
            .await?;
        let meta = parse_update_buynow_meta(&meta_data);
        let payload = json!({
            "domain": [{
                "id": trans_id,
                "time": meta.time,
                "date": meta.date,
                "price": yuan,
                "desc": meta.desc,
            }],
            "moneyType": meta.money_type,
            "sellerShow": meta.seller_show,
            "agree": 1,
            "sContent": "",
            "isMobile": meta.is_mobile,
            "isSkipOpt": 0,
        });
        let sign_params = vec![
            ("agree".to_owned(), "1".to_owned()),
            ("isMobile".to_owned(), json_scalar_str(&meta.is_mobile)),
            ("isSkipOpt".to_owned(), "0".to_owned()),
            ("moneyType".to_owned(), json_scalar_str(&meta.money_type)),
            ("sellerShow".to_owned(), json_scalar_str(&meta.seller_show)),
        ];
        let _ = self
            .auction_post_json(
                "/api/seller/doupdatebuynow",
                &sign_params,
                &payload,
                &creds,
                true,
                guard,
            )
            .await?;
        let amount = format!("{yuan}.00");
        Ok(MarketplaceWriteReceipt {
            listing_status: "active".to_owned(),
            currency: Some("CNY".to_owned()),
            amount: Some(amount.clone()),
            for_sale: Some(true),
            fixed_price: Some(true),
            provider_version_token: format!("ename-onsale-{trans_id}-active-{amount}"),
            external_listing_id: Some(trans_id),
            ownership_challenge_required: false,
            async_reconcile_required: false,
        })
    }
}

impl RegistrarInventoryAdapter for EnameAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Ename, ProviderExecution::RegistrarObserve)?;
            let creds = extract_ename_secret(secret)?;
            let mut out = Vec::new();
            for page in 1..=MAX_PAGES {
                let params = sorted_pairs(BTreeMap::from([
                    ("group", "-1".to_owned()),
                    ("limit", DOMAIN_PAGE_SIZE.to_string()),
                    ("mydesc", "3".to_owned()),
                    ("page", page.to_string()),
                ]));
                let data = self
                    .manage_get("/api/manage/domainlist", params, &creds, guard)
                    .await?;
                let parsed = parse_domain_list_page(&data, page)?;
                out.extend(parsed.items);
                if parsed.done {
                    out.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
                    return Ok(out);
                }
            }
            Err(AdapterError::ProtocolRejected)
        })
    }
}

impl RegistrarNameserverAdapter for EnameAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Ename,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let creds = extract_ename_secret(secret)?;
            let fqdn = canonical_domain(domain)?;
            let path = format!("/api/manage/editdns/{fqdn}");
            let data = self.manage_get(&path, Vec::new(), &creds, guard).await?;
            parse_edit_dns_nameservers(&data)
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
                ProviderPlatform::Ename,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let creds = extract_ename_secret(secret)?;
            let fqdn = canonical_domain(domain)?;
            let canonical_ns = canonical_nameservers(nameservers)?;
            if !(2..=6).contains(&canonical_ns.len()) {
                return Err(AdapterError::InputRejected);
            }
            let params = vec![
                ("isAgreeProtocol".to_owned(), "1".to_owned()),
                ("dnsType".to_owned(), "2".to_owned()),
                ("domain".to_owned(), fqdn),
                ("dns".to_owned(), canonical_ns.join(",")),
                ("dnsGroupID".to_owned(), "0".to_owned()),
            ];
            let _ = self
                .manage_post("/api/manage/dnsSetCheck", params, &creds, true, guard)
                .await?;
            Ok(NameserverUpdateReceipt {
                nameservers: canonical_ns,
                provider_request_id: None,
                reconcile_required: true,
            })
        })
    }
}

impl DnsZoneInventoryAdapter for EnameAdapter {
    fn scan_zones<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsZoneScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Ename, ProviderExecution::DnsObserve)?;
            let creds = extract_ename_secret(secret)?;
            let mut zones = Vec::new();
            for page in 1..=MAX_PAGES {
                let params = vec![
                    ("domain".to_owned(), String::new()),
                    ("type".to_owned(), String::new()),
                    ("page".to_owned(), page.to_string()),
                ];
                let data = self
                    .manage_get("/api/cloudparse/domaincloudlist", params, &creds, guard)
                    .await?;
                let parsed = parse_cloud_zone_page(&data, page)?;
                zones.extend(parsed.items);
                if parsed.done {
                    zones.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
                    return Ok(zones);
                }
            }
            Err(AdapterError::ProtocolRejected)
        })
    }
}

impl DnsRecordReadAdapter for EnameAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Ename, ProviderExecution::DnsObserve)?;
            let creds = extract_ename_secret(secret)?;
            self.fetch_domain_records(&creds, domain, guard).await
        })
    }
}

impl DnsVerificationTxtAdapter for EnameAdapter {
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
            ctx.admit(ProviderPlatform::Ename, ProviderExecution::DnsObserve)?;
            let creds = extract_ename_secret(secret)?;
            let target_owner = canonical_dns_owner(owner_name_ascii)?;
            let records = self.fetch_domain_records(&creds, domain, guard).await?;
            Ok(records
                .into_iter()
                .filter(|r| r.record_type == "TXT" && r.owner_name_ascii == target_owner)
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
                ProviderPlatform::Ename,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let creds = extract_ename_secret(secret)?;
            let zone = canonical_domain(domain)?;
            let rel_name = relative_owner(&zone, &record.owner_name_ascii)?;
            let target_owner = canonical_dns_owner(&record.owner_name_ascii)?;
            let existing = self.fetch_domain_records(&creds, &zone, guard).await?;
            if existing.iter().any(|r| {
                r.record_type == "TXT"
                    && r.owner_name_ascii == target_owner
                    && r.canonical_value.trim_matches('"') == record.txt_value.trim_matches('"')
            }) {
                return Ok(());
            }
            let params = vec![
                ("domain".to_owned(), zone),
                ("name".to_owned(), rel_name),
                ("type".to_owned(), "TXT".to_owned()),
                ("value".to_owned(), record.txt_value.clone()),
                ("ttl".to_owned(), "600".to_owned()),
                ("line".to_owned(), "0".to_owned()),
            ];
            let _ = self
                .manage_post("/api/dns/dnseditajax", params, &creds, true, guard)
                .await?;
            Ok(())
        })
    }
}

impl MarketplaceInventoryAdapter for EnameAdapter {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Ename,
                ProviderExecution::MarketplaceObserve,
            )?;
            let creds = extract_ename_secret(secret)?;
            let mut items: Vec<MarketplaceListingScanItem> = self
                .scan_onsale_entries(&creds, guard)
                .await?
                .into_iter()
                .map(|entry| entry.scan)
                .collect();
            items.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
            Ok(items)
        })
    }
}

impl MarketplaceListingWriteAdapter for EnameAdapter {
    fn create_listing<'a>(
        &'a self,
        _ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _terms: &'a MarketplaceListingTermsSpec,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        // Publishing on `/publish/second` requires RSA-encrypted `opPassword`, which must never
        // be persisted in local custody.
        Box::pin(async { Err(AdapterError::OfficialApiAbsent) })
    }

    fn update_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Ename,
                ProviderExecution::MarketplaceListingWrite,
            )?;
            self.reprice_listing_inner(secret, domain, terms, guard)
                .await
        })
    }

    fn reprice_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Ename,
                ProviderExecution::MarketplacePriceWrite,
            )?;
            self.reprice_listing_inner(secret, domain, terms, guard)
                .await
        })
    }

    fn delist_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Ename,
                ProviderExecution::MarketplaceListingDelist,
            )?;
            let creds = extract_ename_secret(secret)?;
            let entry = self
                .find_onsale_entry(&creds, domain, guard)
                .await?
                .ok_or(AdapterError::NotFound)?;
            let target_id = if !entry.id.is_empty() {
                entry.id.clone()
            } else if !entry.tid.is_empty() {
                entry.tid.clone()
            } else {
                return Err(AdapterError::ProtocolRejected);
            };
            let preflight_path = format!("/api/seller/canceltrans/{target_id}");
            let _ = self
                .auction_get(&preflight_path, Vec::new(), &creds, guard)
                .await?;
            let payload = json!({ "id": target_id });
            let sign_params = vec![("id".to_owned(), target_id.clone())];
            let _ = self
                .auction_post_json(
                    "/api/seller/docanceltrans",
                    &sign_params,
                    &payload,
                    &creds,
                    true,
                    guard,
                )
                .await?;
            Ok(MarketplaceWriteReceipt {
                listing_status: "unlisted".to_owned(),
                currency: None,
                amount: None,
                for_sale: Some(false),
                fixed_price: Some(entry.type_num == 1),
                provider_version_token: format!("ename-onsale-{target_id}-unlisted"),
                external_listing_id: Some(target_id),
                ownership_challenge_required: false,
                async_reconcile_required: false,
            })
        })
    }

    fn observe_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Ename,
                ProviderExecution::MarketplaceObserve,
            )?;
            let creds = extract_ename_secret(secret)?;
            Ok(self
                .find_onsale_entry(&creds, domain, guard)
                .await?
                .map(|entry| entry.scan))
        })
    }

    fn reactivate_ownership_review<'a>(
        &'a self,
        _ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async { Err(AdapterError::OfficialApiAbsent) })
    }
}
