//! Native transport for the official Sedo seller portfolio.
use crate::provider_services::admit_provider_execution;
use gooddealer_local_storage::{
    ProviderAdmission, ProviderExecution, ProviderPlatform, ProviderStoredCredentialBinding,
};
use reqwest::{Client, Request, StatusCode, header};
use std::{collections::BTreeSet, fmt, time::Duration};
use zeroize::Zeroizing;

#[path = "sedo/credentials.rs"]
mod credentials;
pub use credentials::{
    SedoCapture, SedoCredentialPlan, load_sedo_credential_guarded, publish_sedo_credential_guarded,
    purge_sedo_credential_guarded,
};
#[path = "sedo/portfolio_wire.rs"]
mod portfolio_wire;
#[path = "sedo/write_wire.rs"]
mod write_wire;

const INVENTORY_URL: &str = "https://api.sedo.com/api/v1/DomainListExtended";
const DOMAIN_INSERT_URL: &str = "https://api.sedo.com/api/v1/DomainInsert";
const DOMAIN_EDIT_URL: &str = "https://api.sedo.com/api/v1/DomainEdit";
const DOMAIN_DELETE_URL: &str = "https://api.sedo.com/api/v1/DomainDelete";
const PAGE_SIZE: usize = 100;
const MAX_LISTINGS: usize = 10_000;
const MAX_MONEY_CENTS: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SedoError {
    AuthorityStale,
    InputRejected,
    CaptureCancelled,
    CustodyUnavailable,
    CustodyMismatch,
    CustodyOutcomeUnknown,
    AuthenticationRequired,
    Forbidden,
    RateLimited,
    Unavailable,
    ProviderFault,
    ListingRejected,
    ProtocolRejected,
}

impl fmt::Display for SedoError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::AuthorityStale => "sedo_authority_stale",
            Self::InputRejected => "sedo_input_rejected",
            Self::CaptureCancelled => "sedo_capture_cancelled",
            Self::CustodyUnavailable => "sedo_custody_unavailable",
            Self::CustodyMismatch => "sedo_custody_mismatch",
            Self::CustodyOutcomeUnknown => "sedo_custody_outcome_unknown",
            Self::AuthenticationRequired => "sedo_authentication_required",
            Self::Forbidden => "sedo_forbidden",
            Self::RateLimited => "sedo_rate_limited",
            Self::Unavailable => "sedo_unavailable",
            Self::ProviderFault => "sedo_provider_fault",
            Self::ListingRejected => "sedo_listing_rejected",
            Self::ProtocolRejected => "sedo_protocol_rejected",
        })
    }
}

impl std::error::Error for SedoError {}

pub type SedoGuard<'a> = dyn FnMut() -> Result<(), SedoError> + Send + 'a;

fn verify_admission(
    admission: &ProviderAdmission,
    execution: ProviderExecution,
    expected_binding: Option<&ProviderStoredCredentialBinding>,
) -> Result<(), SedoError> {
    admit_provider_execution(
        ProviderPlatform::Sedo,
        execution,
        admission,
        expected_binding,
    )
    .map_err(|_| SedoError::AuthorityStale)
}

pub struct SedoCredential {
    partner_id: Zeroizing<String>,
    sign_key: Zeroizing<String>,
    username: Zeroizing<String>,
    password: Zeroizing<String>,
}

impl fmt::Debug for SedoCredential {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SedoCredential([redacted])")
    }
}

impl SedoCredential {
    /// Validates the four inputs obtained by Native capture.
    ///
    /// # Errors
    /// Rejects invalid partner IDs, empty values, and values outside the official field bounds.
    fn from_native_fields(
        partner_id: Zeroizing<String>,
        sign_key: Zeroizing<String>,
        username: Zeroizing<String>,
        password: Zeroizing<String>,
    ) -> Result<Self, SedoError> {
        if partner_id.len() > 10
            || partner_id.starts_with('0')
            || !partner_id.bytes().all(|byte| byte.is_ascii_digit())
            || partner_id.parse::<i32>().is_err()
            || !valid_credential_field(&sign_key, 256)
            || !valid_credential_field(&username, 25)
            || !valid_credential_field(&password, 16)
        {
            return Err(SedoError::InputRejected);
        }
        Ok(Self {
            partner_id,
            sign_key,
            username,
            password,
        })
    }
}

