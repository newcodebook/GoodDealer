//! Sedo Basic API v1 capability adapter covering Seller portfolio XML reads and
//! `DomainInsert` / `DomainEdit` / `DomainDelete` mutations (`ADR-0036`).

pub(crate) mod portfolio_wire;
pub(crate) mod write_wire;

use std::collections::BTreeSet;

use gooddealer_local_storage::{
    MarketplaceListingScanItem, MarketplaceListingTermsSpec, ProviderExecution, ProviderPlatform,
};
use reqwest::{StatusCode, header};
use zeroize::Zeroizing;

use super::http::{HttpClient, canonical_domain, retry_after_header};
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, MarketplaceInventoryAdapter,
    MarketplaceListingWriteAdapter, MarketplaceWriteReceipt,
};
use crate::credentials::ProviderSecret;
use portfolio_wire::InventoryError;
use write_wire::WriteError;

const INVENTORY_URL: &str = "/api/v1/DomainListExtended";
const DOMAIN_INSERT_URL: &str = "/api/v1/DomainInsert";
const DOMAIN_EDIT_URL: &str = "/api/v1/DomainEdit";
const DOMAIN_DELETE_URL: &str = "/api/v1/DomainDelete";
const ORIGIN: &str = "https://api.sedo.com";
const PAGE_SIZE: usize = 100;
const MAX_LISTINGS: usize = 10_000;
const MAX_MONEY_CENTS: u64 = 9_007_199_254_740_991;
const USER_AGENT: &str = "GoodDealer/0.1 (Sedo Adapter)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SedoCurrency {
    Eur,
    Usd,
    Gbp,
}

impl SedoCurrency {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Eur => "EUR",
            Self::Usd => "USD",
            Self::Gbp => "GBP",
        }
    }

    const fn wire_code(self) -> &'static str {
        match self {
            Self::Eur => "0",
            Self::Usd => "1",
            Self::Gbp => "2",
        }
    }

    fn parse(raw: &str) -> Result<Self, AdapterError> {
        match raw.to_ascii_uppercase().as_str() {
            "EUR" => Ok(Self::Eur),
            "USD" => Ok(Self::Usd),
            "GBP" => Ok(Self::Gbp),
            _ => Err(AdapterError::InputRejected),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct SedoListing {
    pub(super) domain: String,
    pub(super) for_sale: bool,
    pub(super) fixed_price: bool,
    pub(super) price_cents: Option<u64>,
    pub(super) minimum_price_cents: Option<u64>,
    pub(super) currency: SedoCurrency,
}

struct SedoWriteEntry {
    domain: String,
    for_sale: bool,
    fixed_price: bool,
    price_cents: Option<u64>,
    minimum_price_cents: Option<u64>,
    currency: SedoCurrency,
    domain_language: Option<String>,
}

struct SedoAuth<'a> {
    partner_id: &'a str,
    sign_key: &'a str,
    username: &'a str,
    password: &'a str,
}

struct SedoMutationSpec<'a> {
    execution: ProviderExecution,
    domain: &'a str,
    terms: &'a MarketplaceListingTermsSpec,
    is_insert: bool,
}

/// Production adapter for Sedo Basic API v1 XML/form endpoints.
#[derive(Clone)]
pub(crate) struct SedoAdapter {
    client: HttpClient,
}

impl SedoAdapter {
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

    async fn post_form_xml(
        &self,
        path: &str,
        form_body: String,
        max_bytes: usize,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
        guard()?;
        let request = self
            .client
            .inner()
            .post(self.client.url(path))
            .header(header::ACCEPT, "application/xml, text/xml")
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::CACHE_CONTROL, "no-store")
            .body(form_body)
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let mut response = self.client.send_raw(request, mutation, guard).await?;
        let status = response.status();
        let headers = response.headers().clone();

