//! Bounded direct HTTPS transport utilities shared across all capability adapters.
//! Enforces HTTPS-only, no proxy, no redirects, no hidden retries, sensitive headers, bounded
//! response reading, and Afternic's 410ms request spacing.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::{Client, Request, Response, StatusCode, header};
use zeroize::Zeroizing;

use super::traits::{AdapterError, AdapterGuard};

static NEXT_AFTERNIC_SLOT: Mutex<Option<Instant>> = Mutex::new(None);
const AFTERNIC_MIN_SPACING: Duration = Duration::from_millis(410);

/// Bounded HTTPS-only reqwest client wrapper with optional test origin override for local TLS mocks.
#[derive(Clone)]
pub(crate) struct HttpClient {
    client: Client,
    origin: String,
}

impl HttpClient {
    /// Builds a direct production HTTPS client locked to `origin` with proxy, redirects, and
    /// automatic retries disabled.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::Unavailable`] if the TLS stack fails to initialize or `origin` is
    /// not HTTPS.
    pub(crate) fn production(origin: &str, user_agent: &str) -> Result<Self, AdapterError> {
        Self::build(origin, user_agent, false, None)
    }

    pub(crate) fn production_http1(origin: &str, user_agent: &str) -> Result<Self, AdapterError> {
        Self::build(origin, user_agent, true, None)
    }

    #[cfg(test)]
    pub(crate) fn with_custom_root(
        origin: &str,
        cert: reqwest::Certificate,
        user_agent: &str,
    ) -> Result<Self, AdapterError> {
        Self::build(origin, user_agent, false, Some(cert))
    }

    #[cfg(test)]
    pub(crate) fn with_custom_root_http1(
        origin: &str,
        cert: reqwest::Certificate,
        user_agent: &str,
    ) -> Result<Self, AdapterError> {
        Self::build(origin, user_agent, true, Some(cert))
    }

    fn build(
        origin: &str,
        user_agent: &str,
        http1_only: bool,
        custom_root: Option<reqwest::Certificate>,
    ) -> Result<Self, AdapterError> {
        if !origin.starts_with("https://") {
            return Err(AdapterError::InputRejected);
        }
        let mut builder = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(if custom_root.is_some() {
                5
            } else {
                10
            }))
            .timeout(Duration::from_secs(if custom_root.is_some() {
                15
            } else {
                30
            }))
            .user_agent(user_agent);
        if http1_only {
            builder = builder.http1_only();
        }
        if let Some(cert) = custom_root {
            builder = builder.add_root_certificate(cert);
        }
        let client = builder.build().map_err(|_| AdapterError::Unavailable)?;
        Ok(Self {
            client,
            origin: origin.trim_end_matches('/').to_owned(),
        })
    }

    pub(crate) fn inner(&self) -> &Client {
        &self.client
    }

    pub(crate) fn url(&self, path_and_query: &str) -> String {
        if path_and_query.starts_with('/') {
            format!("{}{path_and_query}", self.origin)
        } else {
            format!("{}/{path_and_query}", self.origin)
        }
    }

    pub(crate) async fn send_raw(
        &self,
        request: Request,
        mutation: bool,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<Response, AdapterError> {
        guard()?;
        let response = self.client.execute(request).await.map_err(|_| {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::Unavailable
            }
        })?;
        guard().map_err(|_| {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::AuthorityStale
            }
        })?;
        Ok(response)
    }
}

pub(crate) fn sensitive_header(value: &str) -> Result<header::HeaderValue, AdapterError> {
    let mut header_value =
        header::HeaderValue::from_str(value).map_err(|_| AdapterError::InputRejected)?;
    header_value.set_sensitive(true);
    Ok(header_value)
}

pub(crate) fn is_json_content_type(headers: &header::HeaderMap, require_utf8_only: bool) -> bool {
    let mut types = headers.get_all(header::CONTENT_TYPE).iter();
    let Some(content_type) = types.next().and_then(|value| value.to_str().ok()) else {
        return false;
    };
    if types.next().is_some() {
        return false;
    }
    let mut parts = content_type.split(';').map(str::trim);
    if !parts
        .next()
        .is_some_and(|v| v.eq_ignore_ascii_case("application/json"))
    {
        return false;
    }
    if require_utf8_only {
        parts
            .next()
            .is_none_or(|v| v.eq_ignore_ascii_case("charset=utf-8"))
            && parts.next().is_none()
    } else {
        true
    }
}

