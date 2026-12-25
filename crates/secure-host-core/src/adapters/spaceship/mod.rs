//! Spaceship capability adapter covering Registrar inventory, Registrar nameserver updates,
//! DNS record observation, verification TXT writes, `SellerHub` listing inventory/mutations, and
//! `SellerHub` verification TXT challenges (`ADR-0036`).

pub(crate) mod dns_wire;
pub(crate) mod registrar_wire;
pub(crate) mod sellerhub_verification_wire;
pub(crate) mod sellerhub_wire;

use gooddealer_local_storage::{
    DnsRecordScanItem, MarketplaceListingScanItem, MarketplaceListingTermsSpec, ProviderExecution,
    ProviderPlatform, RegistrarScanItem,
};
use reqwest::{Method, StatusCode, header};
use serde::Serialize;

use super::http::{
    HttpClient, canonical_domain, canonical_nameservers, classify_standard_status,
    is_json_content_type, read_bounded_body, sensitive_header,
};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, MarketplaceInventoryAdapter, MarketplaceListingWriteAdapter,
    MarketplaceOwnershipChallengeAdapter, MarketplaceWriteReceipt, NameserverUpdateReceipt,
    RegistrarInventoryAdapter, RegistrarNameserverAdapter, VerificationTxtSpec,
};
use crate::credentials::ProviderSecret;
use dns_wire::{
    DNS_PAGE_SIZE, DnsRecordScan, encode_txt_put_body, normalize_spaceship_relative_owner,
};
use registrar_wire::{
    InventoryScan, parse_nameservers_update_response, parse_single_domain_nameservers,
    valid_hostname,
};
use sellerhub_verification_wire::{MAX_VERIFICATION_BODY, parse_txt_options};
use sellerhub_wire::{
    SellerHubScan, SpaceshipSellerHubListing, SpaceshipSellerHubStatus, encode_bin_price_update,
    encode_listing_create, encode_terms_update, parse_exact_listing,
};

pub(super) type SpaceshipError = AdapterError;
pub(super) const PAGE_SIZE: usize = 100;
pub(super) const MAX_REGISTRATIONS: usize = 10_000;

const ORIGIN: &str = "https://spaceship.dev";
const DOMAINS_PATH: &str = "/api/v1/domains";
const DNS_RECORDS_PATH: &str = "/api/v1/dns/records";
const SELLERHUB_PATH: &str = "/api/v1/sellerhub/domains";
const SELLERHUB_VERIFICATION_PATH: &str = "/api/v1/sellerhub/verification-records";
const MAX_REGISTRAR_BODY: usize = 2 * 1024 * 1024;
const MAX_DNS_BODY: usize = 2 * 1024 * 1024;
const MAX_SELLERHUB_BODY: usize = 2 * 1024 * 1024;
const MAX_LISTING_BODY: usize = 256 * 1024;
const USER_AGENT: &str = "GoodDealer/0.1 (Spaceship Adapter)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SpaceshipRegistrationStanding {
    Active,
    Pending,
    Inactive,
}

pub(super) struct SpaceshipRegistration {
    pub(super) domain: String,
    pub(super) registered_on: String,
    pub(super) expires_on: String,
    pub(super) auto_renew: bool,
    pub(super) transfer_locked: bool,
    pub(super) standing: SpaceshipRegistrationStanding,
    pub(super) authoritative_nameservers: Vec<String>,
}

/// Bounded request parameters for [`SpaceshipAdapter::send_bytes`].
struct SpaceshipRequest<'a> {
    method: Method,
    path_and_query: &'a str,
    body: Option<Vec<u8>>,
    no_cache: bool,
    expected_status: StatusCode,
    max_bytes: usize,
    mutation: bool,
}

/// Production adapter for Spaceship Registrar and `SellerHub` Marketplace endpoints.
#[derive(Clone)]
pub(crate) struct SpaceshipAdapter {
    client: HttpClient,
}

impl SpaceshipAdapter {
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

