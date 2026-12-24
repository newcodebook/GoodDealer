//! Closed JSON wire schemas and strict validators for Cloudflare account Zones, DNS records,
//! Registrar registrations, and zone provisioning (ADR-0027 / ADR-0036).

use std::net::{Ipv4Addr, Ipv6Addr};

use serde::Deserialize;
use serde_json::Value;

use crate::adapters::http::canonical_domain;
use crate::adapters::traits::AdapterError;

pub(super) const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
pub(super) const MAX_RECORDS: usize = 1024;
pub(super) const MAX_JSON_DEPTH: usize = 32;
pub(super) const MAX_JSON_NODES: usize = 65_536;
pub(super) const MAX_REGISTRATIONS: usize = 10_000;
pub(super) const PAGE_SIZE_REGISTRAR: usize = 25;
pub(super) const MAX_CURSOR_BYTES: usize = 256;
pub(super) const MAX_ACCOUNT_ZONE_PAGES: u16 = 5;
pub(super) const ZONE_PAGE_SIZE: u16 = 50;
pub(super) const MAX_ACCOUNT_ZONES: usize = 250;
pub(super) const MAX_ZONE_RECORD_PAGES: u16 = 10;
pub(super) const MAX_ACCOUNT_DNS_REQUESTS: usize = 1024;

#[derive(Deserialize)]
pub(super) struct AccountRef {
    pub(super) id: String,
    #[serde(default, rename = "name")]
    _name: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct AccountZonesEnvelope {
    pub(super) success: bool,
    pub(super) result: Vec<RawZone>,
    pub(super) result_info: ResultInfo,
    #[serde(default)]
    pub(super) errors: Vec<Value>,
    #[serde(default)]
    pub(super) messages: Vec<Value>,
}

#[derive(Deserialize)]
pub(super) struct SingleZoneEnvelope {
    pub(super) success: bool,
    pub(super) result: RawZone,
    #[serde(default)]
    pub(super) errors: Vec<Value>,
    #[serde(default)]
    pub(super) messages: Vec<Value>,
}

#[derive(Deserialize)]
pub(super) struct DeleteZoneEnvelope {
    pub(super) success: bool,
    #[serde(default)]
    pub(super) errors: Vec<Value>,
    #[serde(default)]
    pub(super) messages: Vec<Value>,
}

#[derive(Deserialize)]
pub(super) struct RawZone {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) status: String,
    #[serde(default)]
    pub(super) account: Option<AccountRef>,
    #[serde(default)]
    pub(super) name_servers: Option<Vec<String>>,
    #[serde(default, rename = "activated_on")]
    _activated_on: Option<Value>,
    #[serde(default, rename = "betas")]
    _betas: Option<Value>,
    #[serde(default, rename = "cname_suffix")]
    _cname_suffix: Option<Value>,
    #[serde(default, rename = "created_on")]
    _created_on: Option<Value>,
    #[serde(default, rename = "deactivation_reason")]
    _deactivation_reason: Option<Value>,
    #[serde(default, rename = "development_mode")]
    _development_mode: Option<Value>,
    #[serde(default, rename = "host")]
    _host: Option<Value>,
    #[serde(default, rename = "meta")]
    _meta: Option<Value>,
    #[serde(default, rename = "modified_on")]
    _modified_on: Option<Value>,
    #[serde(default, rename = "original_dnshost")]
    _original_dnshost: Option<Value>,
    #[serde(default, rename = "original_name_servers")]
    _original_name_servers: Option<Value>,
    #[serde(default, rename = "original_registrar")]
    _original_registrar: Option<Value>,
    #[serde(default, rename = "owner")]
    _owner: Option<Value>,
    #[serde(default, rename = "paused")]
    _paused: Option<Value>,
    #[serde(default, rename = "permissions")]
    _permissions: Option<Value>,
    #[serde(default, rename = "plan")]
    _plan: Option<Value>,
    #[serde(default, rename = "plan_pending")]
    _plan_pending: Option<Value>,
    #[serde(default, rename = "tenant")]
    _tenant: Option<Value>,
    #[serde(default, rename = "tenant_unit")]
    _tenant_unit: Option<Value>,
    #[serde(default, rename = "type")]
    _zone_type: Option<Value>,
    #[serde(default, rename = "vanity_name_servers")]
    _vanity_name_servers: Option<Value>,
    #[serde(default, rename = "verification_key")]
    _verification_key: Option<Value>,
}

