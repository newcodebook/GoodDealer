//! Strict wire envelope and payload decoders for eName (`www.ename.net` and `auction.ename.com`).

use std::collections::BTreeMap;

use gooddealer_local_storage::{
    DnsRecordScanItem, DnsZoneScanItem, MarketplaceListingScanItem, RegistrarScanItem,
};
use serde::Deserialize;
use serde_json::Value;

use crate::adapters::http::{canonical_dns_owner, canonical_domain};
use crate::adapters::traits::AdapterError;

pub(super) const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
pub(super) const MAX_PAGES: u32 = 100;
pub(super) const DOMAIN_PAGE_SIZE: u32 = 100;
pub(super) const AUCTION_PAGE_SIZE: u32 = 30;
const AUCTION_BUCKETS: [&str; 5] = ["1", "4", "14", "19", "21"];

fn is_auth_error_message(msg: &str) -> bool {
    msg.contains("未登录")
        || msg.contains("请先登录")
        || msg.contains("登录超时")
        || msg.contains("重新登录")
        || msg.contains("err10000")
}

fn is_protection_message(msg: &str) -> bool {
    msg.contains("操作保护")
        || msg.contains("OperateProtection")
        || msg.contains("opPassword")
        || msg.contains("交易密码")
}

fn code_matches(code: Option<&Value>, target_num: i64, target_str: &str) -> bool {
    match code {
        Some(Value::Number(num)) => num.as_i64() == Some(target_num),
        Some(Value::String(text)) => text.trim() == target_str,
        _ => false,
    }
}

/// Validates and unwraps a `www.ename.net` envelope (`code == 1000`).
/// Leading HTML bytes (redirect/login shell) map cleanly to `AuthenticationRequired`, and
/// `code == 1111` (`OperateProtection`) fails closed with `Forbidden`.
pub(super) fn unwrap_manage_envelope(bytes: &[u8]) -> Result<Value, AdapterError> {
    let text = std::str::from_utf8(bytes).map_err(|_| AdapterError::ProtocolRejected)?;
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return Err(AdapterError::ProtocolRejected);
    }
    if trimmed.starts_with('<') {
        return Err(AdapterError::AuthenticationRequired);
    }
    let root: Value = serde_json::from_str(trimmed).map_err(|_| AdapterError::ProtocolRejected)?;
    let code = root.get("code");
    let msg = root.get("msg").and_then(Value::as_str).unwrap_or_default();
    if code_matches(code, 1000, "1000") {
        return Ok(root.get("data").cloned().unwrap_or(Value::Null));
    }
    if code_matches(code, 1111, "1111")
        || root
            .get("data")
            .and_then(|d| d.get("OperateProtection"))
            .is_some()
        || is_protection_message(msg)
    {
        return Err(AdapterError::Forbidden);
    }
    if code_matches(code, -1, "err10000") || is_auth_error_message(msg) {
        return Err(AdapterError::AuthenticationRequired);
    }
    Err(AdapterError::ProviderRejected)
}

/// Validates and unwraps an `auction.ename.com` envelope (`code == 100000`).
pub(super) fn unwrap_auction_envelope(bytes: &[u8]) -> Result<Value, AdapterError> {
    let text = std::str::from_utf8(bytes).map_err(|_| AdapterError::ProtocolRejected)?;
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return Err(AdapterError::ProtocolRejected);
    }
    if trimmed.starts_with('<') {
        return Err(AdapterError::AuthenticationRequired);
    }
    let root: Value = serde_json::from_str(trimmed).map_err(|_| AdapterError::ProtocolRejected)?;
    let code = root.get("code");
    let msg = root.get("msg").and_then(Value::as_str).unwrap_or_default();
    if code_matches(code, 100_000, "100000") {
        return Ok(root.get("data").cloned().unwrap_or(Value::Null));
    }
    if code_matches(code, 1111, "1111") || is_protection_message(msg) {
        return Err(AdapterError::Forbidden);
    }
    if code_matches(code, -1, "err10000") || is_auth_error_message(msg) {
        return Err(AdapterError::AuthenticationRequired);
    }
    Err(AdapterError::ProviderRejected)
}

fn value_to_u32(value: Option<&Value>) -> Option<u32> {
    match value {
        Some(Value::Number(num)) => num.as_u64().and_then(|v| u32::try_from(v).ok()),
        Some(Value::String(text)) => text.trim().parse::<u32>().ok(),
        _ => None,
    }
}