    async fn send_bytes(
        &self,
        req: SpaceshipRequest<'_>,
        key: &str,
        secret_key: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<(zeroize::Zeroizing<Vec<u8>>, header::HeaderMap), AdapterError> {
        guard()?;
        let mut builder = self
            .client
            .inner()
            .request(req.method, self.client.url(req.path_and_query))
            .header("x-api-key", sensitive_header(key)?)
            .header("x-api-secret", sensitive_header(secret_key)?)
            .header(header::ACCEPT, "application/json");
        if req.no_cache {
            builder = builder.header(header::CACHE_CONTROL, "no-cache");
        }
        if let Some(raw) = req.body {
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(raw);
        }
        let request = builder.build().map_err(|_| AdapterError::InputRejected)?;
        let response = self.client.send_raw(request, req.mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();

        if status != req.expected_status {
            classify_standard_status(status, &headers, req.mutation)?;
            if status.is_success() {
                return Err(AdapterError::ProtocolRejected);
            }
        }
        if req.expected_status != StatusCode::NO_CONTENT && !is_json_content_type(&headers, true) {
            return Err(if req.mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        let bytes = read_bounded_body(response, req.max_bytes, req.mutation, guard).await?;
        Ok((bytes, headers))
    }

    async fn scan_sellerhub_raw(
        &self,
        key: &str,
        secret_key: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<SpaceshipSellerHubListing>, AdapterError> {
        let mut scan = SellerHubScan::default();
        loop {
            let path = format!("{SELLERHUB_PATH}?take={PAGE_SIZE}&skip={}", scan.offset());
            let (body, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::GET,
                        path_and_query: &path,
                        body: None,
                        no_cache: false,
                        expected_status: StatusCode::OK,
                        max_bytes: MAX_SELLERHUB_BODY,
                        mutation: false,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            if scan.accept(&body)? {
                return Ok(scan.into_listings());
            }
        }
    }

    async fn read_single_sellerhub_raw(
        &self,
        key: &str,
        secret_key: &str,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<SpaceshipSellerHubListing, AdapterError> {
        let path = format!("{SELLERHUB_PATH}/{domain}");
        let (body, _) = self
            .send_bytes(
                SpaceshipRequest {
                    method: Method::GET,
                    path_and_query: &path,
                    body: None,
                    no_cache: true,
                    expected_status: StatusCode::OK,
                    max_bytes: MAX_LISTING_BODY,
                    mutation: false,
                },
                key,
                secret_key,
                guard,
            )
            .await?;
        parse_exact_listing(&body, domain)
    }
    async fn fetch_dns_records_raw(
        &self,
        key: &str,
        secret_key: &str,
        domain: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<DnsRecordScanItem>, AdapterError> {
        let mut scan = DnsRecordScan::new(domain.to_owned());
        loop {
            let path = format!(
                "{DNS_RECORDS_PATH}/{domain}?take={DNS_PAGE_SIZE}&skip={}",
                scan.offset()
            );
            let (body, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::GET,
                        path_and_query: &path,
                        body: None,
                        no_cache: true,
                        expected_status: StatusCode::OK,
                        max_bytes: MAX_DNS_BODY,
                        mutation: false,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            if scan.accept(&body)? {
                return Ok(scan.into_records());
            }
        }
    }
}

impl DnsRecordReadAdapter for SpaceshipAdapter {
    fn read_zone_records<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        _external_zone_id: Option<&'a str>,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<DnsRecordScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(ProviderPlatform::Spaceship, ProviderExecution::DnsObserve)?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;
            self.fetch_dns_records_raw(key, secret_key, &clean, guard)
                .await
        })
    }
}

impl DnsVerificationTxtAdapter for SpaceshipAdapter {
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
            ctx.admit(ProviderPlatform::Spaceship, ProviderExecution::DnsObserve)?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let (full_owner, _rel) = normalize_spaceship_relative_owner(owner_name_ascii, &clean)?;
            guard()?;
            let records = self
                .fetch_dns_records_raw(key, secret_key, &clean, guard)
                .await?;
            Ok(records
                .into_iter()
                .filter(|rec| rec.record_type == "TXT" && rec.owner_name_ascii == full_owner)
                .map(|rec| VerificationTxtSpec {
                    owner_name_ascii: rec.owner_name_ascii,
                    txt_value: rec.canonical_value,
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
                ProviderPlatform::Spaceship,
                ProviderExecution::DnsVerificationTxtWrite,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let (_full_owner, rel) =
                normalize_spaceship_relative_owner(&record.owner_name_ascii, &clean)?;
            let payload = encode_txt_put_body(&rel, &record.txt_value)?;
            guard()?;

            let request = self
                .client
                .inner()
                .request(
                    Method::PUT,
                    self.client.url(&format!("{DNS_RECORDS_PATH}/{clean}")),
                )
                .header("x-api-key", sensitive_header(key)?)
                .header("x-api-secret", sensitive_header(secret_key)?)
                .header(header::ACCEPT, "application/json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(payload)
                .build()
                .map_err(|_| AdapterError::InputRejected)?;
            let response = self.client.send_raw(request, true, guard).await?;
            let status = response.status();
            let headers = response.headers().clone();
            classify_standard_status(status, &headers, true)?;
            if !matches!(status, StatusCode::NO_CONTENT | StatusCode::OK) {
                return Err(AdapterError::ProtocolRejected);
            }
            let _ = read_bounded_body(response, MAX_LISTING_BODY, true, guard).await?;
            Ok(())
        })
    }
}

impl RegistrarInventoryAdapter for SpaceshipAdapter {
    fn scan_registrations<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<RegistrarScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Spaceship,
                ProviderExecution::RegistrarObserve,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            guard()?;

            let mut scan = InventoryScan::default();
            loop {
                let path = format!(
                    "{DOMAINS_PATH}?take={PAGE_SIZE}&skip={}&orderBy=name",
                    scan.offset()
                );
                let (body, _) = self
                    .send_bytes(
                        SpaceshipRequest {
                            method: Method::GET,
                            path_and_query: &path,
                            body: None,
                            no_cache: false,
                            expected_status: StatusCode::OK,
                            max_bytes: MAX_REGISTRAR_BODY,
                            mutation: false,
                        },
                        key,
                        secret_key,
                        guard,
                    )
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

impl RegistrarNameserverAdapter for SpaceshipAdapter {
    fn read_nameservers<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Spaceship,
                ProviderExecution::RegistrarNameserverRead,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let path = format!("{DOMAINS_PATH}/{clean}");
            let (body, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::GET,
                        path_and_query: &path,
                        body: None,
                        no_cache: true,
                        expected_status: StatusCode::OK,
                        max_bytes: MAX_LISTING_BODY,
                        mutation: false,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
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
        #[derive(Serialize)]
        struct PutNameservers<'a> {
            provider: &'static str,
            hosts: &'a [String],
        }

        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Spaceship,
                ProviderExecution::RegistrarNameserverWrite,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let hosts = canonical_nameservers(nameservers)?;
            guard()?;

            let body_bytes = serde_json::to_vec(&PutNameservers {
                provider: "custom",
                hosts: &hosts,
            })
            .map_err(|_| AdapterError::InputRejected)?;

            let request = self
                .client
                .inner()
                .request(
                    Method::PUT,
                    self.client
                        .url(&format!("{DOMAINS_PATH}/{clean}/nameservers")),
                )
                .header("x-api-key", sensitive_header(key)?)
                .header("x-api-secret", sensitive_header(secret_key)?)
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
            let request_id = headers
                .get("spaceship-async-operationid")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|v| !v.is_empty() && v.len() <= 128)
                .map(str::to_owned);
            let bytes = read_bounded_body(response, MAX_LISTING_BODY, true, guard).await?;
            if status == StatusCode::OK {
                parse_nameservers_update_response(&bytes, &hosts)?;
            }
            Ok(NameserverUpdateReceipt {
                nameservers: hosts,
                provider_request_id: request_id,
                reconcile_required: true,
            })
        })
    }
}

impl MarketplaceInventoryAdapter for SpaceshipAdapter {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceObserve,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            guard()?;
            let listings = self.scan_sellerhub_raw(key, secret_key, guard).await?;
            Ok(listings.into_iter().map(project_listing_item).collect())
        })
    }
}

impl MarketplaceListingWriteAdapter for SpaceshipAdapter {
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
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceListingCreate,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let cents = require_usd_bin_cents(terms)?;
            guard()?;

            let body_bytes = encode_listing_create(&clean, cents)?;
            let (resp_bytes, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::POST,
                        path_and_query: SELLERHUB_PATH,
                        body: Some(body_bytes),
                        no_cache: false,
                        expected_status: StatusCode::CREATED,
                        max_bytes: MAX_LISTING_BODY,
                        mutation: true,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            let listing = parse_exact_listing(&resp_bytes, &clean)?;
            Ok(listing_write_receipt(&listing, false))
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
            ctx.admit(
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplacePriceWrite,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            if !terms.currency.eq_ignore_ascii_case("USD") {
                return Err(AdapterError::InputRejected);
            }
            let body_bytes = encode_terms_update(terms.buy_now_cents, terms.min_offer_cents)?;
            guard()?;

            let path = format!("{SELLERHUB_PATH}/{clean}");
            let (resp_bytes, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::PATCH,
                        path_and_query: &path,
                        body: Some(body_bytes),
                        no_cache: false,
                        expected_status: StatusCode::OK,
                        max_bytes: MAX_LISTING_BODY,
                        mutation: true,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            let listing = parse_exact_listing(&resp_bytes, &clean)?;
            Ok(listing_write_receipt(&listing, false))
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
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplacePriceWrite,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            let cents = require_usd_bin_cents(terms)?;
            guard()?;

            let body_bytes = encode_bin_price_update(cents)?;
            let path = format!("{SELLERHUB_PATH}/{clean}");
            let (resp_bytes, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::PATCH,
                        path_and_query: &path,
                        body: Some(body_bytes),
                        no_cache: false,
                        expected_status: StatusCode::OK,
                        max_bytes: MAX_LISTING_BODY,
                        mutation: true,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            let listing = parse_exact_listing(&resp_bytes, &clean)?;
            Ok(listing_write_receipt(&listing, false))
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
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceListingDelist,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let path = format!("{SELLERHUB_PATH}/{clean}");
            let (bytes, headers) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::DELETE,
                        path_and_query: &path,
                        body: None,
                        no_cache: false,
                        expected_status: StatusCode::NO_CONTENT,
                        max_bytes: 0,
                        mutation: true,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            if !bytes.is_empty() || headers.contains_key(header::CONTENT_TYPE) {
                return Err(AdapterError::ProtocolRejected);
            }
            Ok(MarketplaceWriteReceipt {
                listing_status: "unlisted".to_owned(),
                currency: None,
                amount: None,
                for_sale: Some(false),
                fixed_price: None,
                provider_version_token: format!("sp-delist:{clean}"),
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
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceObserve,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            match self
                .read_single_sellerhub_raw(key, secret_key, &clean, guard)
                .await
            {
                Ok(listing) => Ok(Some(project_listing_item(listing))),
                Err(AdapterError::NotFound | AdapterError::ProtocolRejected) => {
                    // SellerHub generic 404 does not distinguish "missing" from deleted; confirm via full scan.
                    let all = self.scan_sellerhub_raw(key, secret_key, guard).await?;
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

impl MarketplaceOwnershipChallengeAdapter for SpaceshipAdapter {
    fn read_ownership_challenge<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Option<VerificationTxtSpec>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceOwnershipChallengeRead,
            )?;
            let (key, secret_key) = extract_spaceship_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let (body, _) = self
                .send_bytes(
                    SpaceshipRequest {
                        method: Method::GET,
                        path_and_query: SELLERHUB_VERIFICATION_PATH,
                        body: None,
                        no_cache: false,
                        expected_status: StatusCode::OK,
                        max_bytes: MAX_VERIFICATION_BODY,
                        mutation: false,
                    },
                    key,
                    secret_key,
                    guard,
                )
                .await?;
            let options = parse_txt_options(&body)?;
            let selected = options
                .iter()
                .find(|opt| opt.records().len() == 1)
                .or_else(|| options.first())
                .and_then(|opt| opt.records().first());
            Ok(selected.map(|rec| {
                let owner_name_ascii = if rec.relative_name() == "@" {
                    clean.clone()
                } else {
                    format!("{}.{clean}", rec.relative_name())
                };
                VerificationTxtSpec {
                    owner_name_ascii,
                    txt_value: rec.value().to_owned(),
                }
            }))
        })
    }
}

fn extract_spaceship_secret(secret: &ProviderSecret) -> Result<(&str, &str), AdapterError> {
    let ProviderSecret::Spaceship {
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

fn require_usd_bin_cents(terms: &MarketplaceListingTermsSpec) -> Result<u64, AdapterError> {
    if !terms.currency.eq_ignore_ascii_case("USD") {
        return Err(AdapterError::InputRejected);
    }
    terms
        .buy_now_cents
        .filter(|&c| c > 0)
        .ok_or(AdapterError::InputRejected)
}

fn map_sellerhub_status(status: SpaceshipSellerHubStatus) -> (&'static str, &'static str) {
    match status {
        SpaceshipSellerHubStatus::OnSale => ("active", "available"),
        SpaceshipSellerHubStatus::Verifying => ("draft", "available"),
        SpaceshipSellerHubStatus::OnSaleStopped => ("unlisted", "available"),
        SpaceshipSellerHubStatus::SaleProcessing
        | SpaceshipSellerHubStatus::PrivateSale
        | SpaceshipSellerHubStatus::LeaseActive => ("reserved", "available"),
        SpaceshipSellerHubStatus::Sold => ("sold", "available"),
        SpaceshipSellerHubStatus::Failed => ("suspended", "available"),
    }
}

fn project_registrar_item(reg: SpaceshipRegistration) -> RegistrarScanItem {
    let is_active_registration = reg.standing != SpaceshipRegistrationStanding::Inactive;
    let token = format!(
        "sp-reg:{}:{}:{}:{}:{:?}",
        reg.registered_on, reg.expires_on, reg.auto_renew, reg.transfer_locked, reg.standing
    );
    RegistrarScanItem {
        domain: reg.domain,
        registrar_name: Some("spaceship".to_owned()),
        registered_on: Some(reg.registered_on),
        expires_on: Some(reg.expires_on),
        auto_renew: Some(reg.auto_renew),
        registrar_lock: Some(reg.transfer_locked),
        authoritative_nameservers: reg.authoritative_nameservers,
        provider_version_token: token,
        is_active_registration,
    }
}

fn project_listing_item(listing: SpaceshipSellerHubListing) -> MarketplaceListingScanItem {
    let (status_str, avail_str) = map_sellerhub_status(listing.status);
    let for_sale = matches!(
        listing.status,
        SpaceshipSellerHubStatus::OnSale | SpaceshipSellerHubStatus::Verifying
    );
    let fixed_price = listing.bin_price_enabled;
    MarketplaceListingScanItem {
        domain: listing.domain,
        listing_status: status_str.to_owned(),
        asking_price_currency: listing.bin_price_usd.as_ref().map(|_| "USD".to_owned()),
        asking_price_amount: listing.bin_price_usd,
        for_sale: Some(for_sale),
        fixed_price,
        availability: avail_str.to_owned(),
        provider_version_token: listing.resource_digest,
        external_listing_id: None,
    }
}

fn listing_write_receipt(
    listing: &SpaceshipSellerHubListing,
    async_reconcile_required: bool,
) -> MarketplaceWriteReceipt {
    let (status_str, _) = map_sellerhub_status(listing.status);
    let for_sale = matches!(
        listing.status,
        SpaceshipSellerHubStatus::OnSale | SpaceshipSellerHubStatus::Verifying
    );
    MarketplaceWriteReceipt {
        listing_status: status_str.to_owned(),
        currency: listing.bin_price_usd.as_ref().map(|_| "USD".to_owned()),
        amount: listing.bin_price_usd.clone(),
        for_sale: Some(for_sale),
        fixed_price: listing.bin_price_enabled,
        provider_version_token: listing.resource_digest.clone(),
        external_listing_id: None,
        ownership_challenge_required: listing.status == SpaceshipSellerHubStatus::Verifying,
        async_reconcile_required,
    }
}