fn valid_credential_field(value: &str, maximum_chars: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().take(maximum_chars + 1).count() <= maximum_chars
        && !value.chars().any(char::is_control)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SedoCurrency {
    Eur,
    Usd,
    Gbp,
}

#[derive(Debug, PartialEq, Eq)]
pub struct SedoListing {
    pub domain: String,
    pub for_sale: bool,
    pub fixed_price: bool,
    pub price_cents: Option<u64>,
    pub minimum_price_cents: Option<u64>,
    pub currency: SedoCurrency,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SedoWriteEntry {
    pub domain: String,
    pub for_sale: bool,
    pub fixed_price: bool,
    pub price_cents: Option<u64>,
    pub minimum_price_cents: Option<u64>,
    pub currency: SedoCurrency,
    pub domain_language: Option<String>,
}

pub struct SedoPortfolioClient {
    client: Client,
}

impl SedoPortfolioClient {
    /// Creates the fixed-origin HTTPS client. The official XML POST keeps credentials in the body.
    ///
    /// # Errors
    /// Returns a redacted error if TLS transport cannot initialize.
    pub fn production() -> Result<Self, SedoError> {
        Client::builder()
            .https_only(true)
            .http1_only()
            .no_proxy()
            .connection_verbose(false)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map(|client| Self { client })
            .map_err(|_| SedoError::Unavailable)
    }

    /// Reads the complete bounded seller portfolio. A fault or inconsistent page yields no inventory.
    ///
    /// # Errors
    /// Refuses stale authority, transport failures, unrecognized responses, and duplicate domains.
    pub async fn inventory(
        &self,
        credential: &SedoCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SedoGuard<'_>,
    ) -> Result<Vec<SedoListing>, SedoError> {
        verify_admission(
            admission,
            ProviderExecution::MarketplaceObserve,
            expected_binding,
        )?;
        let mut listings = Vec::new();
        let mut seen = BTreeSet::new();
        // Count requests as well as rows, including the authenticated empty page that completes it.
        for _ in 0..=(MAX_LISTINGS / PAGE_SIZE + 1) {
            guard()?;
            let request = self.inventory_request(credential, listings.len())?;
            verify_admission(
                admission,
                ProviderExecution::MarketplaceObserve,
                expected_binding,
            )?;
            let response = self.client.execute(request).await;
            guard()?;
            let bytes = read_xml_response(
                response.map_err(|_| SedoError::Unavailable)?,
                portfolio_wire::MAX_PAGE_BYTES,
                guard,
            )
            .await?;
            let page = portfolio_wire::parse_inventory_page(&bytes, PAGE_SIZE).map_err(
                |error| match error {
                    portfolio_wire::InventoryError::CredentialsRequired => {
                        SedoError::AuthenticationRequired
                    }
                    portfolio_wire::InventoryError::Forbidden => SedoError::Forbidden,
                    portfolio_wire::InventoryError::Unavailable => SedoError::Unavailable,
                    portfolio_wire::InventoryError::ProviderFault => SedoError::ProviderFault,
                    portfolio_wire::InventoryError::Malformed => SedoError::ProtocolRejected,
                },
            )?;
            guard()?;
            if page.is_empty() {
                return Ok(listings);
            }
            if listings.len() + page.len() > MAX_LISTINGS {
                return Err(SedoError::ProtocolRejected);
            }
            for row in page {
                if !seen.insert(row.domain.clone()) {
                    return Err(SedoError::ProtocolRejected);
                }
                listings.push(row);
            }
        }
        Err(SedoError::ProtocolRejected)
    }

    fn inventory_request(
        &self,
        credential: &SedoCredential,
        start: usize,
    ) -> Result<Request, SedoError> {
        if start > MAX_LISTINGS {
            return Err(SedoError::InputRejected);
        }
        let mut fields = url::form_urlencoded::Serializer::new(String::new());
        fields
            .append_pair("partnerid", &credential.partner_id)
            .append_pair("signkey", &credential.sign_key)
            .append_pair("username", &credential.username)
            .append_pair("password", &credential.password)
            .append_pair("output_method", "xml")
            .append_pair("startfrom", &start.to_string())
            .append_pair("results", &PAGE_SIZE.to_string())
            .append_pair("orderby", "0");
        self.client
            .post(INVENTORY_URL)
            .header(header::ACCEPT, "application/xml, text/xml")
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::CACHE_CONTROL, "no-store")
            .body(fields.finish())
            .build()
            .map_err(|_| SedoError::InputRejected)
    }

    /// Sends one already-claimed `DomainInsert` for one domain.
    ///
    /// Every inserted domain is automatically enabled for Sedo parking and enters background
    /// validation checks; this acknowledgement never implies final listing visibility.
    ///
    /// # Errors
    /// Refuses stale authority, invalid input, or any uncertain response.
    pub async fn insert_domain(
        &self,
        credential: &SedoCredential,
        entry: &SedoWriteEntry,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SedoGuard<'_>,
    ) -> Result<(), SedoError> {
        self.write_domain(
            credential,
            &entry.domain,
            self.write_entry_request(DOMAIN_INSERT_URL, credential, entry, true),
            admission,
            expected_binding,
            guard,
        )
        .await
    }

    /// Sends one already-claimed `DomainEdit` for one domain.
    ///
    /// # Errors
    /// Refuses stale authority, invalid input, or any uncertain response.
    pub async fn edit_domain(
        &self,
        credential: &SedoCredential,
        entry: &SedoWriteEntry,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SedoGuard<'_>,
    ) -> Result<(), SedoError> {
        self.write_domain(
            credential,
            &entry.domain,
            self.write_entry_request(DOMAIN_EDIT_URL, credential, entry, false),
            admission,
            expected_binding,
            guard,
        )
        .await
    }

    /// Sends one already-claimed `DomainDelete` for one domain.
    ///
    /// # Errors
    /// Refuses stale authority, invalid input, or any uncertain response.
    pub async fn delete_domain(
        &self,
        credential: &SedoCredential,
        domain: &str,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SedoGuard<'_>,
    ) -> Result<(), SedoError> {
        self.write_domain(
            credential,
            domain,
            self.delete_request(credential, domain),
            admission,
            expected_binding,
            guard,
        )
        .await
    }

    async fn write_domain(
        &self,
        _credential: &SedoCredential,
        domain: &str,
        built_request: Result<Request, SedoError>,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SedoGuard<'_>,
    ) -> Result<(), SedoError> {
        verify_admission(
            admission,
            ProviderExecution::MarketplaceListingWrite,
            expected_binding,
        )?;
        guard()?;
        let request = built_request?;
        verify_admission(
            admission,
            ProviderExecution::MarketplaceListingWrite,
            expected_binding,
        )?;
        let response = self.client.execute(request).await;
        guard()?;
        let bytes = read_xml_response(
            response.map_err(|_| SedoError::Unavailable)?,
            write_wire::MAX_WRITE_BYTES,
            guard,
        )
        .await?;
        write_wire::parse_write_receipt(&bytes, domain).map_err(map_write_error)?;
        guard()
    }

    fn write_entry_request(
        &self,
        url: &str,
        credential: &SedoCredential,
        entry: &SedoWriteEntry,
        require_language: bool,
    ) -> Result<Request, SedoError> {
        validate_write_entry(entry, require_language)?;
        let mut fields = url::form_urlencoded::Serializer::new(String::new());
        fields
            .append_pair("partnerid", &credential.partner_id)
            .append_pair("signkey", &credential.sign_key)
            .append_pair("username", &credential.username)
            .append_pair("password", &credential.password)
            .append_pair("output_method", "xml")
            .append_pair("domainentry[0][domain]", &entry.domain)
            .append_pair(
                "domainentry[0][forsale]",
                if entry.for_sale { "1" } else { "0" },
            )
            .append_pair(
                "domainentry[0][price]",
                &format_write_cents(entry.price_cents),
            )
            .append_pair(
                "domainentry[0][minprice]",
                &format_write_cents(entry.minimum_price_cents),
            )
            .append_pair(
                "domainentry[0][fixedprice]",
                if entry.fixed_price { "1" } else { "0" },
            )
            .append_pair("domainentry[0][currency]", currency_code(entry.currency));
        if let Some(language) = entry.domain_language.as_deref() {
            fields.append_pair("domainentry[0][domainlanguage]", language);
        }
        self.client
            .post(url)
            .header(header::ACCEPT, "application/xml, text/xml")
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::CACHE_CONTROL, "no-store")
            .body(fields.finish())
            .build()
            .map_err(|_| SedoError::InputRejected)
    }

    fn delete_request(
        &self,
        credential: &SedoCredential,
        domain: &str,
    ) -> Result<Request, SedoError> {
        if !valid_domain(domain) {
            return Err(SedoError::InputRejected);
        }
        let mut fields = url::form_urlencoded::Serializer::new(String::new());
        fields
            .append_pair("partnerid", &credential.partner_id)
            .append_pair("signkey", &credential.sign_key)
            .append_pair("username", &credential.username)
            .append_pair("password", &credential.password)
            .append_pair("output_method", "xml")
            .append_pair("domains[0]", domain);
        self.client
            .post(DOMAIN_DELETE_URL)
            .header(header::ACCEPT, "application/xml, text/xml")
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::CACHE_CONTROL, "no-store")
            .body(fields.finish())
            .build()
            .map_err(|_| SedoError::InputRejected)
    }
}

