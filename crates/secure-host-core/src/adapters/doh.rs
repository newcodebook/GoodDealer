//! Public NS delegation lookup over fixed DNS-over-HTTPS (`https://cloudflare-dns.com/dns-query`).

use serde::Deserialize;

use super::http::{HttpClient, canonical_domain, read_bounded_body};
use super::traits::{AdapterContext, AdapterError, AdapterGuard, BoxFuture, PublicDelegationProbe};
use gooddealer_local_storage::{ProviderExecution, ProviderPlatform};

const DOH_ORIGIN: &str = "https://cloudflare-dns.com";
const MAX_DOH_RESPONSE_BYTES: usize = 8 * 1024;

#[derive(Deserialize)]
#[serde(untagged)]
#[expect(
    dead_code,
    reason = "deserializes optional RFC 8427 Comment string or array under deny_unknown_fields"
)]
enum PublicDnsComment {
    Single(String),
    Multiple(Vec<String>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "DNS JSON wire booleans map 1:1 to RFC 8427 flags"
)]
struct PublicDnsAnswer {
    #[serde(rename = "Status")]
    status: u16,
    #[serde(rename = "TC")]
    truncated: bool,
    #[serde(rename = "RD")]
    _rd: bool,
    #[serde(rename = "RA")]
    _ra: bool,
    #[serde(rename = "AD")]
    _ad: bool,
    #[serde(rename = "CD")]
    _cd: bool,
    #[serde(rename = "Question")]
    question: Vec<PublicDnsQuestion>,
    #[serde(rename = "Answer", default)]
    answer: Vec<PublicDnsRecord>,
    #[serde(rename = "Authority", default)]
    _authority: Vec<PublicDnsRecord>,
    #[serde(rename = "Additional", default)]
    _additional: Vec<PublicDnsRecord>,
    #[serde(rename = "Comment", default)]
    _comment: Option<PublicDnsComment>,
    #[serde(rename = "edns_client_subnet", default)]
    _edns_client_subnet: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublicDnsQuestion {
    name: String,
    #[serde(rename = "type")]
    kind: u16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublicDnsRecord {
    name: String,
    #[serde(rename = "type")]
    kind: u16,
    #[serde(rename = "TTL")]
    _ttl: u32,
    data: String,
}

/// DNS-over-HTTPS public nameserver delegation probe locked to Cloudflare `DoH` or a test TLS mock.
#[derive(Clone)]
pub struct CloudflareDohProbe {
    http: HttpClient,
}

impl CloudflareDohProbe {
    /// Constructs a production `DoH` probe locked to `https://cloudflare-dns.com`.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::Unavailable`] if the HTTPS client fails to initialize.
    pub fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            http: HttpClient::production(DOH_ORIGIN, "GoodDealer/0.0.0 (Public DoH probe)")?,
        })
    }
}

impl PublicDelegationProbe for CloudflareDohProbe {
    fn observe_public_ns<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        platform: ProviderPlatform,
        domain: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(platform, ProviderExecution::DnsObserve)?;
            let zone = canonical_domain(domain)?;
            let body = self.fetch_dns_json(&zone, "NS", guard).await?;
            parse_public_ns(&body, &zone)
        })
    }

    fn observe_public_txt<'a>(
        &'a self,
        ctx: AdapterContext<'a>,
        platform: ProviderPlatform,
        owner_fqdn: &'a str,
        guard: &'a mut AdapterGuard<'a>,
    ) -> BoxFuture<'a, Result<Vec<String>, AdapterError>> {
        Box::pin(async move {
            ctx.admit(platform, ProviderExecution::DnsObserve)?;
            let owner = canonical_dns_owner_name(owner_fqdn)?;
            let body = self.fetch_dns_json(&owner, "TXT", guard).await?;
            parse_public_txt(&body, &owner)
        })
    }
}

impl CloudflareDohProbe {
    async fn fetch_dns_json(
        &self,
        name: &str,
        rr_type: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<zeroize::Zeroizing<Vec<u8>>, AdapterError> {
        let url = self
            .http
            .url(&format!("/dns-query?name={name}&type={rr_type}"));
        let request = self
            .http
            .inner()
            .get(&url)
            .header(reqwest::header::ACCEPT, "application/dns-json")
            .header(reqwest::header::CACHE_CONTROL, "no-store")
            .build()
            .map_err(|_| AdapterError::InputRejected)?;
        let response = self.http.send_raw(request, false, guard).await?;
        if response.status() != reqwest::StatusCode::OK
            || response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(';').next())
                .map(str::trim)
                != Some("application/dns-json")
        {
            return Err(AdapterError::ProtocolRejected);
        }
        read_bounded_body(response, MAX_DOH_RESPONSE_BYTES, false, guard).await
    }
}

fn canonical_dns_owner_name(raw: &str) -> Result<String, AdapterError> {
    let trimmed = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty()
        || trimmed.len() > 253
        || !trimmed.contains('.')
        || !trimmed.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_')
                })
        })
    {
        return Err(AdapterError::InputRejected);
    }
    Ok(trimmed)
}

fn decode_doh_txt_data(raw: &str) -> Result<String, AdapterError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AdapterError::ProtocolRejected);
    }
    if !trimmed.contains('"') {
        return Ok(trimmed.to_owned());
    }
    let mut out = String::new();
    let mut chars = trimmed.chars().peekable();
    let mut saw_chunk = false;
    while let Some(&ch) = chars.peek() {
        if ch.is_ascii_whitespace() {
            chars.next();
            continue;
        }
        if ch != '"' {
            return Err(AdapterError::ProtocolRejected);
        }
        chars.next();
        saw_chunk = true;
        let mut closed = false;
        while let Some(c) = chars.next() {
            match c {
                '\\' => {
                    let escaped = chars.next().ok_or(AdapterError::ProtocolRejected)?;
                    out.push(escaped);
                }
                '"' => {
                    closed = true;
                    break;
                }
                other => out.push(other),
            }
        }
        if !closed {
            return Err(AdapterError::ProtocolRejected);
        }
    }
    if !saw_chunk {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(out)
}