pub(crate) fn retry_after_header(headers: &header::HeaderMap) -> Result<Option<u32>, AdapterError> {
    let mut values = headers.get_all(header::RETRY_AFTER).iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(AdapterError::ProtocolRejected);
    }
    let text = value.to_str().map_err(|_| AdapterError::ProtocolRejected)?;
    if text.is_empty() || text.len() > 10 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AdapterError::ProtocolRejected);
    }
    let seconds: u32 = text.parse().map_err(|_| AdapterError::ProtocolRejected)?;
    Ok(Some(seconds.max(1)))
}

pub(crate) async fn read_bounded_body(
    response: Response,
    max_bytes: usize,
    mutation: bool,
    guard: &mut AdapterGuard<'_>,
) -> Result<Zeroizing<Vec<u8>>, AdapterError> {
    let limit_err = if mutation {
        AdapterError::OutcomeUnknown
    } else {
        AdapterError::ProtocolRejected
    };
    if response
        .content_length()
        .is_some_and(|size| size > max_bytes as u64)
    {
        return Err(limit_err);
    }
    let mut stream = response.bytes_stream();
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = stream.next().await {
        guard().map_err(|_| {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::AuthorityStale
            }
        })?;
        let chunk = chunk.map_err(|_| {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::Unavailable
            }
        })?;
        if chunk.len() > max_bytes.saturating_sub(body.len()) {
            return Err(limit_err);
        }
        body.extend_from_slice(&chunk);
    }
    guard()?;
    Ok(body)
}

pub(crate) fn classify_standard_status(
    status: StatusCode,
    headers: &header::HeaderMap,
    mutation: bool,
) -> Result<(), AdapterError> {
    if status.is_success() {
        return Ok(());
    }
    Err(match status {
        StatusCode::UNAUTHORIZED => AdapterError::AuthenticationRequired,
        StatusCode::FORBIDDEN => AdapterError::Forbidden,
        StatusCode::NOT_FOUND => AdapterError::NotFound,
        StatusCode::TOO_MANY_REQUESTS => AdapterError::RateLimited {
            retry_after_seconds: retry_after_header(headers)?.unwrap_or(60),
        },
        s if s.is_server_error() => {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::Unavailable
            }
        }
        _ => {
            if mutation {
                AdapterError::ProviderRejected
            } else {
                AdapterError::ProtocolRejected
            }
        }
    })
}

pub(crate) fn canonical_domain(raw: &str) -> Result<String, AdapterError> {
    let trimmed = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty()
        || trimmed.len() > 253
        || !trimmed.contains('.')
        || !trimmed.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
    {
        return Err(AdapterError::InputRejected);
    }
    Ok(trimmed)
}

/// Canonicalizes a DNS record owner FQDN, allowing underscore labels (e.g. `_verify.example.com`).
pub(crate) fn canonical_dns_owner(raw: &str) -> Result<String, AdapterError> {
    let trimmed = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty()
        || trimmed.len() > 253
        || !trimmed.contains('.')
        || !trimmed.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
        })
    {
        return Err(AdapterError::InputRejected);
    }
    Ok(trimmed)
}

pub(crate) fn canonical_nameservers(ns: &[String]) -> Result<Vec<String>, AdapterError> {
    if !(1..=16).contains(&ns.len()) {
        return Err(AdapterError::InputRejected);
    }
    let mut out = Vec::with_capacity(ns.len());
    for entry in ns {
        let fqdn = canonical_domain(entry)?;
        if out.contains(&fqdn) {
            return Err(AdapterError::InputRejected);
        }
        out.push(fqdn);
    }
    out.sort();
    Ok(out)
}

pub(crate) async fn wait_afternic_slot(guard: &mut AdapterGuard<'_>) -> Result<(), AdapterError> {
    let slot = {
        let mut next = NEXT_AFTERNIC_SLOT
            .lock()
            .map_err(|_| AdapterError::Unavailable)?;
        let slot = next.unwrap_or_else(Instant::now).max(Instant::now());
        *next = slot.checked_add(AFTERNIC_MIN_SPACING);
        slot
    };
    while let Some(remaining) = slot.checked_duration_since(Instant::now()) {
        guard()?;
        tokio::time::sleep(remaining.min(Duration::from_millis(100))).await;
        guard()?;
    }
    Ok(())
}
