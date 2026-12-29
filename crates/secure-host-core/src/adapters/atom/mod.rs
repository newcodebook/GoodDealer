//! Atom Seller API v1 capability adapter covering full + Standard inventory cross-check,
//! single-listing details, Standard listing creation, and Standard removal (`ADR-0036`).

pub(crate) mod portfolio_wire;

use std::collections::BTreeMap;

use gooddealer_local_storage::{
    MarketplaceListingScanItem, MarketplaceListingTermsSpec, ProviderExecution, ProviderPlatform,
};
use reqwest::{StatusCode, header};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::http::{HttpClient, canonical_domain, retry_after_header};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, MarketplaceInventoryAdapter,
    MarketplaceListingWriteAdapter, MarketplaceWriteReceipt,
};
use crate::credentials::ProviderSecret;
use portfolio_wire::{
    PortfolioScan, parse_exact_listing, require_add_acknowledgement, require_remove_acknowledgement,
};

pub(super) type AtomError = AdapterError;
const ORIGIN: &str = "https://www.atom.com";
const DOMAINS_PATH: &str = "/api/marketplace/domains";
const DOMAIN_DETAILS_PATH: &str = "/api/marketplace/domain-details";
const REMOVE_DOMAIN_PATH: &str = "/api/marketplace/remove-domain";
const ADD_DOMAIN_PATH: &str = "/api/marketplace/add-domain";
pub(super) const MAX_ATOM_STANDARD_PRICE_USD: u64 = 49_999_999;
pub(super) const PAGE_SIZE: usize = 100;
pub(super) const MAX_LISTINGS: usize = 10_000;
const MAX_PAGES: usize = MAX_LISTINGS / PAGE_SIZE + 1;
const MAX_BODY: usize = 512 * 1024;
const MISSING_CREDENTIALS: &[u8] = br#"{"message":"API Token and UserId are required"}"#;
const INVALID_CREDENTIALS: &[u8] =
    br#"{"message":"Invalid API token or insufficient permissions"}"#;
const USER_AGENT: &str = "GoodDealer/0.1 (Atom Adapter)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AtomListingState {
    SellerApproved,
    TransferComplete,
    Unclassified,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct AtomListing {
    pub(super) domain: String,
    pub(super) resource_digest: [u8; 32],
    pub(super) state: AtomListingState,
    pub(super) observed_in_standard_scan: bool,
    pub(super) reported_standard: bool,
    pub(super) selling_price_whole_usd: Option<u64>,
}

/// Production adapter for Atom Seller Marketplace API (`http1_only` required by upstream).
#[derive(Clone)]
pub(crate) struct AtomAdapter {
    client: HttpClient,
}

impl AtomAdapter {
    pub(crate) fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            client: HttpClient::production_http1(ORIGIN, USER_AGENT)?,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_test_origin(
        origin: &str,
        cert: reqwest::Certificate,
    ) -> Result<Self, AdapterError> {
        Ok(Self {
            client: HttpClient::with_custom_root_http1(origin, cert, USER_AGENT)?,
        })
    }

