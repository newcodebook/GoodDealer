//! Afternic Portfolio API v3 capability adapter covering Seller inventory, listing CRUD,
//! whole-USD micro-unit pricing/clearing, and `OWNERSHIP_REVIEW` reactivation (`ADR-0036`).

pub(crate) mod wire;

use std::collections::BTreeSet;

use gooddealer_local_storage::{
    MarketplaceListingScanItem, MarketplaceListingTermsSpec, ProviderExecution, ProviderPlatform,
};
use reqwest::{Method, StatusCode, header};
use serde::Serialize;
use zeroize::Zeroizing;

use super::http::{
    HttpClient, is_json_content_type, read_bounded_body, retry_after_header, sensitive_header,
    wait_afternic_slot,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, MarketplaceInventoryAdapter,
    MarketplaceListingWriteAdapter, MarketplaceWriteReceipt,
};
use crate::credentials::ProviderSecret;
use wire::{
    confirm_reactivate_response, is_domain_missing, parse_listing, parse_page, retry_after,
};

pub(super) type AfternicError = AdapterError;
pub(super) const ORIGIN: &str = "https://api.afternic.com";
pub(super) const DOMAIN_PATH: &str = "/v3/aftermarket/customers/my/domains";
pub(super) const PAGE_SIZE: usize = 50;
pub(super) const MAX_DOMAINS: usize = 10_000;
pub(super) const MAX_PRICE: u64 = 49_999_999_000_000;
const MAX_BODY: usize = 1_048_576;
const USER_AGENT: &str = "GoodDealer/0.1 (Afternic Adapter)";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(super) enum AfternicListingStatus {
    Pending,
    FailedCompliance,
    Active,
    Hidden,
    OnHold,
    Sold,
    Inactive,
    OwnershipReview,
    OwnershipUnverified,
    VerifiedOwnerConflict,
    InventoryComplianceIssue,
    TldUnsupported,
    UnregisteredDomain,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct AfternicListing {
    pub(super) domain: String,
    pub(super) status: AfternicListingStatus,
    pub(super) buynow_price: Option<u64>,
    pub(super) floor_price: Option<u64>,
    pub(super) minbid_price: Option<u64>,
    pub(super) hidden: Option<bool>,
    pub(super) created_at: String,
    pub(super) updated_at: String,
}

pub(super) fn valid_domain(value: &str) -> bool {
    value.len() <= 253
        && value.split('.').count() >= 2
        && value.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && value
            .rsplit('.')
            .next()
            .is_some_and(|label| label.len() >= 2)
}

pub(super) const fn valid_price(value: u64, minimum_bid: bool) -> bool {
    value <= MAX_PRICE && value.is_multiple_of(1_000_000) && (!minimum_bid || value >= 20_000_000)
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct AfternicWriteBody {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    buynow_price: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    floor_price: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    minbid_price: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    leasing_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_lease_period: Option<u8>,
}

struct AfternicRequest<'a> {
    method: Method,
    path_and_query: &'a str,
    expected_statuses: &'a [StatusCode],
    allow_404_body: bool,
    mutation: bool,
}

struct AfternicMutation<'a> {
    execution: ProviderExecution,
    domain: &'a str,
    terms: &'a MarketplaceListingTermsSpec,
    is_create: bool,
}

/// Production adapter for Afternic Portfolio API v3 endpoints (`410ms` shared request pacing).
#[derive(Clone)]
pub(crate) struct AfternicAdapter {
    client: HttpClient,
}

