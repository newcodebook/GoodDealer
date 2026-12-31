//! Private session-cookie adapter for 22.cn (爱名网, `https://i.22.cn`).
//!
//! Security invariants:
//! - Session cookies are sent strictly in sensitive `Cookie` headers.
//! - HTTP `3xx` redirects (such as `302 Location: /SSO`) are caught BEFORE standard status
//!   classification and mapped cleanly to `AdapterError::AuthenticationRequired`.
//! - Secondary security challenges (`anquanma`, SMS, email verification) fail closed with
//!   `AdapterError::Forbidden`; static fund-moving passwords are never stored.

mod wire;

use std::fmt::Write as _;

use gooddealer_local_storage::{
    DnsRecordScanItem, MarketplaceListingScanItem, MarketplaceListingTermsSpec, ProviderExecution,
    ProviderPlatform, RegistrarScanItem,
};
use reqwest::header;
use zeroize::Zeroizing;

use crate::adapters::http::{
    HttpClient, canonical_dns_owner, canonical_domain, canonical_nameservers,
    classify_standard_status, read_bounded_body, sensitive_header,
};
use crate::adapters::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, MarketplaceInventoryAdapter, MarketplaceListingWriteAdapter,
    MarketplaceWriteReceipt, NameserverUpdateReceipt, RegistrarInventoryAdapter,
    RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;

use wire::{
    MAX_BODY_BYTES, MAX_PAGES, PAGE_SIZE, SellerRow, classify_write_response, encode_form,
    parse_ajax_json, parse_analysis_page, parse_domain_page, parse_seller_page, relative_owner,
};

const TWENTY_TWO_CN_ORIGIN: &str = "https://i.22.cn";
const USER_AGENT: &str = "GoodDealer/2.0";

fn extract_cookie(secret: &ProviderSecret) -> Result<&str, AdapterError> {
    match secret {
        ProviderSecret::TwentyTwoCn { session_cookie } => Ok(session_cookie.as_str()),
        _ => Err(AdapterError::InputRejected),
    }
}