        match status {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED => return Err(AdapterError::AuthenticationRequired),
            StatusCode::FORBIDDEN => return Err(AdapterError::Forbidden),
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
        if !is_xml_content_type(&headers)
            || response
                .content_length()
                .is_some_and(|len| len > max_bytes as u64)
        {
            return Err(if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::ProtocolRejected
            });
        }
        let mut body = Zeroizing::new(Vec::new());
        while let Some(chunk) = response.chunk().await.map_err(|_| {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::Unavailable
            }
        })? {
            guard().map_err(|_| {
                if mutation {
                    AdapterError::OutcomeUnknown
                } else {
                    AdapterError::AuthorityStale
                }
            })?;
            if chunk.len() > max_bytes.saturating_sub(body.len()) {
                return Err(if mutation {
                    AdapterError::OutcomeUnknown
                } else {
                    AdapterError::ProtocolRejected
                });
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }

    async fn scan_raw(
        &self,
        auth: SedoAuth<'_>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Vec<SedoListing>, AdapterError> {
        let mut listings = Vec::new();
        let mut seen = BTreeSet::new();
        for _ in 0..=(MAX_LISTINGS / PAGE_SIZE + 1) {
            let start_str = listings.len().to_string();
            let page_str = PAGE_SIZE.to_string();
            let encoded = encode_form(&[
                ("partnerid", auth.partner_id),
                ("signkey", auth.sign_key),
                ("username", auth.username),
                ("password", auth.password),
                ("output_method", "xml"),
                ("startfrom", &start_str),
                ("results", &page_str),
                ("orderby", "0"),
            ]);
            let bytes = self
                .post_form_xml(
                    INVENTORY_URL,
                    encoded,
                    portfolio_wire::MAX_PAGE_BYTES,
                    false,
                    guard,
                )
                .await?;
            let page = portfolio_wire::parse_inventory_page(&bytes, PAGE_SIZE)
                .map_err(map_inventory_error)?;
            if page.is_empty() {
                return Ok(listings);
            }
            if listings.len() + page.len() > MAX_LISTINGS {
                return Err(AdapterError::ProtocolRejected);
            }
            for row in page {
                if !seen.insert(row.domain.clone()) {
                    return Err(AdapterError::ProtocolRejected);
                }
                listings.push(row);
            }
        }
        Err(AdapterError::ProtocolRejected)
    }

    async fn send_mutation(
        &self,
        ctx: AdapterContext<'_>,
        secret: &ProviderSecret,
        spec: SedoMutationSpec<'_>,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<MarketplaceWriteReceipt, AdapterError> {
        ctx.admit(ProviderPlatform::Sedo, spec.execution)?;
        let auth = extract_sedo_secret(secret)?;
        let clean = canonical_domain(spec.domain)?;
        if spec.is_insert && !spec.terms.disclosure_accepted {
            return Err(AdapterError::InputRejected);
        }
        let entry = build_write_entry(clean, spec.terms, spec.is_insert)?;
        guard()?;

        let price_s = format_write_cents(entry.price_cents);
        let min_s = format_write_cents(entry.minimum_price_cents);
        let mut pairs = vec![
            ("partnerid", auth.partner_id),
            ("signkey", auth.sign_key),
            ("username", auth.username),
            ("password", auth.password),
            ("output_method", "xml"),
            ("domainentry[0][domain]", entry.domain.as_str()),
            (
                "domainentry[0][forsale]",
                if entry.for_sale { "1" } else { "0" },
            ),
            ("domainentry[0][price]", price_s.as_str()),
            ("domainentry[0][minprice]", min_s.as_str()),
            (
                "domainentry[0][fixedprice]",
                if entry.fixed_price { "1" } else { "0" },
            ),
            ("domainentry[0][currency]", entry.currency.wire_code()),
        ];
        if let Some(ref lang) = entry.domain_language {
            pairs.push(("domainentry[0][domainlanguage]", lang.as_str()));
        }
        let encoded = encode_form(&pairs);
        let path = if spec.is_insert {
            DOMAIN_INSERT_URL
        } else {
            DOMAIN_EDIT_URL
        };
        let bytes = self
            .post_form_xml(path, encoded, write_wire::MAX_WRITE_BYTES, true, guard)
            .await?;
        write_wire::parse_write_receipt(&bytes, &entry.domain).map_err(map_write_error)?;

        let status = if entry.for_sale { "active" } else { "unlisted" };
        Ok(MarketplaceWriteReceipt {
            listing_status: status.to_owned(),
            currency: entry
                .price_cents
                .map(|_| entry.currency.as_str().to_owned()),
            amount: entry
                .price_cents
                .map(|c| format!("{}.{:02}", c / 100, c % 100)),
            for_sale: Some(entry.for_sale),
            fixed_price: Some(entry.fixed_price),
            provider_version_token: format!("sedo-write:{}:{status}", entry.domain),
            external_listing_id: None,
            ownership_challenge_required: false,
            async_reconcile_required: false,
        })
    }
}

