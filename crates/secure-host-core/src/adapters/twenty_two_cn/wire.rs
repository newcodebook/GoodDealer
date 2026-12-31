//! Strict wire decoders and error classifiers for 22.cn (爱名网) private `i.22.cn` endpoints.

use std::fmt::Write as _;

use gooddealer_local_storage::{DnsRecordScanItem, MarketplaceListingScanItem, RegistrarScanItem};
use serde_json::Value;

use crate::adapters::http::{canonical_dns_owner, canonical_domain};
use crate::adapters::traits::AdapterError;

pub(super) const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
pub(super) const MAX_PAGES: u32 = 100;
pub(super) const PAGE_SIZE: u32 = 100;

/// Percent-encodes one `application/x-www-form-urlencoded` component per RFC 3986.
pub(super) fn encode_form(pairs: &[(String, String)]) -> String {
    let mut out = String::new();
    for (idx, (key, value)) in pairs.iter().enumerate() {
        if idx > 0 {
            out.push('&');
        }
        encode_part(&mut out, key);
        out.push('=');
        encode_part(&mut out, value);
    }
    out
}

fn encode_part(out: &mut String, value: &str) {
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
}

pub(super) fn has_secondary_verification_challenge(text: &str) -> bool {
    text.contains("安全码")
        || text.contains("anquanma")
        || text.contains("手机验证")
        || text.contains("邮箱验证")
        || text.contains("二次验证")
        || text.contains("b_mcode")
        || text.contains("b_mailcode")
}

pub(super) fn has_auth_expiry_marker(text: &str) -> bool {
    text.contains("未登录")
        || text.contains("请先登录")
        || text.contains("登录超时")
        || text.contains("/SSO")
        || text.contains("SSO")
}

/// Parses a JSON response from `i.22.cn/ajax/*`, failing closed on secondary security challenges,
/// session expiry markers, or HTML login shells.
pub(super) fn parse_ajax_json(bytes: &[u8]) -> Result<Value, AdapterError> {
    let text = std::str::from_utf8(bytes).map_err(|_| AdapterError::ProtocolRejected)?;
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return Err(AdapterError::ProtocolRejected);
    }
    if has_secondary_verification_challenge(trimmed) {
        return Err(AdapterError::Forbidden);
    }
    if trimmed.starts_with('<') || has_auth_expiry_marker(trimmed) {
        return Err(AdapterError::AuthenticationRequired);
    }
    serde_json::from_str(trimmed).map_err(|_| AdapterError::ProtocolRejected)
}

/// Verifies a write response from either `/ajax/*` JSON or `/seller/sell/Editykj`.
pub(super) fn classify_write_response(bytes: &[u8]) -> Result<(), AdapterError> {
    let text = std::str::from_utf8(bytes).map_err(|_| AdapterError::ProtocolRejected)?;
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return Err(AdapterError::OutcomeUnknown);
    }
    if has_secondary_verification_challenge(trimmed) {
        return Err(AdapterError::Forbidden);
    }
    if has_auth_expiry_marker(trimmed) {
        return Err(AdapterError::AuthenticationRequired);
    }
    if let Ok(json) = serde_json::from_str::<Value>(trimmed) {
        if let Some(success) = json.get("success").and_then(Value::as_bool) {
            return if success {
                Ok(())
            } else {
                Err(AdapterError::ProviderRejected)
            };
        }
        if let Some(code) = json.get("code").or_else(|| json.get("errcode")) {
            let ok = match code {
                Value::Number(n) => matches!(n.as_i64(), Some(0 | 1 | 200 | 1000)),
                Value::String(s) => {
                    matches!(s.trim(), "0" | "1" | "200" | "1000" | "ok" | "success")
                }
                _ => false,
            };
            return if ok {
                Ok(())
            } else {
                Err(AdapterError::ProviderRejected)
            };
        }
        if let Some(status) = json.get("status").and_then(Value::as_str) {
            if matches!(status, "ok" | "success" | "1" | "200") {
                return Ok(());
            }
            return Err(AdapterError::ProviderRejected);
        }
        return Ok(());
    }
    if trimmed.contains("成功") {
        return Ok(());
    }
    if trimmed.starts_with('<') {
        return Err(AdapterError::AuthenticationRequired);
    }
    Err(AdapterError::ProviderRejected)
}