const fn map_write_error(error: write_wire::WriteError) -> SedoError {
    match error {
        write_wire::WriteError::CredentialsRequired => SedoError::AuthenticationRequired,
        write_wire::WriteError::Forbidden => SedoError::Forbidden,
        write_wire::WriteError::Unavailable => SedoError::Unavailable,
        write_wire::WriteError::ProviderFault => SedoError::ProviderFault,
        write_wire::WriteError::ItemRejected => SedoError::ListingRejected,
        write_wire::WriteError::Malformed => SedoError::ProtocolRejected,
    }
}

fn valid_domain(value: &str) -> bool {
    value.len() <= 253
        && value
            .rsplit_once('.')
            .is_some_and(|(_, suffix)| suffix.bytes().any(|byte| byte.is_ascii_lowercase()))
        && value.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        })
}

fn validate_write_entry(entry: &SedoWriteEntry, require_language: bool) -> Result<(), SedoError> {
    if !valid_domain(&entry.domain) {
        return Err(SedoError::InputRejected);
    }
    if [entry.price_cents, entry.minimum_price_cents]
        .into_iter()
        .flatten()
        .any(|cents| !(1..=MAX_MONEY_CENTS).contains(&cents))
    {
        return Err(SedoError::InputRejected);
    }
    if !entry.for_sale
        && (entry.fixed_price
            || entry.price_cents.is_some()
            || entry.minimum_price_cents.is_some())
    {
        return Err(SedoError::InputRejected);
    }
    if entry.fixed_price && (!entry.for_sale || entry.price_cents.is_none()) {
        return Err(SedoError::InputRejected);
    }
    if let (Some(price), Some(min)) = (entry.price_cents, entry.minimum_price_cents)
        && min > price
    {
        return Err(SedoError::InputRejected);
    }
    match entry.domain_language.as_deref() {
        Some(lang) if lang.len() == 2 && lang.bytes().all(|b| b.is_ascii_lowercase()) => Ok(()),
        None if !require_language => Ok(()),
        _ => Err(SedoError::InputRejected),
    }
}