fn cache_buster() -> Result<String, AdapterError> {
    let mut raw = [0_u8; 8];
    getrandom::fill(&mut raw).map_err(|_| AdapterError::Unavailable)?;
    let mut hex = String::with_capacity(16);
    for byte in raw {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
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

/// Private session-cookie adapter for 22.cn (爱名网).
#[derive(Clone)]
pub(crate) struct TwentyTwoCnAdapter {
    http: HttpClient,
    origin: String,
}

impl TwentyTwoCnAdapter {
    /// Builds the production 22.cn adapter locked to `https://i.22.cn`.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::Unavailable`] if TLS stack initialization fails.
    pub(crate) fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            http: HttpClient::production(TWENTY_TWO_CN_ORIGIN, USER_AGENT)?,
            origin: TWENTY_TWO_CN_ORIGIN.to_owned(),
        })
    }

    #[cfg(test)]
    pub(crate) fn with_test_origin(
        origin: &str,
        cert: reqwest::Certificate,
    ) -> Result<Self, AdapterError> {
        Ok(Self {
            http: HttpClient::with_custom_root(origin, cert, USER_AGENT)?,
            origin: origin.trim_end_matches('/').to_owned(),
        })
    }

    async fn post_form(
        &self,
        path_and_query: &str,
        pairs: &[(String, String)],
        cookie: &str,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
        guard()?;
        let body = Zeroizing::new(encode_form(pairs));
        let request = self
            .http
            .inner()
            .post(self.http.url(path_and_query))
            .header(header::COOKIE, sensitive_header(cookie)?)
            .header("X-Requested-With", "XMLHttpRequest")
            .header(header::ORIGIN, &self.origin)
            .header(header::REFERER, format!("{}/", self.origin))
            .header(
                header::CONTENT_TYPE,
                "application/x-www-form-urlencoded; charset=UTF-8",
            )
            .body(body.as_str().to_owned())
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.http.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();
        // Catch 302 -> /SSO before standard status classification (reqwest Policy::none()).
        if status.is_redirection() {
            return Err(AdapterError::AuthenticationRequired);
        }
        classify_standard_status(status, &headers, mutation)?;
        read_bounded_body(response, MAX_BODY_BYTES, mutation, guard).await
    }

    async fn find_domain_row(
        &self,
        cookie: &str,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Option<(String, Vec<String>)>, AdapterError> {
        let target = canonical_domain(domain)?;
        let path = format!("/ajax/domain/list?t={}", cache_buster()?);
        let pairs = vec![
            ("key".to_owned(), target.clone()),
            ("pageIndex".to_owned(), "1".to_owned()),
            ("pageSize".to_owned(), "20".to_owned()),
        ];
        let body = self.post_form(&path, &pairs, cookie, false, guard).await?;
        let root = parse_ajax_json(&body)?;
        let parsed = parse_domain_page(&root, 1)?;
        Ok(parsed
            .rows
            .into_iter()
            .find(|row| row.scan.domain == target)
            .map(|row| (row.id, row.scan.authoritative_nameservers)))
    }

    async fn fetch_records(
        &self,
        cookie: &str,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<DnsRecordScanItem>, AdapterError> {
        let fqdn = canonical_domain(domain)?;
        let (domain_id, _) = self
            .find_domain_row(cookie, &fqdn, guard)
            .await?
            .ok_or(AdapterError::NotFound)?;
        let mut out = Vec::new();
        for page in 1..=MAX_PAGES {
            let path = format!("/ajax/analysis/list?domainId={domain_id}&keyword=");
            let pairs = vec![
                ("pageindex".to_owned(), page.to_string()),
                ("pagesize".to_owned(), PAGE_SIZE.to_string()),
            ];
            let body = self.post_form(&path, &pairs, cookie, false, guard).await?;
            let root = parse_ajax_json(&body)?;
            let parsed = parse_analysis_page(&fqdn, &root, page)?;
            out.extend(parsed.records);
            if parsed.done {
                return Ok(out);
            }
        }
        Err(AdapterError::ProtocolRejected)
    }

    async fn scan_seller_bucket(
        &self,
        cookie: &str,
        endpoint: &str,
        listing_status: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<SellerRow>, AdapterError> {
        let mut out = Vec::new();
        for page in 1..=MAX_PAGES {
            let path = format!("{endpoint}?t={}", cache_buster()?);
            let pairs = vec![
                ("pageindex".to_owned(), page.to_string()),
                ("pagesize".to_owned(), PAGE_SIZE.to_string()),
            ];
            let body = self.post_form(&path, &pairs, cookie, false, guard).await?;
            let root = parse_ajax_json(&body)?;
            let parsed = parse_seller_page(&root, page, listing_status)?;
            out.extend(parsed.rows);
            if parsed.done {
                return Ok(out);
            }
        }
        Err(AdapterError::ProtocolRejected)
    }

    async fn find_active_seller_row(
        &self,
        cookie: &str,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Option<SellerRow>, AdapterError> {
        let target = canonical_domain(domain)?;
        let rows = self
            .scan_seller_bucket(cookie, "/ajax/seller/list", "active", guard)
            .await?;
        Ok(rows.into_iter().find(|row| row.scan.domain == target))
    }

    async fn reprice_listing_inner(
        &self,
        secret: &ProviderSecret,
        domain: &str,
        terms: &MarketplaceListingTermsSpec,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<MarketplaceWriteReceipt, AdapterError> {
        let cookie = extract_cookie(secret)?;
        let yuan = whole_cny_yuan(terms)?;
        let row = self
            .find_active_seller_row(cookie, domain, guard)
            .await?
            .ok_or(AdapterError::NotFound)?;
        if row.trade_type != 2 {
            return Err(AdapterError::ProviderRejected);
        }
        let pairs = vec![
            ("act".to_owned(), "posteditdomain".to_owned()),
            ("id".to_owned(), row.id.clone()),
            ("price".to_owned(), yuan.to_string()),
        ];
        let body = self
            .post_form("/seller/sell/Editykj", &pairs, cookie, true, guard)
            .await?;
        classify_write_response(&body)?;
        let amount = format!("{yuan}.00");
        Ok(MarketplaceWriteReceipt {
            listing_status: "active".to_owned(),
            currency: Some("CNY".to_owned()),
            amount: Some(amount.clone()),
            for_sale: Some(true),
            fixed_price: Some(true),
            provider_version_token: format!("22cn-seller-{}-active-{amount}", row.id),
            external_listing_id: Some(row.id),
            ownership_challenge_required: false,
            async_reconcile_required: false,
        })
    }
}

impl RegistrarInventoryAdapter for TwentyTwoCnAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::RegistrarObserve,
            )?;
            let cookie = extract_cookie(secret)?;
            let mut out = Vec::new();
            for page in 1..=MAX_PAGES {
                let path = format!("/ajax/domain/list?t={}", cache_buster()?);
                let pairs = vec![
                    ("pageIndex".to_owned(), page.to_string()),
                    ("pageSize".to_owned(), PAGE_SIZE.to_string()),
                ];
                let body = self.post_form(&path, &pairs, cookie, false, guard).await?;
                let root = parse_ajax_json(&body)?;
                let parsed = parse_domain_page(&root, page)?;
                out.extend(parsed.rows.into_iter().map(|row| row.scan));
                if parsed.done {
                    out.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
                    return Ok(out);
                }
            }
            Err(AdapterError::ProtocolRejected)
        })
    }
}