impl AfternicAdapter {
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
        req: AfternicRequest<'_>,
        api_key: &str,
        api_secret: &str,
        body: Option<&B>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<(StatusCode, Zeroizing<Vec<u8>>), AdapterError> {
        wait_afternic_slot(guard).await?;
        let mut builder = self
            .client
            .inner()
            .request(req.method, self.client.url(req.path_and_query))
            .header(
                header::AUTHORIZATION,
                sensitive_header(&format!("sso-key {api_key}:{api_secret}"))?,
            )
            .header(header::ACCEPT, "application/json");
        if let Some(payload) = body {
            let encoded = serde_json::to_vec(payload).map_err(|_| AdapterError::InputRejected)?;
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(encoded);
        }
        let request = builder.build().map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, req.mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();

        if status == StatusCode::TOO_MANY_REQUESTS {
            let header_ra = retry_after_header(&headers)?;
            let err_body = if is_json_content_type(&headers, false) {
                read_bounded_body(response, 32 * 1024, false, guard)
                    .await
                    .ok()
            } else {
                None
            };
            let body_ra = err_body
                .as_deref()
                .and_then(|b| retry_after(b).ok())
                .flatten();
            return Err(AdapterError::RateLimited {
                retry_after_seconds: header_ra.or(body_ra).unwrap_or(60),
            });
        }

        if status == StatusCode::NOT_FOUND && req.allow_404_body {
            if !is_json_content_type(&headers, false) {
                return Err(AdapterError::NotFound);
            }
            let body = read_bounded_body(response, 64 * 1024, false, guard).await?;
            return Ok((status, body));
        }

        if !req.expected_statuses.contains(&status) {
            return Err(match status {
                StatusCode::UNAUTHORIZED => AdapterError::AuthenticationRequired,
                StatusCode::FORBIDDEN => AdapterError::Forbidden,
                StatusCode::NOT_FOUND => AdapterError::NotFound,
                s if s.is_server_error() => {
                    if req.mutation {
                        AdapterError::OutcomeUnknown
                    } else {
                        AdapterError::Unavailable
                    }
                }
                _ => {
                    if req.mutation {
                        AdapterError::ProviderRejected
                    } else {
                        AdapterError::ProtocolRejected
                    }
                }
            });
        }

        if status == StatusCode::NO_CONTENT {
            if headers.contains_key(header::CONTENT_TYPE)
                || response.content_length().is_some_and(|len| len != 0)
            {
                return Err(if req.mutation {
                    AdapterError::OutcomeUnknown
                } else {
                    AdapterError::ProtocolRejected
                });
            }
            return Ok((status, Zeroizing::new(Vec::new())));
        }

        if !is_json_content_type(&headers, false) {
            return Err(if req.mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        let body = read_bounded_body(response, MAX_BODY, req.mutation, guard).await?;
        Ok((status, body))
    }

    async fn mutate_domain(
        &self,
        ctx: AdapterContext<'_>,
        secret: &ProviderSecret,
        spec: AfternicMutation<'_>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<MarketplaceWriteReceipt, AdapterError> {
        ctx.admit(ProviderPlatform::Afternic, spec.execution)?;
        let (api_key, api_secret) = extract_afternic_secret(secret)?;
        let clean = normalize_afternic_domain(spec.domain)?;
        let body_req = build_write_body(spec.is_create.then(|| clean.clone()), spec.terms)?;
        guard()?;

        let (method, path, statuses): (_, String, &[StatusCode]) = if spec.is_create {
            (Method::POST, DOMAIN_PATH.to_owned(), &[StatusCode::CREATED])
        } else {
            (
                Method::PATCH,
                format!("{DOMAIN_PATH}/{clean}?resource=true"),
                &[StatusCode::OK, StatusCode::NO_CONTENT],
            )
        };
        let (status, resp_body) = self
            .send_json(
                AfternicRequest {
                    method,
                    path_and_query: &path,
                    expected_statuses: statuses,
                    allow_404_body: false,
                    mutation: true,
                },
                api_key,
                api_secret,
                Some(&body_req),
                guard,
            )
            .await?;
        if status == StatusCode::NO_CONTENT {
            let amount_usd = body_req.buynow_price.map(|micro| micro / 1_000_000);
            return Ok(MarketplaceWriteReceipt {
                listing_status: if body_req.hidden == Some(true) {
                    "unlisted".to_owned()
                } else {
                    "active".to_owned()
                },
                currency: amount_usd.map(|_| "USD".to_owned()),
                amount: amount_usd.map(|u| format!("{u}.00")),
                for_sale: Some(true),
                fixed_price: Some(body_req.buynow_price.is_some_and(|p| p > 0)),
                provider_version_token: format!("afternic-204:{clean}"),
                external_listing_id: None,
                ownership_challenge_required: false,
                async_reconcile_required: true,
            });
        }
        let listing = parse_listing(&resp_body)?;
        if listing.domain != clean {
            return Err(AdapterError::OutcomeUnknown);
        }
        Ok(listing_write_receipt(&listing))
    }
}

impl MarketplaceInventoryAdapter for AfternicAdapter {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Afternic,
                ProviderExecution::MarketplaceObserve,
            )?;
            let (api_key, api_secret) = extract_afternic_secret(secret)?;
            guard()?;

            let mut listings = Vec::new();
            let mut names = BTreeSet::new();
            let mut total = None;
            loop {
                let offset = listings.len();
                let path =
                    format!("{DOMAIN_PATH}?offset={offset}&limit={PAGE_SIZE}&order=NAME_ASC");
                let (_status, body) = self
                    .send_json::<()>(
                        AfternicRequest {
                            method: Method::GET,
                            path_and_query: &path,
                            expected_statuses: &[StatusCode::OK],
                            allow_404_body: false,
                            mutation: false,
                        },
                        api_key,
                        api_secret,
                        None,
                        guard,
                    )
                    .await?;
                let page = parse_page(&body, offset)?;
                if total.is_some_and(|expected| expected != page.total) {
                    return Err(AdapterError::ProtocolRejected);
                }
                total = Some(page.total);
                for listing in page.listings {
                    if names
                        .last()
                        .is_some_and(|previous| previous >= &listing.domain)
                        || !names.insert(listing.domain.clone())
                    {
                        return Err(AdapterError::ProtocolRejected);
                    }
                    listings.push(listing);
                }
                if listings.len() == page.total {
                    return Ok(listings.into_iter().map(project_listing_item).collect());
                }
                if listings.len() >= MAX_DOMAINS || listings.len() == offset {
                    return Err(AdapterError::ProtocolRejected);
                }
            }
        })
    }
}