fn format_write_cents(value: Option<u64>) -> String {
    match value {
        Some(cents) => format!("{}.{:02}", cents / 100, cents % 100),
        None => "0".to_owned(),
    }
}

const fn currency_code(currency: SedoCurrency) -> &'static str {
    match currency {
        SedoCurrency::Eur => "0",
        SedoCurrency::Usd => "1",
        SedoCurrency::Gbp => "2",
    }
}

async fn read_xml_response(
    mut response: reqwest::Response,
    max_bytes: usize,
    guard: &mut SedoGuard<'_>,
) -> Result<Zeroizing<Vec<u8>>, SedoError> {
    let malformed = SedoError::ProtocolRejected;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED => return Err(SedoError::AuthenticationRequired),
        StatusCode::FORBIDDEN => return Err(SedoError::Forbidden),
        StatusCode::TOO_MANY_REQUESTS => return Err(SedoError::RateLimited),
        status if status.is_server_error() => return Err(SedoError::Unavailable),
        _ => return Err(malformed),
    }
    let mut types = response.headers().get_all(header::CONTENT_TYPE).iter();
    let content_type = types
        .next()
        .and_then(|value| value.to_str().ok())
        .ok_or(malformed)?;
    let mut content_type = content_type.split(';').map(str::trim);
    let media = content_type.next().ok_or(malformed)?;
    if !(media.eq_ignore_ascii_case("application/xml") || media.eq_ignore_ascii_case("text/xml"))
        || content_type
            .next()
            .is_some_and(|value| !value.eq_ignore_ascii_case("charset=utf-8"))
        || content_type.next().is_some()
        || types.next().is_some()
        || response
            .content_length()
            .is_some_and(|length| length > max_bytes as u64)
    {
        return Err(malformed);
    }
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.map_err(|_| SedoError::Unavailable)? {
        guard()?;
        if chunk.len() > max_bytes - body.len() {
            return Err(malformed);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn credential() -> SedoCredential {
        SedoCredential::from_native_fields(
            Zeroizing::new("1234".into()),
            Zeroizing::new("fixture-key".into()),
            Zeroizing::new("fixture-user".into()),
            Zeroizing::new("p&=?".into()),
        )
        .unwrap()
    }

    fn binding() -> ProviderStoredCredentialBinding {
        ProviderStoredCredentialBinding::new(
            "fixture-incarnation".to_owned(),
            "a".repeat(64),
            Some(1),
            "fixture-public-proof-kept-in-exact-slot".to_owned(),
        )
        .unwrap()
    }

    #[test]
    fn builds_the_documented_post_with_no_filters_or_credentials_in_its_url() {
        let request = SedoPortfolioClient::production()
            .unwrap()
            .inventory_request(&credential(), 100)
            .unwrap();
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(request.url().as_str(), INVENTORY_URL);
        let bytes = request.body().unwrap().as_bytes().unwrap();
        let fields = url::form_urlencoded::parse(bytes)
            .into_owned()
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(fields.len(), 8);
        assert_eq!(fields["password"], "p&=?");
        assert_eq!(fields["startfrom"], "100");
        assert_eq!(fields["results"], "100");
        assert_eq!(fields["output_method"], "xml");
        assert_eq!(fields["orderby"], "0");
    }

    #[tokio::test]
    async fn inventory_requires_exact_sedo_observe_admission_before_guard_or_network() {
        let client = SedoPortfolioClient::production().unwrap();
        let credential = credential();
        let binding = binding();
        for (admission, expected_binding) in [
            (
                ProviderAdmission::for_test(
                    ProviderPlatform::Atom,
                    ProviderExecution::MarketplaceObserve,
                    None,
                ),
                None,
            ),
            (
                ProviderAdmission::for_test(
                    ProviderPlatform::Sedo,
                    ProviderExecution::RegistrarObserve,
                    None,
                ),
                None,
            ),
            (
                ProviderAdmission::for_test(
                    ProviderPlatform::Sedo,
                    ProviderExecution::MarketplaceObserve,
                    Some(binding.clone()),
                ),
                None,
            ),
            (
                ProviderAdmission::for_test(
                    ProviderPlatform::Sedo,
                    ProviderExecution::MarketplaceObserve,
                    None,
                ),
                Some(&binding),
            ),
        ] {
            let mut guard_calls = 0;
            let result = client
                .inventory(&credential, &admission, expected_binding, &mut || {
                    guard_calls += 1;
                    Err(SedoError::AuthorityStale)
                })
                .await;
            assert_eq!(result, Err(SedoError::AuthorityStale));
            assert_eq!(guard_calls, 0);
        }

        for (admission, expected_binding) in [
            (
                ProviderAdmission::for_test(
                    ProviderPlatform::Sedo,
                    ProviderExecution::MarketplaceObserve,
                    None,
                ),
                None,
            ),
            (
                ProviderAdmission::for_test(
                    ProviderPlatform::Sedo,
                    ProviderExecution::MarketplaceObserve,
                    Some(binding.clone()),
                ),
                Some(&binding),
            ),
        ] {
            let mut guard_calls = 0;
            let result = client
                .inventory(&credential, &admission, expected_binding, &mut || {
                    guard_calls += 1;
                    Err(SedoError::AuthorityStale)
                })
                .await;
            assert_eq!(result, Err(SedoError::AuthorityStale));
            assert_eq!(guard_calls, 1);
        }
    }

    #[test]
    fn builds_write_posts_and_rejects_invalid_entries() {
        let client = SedoPortfolioClient::production().unwrap();
        let entry = SedoWriteEntry {
            domain: "example.com".to_owned(),
            for_sale: true,
            fixed_price: true,
            price_cents: Some(25_000),
            minimum_price_cents: Some(10_000),
            currency: SedoCurrency::Eur,
            domain_language: Some("en".to_owned()),
        };
        let insert = client
            .write_entry_request(DOMAIN_INSERT_URL, &credential(), &entry, true)
            .unwrap();
        assert_eq!(insert.url().as_str(), DOMAIN_INSERT_URL);
        let fields = url::form_urlencoded::parse(insert.body().unwrap().as_bytes().unwrap())
            .into_owned()
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(fields["domainentry[0][domain]"], "example.com");
        assert_eq!(fields["domainentry[0][forsale]"], "1");
        assert_eq!(fields["domainentry[0][fixedprice]"], "1");
        assert_eq!(fields["domainentry[0][price]"], "250.00");
        assert_eq!(fields["domainentry[0][minprice]"], "100.00");
        assert_eq!(fields["domainentry[0][currency]"], "0");
        assert_eq!(fields["domainentry[0][domainlanguage]"], "en");

        let delete = client.delete_request(&credential(), "example.com").unwrap();
        assert_eq!(delete.url().as_str(), DOMAIN_DELETE_URL);
        let del_fields = url::form_urlencoded::parse(delete.body().unwrap().as_bytes().unwrap())
            .into_owned()
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(del_fields["domains[0]"], "example.com");

        assert_eq!(
            client
                .write_entry_request(
                    DOMAIN_INSERT_URL,
                    &credential(),
                    &SedoWriteEntry {
                        domain_language: None,
                        ..entry.clone()
                    },
                    true,
                )
                .err(),
            Some(SedoError::InputRejected)
        );
        assert_eq!(
            client
                .write_entry_request(
                    DOMAIN_EDIT_URL,
                    &credential(),
                    &SedoWriteEntry {
                        for_sale: false,
                        fixed_price: false,
                        price_cents: Some(100),
                        minimum_price_cents: None,
                        ..entry
                    },
                    false,
                )
                .err(),
            Some(SedoError::InputRejected)
        );
    }

    #[tokio::test]
    async fn write_requires_write_admission_before_guard_or_network() {
        let client = SedoPortfolioClient::production().unwrap();
        let credential = credential();
        let binding = binding();
        let entry = SedoWriteEntry {
            domain: "example.com".to_owned(),
            for_sale: true,
            fixed_price: true,
            price_cents: Some(15_000),
            minimum_price_cents: None,
            currency: SedoCurrency::Usd,
            domain_language: Some("en".to_owned()),
        };
        let observe = ProviderAdmission::for_test(
            ProviderPlatform::Sedo,
            ProviderExecution::MarketplaceObserve,
            Some(binding.clone()),
        );
        let mut guard_calls = 0;
        let refused = client
            .insert_domain(&credential, &entry, &observe, Some(&binding), &mut || {
                guard_calls += 1;
                Err(SedoError::AuthorityStale)
            })
            .await;
        assert_eq!(refused, Err(SedoError::AuthorityStale));
        assert_eq!(guard_calls, 0);

        let write = ProviderAdmission::for_test(
            ProviderPlatform::Sedo,
            ProviderExecution::MarketplaceListingWrite,
            Some(binding.clone()),
        );
        let admitted = client
            .delete_domain(&credential, "example.com", &write, Some(&binding), &mut || {
                guard_calls += 1;
                Err(SedoError::AuthorityStale)
            })
            .await;
        assert_eq!(admitted, Err(SedoError::AuthorityStale));
        assert_eq!(guard_calls, 1);
    }

    #[test]
    fn maps_official_write_receipts_and_item_rejections() {
        let ok_xml = br#"<?xml version="1.0" encoding="UTF-8"?><SEDOLIST xmlns="https://api.sedo.com/api/v1/"><item type="tns:DomainInsertResponse[]"><domain type="xsd:string">example.com</domain><status type="xsd:string">ok</status><message type="xsd:string">Queued</message></item></SEDOLIST>"#;
        assert_eq!(
            write_wire::parse_write_receipt(ok_xml, "example.com").map_err(map_write_error),
            Ok(())
        );
        let rejected_xml = br#"<SEDOLIST ver="1.0"><item type="tns:DomainInsertResponse[]"><domain>example.com</domain><status>E201</status><message>Owned elsewhere</message></item></SEDOLIST>"#;
        assert_eq!(
            write_wire::parse_write_receipt(rejected_xml, "example.com").map_err(map_write_error),
            Err(SedoError::ListingRejected)
        );
    }
}