impl RegistrarNameserverAdapter for TwentyTwoCnAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let cookie = extract_cookie(secret)?;
            let (_, ns) = self
                .find_domain_row(cookie, domain, guard)
                .await?
                .ok_or(AdapterError::NotFound)?;
            Ok(ns)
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
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let cookie = extract_cookie(secret)?;
            let canonical_ns = canonical_nameservers(nameservers)?;
            if !(2..=6).contains(&canonical_ns.len()) {
                return Err(AdapterError::InputRejected);
            }
            let (domain_id, _) = self
                .find_domain_row(cookie, domain, guard)
                .await?
                .ok_or(AdapterError::NotFound)?;
            let mut pairs = vec![("domainid".to_owned(), domain_id)];
            for ns in &canonical_ns {
                pairs.push(("dns".to_owned(), ns.clone()));
            }
            let path = format!("/ajax/nameserver/modifydomaindns?t={}", cache_buster()?);
            let body = self.post_form(&path, &pairs, cookie, true, guard).await?;
            classify_write_response(&body)?;
            Ok(NameserverUpdateReceipt {
                nameservers: canonical_ns,
                provider_request_id: None,
                reconcile_required: true,
            })
        })
    }
}

impl DnsRecordReadAdapter for TwentyTwoCnAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::TwentyTwoCn, ProviderExecution::DnsObserve)?;
            let cookie = extract_cookie(secret)?;
            self.fetch_records(cookie, domain, guard).await
        })
    }
}

impl DnsVerificationTxtAdapter for TwentyTwoCnAdapter {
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
            ctx.admit(ProviderPlatform::TwentyTwoCn, ProviderExecution::DnsObserve)?;
            let cookie = extract_cookie(secret)?;
            let target_owner = canonical_dns_owner(owner_name_ascii)?;
            let records = self.fetch_records(cookie, domain, guard).await?;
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
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let cookie = extract_cookie(secret)?;
            let zone = canonical_domain(domain)?;
            let rel_name = relative_owner(&zone, &record.owner_name_ascii)?;
            let target_owner = canonical_dns_owner(&record.owner_name_ascii)?;
            let existing = self.fetch_records(cookie, &zone, guard).await?;
            if existing.iter().any(|r| {
                r.record_type == "TXT"
                    && r.owner_name_ascii == target_owner
                    && r.canonical_value.trim_matches('"') == record.txt_value.trim_matches('"')
            }) {
                return Ok(());
            }
            let pairs = vec![
                ("domain".to_owned(), zone),
                ("Type".to_owned(), "TXT".to_owned()),
                ("Name".to_owned(), rel_name),
                ("Data".to_owned(), record.txt_value.clone()),
                ("Aux".to_owned(), "0".to_owned()),
                ("Line".to_owned(), "0".to_owned()),
                ("TTL".to_owned(), "600".to_owned()),
            ];
            let path = format!("/ajax/analysis/Add?t={}", cache_buster()?);
            let body = self.post_form(&path, &pairs, cookie, true, guard).await?;
            classify_write_response(&body)
        })
    }
}

impl MarketplaceInventoryAdapter for TwentyTwoCnAdapter {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::MarketplaceObserve,
            )?;
            let cookie = extract_cookie(secret)?;
            let mut by_domain = std::collections::BTreeMap::new();
            for row in self
                .scan_seller_bucket(cookie, "/ajax/seller/list", "active", guard)
                .await?
            {
                by_domain.entry(row.scan.domain.clone()).or_insert(row.scan);
            }
            for row in self
                .scan_seller_bucket(cookie, "/ajax/seller/Myaudit", "pending_review", guard)
                .await?
            {
                by_domain.entry(row.scan.domain.clone()).or_insert(row.scan);
            }
            Ok(by_domain.into_values().collect())
        })
    }
}

impl MarketplaceListingWriteAdapter for TwentyTwoCnAdapter {
    fn create_listing<'a>(
        &'a self,
        _ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _terms: &'a MarketplaceListingTermsSpec,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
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
                ProviderPlatform::TwentyTwoCn,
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
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::MarketplacePriceWrite,
            )?;
            self.reprice_listing_inner(secret, domain, terms, guard)
                .await
        })
    }

    fn delist_listing<'a>(
        &'a self,
        _ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        // Delisting handler was not observed under read-only discovery; fail closed cleanly.
        Box::pin(async { Err(AdapterError::OfficialApiAbsent) })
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
                ProviderPlatform::TwentyTwoCn,
                ProviderExecution::MarketplaceObserve,
            )?;
            let cookie = extract_cookie(secret)?;
            let target = canonical_domain(domain)?;
            if let Some(active) = self.find_active_seller_row(cookie, &target, guard).await? {
                return Ok(Some(active.scan));
            }
            let audit = self
                .scan_seller_bucket(cookie, "/ajax/seller/Myaudit", "pending_review", guard)
                .await?;
            Ok(audit
                .into_iter()
                .find(|row| row.scan.domain == target)
                .map(|row| row.scan))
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