fn normalize_date(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.len() >= 10 {
        let date = &trimmed[..10];
        let bytes = date.as_bytes();
        if bytes[4] == b'-'
            && bytes[7] == b'-'
            && bytes[..4].iter().all(u8::is_ascii_digit)
            && bytes[5..7].iter().all(u8::is_ascii_digit)
            && bytes[8..10].iter().all(u8::is_ascii_digit)
        {
            return Some(date.to_owned());
        }
    }
    None
}

fn clean_nameservers(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for entry in raw {
        if let Ok(fqdn) = canonical_domain(entry)
            && !out.contains(&fqdn)
        {
            out.push(fqdn);
        }
    }
    out.sort();
    out
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DomainListItemWire {
    domain_name: String,
    #[serde(default)]
    reg_date: Option<String>,
    #[serde(default)]
    exp_date: Option<String>,
    #[serde(default, rename = "DNS")]
    dns: Vec<String>,
    #[serde(default)]
    dn_my_status: Option<Value>,
}

pub(super) struct DomainListPage {
    pub(super) items: Vec<RegistrarScanItem>,
    pub(super) done: bool,
}

pub(super) fn parse_domain_list_page(
    data: &Value,
    page: u32,
) -> Result<DomainListPage, AdapterError> {
    if data.as_array().is_some_and(Vec::is_empty) {
        return Ok(DomainListPage {
            items: Vec::new(),
            done: true,
        });
    }
    let total_count = value_to_u32(data.get("totalCount")).unwrap_or(0);
    let list_val = match data.get("dataList") {
        Some(Value::Array(arr)) => arr,
        Some(Value::Null) if total_count == 0 => {
            return Ok(DomainListPage {
                items: Vec::new(),
                done: true,
            });
        }
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let page_size = value_to_u32(data.get("pageSize"))
        .unwrap_or(DOMAIN_PAGE_SIZE)
        .max(1);
    let mut items = Vec::with_capacity(list_val.len());
    for entry in list_val {
        let wire: DomainListItemWire =
            serde_json::from_value(entry.clone()).map_err(|_| AdapterError::ProtocolRejected)?;
        let domain = canonical_domain(&wire.domain_name)?;
        let status_num = value_to_u32(wire.dn_my_status.as_ref());
        let registrar_lock = status_num.map(|s| matches!(s, 7 | 11 | 12));
        let authoritative_nameservers = clean_nameservers(&wire.dns);
        let expires_on = normalize_date(wire.exp_date.as_deref());
        let version = format!(
            "ename-reg-{}-{}",
            expires_on.as_deref().unwrap_or("none"),
            authoritative_nameservers.join(",")
        );
        items.push(RegistrarScanItem {
            domain,
            registrar_name: Some("ename".to_owned()),
            registered_on: normalize_date(wire.reg_date.as_deref()),
            expires_on,
            auto_renew: None,
            registrar_lock,
            authoritative_nameservers,
            provider_version_token: version,
            is_active_registration: true,
        });
    }
    let seen_up_to = page.saturating_mul(page_size);
    let done = list_val.is_empty() || total_count == 0 || seen_up_to >= total_count;
    Ok(DomainListPage { items, done })
}

pub(super) fn parse_edit_dns_nameservers(data: &Value) -> Result<Vec<String>, AdapterError> {
    let raw = data
        .get("domainDnsOther")
        .and_then(Value::as_array)
        .or_else(|| {
            data.get("domainInfo")
                .and_then(|info| info.get("DNS"))
                .and_then(Value::as_array)
        })
        .ok_or(AdapterError::ProtocolRejected)?;
    let list: Vec<String> = raw
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    Ok(clean_nameservers(&list))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudZoneItemWire {
    #[serde(default)]
    id: Option<Value>,
    domain: String,
    #[serde(default)]
    cloud_parse_type: Option<Value>,
}

pub(super) struct CloudZonePage {
    pub(super) items: Vec<DnsZoneScanItem>,
    pub(super) done: bool,
}

pub(super) fn parse_cloud_zone_page(
    data: &Value,
    page: u32,
) -> Result<CloudZonePage, AdapterError> {
    if data.as_array().is_some_and(Vec::is_empty) {
        return Ok(CloudZonePage {
            items: Vec::new(),
            done: true,
        });
    }
    let list_val = match data.get("list") {
        Some(Value::Array(arr)) => arr,
        Some(Value::Null) => {
            return Ok(CloudZonePage {
                items: Vec::new(),
                done: true,
            });
        }
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let max_page = value_to_u32(data.get("maxPage"));
    let total = value_to_u32(data.get("total"));
    let page_size = value_to_u32(data.get("pageSize")).unwrap_or(20).max(1);
    let mut items = Vec::with_capacity(list_val.len());
    for entry in list_val {
        let wire: CloudZoneItemWire =
            serde_json::from_value(entry.clone()).map_err(|_| AdapterError::ProtocolRejected)?;
        let domain = canonical_domain(&wire.domain)?;
        let zone_id = wire
            .id
            .map(|v| match v {
                Value::String(s) => s,
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .filter(|s| !s.is_empty());
        let kind = wire
            .cloud_parse_type
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default();
        items.push(DnsZoneScanItem {
            domain,
            zone_status: "active".to_owned(),
            authoritative_nameservers: Vec::new(),
            dnssec_status: "unknown".to_owned(),
            availability: "available".to_owned(),
            records: Vec::new(),
            provider_version_token: format!(
                "ename-zone-{}-{}",
                zone_id.as_deref().unwrap_or("none"),
                kind
            ),
            external_zone_id: zone_id,
        });
    }
    let done = if list_val.is_empty() {
        true
    } else if let Some(mp) = max_page {
        page >= mp
    } else if let Some(t) = total {
        page.saturating_mul(page_size) >= t
    } else {
        true
    };
    Ok(CloudZonePage { items, done })
}

pub(super) fn normalize_owner(domain: &str, name: &str) -> String {
    let trimmed = name.trim().trim_end_matches('.').to_ascii_lowercase();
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

pub(super) fn parse_domain_records(
    domain: &str,
    data: &Value,
) -> Result<Vec<DnsRecordScanItem>, AdapterError> {
    let rows = data
        .get("list")
        .and_then(Value::as_array)
        .or_else(|| data.get("recordList").and_then(Value::as_array))
        .or_else(|| data.as_array())
        .ok_or(AdapterError::ProtocolRejected)?;
    let mut out = Vec::with_capacity(rows.len());
    for (idx, row) in rows.iter().enumerate() {
        let Some(obj) = row.as_object() else {
            return Err(AdapterError::ProtocolRejected);
        };
        let raw_type = obj
            .get("Type")
            .or_else(|| obj.get("type"))
            .or_else(|| obj.get("recordType"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_ascii_uppercase();
        if raw_type.is_empty() {
            continue;
        }
        let raw_name = obj
            .get("Name")
            .or_else(|| obj.get("name"))
            .or_else(|| obj.get("host"))
            .and_then(Value::as_str)
            .unwrap_or("@");
        let raw_value = obj
            .get("Value")
            .or_else(|| obj.get("value"))
            .or_else(|| obj.get("content"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let ttl_seconds = obj
            .get("TTL")
            .or_else(|| obj.get("ttl"))
            .and_then(|v| value_to_u32(Some(v)))
            .map(i64::from);
        let priority = obj
            .get("MX")
            .or_else(|| obj.get("mx"))
            .or_else(|| obj.get("priority"))
            .and_then(|v| value_to_u32(Some(v)))
            .map(i64::from);
        let id = obj
            .get("Id")
            .or_else(|| obj.get("id"))
            .or_else(|| obj.get("recordId"))
            .and_then(|v| match v {
                Value::String(s) if !s.is_empty() => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .unwrap_or_else(|| format!("ename-rec-{idx}"));
        out.push(DnsRecordScanItem {
            record_key: id,
            record_type: raw_type,
            owner_name_ascii: normalize_owner(domain, raw_name),
            ttl_seconds,
            priority,
            canonical_value: raw_value,
            proxied: None,
        });
    }
    Ok(out)
}

/// Parses eName CNY price strings such as `"50,000元"`, `"12000"`, or JSON numbers into whole-yuan
/// decimal strings (`"50000.00"`).
pub(super) fn parse_cny_whole_yuan(value: Option<&Value>) -> Option<String> {
    let raw = match value {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Number(n)) => n.to_string(),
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

#[derive(Clone, Debug)]
pub(super) struct OnsaleEntry {
    pub(super) scan: MarketplaceListingScanItem,
    pub(super) id: String,
    pub(super) tid: String,
    pub(super) type_num: u32,
}

pub(super) struct OnsalePage {
    pub(super) entries: Vec<OnsaleEntry>,
    pub(super) done: bool,
}

fn parse_onsale_row(row: &Value, bucket_key: &str) -> Option<OnsaleEntry> {
    let obj = row.as_object()?;
    let domain = canonical_domain(obj.get("domain").and_then(Value::as_str)?).ok()?;
    let value_id = |key: &str| {
        obj.get(key)
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default()
    };
    let id = value_id("id");
    let tid = value_id("tid");
    let type_num = value_to_u32(obj.get("typeNum"))
        .or_else(|| bucket_key.parse::<u32>().ok())
        .unwrap_or(0);
    let disable = obj.get("disable").and_then(Value::as_bool).unwrap_or(false);
    let amount = parse_cny_whole_yuan(obj.get("startPrice"));
    let external_id = if !tid.is_empty() {
        Some(tid.clone())
    } else if !id.is_empty() {
        Some(id.clone())
    } else {
        None
    };
    let listing_status = if disable { "unlisted" } else { "active" }.to_owned();
    let version = format!(
        "ename-onsale-{}-{}-{}",
        external_id.as_deref().unwrap_or("none"),
        listing_status,
        amount.as_deref().unwrap_or("none")
    );
    Some(OnsaleEntry {
        scan: MarketplaceListingScanItem {
            domain,
            listing_status,
            asking_price_currency: amount.as_ref().map(|_| "CNY".to_owned()),
            asking_price_amount: amount,
            for_sale: Some(!disable),
            fixed_price: Some(type_num == 1),
            provider_version_token: version,
            availability: "available".to_owned(),
            external_listing_id: external_id,
        },
        id,
        tid,
        type_num,
    })
}

pub(super) fn parse_onsale_page(data: &Value, page: u32) -> Result<OnsalePage, AdapterError> {
    if data.as_array().is_some_and(Vec::is_empty) {
        return Ok(OnsalePage {
            entries: Vec::new(),
            done: true,
        });
    }
    let buckets = match data.get("data") {
        Some(Value::Object(map)) => map,
        Some(Value::Null) => {
            return Ok(OnsalePage {
                entries: Vec::new(),
                done: true,
            });
        }
        Some(Value::Array(arr)) if arr.is_empty() => {
            return Ok(OnsalePage {
                entries: Vec::new(),
                done: true,
            });
        }
        _ => return Err(AdapterError::ProtocolRejected),
    };
    let mut entries = Vec::new();
    let mut max_bucket_count = 0_u32;
    let mut saw_any = false;

    for bucket_key in AUCTION_BUCKETS {
        let Some(bucket) = buckets.get(bucket_key).and_then(Value::as_object) else {
            continue;
        };
        let count = value_to_u32(bucket.get("count")).unwrap_or(0);
        if count > max_bucket_count {
            max_bucket_count = count;
        }
        let Some(rows) = bucket.get("data").and_then(Value::as_array) else {
            continue;
        };
        for row in rows {
            saw_any = true;
            if let Some(entry) = parse_onsale_row(row, bucket_key) {
                entries.push(entry);
            }
        }
    }
    let done = !saw_any
        || max_bucket_count == 0
        || page.saturating_mul(AUCTION_PAGE_SIZE) >= max_bucket_count;
    Ok(OnsalePage { entries, done })
}

#[derive(Default)]
pub(super) struct BuynowEditMeta {
    pub(super) time: String,
    pub(super) date: String,
    pub(super) desc: String,
    pub(super) money_type: Value,
    pub(super) seller_show: Value,
    pub(super) is_mobile: Value,
}

pub(super) fn parse_update_buynow_meta(data: &Value) -> BuynowEditMeta {
    let mut meta = BuynowEditMeta {
        time: "0".to_owned(),
        date: String::new(),
        desc: String::new(),
        money_type: Value::from(1),
        seller_show: Value::from(1),
        is_mobile: Value::from(0),
    };
    let domain_row = data
        .get("domain")
        .and_then(|v| match v {
            Value::Array(arr) => arr.first(),
            Value::Object(_) => Some(v),
            _ => None,
        })
        .unwrap_or(data);
    if let Some(time) = domain_row.get("time").and_then(|v| match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }) {
        meta.time = time;
    }
    if let Some(date) = domain_row
        .get("date")
        .or_else(|| domain_row.get("endTime"))
        .and_then(Value::as_str)
    {
        date.clone_into(&mut meta.date);
    }
    if let Some(desc) = domain_row.get("desc").and_then(Value::as_str) {
        desc.clone_into(&mut meta.desc);
    }
    if let Some(mt) = data.get("moneyType") {
        meta.money_type = mt.clone();
    }
    if let Some(ss) = data.get("sellerShow") {
        meta.seller_show = ss.clone();
    }
    if let Some(im) = data.get("isMobile") {
        meta.is_mobile = im.clone();
    }
    meta
}

/// Converts a `BTreeMap` of string pairs into sorted `(String, String)` pairs for signing.
pub(super) fn sorted_pairs(map: BTreeMap<&str, String>) -> Vec<(String, String)> {
    map.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn manage_envelope_maps_protection_and_auth_failures_closed() {
        assert!(unwrap_manage_envelope(br#"{"code":1000,"data":{"ok":true}}"#).is_ok());
        assert_eq!(
            unwrap_manage_envelope(
                br#"{"code":1111,"msg":"operate protection","data":{"OperateProtection":{}}}"#
            ),
            Err(AdapterError::Forbidden)
        );
        assert_eq!(
            unwrap_manage_envelope(br#"{"code":"err10000","msg":"not logged in"}"#),
            Err(AdapterError::AuthenticationRequired)
        );
        assert_eq!(
            unwrap_manage_envelope(b"<!doctype html><html>login</html>"),
            Err(AdapterError::AuthenticationRequired)
        );
    }

    #[test]
    fn parse_cny_whole_yuan_and_onsale_buckets() {
        assert_eq!(
            parse_cny_whole_yuan(Some(&json!("50,000元"))),
            Some("50000.00".to_owned())
        );
        assert_eq!(
            parse_cny_whole_yuan(Some(&json!(12000))),
            Some("12000.00".to_owned())
        );
        assert_eq!(parse_cny_whole_yuan(Some(&json!("0元"))), None);
        assert_eq!(parse_cny_whole_yuan(Some(&json!("99.50元"))), None);

        let data = json!({
            "data": {
                "1": {
                    "count": 1,
                    "data": [{
                        "id": "101",
                        "tid": "202",
                        "domain": "Example.COM",
                        "startPrice": "50,000元",
                        "typeNum": 1,
                        "disable": false
                    }]
                },
                "4": { "count": 0, "data": [] }
            }
        });
        let page = parse_onsale_page(&data, 1).unwrap();
        assert!(page.done);
        assert_eq!(page.entries.len(), 1);
        let item = &page.entries[0];
        assert_eq!(item.scan.domain, "example.com");
        assert_eq!(item.scan.asking_price_currency.as_deref(), Some("CNY"));
        assert_eq!(item.scan.asking_price_amount.as_deref(), Some("50000.00"));
        assert_eq!(item.scan.fixed_price, Some(true));
        assert_eq!(item.tid, "202");
    }

    #[test]
    fn empty_php_arrays_and_null_lists_decode_as_empty_done_pages() {
        let reg_empty_arr = parse_domain_list_page(&json!([]), 1).unwrap();
        assert!(reg_empty_arr.done && reg_empty_arr.items.is_empty());
        let reg_null =
            parse_domain_list_page(&json!({"dataList": null, "totalCount": 0}), 1).unwrap();
        assert!(reg_null.done && reg_null.items.is_empty());

        let zone_empty_arr = parse_cloud_zone_page(&json!([]), 1).unwrap();
        assert!(zone_empty_arr.done && zone_empty_arr.items.is_empty());
        let zone_null = parse_cloud_zone_page(&json!({"list": null}), 1).unwrap();
        assert!(zone_null.done && zone_null.items.is_empty());

        let onsale_empty_arr = parse_onsale_page(&json!([]), 1).unwrap();
        assert!(onsale_empty_arr.done && onsale_empty_arr.entries.is_empty());
        let onsale_nested_arr = parse_onsale_page(&json!({"data": []}), 1).unwrap();
        assert!(onsale_nested_arr.done && onsale_nested_arr.entries.is_empty());
        let onsale_null = parse_onsale_page(&json!({"data": null}), 1).unwrap();
        assert!(onsale_null.done && onsale_null.entries.is_empty());
    }
}
