//! Strict bounded wire decoders and encoders for Spaceship DNS records API (`/api/v1/dns/records`).
//!
//! Safety invariant: `PUT /api/v1/dns/records/{domain}` always emits `"force": false` so Spaceship's
//! conflict checker stays enabled and never silently overwrites conflicting records.

use std::collections::BTreeSet;

use gooddealer_local_storage::DnsRecordScanItem;
use serde::{Deserialize, Serialize};

use super::AdapterError;

pub(super) const DNS_PAGE_SIZE: usize = 100;
pub(super) const MAX_DNS_RECORDS: usize = 2_048;
const MAX_VALUE_BYTES: usize = 4_096;

#[derive(Deserialize)]
struct DnsRecordsPage {
    total: usize,
    items: Vec<SpaceshipDnsItemWire>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpaceshipDnsItemWire {
    #[serde(rename = "type")]
    record_type: String,
    name: String,
    ttl: Option<u32>,
    #[serde(default)]
    address: Option<String>,
    #[serde(default)]
    cname: Option<String>,
    #[serde(default)]
    value: Option<String>,
    #[serde(default)]
    exchange: Option<String>,
    #[serde(default)]
    preference: Option<u16>,
    #[serde(default)]
    nameserver: Option<String>,
    #[serde(default)]
    alias_name: Option<String>,
    #[serde(default)]
    pointer: Option<String>,
    #[serde(default)]
    flag: Option<u8>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    service: Option<String>,
    #[serde(default)]
    protocol: Option<String>,
    #[serde(default)]
    priority: Option<u16>,
    #[serde(default)]
    weight: Option<u16>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    svc_priority: Option<u16>,
    #[serde(default)]
    target_name: Option<String>,
    #[serde(default)]
    svc_params: Option<String>,
    #[serde(default)]
    usage: Option<u8>,
    #[serde(default)]
    selector: Option<u8>,
    #[serde(default)]
    matching: Option<u8>,
    #[serde(default)]
    association_data: Option<String>,
}

pub(super) struct DnsRecordScan {
    domain: String,
    total: Option<usize>,
    seen_keys: BTreeSet<String>,
    records: Vec<DnsRecordScanItem>,
}

impl DnsRecordScan {
    pub(super) const fn new(domain: String) -> Self {
        Self {
            domain,
            total: None,
            seen_keys: BTreeSet::new(),
            records: Vec::new(),
        }
    }

    pub(super) fn offset(&self) -> usize {
        self.records.len()
    }

    pub(super) fn accept(&mut self, body: &[u8]) -> Result<bool, AdapterError> {
        let invalid = AdapterError::ProtocolRejected;
        let page: DnsRecordsPage = serde_json::from_slice(body).map_err(|_| invalid)?;
        let offset = self.offset();
        if page.total > MAX_DNS_RECORDS
            || self.total.is_some_and(|t| t != page.total)
            || offset > page.total
            || page.items.len() != (page.total - offset).min(DNS_PAGE_SIZE)
        {
            return Err(invalid);
        }
        self.total = Some(page.total);
        for item in page.items {
            let projected = item.project(&self.domain)?;
            if !self.seen_keys.insert(projected.record_key.clone()) {
                return Err(invalid);
            }
            self.records.push(projected);
        }
        Ok(self.offset() == page.total)
    }