impl MarketplaceInventoryAdapter for SedoAdapter {
    fn scan_listings<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<MarketplaceListingScanItem>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(
                ProviderPlatform::Sedo,
                ProviderExecution::MarketplaceObserve,
            )?;
            let auth = extract_sedo_secret(secret)?;
            guard()?;

            let listings = self.scan_raw(auth, guard).await?;
            Ok(listings.into_iter().map(project_listing_item).collect())
        })
    }
}

impl MarketplaceListingWriteAdapter for SedoAdapter {
    fn create_listing<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        secret: &'a ProviderSecret,
        domain: &'a str,
        terms: &'a MarketplaceListingTermsSpec,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<MarketplaceWriteReceipt, AdapterError>> {
        Box::pin(async move {
            self.send_mutation(
                ctx,
                secret,
                SedoMutationSpec {
                    execution: ProviderExecution::MarketplaceListingWrite,
                    domain,
                    terms,
                    is_insert: true,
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
            self.send_mutation(
                ctx,
                secret,
                SedoMutationSpec {
                    execution: ProviderExecution::MarketplaceListingWrite,
                    domain,
                    terms,
                    is_insert: false,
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
            self.send_mutation(
                ctx,
                secret,
                SedoMutationSpec {
                    execution: ProviderExecution::MarketplaceListingWrite,
                    domain,
                    terms,
                    is_insert: false,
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
                ProviderPlatform::Sedo,
                ProviderExecution::MarketplaceListingWrite,
            )?;
            let auth = extract_sedo_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let encoded = encode_form(&[
                ("partnerid", auth.partner_id),
                ("signkey", auth.sign_key),
                ("username", auth.username),
                ("password", auth.password),
                ("output_method", "xml"),
                ("domains[0]", &clean),
            ]);
            let bytes = self
                .post_form_xml(
                    DOMAIN_DELETE_URL,
                    encoded,
                    write_wire::MAX_WRITE_BYTES,
                    true,
                    guard,
                )
                .await?;
            write_wire::parse_write_receipt(&bytes, &clean).map_err(map_write_error)?;
            Ok(MarketplaceWriteReceipt {
                listing_status: "unlisted".to_owned(),
                currency: None,
                amount: None,
                for_sale: Some(false),
                fixed_price: None,
                provider_version_token: format!("sedo-delist:{clean}"),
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
                ProviderPlatform::Sedo,
                ProviderExecution::MarketplaceObserve,
            )?;
            let auth = extract_sedo_secret(secret)?;
            let clean = canonical_domain(domain)?;
            guard()?;

            let all = self.scan_raw(auth, guard).await?;
            Ok(all
                .into_iter()
                .find(|row| row.domain == clean)
                .map(project_listing_item))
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

fn encode_form(pairs: &[(&str, &str)]) -> String {
    let mut fields = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        fields.append_pair(key, value);
    }
    fields.finish()
}

fn extract_sedo_secret(secret: &ProviderSecret) -> Result<SedoAuth<'_>, AdapterError> {
    let ProviderSecret::Sedo {
        partner_id,
        sign_key,
        username,
        password,
    } = secret
    else {
        return Err(AdapterError::InputRejected);
    };
    if partner_id.is_empty() || sign_key.is_empty() || username.is_empty() || password.is_empty() {
        return Err(AdapterError::InputRejected);
    }
    Ok(SedoAuth {
        partner_id: partner_id.as_str(),
        sign_key: sign_key.as_str(),
        username: username.as_str(),
        password: password.as_str(),
    })
}

fn build_write_entry(
    domain: String,
    terms: &MarketplaceListingTermsSpec,
    require_language: bool,
) -> Result<SedoWriteEntry, AdapterError> {
    let currency = SedoCurrency::parse(&terms.currency)?;
    let ext = terms.extensions.as_ref().and_then(|e| e.sedo.as_ref());
    let for_sale = terms.for_sale.unwrap_or(true);
    let fixed_price = ext.map_or(terms.buy_now_cents.is_some(), |s| s.fixed_price);
    let price_cents = terms.buy_now_cents.filter(|&c| c > 0);
    let minimum_price_cents = terms.min_offer_cents.filter(|&c| c > 0);
    let domain_language = ext.and_then(|s| s.domain_language.clone());

    if [price_cents, minimum_price_cents]
        .into_iter()
        .flatten()
        .any(|c| !(1..=MAX_MONEY_CENTS).contains(&c))
    {
        return Err(AdapterError::InputRejected);
    }
    if !for_sale && (fixed_price || price_cents.is_some() || minimum_price_cents.is_some()) {
        return Err(AdapterError::InputRejected);
    }
    if fixed_price && (!for_sale || price_cents.is_none()) {
        return Err(AdapterError::InputRejected);
    }
    if let (Some(p), Some(m)) = (price_cents, minimum_price_cents)
        && m > p
    {
        return Err(AdapterError::InputRejected);
    }
    match domain_language.as_deref() {
        Some(lang) if lang.len() == 2 && lang.bytes().all(|b| b.is_ascii_lowercase()) => {}
        None if !require_language => {}
        _ => return Err(AdapterError::InputRejected),
    }

    Ok(SedoWriteEntry {
        domain,
        for_sale,
        fixed_price,
        price_cents,
        minimum_price_cents,
        currency,
        domain_language,
    })
}

fn format_write_cents(value: Option<u64>) -> String {
    match value {
        Some(cents) => format!("{}.{:02}", cents / 100, cents % 100),
        None => "0".to_owned(),
    }
}

fn is_xml_content_type(headers: &header::HeaderMap) -> bool {
    let mut types = headers.get_all(header::CONTENT_TYPE).iter();
    let Some(content_type) = types.next().and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if types.next().is_some() {
        return false;
    }
    let mut parts = content_type.split(';').map(str::trim);
    let Some(media) = parts.next() else {
        return false;
    };
    (media.eq_ignore_ascii_case("application/xml") || media.eq_ignore_ascii_case("text/xml"))
        && parts
            .next()
            .is_none_or(|v| v.eq_ignore_ascii_case("charset=utf-8"))
        && parts.next().is_none()
}

const fn map_inventory_error(error: InventoryError) -> AdapterError {
    match error {
        InventoryError::CredentialsRequired => AdapterError::AuthenticationRequired,
        InventoryError::Forbidden => AdapterError::Forbidden,
        InventoryError::Unavailable => AdapterError::Unavailable,
        InventoryError::ProviderFault => AdapterError::ProviderRejected,
        InventoryError::Malformed => AdapterError::ProtocolRejected,
    }
}

const fn map_write_error(error: WriteError) -> AdapterError {
    match error {
        WriteError::CredentialsRequired => AdapterError::AuthenticationRequired,
        WriteError::Forbidden => AdapterError::Forbidden,
        WriteError::Unavailable => AdapterError::Unavailable,
        WriteError::ProviderFault | WriteError::ItemRejected => AdapterError::ProviderRejected,
        WriteError::Malformed => AdapterError::ProtocolRejected,
    }
}

fn project_listing_item(listing: SedoListing) -> MarketplaceListingScanItem {
    let status = if listing.for_sale {
        "active"
    } else {
        "unlisted"
    };
    let amount = listing
        .price_cents
        .map(|c| format!("{}.{:02}", c / 100, c % 100));
    let token = format!(
        "sedo:{}:{}:{}:{:?}",
        listing.for_sale,
        listing.fixed_price,
        listing.price_cents.unwrap_or(0),
        listing.currency
    );
    MarketplaceListingScanItem {
        domain: listing.domain,
        listing_status: status.to_owned(),
        asking_price_currency: amount
            .as_ref()
            .map(|_| listing.currency.as_str().to_owned()),
        asking_price_amount: amount,
        for_sale: Some(listing.for_sale),
        fixed_price: Some(listing.fixed_price),
        availability: "available".to_owned(),
        provider_version_token: token,
        external_listing_id: None,
    }
}