impl MarketplaceListingWriteAdapter for AfternicAdapter {
    fn create_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            self.mutate_domain(
                ctx,
                secret,
                AfternicMutation {
                    execution: ProviderExecution::MarketplaceListingCreate,
                    domain,
                    terms,
                    is_create: true,
                },
                guard,
            )
            .await
        })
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
            self.mutate_domain(
                ctx,
                secret,
                AfternicMutation {
                    execution: ProviderExecution::MarketplaceListingWrite,
                    domain,
                    terms,
                    is_create: false,
                },
                guard,
            )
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
            self.mutate_domain(
                ctx,
                secret,
                AfternicMutation {
                    execution: ProviderExecution::MarketplacePriceWrite,
                    domain,
                    terms,
                    is_create: false,
                },
                guard,
            )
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
                ProviderPlatform::Afternic,
                ProviderExecution::MarketplaceListingDelist,
            )?;
            let (api_key, api_secret) = extract_afternic_secret(secret)?;
            let clean = normalize_afternic_domain(domain)?;
            guard()?;

            let path = format!("{DOMAIN_PATH}/{clean}");
            self.send_json::<()>(
                AfternicRequest {
                    method: Method::DELETE,
                    path_and_query: &path,
                    expected_statuses: &[StatusCode::NO_CONTENT],
                    allow_404_body: false,
                    mutation: true,
                },
                api_key,
                api_secret,
                None,
                guard,
            )
            .await?;
            Ok(MarketplaceWriteReceipt {
                listing_status: "unlisted".to_owned(),
                currency: None,
                amount: None,
                for_sale: Some(false),
                fixed_price: None,
                provider_version_token: format!("afternic-delist:{clean}"),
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
                ProviderPlatform::Afternic,
                ProviderExecution::MarketplaceObserve,
            )?;
            let (api_key, api_secret) = extract_afternic_secret(secret)?;
            let clean = normalize_afternic_domain(domain)?;
            guard()?;

            let path = format!("{DOMAIN_PATH}/{clean}");
            let (status, body) = self
                .send_json::<()>(
                    AfternicRequest {
                        method: Method::GET,
                        path_and_query: &path,
                        expected_statuses: &[StatusCode::OK],
                        allow_404_body: true,
                        mutation: false,
                    },
                    api_key,
                    api_secret,
                    None,
                    guard,
                )
                .await?;
            if status == StatusCode::NOT_FOUND {
                return if is_domain_missing(&body)? {
                    Ok(None)
                } else {
                    Err(AdapterError::NotFound)
                };
            }
            let listing = parse_listing(&body)?;
            if listing.domain != clean {
                return Err(AdapterError::ProtocolRejected);
            }
            Ok(Some(project_listing_item(listing)))
        })
    }

    fn reactivate_ownership_review<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        #[derive(Serialize)]
        struct RelistBody<'a> {
            mode: &'static str,
            names: [&'a str; 1],
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Afternic,
                ProviderExecution::MarketplaceOwnershipReview,
            )?;
            let (api_key, api_secret) = extract_afternic_secret(secret)?;
            let clean = normalize_afternic_domain(domain)?;
            guard()?;

            let payload = RelistBody {
                mode: "REACTIVATE",
                names: [&clean],
            };
            let path = format!("{DOMAIN_PATH}/$each/relist");
            let (_status, body) = self
                .send_json(
                    AfternicRequest {
                        method: Method::POST,
                        path_and_query: &path,
                        expected_statuses: &[StatusCode::OK],
                        allow_404_body: false,
                        mutation: true,
                    },
                    api_key,
                    api_secret,
                    Some(&payload),
                    guard,
                )
                .await?;
            confirm_reactivate_response(&body, &clean).map_err(|_| AdapterError::OutcomeUnknown)?;
            Ok(MarketplaceWriteReceipt {
                listing_status: "draft".to_owned(),
                currency: None,
                amount: None,
                for_sale: Some(true),
                fixed_price: None,
                provider_version_token: format!("afternic-reactivate:{clean}"),
                external_listing_id: None,
                ownership_challenge_required: false,
                async_reconcile_required: true,
            })
        })
    }
}