pub(crate) fn parse_public_txt(body: &[u8], owner_fqdn: &str) -> Result<Vec<String>, AdapterError> {
    let invalid = AdapterError::ProtocolRejected;
    let reply: PublicDnsAnswer = serde_json::from_slice(body).map_err(|_| invalid)?;
    let [question] = reply.question.as_slice() else {
        return Err(invalid);
    };
    let matches_owner = |wire_name: &str| {
        wire_name
            .strip_suffix('.')
            .unwrap_or(wire_name)
            .eq_ignore_ascii_case(owner_fqdn)
    };
    if reply.status != 0
        || reply.truncated
        || question.kind != 16
        || !matches_owner(&question.name)
        || reply.answer.len() > 64
    {
        return Err(invalid);
    }
    let mut values = Vec::with_capacity(reply.answer.len());
    for record in reply.answer {
        if record.kind == 16 && matches_owner(&record.name) {
            values.push(decode_doh_txt_data(&record.data)?);
        }
    }
    Ok(values)
}

pub(crate) fn parse_public_ns(body: &[u8], zone: &str) -> Result<Vec<String>, AdapterError> {
    let invalid = AdapterError::ProtocolRejected;
    let reply: PublicDnsAnswer = serde_json::from_slice(body).map_err(|_| invalid)?;
    let [question] = reply.question.as_slice() else {
        return Err(invalid);
    };
    let matches_zone = |wire_name: &str| {
        wire_name
            .strip_suffix('.')
            .unwrap_or(wire_name)
            .eq_ignore_ascii_case(zone)
    };
    if reply.status != 0
        || reply.truncated
        || question.kind != 2
        || !matches_zone(&question.name)
        || !(1..=32).contains(&reply.answer.len())
    {
        return Err(invalid);
    }
    let mut nameservers = Vec::with_capacity(reply.answer.len());
    for record in reply.answer {
        if record.kind != 2 || !matches_zone(&record.name) {
            return Err(invalid);
        }
        let fqdn = canonical_domain(&record.data).map_err(|_| invalid)?;
        if nameservers.contains(&fqdn) {
            return Err(invalid);
        }
        nameservers.push(fqdn);
    }
    nameservers.sort_unstable();
    Ok(nameservers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_ns_parser_normalizes_and_rejects_duplicates() {
        let valid = br#"{
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "example.com.", "type": 2}],
            "Answer": [
                {"name": "example.com.", "type": 2, "TTL": 300, "data": "BOB.NS.CLOUDFLARE.COM."},
                {"name": "example.com.", "type": 2, "TTL": 300, "data": "amy.ns.cloudflare.com."}
            ]
        }"#;
        assert_eq!(
            parse_public_ns(valid, "example.com").unwrap(),
            vec!["amy.ns.cloudflare.com", "bob.ns.cloudflare.com"]
        );

        let dup = br#"{
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "example.com.", "type": 2}],
            "Answer": [
                {"name": "example.com.", "type": 2, "TTL": 300, "data": "amy.ns.cloudflare.com."},
                {"name": "example.com.", "type": 2, "TTL": 300, "data": "AMY.ns.cloudflare.com"}
            ]
        }"#;
        assert_eq!(
            parse_public_ns(dup, "example.com"),
            Err(AdapterError::ProtocolRejected)
        );
    }

    #[test]
    fn public_ns_parser_accepts_authority_additional_and_array_comments() {
        let with_extras = br#"{
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "example.com.", "type": 2}],
            "Answer": [
                {"name": "example.com.", "type": 2, "TTL": 300, "data": "amy.ns.cloudflare.com."}
            ],
            "Authority": [
                {"name": "com.", "type": 6, "TTL": 900, "data": "a.gtld-servers.net."}
            ],
            "Additional": [],
            "Comment": ["Response from 1.1.1.1", "edge"]
        }"#;
        assert_eq!(
            parse_public_ns(with_extras, "example.com").unwrap(),
            vec!["amy.ns.cloudflare.com"]
        );

        let unknown = br#"{
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "example.com.", "type": 2}],
            "Answer": [],
            "UnexpectedField": true
        }"#;
        assert_eq!(
            parse_public_ns(unknown, "example.com"),
            Err(AdapterError::ProtocolRejected)
        );
    }

    #[test]
    fn public_txt_parser_unquotes_chunks_and_supports_underscore_owners() {
        assert_eq!(
            canonical_dns_owner_name("_Spaceship.Example.COM.").unwrap(),
            "_spaceship.example.com"
        );
        let body = br#"{
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "_spaceship.example.com.", "type": 16}],
            "Answer": [
                {"name": "_spaceship.example.com.", "type": 16, "TTL": 60, "data": "\"verify-a\""},
                {"name": "_spaceship.example.com.", "type": 16, "TTL": 60, "data": "\"part1-\" \"part2\\\"quoted\\\"\""}
            ],
            "Authority": []
        }"#;
        assert_eq!(
            parse_public_txt(body, "_spaceship.example.com").unwrap(),
            vec!["verify-a", "part1-part2\"quoted\""]
        );

        let nodata = br#"{
            "Status": 0, "TC": false, "RD": true, "RA": true, "AD": false, "CD": false,
            "Question": [{"name": "_spaceship.example.com.", "type": 16}],
            "Answer": []
        }"#;
        assert_eq!(
            parse_public_txt(nodata, "_spaceship.example.com").unwrap(),
            Vec::<String>::new()
        );
    }
}