    pub(super) fn into_records(self) -> Vec<DnsRecordScanItem> {
        self.records
    }
}

impl SpaceshipDnsItemWire {
    fn project(self, domain: &str) -> Result<DnsRecordScanItem, AdapterError> {
        let invalid = AdapterError::ProtocolRejected;
        let rtype = self.record_type.to_ascii_uppercase();
        let owner_name_ascii = project_owner(&self.name, domain)?;
        let (canonical_value, priority) = match rtype.as_str() {
            "A" | "AAAA" => (require_text(self.address)?, None),
            "CNAME" => (require_text(self.cname)?, None),
            "TXT" => (require_text(self.value)?, None),
            "MX" => (
                require_text(self.exchange)?,
                Some(i64::from(self.preference.ok_or(invalid)?)),
            ),
            "NS" => (require_text(self.nameserver)?, None),
            "ALIAS" => (require_text(self.alias_name)?, None),
            "PTR" => (require_text(self.pointer)?, None),
            "CAA" => {
                let flag = self.flag.ok_or(invalid)?;
                let tag = require_text(self.tag)?;
                let val = require_text(self.value)?;
                (format!("{flag} {tag} {val}"), None)
            }
            "SRV" => {
                let prio = self.priority.ok_or(invalid)?;
                let weight = self.weight.ok_or(invalid)?;
                let port = self.port.ok_or(invalid)?;
                let target = require_text(self.target)?;
                let _ = (&self.service, &self.protocol);
                (format!("{weight} {port} {target}"), Some(i64::from(prio)))
            }
            "HTTPS" | "SVCB" => {
                let prio = self.svc_priority.ok_or(invalid)?;
                let target = require_text(self.target_name)?;
                let params = self.svc_params.unwrap_or_default();
                if params.chars().any(char::is_control) || params.len() > MAX_VALUE_BYTES {
                    return Err(invalid);
                }
                let formatted = if params.is_empty() {
                    target
                } else {
                    format!("{target} {params}")
                };
                (formatted, Some(i64::from(prio)))
            }
            "TLSA" => {
                let usage = self.usage.ok_or(invalid)?;
                let selector = self.selector.ok_or(invalid)?;
                let matching = self.matching.ok_or(invalid)?;
                let data = require_text(self.association_data)?;
                (format!("{usage} {selector} {matching} {data}"), None)
            }
            _ => return Err(invalid),
        };
        if canonical_value.len() > MAX_VALUE_BYTES {
            return Err(invalid);
        }
        let ttl_seconds = self.ttl.map(|ttl| i64::from(ttl));
        let record_key = priority.map_or_else(
            || format!("{rtype}:{owner_name_ascii}:{canonical_value}"),
            |p| format!("{rtype}:{owner_name_ascii}:{p}:{canonical_value}"),
        );
        Ok(DnsRecordScanItem {
            record_key,
            record_type: rtype,
            owner_name_ascii,
            ttl_seconds,
            priority,
            canonical_value,
            proxied: None,
        })
    }
}

/// Normalizes apex (`""`, `"@"`, or `domain`) or relative/FQDN owner to `(full_owner_ascii, relative_name)`
/// where apex maps to `"@"`.
pub(super) fn normalize_spaceship_relative_owner(
    owner: &str,
    domain: &str,
) -> Result<(String, String), AdapterError> {
    let trimmed = owner.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "@" || trimmed == domain {
        return Ok((domain.to_owned(), "@".to_owned()));
    }
    let relative = if let Some(prefix) = trimmed
        .strip_suffix(domain)
        .and_then(|rest| rest.strip_suffix('.'))
    {
        prefix
    } else if !trimmed.contains('.') {
        trimmed.as_str()
    } else if let Some(rest) = trimmed.strip_prefix("*.")
        && !rest.contains('.')
    {
        trimmed.as_str()
    } else {
        return Err(AdapterError::InputRejected);
    };
    if !valid_relative_name(relative) {
        return Err(AdapterError::InputRejected);
    }
    Ok((format!("{relative}.{domain}"), relative.to_owned()))
}

/// Encodes a single TXT upsert payload with `"force": false` so conflict protection stays enabled.
pub(super) fn encode_txt_put_body(
    relative_name: &str,
    txt_value: &str,
) -> Result<Vec<u8>, AdapterError> {
    #[derive(Serialize)]
    struct TxtItem<'a> {
        #[serde(rename = "type")]
        record_type: &'static str,
        name: &'a str,
        value: &'a str,
        ttl: u32,
    }
    #[derive(Serialize)]
    struct PutBody<'a> {
        force: bool,
        items: [TxtItem<'a>; 1],
    }