    async fn send_get(
        &self,
        path_and_query: &str,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
        guard()?;
        let request = self
            .client
            .inner()
            .get(self.client.url(path_and_query))
            .header(header::ACCEPT, "application/json")
            .header(header::CACHE_CONTROL, "no-store")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();

        match status {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED => return Err(AdapterError::AuthenticationRequired),
            StatusCode::FORBIDDEN => return Err(AdapterError::Forbidden),
            StatusCode::NOT_FOUND => return Err(AdapterError::NotFound),
            StatusCode::TOO_MANY_REQUESTS => {
                return Err(AdapterError::RateLimited {
                    retry_after_seconds: retry_after_header(&headers)?.unwrap_or(60),
                });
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
                    AdapterError::ProviderRejected
                } else {
                    AdapterError::ProtocolRejected
                });
            }
        }
        let Some((is_json, limit)) = classify_atom_content_type(&headers) else {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        };
        let body = super::http::read_bounded_body(response, limit, mutation, guard).await?;
        if matches!(body.as_slice(), MISSING_CREDENTIALS | INVALID_CREDENTIALS) {
            return Err(AdapterError::AuthenticationRequired);
        }
        if !is_json {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        Ok(body)
    }

    async fn scan_portfolio(
        &self,
        user_id: &str,
        api_token: &str,
        standard_only: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<AtomListing>, AdapterError> {
        let mut scan = PortfolioScan::default();
        for page in 1..=MAX_PAGES {
            let page_str = page.to_string();
            let size_str = PAGE_SIZE.to_string();
            let mut pairs = vec![
                ("api_token", api_token),
                ("user_id", user_id),
                ("page", page_str.as_str()),
                ("limit", size_str.as_str()),
            ];
            if standard_only {
                pairs.push(("type", "standard"));
            }
            let path = format!("{DOMAINS_PATH}?{}", encode_query(&pairs));
            let body = self.send_get(&path, false, guard).await?;
            if scan.accept(&body)? {
                return Ok(scan.into_listings());
            }
        }
        Err(AdapterError::ProtocolRejected)
    }

    async fn scan_full_and_cross_check(
        &self,
        user_id: &str,
        api_token: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<AtomListing>, AdapterError> {
        let mut listings = self
            .scan_portfolio(user_id, api_token, false, guard)
            .await?;
        match self.scan_portfolio(user_id, api_token, true, guard).await {
            Ok(standard) if standard_inventory_matches(&listings, &standard) => {
                for row in &mut listings {
                    row.observed_in_standard_scan = row.reported_standard;
                }
            }
            Err(
                err @ (AdapterError::AuthorityStale
                | AdapterError::AuthenticationRequired
                | AdapterError::Forbidden),
            ) => {
                return Err(err);
            }
            Ok(_) | Err(_) => {}
        }
        Ok(listings)
    }
}

impl MarketplaceInventoryAdapter for AtomAdapter {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Atom,
                ProviderExecution::MarketplaceObserve,
            )?;
            let (user_id, api_token) = extract_atom_secret(secret)?;
            guard()?;

            let listings = self
                .scan_full_and_cross_check(user_id, api_token, guard)
                .await?;
            Ok(listings.into_iter().map(project_listing_item).collect())
        })
    }
}

impl MarketplaceListingWriteAdapter for AtomAdapter {
    fn create_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Atom,
                ProviderExecution::MarketplaceListingWrite,
            )?;
            let (user_id, api_token) = extract_atom_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let price_usd = require_atom_whole_usd(terms)?;
            guard()?;

            let price_str = price_usd.to_string();
            let path = format!(
                "{ADD_DOMAIN_PATH}?{}",
                encode_query(&[
                    ("api_token", api_token),
                    ("user_id", user_id),
                    ("domain_type", "standard"),
                    ("domain_name", &clean),
                    ("price", &price_str),
                ])
            );
            let body = self.send_get(&path, true, guard).await?;
            require_add_acknowledgement(&body)?;

            Ok(MarketplaceWriteReceipt {
                listing_status: "active".to_owned(),
                currency: Some("USD".to_owned()),
                amount: Some(format!("{price_usd}.00")),
                for_sale: Some(true),
                fixed_price: Some(true),
                provider_version_token: format!("atom-add:{clean}:{price_usd}"),
                external_listing_id: None,
                ownership_challenge_required: false,
                async_reconcile_required: false,
            })
        })
    }

    fn update_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _terms: &'a MarketplaceListingTermsSpec,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            let _ = ctx;
            Err(AdapterError::OfficialApiAbsent)
        })
    }

    fn reprice_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _terms: &'a MarketplaceListingTermsSpec,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            let _ = ctx;
            Err(AdapterError::OfficialApiAbsent)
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
                ProviderPlatform::Atom,
                ProviderExecution::MarketplaceListingDelist,
            )?;
            let (user_id, api_token) = extract_atom_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let path = format!(
                "{REMOVE_DOMAIN_PATH}?{}",
                encode_query(&[
                    ("api_token", api_token),
                    ("user_id", user_id),
                    ("domain_name", &clean),
                ])
            );
            let body = self.send_get(&path, true, guard).await?;
            require_remove_acknowledgement(&body)?;

            Ok(MarketplaceWriteReceipt {
                listing_status: "unlisted".to_owned(),
                currency: None,
                amount: None,
                for_sale: Some(false),
                fixed_price: None,
                provider_version_token: format!("atom-remove:{clean}"),
                external_listing_id: None,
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
                ProviderPlatform::Atom,
                ProviderExecution::MarketplaceObserve,
            )?;
            let (user_id, api_token) = extract_atom_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let path = format!(
                "{DOMAIN_DETAILS_PATH}?{}",
                encode_query(&[
                    ("api_token", api_token),
                    ("user_id", user_id),
                    ("domain_name", &clean),
                ])
            );
            match self.send_get(&path, false, guard).await {
                Ok(body) => {
                    let listing = parse_exact_listing(&body, &clean)?;
                    Ok(Some(project_listing_item(listing)))
                }
                Err(AdapterError::NotFound | AdapterError::ProtocolRejected) => {
                    let all = self
                        .scan_full_and_cross_check(user_id, api_token, guard)
                        .await?;
                    Ok(all
                        .into_iter()
                        .find(|item| item.domain == clean)
                        .map(project_listing_item))
                }
                Err(err) => Err(err),
            }
        })
    }

    fn reactivate_ownership_review<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        _secret: &'a ProviderSecret,
        _domain: &'a str,
        _guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            let _ = ctx;
            Err(AdapterError::OfficialApiAbsent)
        })
    }
}