#[derive(Deserialize)]
pub(super) struct ResultInfo {
    pub(super) page: u16,
    pub(super) per_page: u16,
    pub(super) count: usize,
    pub(super) total_count: usize,
    pub(super) total_pages: u16,
}

#[derive(Deserialize)]
pub(super) struct AccountRecordsEnvelope {
    pub(super) success: bool,
    pub(super) result: Vec<RawAccountDnsRecord>,
    pub(super) result_info: ResultInfo,
    #[serde(default)]
    pub(super) errors: Vec<Value>,
    #[serde(default)]
    pub(super) messages: Vec<Value>,
}

#[derive(Deserialize)]
pub(super) struct SingleRecordEnvelope {
    pub(super) success: bool,
    pub(super) result: RawAccountDnsRecord,
    #[serde(default)]
    pub(super) errors: Vec<Value>,
    #[serde(default)]
    pub(super) messages: Vec<Value>,
}

#[derive(Deserialize)]
pub(super) struct RawAccountDnsRecord {
    pub(super) id: String,
    pub(super) name: String,
    #[serde(rename = "type")]
    pub(super) record_type: String,
    #[serde(default)]
    pub(super) content: Option<String>,
    #[serde(default)]
    pub(super) ttl: Option<u32>,
    #[serde(default)]
    pub(super) priority: Option<u16>,
    #[serde(default)]
    pub(super) proxied: Option<bool>,
    #[serde(default)]
    pub(super) modified_on: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct RegistrationPage {
    pub(super) success: bool,
    #[serde(default)]
    pub(super) errors: Vec<serde::de::IgnoredAny>,
    #[serde(default)]
    pub(super) messages: Vec<serde::de::IgnoredAny>,
    pub(super) result: Vec<RegistrationWire>,
    pub(super) result_info: CursorPage,
}

#[derive(Deserialize)]
pub(super) struct CursorPage {
    pub(super) count: usize,
    #[serde(default)]
    pub(super) per_page: Option<usize>,
    #[serde(default)]
    pub(super) cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum RegistrationStatus {
    Active,
    RegistrationPending,
    TransferPending,
    Expired,
    Suspended,
    RedemptionPeriod,
    PendingDelete,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum PrivacyMode {
    Off,
    Redaction,
}

#[derive(Deserialize)]
pub(super) struct RegistrationWire {
    pub(super) domain_name: String,
    pub(super) created_at: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub(super) expires_at: Option<String>,
    pub(super) auto_renew: bool,
    pub(super) locked: bool,
    #[serde(default, rename = "privacy_mode")]
    _privacy_mode: Option<PrivacyMode>,
    pub(super) status: RegistrationStatus,
}

pub(super) fn parse_bounded_json<T: for<'de> Deserialize<'de>>(
    body: &[u8],
) -> Result<T, AdapterError> {
    let value: Value = serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
    let mut stack = vec![(&value, 1usize)];
    let mut nodes = 0usize;
    while let Some((node, depth)) = stack.pop() {
        nodes += 1;
        if nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH {
            return Err(AdapterError::ProtocolRejected);
        }
        match node {
            Value::Array(values) => stack.extend(values.iter().map(|v| (v, depth + 1))),
            Value::Object(values) => stack.extend(values.values().map(|v| (v, depth + 1))),
            _ => {}
        }
    }
    serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)
}

pub(super) fn cloudflare_auth_400(body: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct ErrorChain {
        code: Option<u64>,
    }
    #[derive(Deserialize)]
    struct ErrorItem {
        code: Option<u64>,
        #[serde(default)]
        error_chain: Vec<ErrorChain>,
    }
    #[derive(Deserialize)]
    struct ErrorEnvelope {
        #[serde(default)]
        errors: Vec<ErrorItem>,
    }
    const AUTH_CODES: [u64; 6] = [6003, 6111, 9103, 9106, 9109, 10_000];
    let Ok(parsed) = serde_json::from_slice::<ErrorEnvelope>(body) else {
        return false;
    };
    parsed.errors.into_iter().any(|item| {
        item.code.is_some_and(|c| AUTH_CODES.contains(&c))
            || item
                .error_chain
                .into_iter()
                .filter_map(|c| c.code)
                .any(|c| AUTH_CODES.contains(&c))
    })
}

pub(super) fn is_lower_hex_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[expect(
    clippy::too_many_arguments,
    reason = "shared Cloudflare pagination invariant validator parameterized across endpoints"
)]
pub(super) fn validate_page_info(
    success: bool,
    errors_empty: bool,
    info: &ResultInfo,
    result_len: usize,
    page: u16,
    expected_per_page: u16,
    max_total: usize,
    max_pages: u16,
    expected_total: Option<usize>,
) -> Result<(), AdapterError> {
    if !success
        || !errors_empty
        || info.page != page
        || info.per_page != expected_per_page
        || info.count != result_len
        || info.count > usize::from(expected_per_page)
        || info.total_count > max_total
        || info.total_pages > max_pages
        || expected_total.is_some_and(|total| total != info.total_count)
    {
        return Err(AdapterError::ProtocolRejected);
    }
    if info.total_count == 0 {
        if page != 1 || info.count != 0 || info.total_pages > 1 {
            return Err(AdapterError::ProtocolRejected);
        }
        return Ok(());
    }
    if info.total_pages == 0
        || page > info.total_pages
        || (page < info.total_pages && info.count != usize::from(expected_per_page))
        || (page == info.total_pages
            && info.total_count
                != (usize::from(page - 1) * usize::from(expected_per_page) + info.count))
    {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(())
}

pub(super) type ValidatedDnsRecordRow = (
    String,
    String,
    String,
    String,
    u32,
    Option<u16>,
    Option<bool>,
    String,
);

pub(super) fn validate_dns_record(
    raw: RawAccountDnsRecord,
    zone_name: &str,
) -> Result<Option<ValidatedDnsRecordRow>, AdapterError> {
    if !matches!(
        raw.record_type.as_str(),
        "A" | "AAAA" | "CNAME" | "TXT" | "MX"
    ) {
        return Ok(None);
    }
    let id = raw.id.to_ascii_lowercase();
    let name = raw.name.trim_end_matches('.').to_ascii_lowercase();
    let (Some(content_raw), Some(ttl), Some(proxied), Some(modified_on_raw)) =
        (raw.content, raw.ttl, raw.proxied, raw.modified_on)
    else {
        return Err(AdapterError::ProtocolRejected);
    };
    if !is_lower_hex_id(&id)
        || ttl == 0
        || ttl > 2_147_483_647
        || content_raw.len() > 4096
        || name.is_empty()
        || name.len() > 253
        || (name != zone_name
            && !name
                .strip_suffix(zone_name)
                .is_some_and(|prefix| prefix.ends_with('.') && prefix.len() > 1))
    {
        return Err(AdapterError::ProtocolRejected);
    }
    let content = match raw.record_type.as_str() {
        "A" => {
            if content_raw
                .parse::<Ipv4Addr>()
                .is_ok_and(|ip| ip.to_string() == content_raw)
            {
                Some(content_raw)
            } else {
                None
            }
        }
        "AAAA" => content_raw
            .parse::<Ipv6Addr>()
            .ok()
            .map(|ip| ip.to_string()),
        "CNAME" | "MX" => canonical_domain(&content_raw).ok(),
        "TXT" => (!content_raw.chars().any(is_control_or_format)).then_some(content_raw),
        _ => None,
    };
    let Some(valid_content) = content else {
        return Err(AdapterError::ProtocolRejected);
    };
    if raw.record_type == "TXT" && proxied {
        return Err(AdapterError::ProtocolRejected);
    }
    let modified_on =
        canonicalize_timestamp(&modified_on_raw).ok_or(AdapterError::ProtocolRejected)?;
    Ok(Some((
        id,
        raw.record_type,
        name,
        valid_content,
        ttl,
        raw.priority,
        Some(proxied),
        modified_on,
    )))
}

pub(super) fn canonicalize_timestamp(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() < 20 || bytes.last() != Some(&b'Z') {
        return None;
    }
    let shape = bytes.get(4) == Some(&b'-')
        && bytes.get(7) == Some(&b'-')
        && bytes.get(10) == Some(&b'T')
        && bytes.get(13) == Some(&b':')
        && bytes.get(16) == Some(&b':')
        && bytes[..4]
            .iter()
            .chain(&bytes[5..7])
            .chain(&bytes[8..10])
            .chain(&bytes[11..13])
            .chain(&bytes[14..16])
            .chain(&bytes[17..19])
            .all(u8::is_ascii_digit)
        && (bytes.len() == 20
            || (bytes[19] == b'.'
                && (1..=9).contains(&(bytes.len() - 21))
                && bytes[20..bytes.len() - 1].iter().all(u8::is_ascii_digit)
                && bytes.len() > 21));
    if !shape {
        return None;
    }
    let parse =
        |r: std::ops::Range<usize>| std::str::from_utf8(&bytes[r]).ok()?.parse::<u32>().ok();
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        parse(0..4),
        parse(5..7),
        parse(8..10),
        parse(11..13),
        parse(14..16),
        parse(17..19),
    ) else {
        return None;
    };
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let max_d = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return None,
    };
    (year >= 1970 && (1..=max_d).contains(&day) && hour < 24 && minute < 60 && second < 60)
        .then(|| format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z"))
}

pub(super) fn encode_txt_chunks(value: &str) -> Result<String, AdapterError> {
    if value.is_empty() || value.len() > 510 || value.chars().any(is_control_or_format) {
        return Err(AdapterError::InputRejected);
    }
    let mut out = String::with_capacity(value.len() + 8);
    let mut chunk = String::new();
    for ch in value.chars() {
        let escaped_len = match ch {
            '\\' | '"' => 2,
            other => other.len_utf8(),
        };
        if chunk.len() + escaped_len > 255 {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push('"');
            out.push_str(&chunk);
            out.push('"');
            chunk.clear();
        }
        match ch {
            '\\' => chunk.push_str("\\\\"),
            '"' => chunk.push_str("\\\""),
            other => chunk.push(other),
        }
    }
    if !chunk.is_empty() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push('"');
        out.push_str(&chunk);
        out.push('"');
    }
    Ok(out)
}

pub(super) fn unquote_txt_content(content: &str) -> String {
    let trimmed = content.trim();
    if trimmed.starts_with('"') && trimmed.ends_with('"') {
        let mut out = String::new();
        let mut in_quotes = false;
        let mut escaped = false;
        for ch in trimmed.chars() {
            if escaped {
                out.push(ch);
                escaped = false;
            } else if ch == '\\' && in_quotes {
                escaped = true;
            } else if ch == '"' {
                in_quotes = !in_quotes;
            } else if in_quotes {
                out.push(ch);
            }
        }
        out
    } else {
        trimmed.to_owned()
    }
}

pub(super) fn is_control_or_format(character: char) -> bool {
    character.is_control()
        || matches!(
            character as u32,
            0x00AD
                | 0x0600..=0x0605
                | 0x061C
                | 0x06DD
                | 0x070F
                | 0x0890..=0x0891
                | 0x08E2
                | 0x180E
                | 0x200B..=0x200F
                | 0x202A..=0x202E
                | 0x2060..=0x2064
                | 0x2066..=0x206F
                | 0xFEFF
                | 0xFFF9..=0xFFFB
                | 0x110BD
                | 0x110CD
                | 0x13430..=0x1343F
                | 0x1BCA0..=0x1BCA3
                | 0x1D173..=0x1D17A
                | 0xE0001
                | 0xE0020..=0xE007F
        )
}