fn value_to_u32(value: Option<&Value>) -> Option<u32> {
    match value {
        Some(Value::Number(n)) => n.as_u64().and_then(|v| u32::try_from(v).ok()),
        Some(Value::String(s)) => s.trim().parse::<u32>().ok(),
        _ => None,
    }
}

fn value_to_id(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn normalize_date(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.len() >= 10 {
        let date = &trimmed[..10];
        let b = date.as_bytes();
        if b[4] == b'-'
            && b[7] == b'-'
            && b[..4].iter().all(u8::is_ascii_digit)
            && b[5..7].iter().all(u8::is_ascii_digit)
            && b[8..10].iter().all(u8::is_ascii_digit)
        {
            return Some(date.to_owned());
        }
    }
    None
}

pub(super) fn split_nameservers(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for piece in raw.split(|ch: char| ch == ',' || ch == ';' || ch.is_whitespace()) {
        if let Ok(fqdn) = canonical_domain(piece)
            && !out.contains(&fqdn)
        {
            out.push(fqdn);
        }
    }
    out.sort();
    out
}

pub(super) struct DomainRow {
    pub(super) id: String,
    pub(super) scan: RegistrarScanItem,
}

pub(super) struct DomainPage {
    pub(super) rows: Vec<DomainRow>,
    pub(super) done: bool,
}

pub(super) fn parse_domain_page(root: &Value, page: u32) -> Result<DomainPage, AdapterError> {
    let total_count = value_to_u32(root.get("totalCount")).unwrap_or(0);
    let data = match root.get("data") {
        Some(Value::Array(arr)) => arr,
        Some(Value::Null) => {
            return Ok(DomainPage {
                rows: Vec::new(),
                done: true,
            });
        }
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let mut rows = Vec::with_capacity(data.len());
    for entry in data {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(raw_domain) = obj.get("domain").and_then(Value::as_str) else {
            continue;
        };
        let Ok(domain) = canonical_domain(raw_domain) else {
            continue;
        };
        let Some(id) = value_to_id(obj.get("id")) else {
            continue;
        };
        let ns = obj
            .get("dns")
            .and_then(Value::as_str)
            .map(split_nameservers)
            .unwrap_or_default();
        let auto_renew = match obj.get("AutoRenew") {
            Some(Value::String(s)) if s == "1" => Some(true),
            Some(Value::String(s)) if s == "0" => Some(false),
            Some(Value::Number(n)) if n.as_i64() == Some(1) => Some(true),
            Some(Value::Number(n)) if n.as_i64() == Some(0) => Some(false),
            Some(Value::Bool(b)) => Some(*b),
            _ => None,
        };
        let registrar_lock = obj
            .get("lockmemo")
            .and_then(Value::as_str)
            .map(|memo| !memo.trim().is_empty());
        let expires_on = normalize_date(obj.get("expdate").and_then(Value::as_str));
        let version = format!(
            "22cn-reg-{}-{}",
            expires_on.as_deref().unwrap_or("none"),
            ns.join(",")
        );
        rows.push(DomainRow {
            id,
            scan: RegistrarScanItem {
                domain,
                registrar_name: Some("22cn".to_owned()),
                registered_on: normalize_date(obj.get("regdate").and_then(Value::as_str)),
                expires_on,
                auto_renew,
                registrar_lock,
                authoritative_nameservers: ns,
                provider_version_token: version,
                is_active_registration: true,
            },
        });
    }
    let done = data.is_empty() || total_count == 0 || page.saturating_mul(PAGE_SIZE) >= total_count;
    Ok(DomainPage { rows, done })
}

pub(super) fn normalize_owner(domain: &str, raw_name: &str) -> String {
    let trimmed = raw_name.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "@" {
        domain.to_owned()
    } else if trimmed == domain || trimmed.ends_with(&format!(".{domain}")) {
        trimmed
    } else {
        format!("{trimmed}.{domain}")
    }
}

pub(super) fn relative_owner(domain: &str, owner_fqdn: &str) -> Result<String, AdapterError> {
    let fqdn = canonical_dns_owner(owner_fqdn)?;
    if fqdn == domain {
        return Ok("@".to_owned());
    }
    let suffix = format!(".{domain}");
    fqdn.strip_suffix(&suffix)
        .map(str::to_owned)
        .ok_or(AdapterError::InputRejected)
}

pub(super) struct AnalysisPage {
    pub(super) records: Vec<DnsRecordScanItem>,
    pub(super) done: bool,
}

pub(super) fn parse_analysis_page(
    domain: &str,
    root: &Value,
    page: u32,
) -> Result<AnalysisPage, AdapterError> {
    let total_count = value_to_u32(root.get("totalCount")).unwrap_or(0);
    let rows = match root.get("data") {
        Some(Value::Array(arr)) => arr,
        Some(Value::Null) => {
            return Ok(AnalysisPage {
                records: Vec::new(),
                done: true,
            });
        }
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let mut records = Vec::with_capacity(rows.len());
    for (idx, row) in rows.iter().enumerate() {
        let Some(obj) = row.as_object() else {
            continue;
        };
        let record_type = obj
            .get("Type")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_ascii_uppercase();
        if record_type.is_empty() {
            continue;
        }
        let owner_name_ascii = normalize_owner(
            domain,
            obj.get("Name").and_then(Value::as_str).unwrap_or("@"),
        );
        let canonical_value = obj
            .get("Data")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let ttl_seconds = value_to_u32(obj.get("TTL")).map(i64::from);
        let priority = value_to_u32(obj.get("Aux")).map(i64::from);
        let record_key =
            value_to_id(obj.get("Id")).unwrap_or_else(|| format!("22cn-rec-{page}-{idx}"));
        records.push(DnsRecordScanItem {
            record_key,
            record_type,
            owner_name_ascii,
            ttl_seconds,
            priority,
            canonical_value,
            proxied: None,
        });
    }
    let done = rows.is_empty() || total_count == 0 || page.saturating_mul(PAGE_SIZE) >= total_count;
    Ok(AnalysisPage { records, done })
}

pub(super) fn parse_cny_whole_yuan(raw_val: Option<&Value>) -> Option<String> {
    let raw = match raw_val {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.trim().to_owned(),
        _ => return None,
    };
    let cleaned: String = raw
        .chars()
        .filter(|ch| ch.is_ascii_digit() || *ch == '.')
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let (whole, frac) = match cleaned.split_once('.') {
        Some((w, f)) => (w, f),
        None => (cleaned.as_str(), ""),
    };
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if !frac.is_empty()
        && (!frac.bytes().all(|b| b.is_ascii_digit()) || frac.bytes().any(|b| b != b'0'))
    {
        return None;
    }
    let yuan: u64 = whole.parse().ok()?;
    (yuan > 0).then(|| format!("{yuan}.00"))
}

pub(super) struct SellerRow {
    pub(super) id: String,
    pub(super) trade_type: u32,
    pub(super) scan: MarketplaceListingScanItem,
}

pub(super) struct SellerPage {
    pub(super) rows: Vec<SellerRow>,
    pub(super) done: bool,
}

pub(super) fn parse_seller_page(
    root: &Value,
    page: u32,
    listing_status: &str,
) -> Result<SellerPage, AdapterError> {
    let total_count = value_to_u32(root.get("totalCount"));
    let data = match root.get("data") {
        Some(Value::Array(arr)) => arr,
        Some(Value::Null) => {
            return Ok(SellerPage {
                rows: Vec::new(),
                done: true,
            });
        }
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let mut rows = Vec::with_capacity(data.len());
    for entry in data {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(raw_domain) = obj
            .get("Domains")
            .or_else(|| obj.get("Strdomain"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        let Ok(domain) = canonical_domain(raw_domain) else {
            continue;
        };
        let Some(id) = value_to_id(obj.get("Id")) else {
            continue;
        };
        let amount = parse_cny_whole_yuan(obj.get("OCurPrice"))
            .or_else(|| parse_cny_whole_yuan(obj.get("CurPrice")));
        let trade_type = value_to_u32(obj.get("TradeType")).unwrap_or(0);
        let version = format!(
            "22cn-seller-{id}-{listing_status}-{}",
            amount.as_deref().unwrap_or("none")
        );
        rows.push(SellerRow {
            id: id.clone(),
            trade_type,
            scan: MarketplaceListingScanItem {
                domain,
                listing_status: listing_status.to_owned(),
                asking_price_currency: amount.as_ref().map(|_| "CNY".to_owned()),
                asking_price_amount: amount,
                for_sale: Some(listing_status == "active"),
                fixed_price: Some(trade_type == 2),
                provider_version_token: version,
                availability: "available".to_owned(),
                external_listing_id: Some(id),
            },
        });
    }
    let done = if data.is_empty() {
        true
    } else if let Some(total) = total_count {
        page.saturating_mul(PAGE_SIZE) >= total
    } else {
        data.len() < PAGE_SIZE as usize
    };
    Ok(SellerPage { rows, done })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ajax_classifier_fails_closed_on_security_code_and_sso() {
        assert_eq!(
            parse_ajax_json("{\"msg\":\"请输入安全码 anquanma\"}".as_bytes()),
            Err(AdapterError::Forbidden)
        );
        assert_eq!(
            parse_ajax_json("{\"msg\":\"请先登录 /SSO\"}".as_bytes()),
            Err(AdapterError::AuthenticationRequired)
        );
        assert_eq!(
            parse_ajax_json(b"<html><body>SSO login</body></html>"),
            Err(AdapterError::AuthenticationRequired)
        );
    }

    #[test]
    fn seller_page_parses_ocurprice_and_curprice_into_cny_whole_yuan() {
        let root = json!({
            "totalCount": 2,
            "data": [
                { "Id": 1001, "Domains": "Alpha.CN", "OCurPrice": 150_000, "CurPrice": "150,000", "TradeType": 2 },
                { "Id": 1002, "Strdomain": "beta.com", "CurPrice": "8,800", "TradeType": 1 }
            ]
        });
        let page = parse_seller_page(&root, 1, "active").unwrap();
        assert!(page.done);
        assert_eq!(page.rows.len(), 2);
        assert_eq!(page.rows[0].scan.domain, "alpha.cn");
        assert_eq!(
            page.rows[0].scan.asking_price_currency.as_deref(),
            Some("CNY")
        );
        assert_eq!(
            page.rows[0].scan.asking_price_amount.as_deref(),
            Some("150000.00")
        );
        assert_eq!(page.rows[0].scan.fixed_price, Some(true));
        assert_eq!(
            page.rows[1].scan.asking_price_amount.as_deref(),
            Some("8800.00")
        );
        assert_eq!(page.rows[1].scan.fixed_price, Some(false));
    }

    #[test]
    fn null_data_pages_decode_as_empty_done_pages() {
        let empty = json!({ "data": null, "totalCount": 0 });
        let domains = parse_domain_page(&empty, 1).unwrap();
        assert!(domains.done && domains.rows.is_empty());
        let records = parse_analysis_page("example.cn", &empty, 1).unwrap();
        assert!(records.done && records.records.is_empty());
        let listings = parse_seller_page(&empty, 1, "active").unwrap();
        assert!(listings.done && listings.rows.is_empty());
    }
}