fn encode_query(pairs: &[(&str, &str)]) -> String {
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        ser.append_pair(key, value);
    }
    ser.finish()
}

fn extract_atom_secret(secret: &ProviderSecret) -> Result<(&str, &str), AdapterError> {
    let ProviderSecret::Atom { user_id, api_token } = secret else {
        return Err(AdapterError::InputRejected);
    };
    if user_id.is_empty() || user_id.len() > 256 || api_token.is_empty() || api_token.len() > 512 {
        return Err(AdapterError::InputRejected);
    }
    Ok((user_id.as_str(), api_token.as_str()))
}

fn require_atom_whole_usd(terms: &MarketplaceListingTermsSpec) -> Result<u64, AdapterError> {
    if !terms.currency.eq_ignore_ascii_case("USD") {
        return Err(AdapterError::InputRejected);
    }
    let cents = terms.buy_now_cents.ok_or(AdapterError::InputRejected)?;
    if cents == 0 || !cents.is_multiple_of(100) {
        return Err(AdapterError::InputRejected);
    }
    let usd = cents / 100;
    if !(1..=MAX_ATOM_STANDARD_PRICE_USD).contains(&usd) {
        return Err(AdapterError::InputRejected);
    }
    Ok(usd)
}

fn classify_atom_content_type(headers: &header::HeaderMap) -> Option<(bool, usize)> {
    let mut types = headers.get_all(header::CONTENT_TYPE).iter();
    let content_type = types.next()?.to_str().ok()?;
    if types.next().is_some() {
        return None;
    }
    let mut parts = content_type.split(';').map(str::trim);
    let media = parts.next()?;
    let json = media.eq_ignore_ascii_case("application/json");
    if (!json && !media.eq_ignore_ascii_case("text/html"))
        || parts
            .next()
            .is_some_and(|v| !v.eq_ignore_ascii_case("charset=utf-8"))
        || parts.next().is_some()
    {
        return None;
    }
    let limit = if json {
        MAX_BODY
    } else {
        MISSING_CREDENTIALS.len().max(INVALID_CREDENTIALS.len())
    };
    Some((json, limit))
}

fn standard_inventory_matches(all: &[AtomListing], standard: &[AtomListing]) -> bool {
    let expected: BTreeMap<_, _> = all
        .iter()
        .filter(|row| row.reported_standard)
        .map(|row| (row.domain.as_str(), (row.resource_digest, row.state)))
        .collect();
    expected.len() == standard.len()
        && standard.iter().all(|row| {
            row.reported_standard
                && row.state != AtomListingState::Unclassified
                && expected.get(row.domain.as_str()) == Some(&(row.resource_digest, row.state))
        })
}

fn hex_digest(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn project_listing_item(listing: AtomListing) -> MarketplaceListingScanItem {
    let (status, availability) = match listing.state {
        AtomListingState::SellerApproved => ("active", "available"),
        AtomListingState::TransferComplete => ("sold", "available"),
        AtomListingState::Unclassified => ("unknown", "available"),
    };
    let mut hasher = Sha256::new();
    hasher.update(listing.resource_digest);
    hasher.update([
        u8::from(listing.reported_standard),
        u8::from(listing.observed_in_standard_scan),
    ]);
    let digest = hex_digest(&hasher.finalize());
    let amount = listing
        .selling_price_whole_usd
        .map(|usd| format!("{usd}.00"));
    MarketplaceListingScanItem {
        domain: listing.domain,
        listing_status: status.to_owned(),
        asking_price_currency: amount.as_ref().map(|_| "USD".to_owned()),
        asking_price_amount: amount,
        for_sale: Some(listing.state == AtomListingState::SellerApproved),
        fixed_price: Some(true),
        availability: availability.to_owned(),
        provider_version_token: digest,
        external_listing_id: None,
    }
}