    if txt_value.is_empty() || txt_value.len() > 2048 || txt_value.chars().any(char::is_control) {
        return Err(AdapterError::InputRejected);
    }
    serde_json::to_vec(&PutBody {
        force: false,
        items: [TxtItem {
            record_type: "TXT",
            name: relative_name,
            value: txt_value,
            ttl: 300,
        }],
    })
    .map_err(|_| AdapterError::InputRejected)
}

fn project_owner(name: &str, domain: &str) -> Result<String, AdapterError> {
    let clean = name.trim().to_ascii_lowercase();
    if clean.is_empty() || clean == "@" {
        return Ok(domain.to_owned());
    }
    if !valid_relative_name(&clean) {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(format!("{clean}.{domain}"))
}

fn require_text(value: Option<String>) -> Result<String, AdapterError> {
    let text = value.ok_or(AdapterError::ProtocolRejected)?;
    if text.is_empty() || text.len() > MAX_VALUE_BYTES || text.chars().any(char::is_control) {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(text)
}

fn valid_relative_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 253
        && value.split('.').enumerate().all(|(idx, label)| {
            (idx == 0 && label == "*")
                || ((1..=63).contains(&label.len())
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_')
                    }))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_all_supported_spaceship_record_types_and_enforces_pagination() {
        let mut scan = DnsRecordScan::new("biteyou.com".to_owned());
        let body = br#"{
            "total": 6,
            "items": [
                {"type":"A","name":"@","address":"192.0.2.10","ttl":300,"group":{"type":"custom"}},
                {"type":"AAAA","name":"v6","address":"2001:db8::1","ttl":600},
                {"type":"CNAME","name":"www","cname":"biteyou.com","ttl":300},
                {"type":"MX","name":"@","exchange":"mail.biteyou.com","preference":10,"ttl":3600},
                {"type":"TXT","name":"_spaceship","value":"verify=abc","ttl":300},
                {"type":"CAA","name":"@","flag":0,"tag":"issue","value":"letsencrypt.org","ttl":3600}
            ]
        }"#;
        assert!(scan.accept(body).unwrap());
        let rows = scan.into_records();
        assert_eq!(rows.len(), 6);
        assert_eq!(rows[0].owner_name_ascii, "biteyou.com");
        assert_eq!(rows[3].priority, Some(10));
        assert_eq!(rows[4].owner_name_ascii, "_spaceship.biteyou.com");
        assert_eq!(rows[4].canonical_value, "verify=abc");
        assert_eq!(rows[5].canonical_value, "0 issue letsencrypt.org");

        // Reject inconsistent page length and missing value fields.
        let mut bad_len = DnsRecordScan::new("biteyou.com".to_owned());
        assert_eq!(
            bad_len.accept(
                br#"{"total":2,"items":[{"type":"A","name":"@","address":"1.1.1.1","ttl":300}]}"#
            ),
            Err(AdapterError::ProtocolRejected)
        );
        let mut missing_val = DnsRecordScan::new("biteyou.com".to_owned());
        assert_eq!(
            missing_val.accept(br#"{"total":1,"items":[{"type":"TXT","name":"@","ttl":300}]}"#),
            Err(AdapterError::ProtocolRejected)
        );
    }

    #[test]
    fn encodes_txt_put_with_force_false_and_rejects_control_chars_and_foreign_owners() {
        let payload = encode_txt_put_body("_spaceship", "token-123").unwrap();
        let json: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(json["force"], false);
        assert_eq!(json["items"][0]["type"], "TXT");
        assert_eq!(json["items"][0]["name"], "_spaceship");
        assert_eq!(json["items"][0]["value"], "token-123");
        assert_eq!(
            encode_txt_put_body("_spaceship", "bad\nval"),
            Err(AdapterError::InputRejected)
        );
        assert_eq!(
            normalize_spaceship_relative_owner("_spaceship.other.io", "biteyou.com"),
            Err(AdapterError::InputRejected)
        );
    }
}