fn extract_afternic_secret(secret: &ProviderSecret) -> Result<(&str, &str), AdapterError> {
    let ProviderSecret::Afternic {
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

fn normalize_afternic_domain(raw: &str) -> Result<String, AdapterError> {
    let clean = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if !valid_domain(&clean) {
        return Err(AdapterError::InputRejected);
    }
    Ok(clean)
}

fn cents_to_micro_usd(cents: u64, min_offer: bool) -> Result<u64, AdapterError> {
    if !cents.is_multiple_of(100) {
        return Err(AdapterError::InputRejected);
    }
    let dollars = cents / 100;
    let micro = dollars
        .checked_mul(1_000_000)
        .filter(|&v| v <= MAX_PRICE)
        .ok_or(AdapterError::InputRejected)?;
    if min_offer && micro > 0 && micro < 20_000_000 {
        return Err(AdapterError::InputRejected);
    }
    Ok(micro)
}

fn build_write_body(
    name: Option<String>,
    terms: &MarketplaceListingTermsSpec,
) -> Result<AfternicWriteBody, AdapterError> {
    if !terms.currency.eq_ignore_ascii_case("USD") {
        return Err(AdapterError::InputRejected);
    }
    let buynow_price = terms
        .buy_now_cents
        .map(|c| cents_to_micro_usd(c, false))
        .transpose()?;
    let floor_price = terms
        .floor_price_cents
        .map(|c| cents_to_micro_usd(c, false))
        .transpose()?;
    let minbid_price = terms
        .min_offer_cents
        .map(|c| cents_to_micro_usd(c, true))
        .transpose()?;
    let hidden = terms.hidden.or_else(|| {
        terms
            .extensions
            .as_ref()
            .and_then(|e| e.afternic.as_ref())
            .and_then(|a| a.hidden)
    });
    if let Some(max_months) = terms.lease_max_months
        && !(2..=60).contains(&max_months)
    {
        return Err(AdapterError::InputRejected);
    }
    if name.is_none()
        && buynow_price.is_none()
        && floor_price.is_none()
        && minbid_price.is_none()
        && hidden.is_none()
        && terms.lease_to_own.is_none()
        && terms.lease_max_months.is_none()
    {
        return Err(AdapterError::InputRejected);
    }
    Ok(AfternicWriteBody {
        name,
        buynow_price,
        floor_price,
        minbid_price,
        hidden,
        leasing_enabled: terms.lease_to_own,
        max_lease_period: terms.lease_max_months,
    })
}

const fn map_afternic_status(status: AfternicListingStatus) -> (&'static str, &'static str, bool) {
    match status {
        AfternicListingStatus::Active => ("active", "available", false),
        AfternicListingStatus::Pending => ("draft", "available", false),
        AfternicListingStatus::Hidden
        | AfternicListingStatus::Inactive
        | AfternicListingStatus::TldUnsupported
        | AfternicListingStatus::UnregisteredDomain => ("unlisted", "available", false),
        AfternicListingStatus::OwnershipReview
        | AfternicListingStatus::OwnershipUnverified
        | AfternicListingStatus::VerifiedOwnerConflict => ("suspended", "available", true),
        AfternicListingStatus::OnHold
        | AfternicListingStatus::FailedCompliance
        | AfternicListingStatus::InventoryComplianceIssue => ("suspended", "available", false),
        AfternicListingStatus::Sold => ("sold", "available", false),
        AfternicListingStatus::Unknown => ("unknown", "unavailable", false),
    }
}

fn afternic_version_token(listing: &AfternicListing) -> String {
    format!(
        "afternic:{}:{:?}:{}:{}:{}:{}",
        listing.updated_at,
        listing.status,
        listing.buynow_price.unwrap_or(0),
        listing.floor_price.unwrap_or(0),
        listing.minbid_price.unwrap_or(0),
        listing.hidden.map_or("none", |h| if h { "1" } else { "0" })
    )
}

fn project_listing_item(listing: AfternicListing) -> MarketplaceListingScanItem {
    let (base_status, avail_str, _) = map_afternic_status(listing.status);
    let status_str = if listing.hidden == Some(true) && base_status == "active" {
        "unlisted"
    } else {
        base_status
    };
    let amount = listing
        .buynow_price
        .filter(|&v| v > 0)
        .map(|micro| format!("{}.00", micro / 1_000_000));
    let for_sale = !matches!(
        listing.status,
        AfternicListingStatus::Hidden
            | AfternicListingStatus::Inactive
            | AfternicListingStatus::Sold
    ) && listing.hidden != Some(true);
    let fixed_price = listing.buynow_price.is_some_and(|v| v > 0);
    let token = afternic_version_token(&listing);
    MarketplaceListingScanItem {
        domain: listing.domain,
        listing_status: status_str.to_owned(),
        asking_price_currency: amount.as_ref().map(|_| "USD".to_owned()),
        asking_price_amount: amount,
        for_sale: Some(for_sale),
        fixed_price: Some(fixed_price),
        availability: avail_str.to_owned(),
        provider_version_token: token,
        external_listing_id: None,
    }
}

fn listing_write_receipt(listing: &AfternicListing) -> MarketplaceWriteReceipt {
    let (base_status, _, challenge_required) = map_afternic_status(listing.status);
    let status_str = if listing.hidden == Some(true) && base_status == "active" {
        "unlisted"
    } else {
        base_status
    };
    let amount = listing
        .buynow_price
        .filter(|&v| v > 0)
        .map(|micro| format!("{}.00", micro / 1_000_000));
    let token = afternic_version_token(listing);
    MarketplaceWriteReceipt {
        listing_status: status_str.to_owned(),
        currency: amount.as_ref().map(|_| "USD".to_owned()),
        amount,
        for_sale: Some(listing.hidden != Some(true)),
        fixed_price: Some(listing.buynow_price.is_some_and(|v| v > 0)),
        provider_version_token: token,
        external_listing_id: None,
        ownership_challenge_required: challenge_required,
        async_reconcile_required: false,
    }
}
