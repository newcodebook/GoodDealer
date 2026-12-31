//! Strict bounded wire decoders and RR normalization for Alibaba Cloud `Alidns` `2015-01-09`.

use std::collections::BTreeSet;

use gooddealer_local_storage::{DnsRecordScanItem, DnsZoneScanItem};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::signing::lower_hex;
use super::{AdapterError, canonical_domain};

pub(super) const ALIDNS_ZONE_PAGE_SIZE: usize = 100;
pub(super) const ALIDNS_RECORD_PAGE_SIZE: usize = 500;
pub(super) const MAX_ALIDNS_ZONES: usize = 1_000;
pub(super) const MAX_ALIDNS_RECORDS: usize = 5_000;
pub(super) const MAX_ALIDNS_REQUESTS: usize = 500;
const MAX_NAMESERVERS: usize = 16;
const MAX_RECORD_VALUE_BYTES: usize = 4_096;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct AlidnsDomainInfo {
    pub(super) domain_id: String,
    pub(super) domain: String,
    pub(super) zone_status: &'static str,
    pub(super) authoritative_nameservers: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DnsServersWire {
    #[serde(default)]
    dns_server: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DomainSummaryWire {
    #[serde(default)]
    domain_id: Option<String>,
    domain_name: String,
    #[serde(default)]
    puny_code: Option<String>,
    #[serde(default)]
    dns_servers: Option<DnsServersWire>,
    #[serde(default)]
    in_black_hole: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DomainsListWire {
    #[serde(default)]
    domain: Vec<DomainSummaryWire>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DescribeDomainsReply {
    total_count: usize,
    page_number: usize,
    page_size: usize,
    #[serde(default)]
    domains: Option<DomainsListWire>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DescribeDomainInfoReply {
    #[serde(default)]
    domain_id: Option<String>,
    domain_name: String,
    #[serde(default)]
    puny_code: Option<String>,
    #[serde(default)]
    dns_servers: Option<DnsServersWire>,
    #[serde(default)]
    in_black_hole: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct AddDomainReply {
    domain_id: String,
    domain_name: String,
    #[serde(default)]
    puny_code: Option<String>,
    #[serde(default)]
    dns_servers: Option<DnsServersWire>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DeleteDomainReply {
    domain_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RecordWire {
    record_id: String,
    #[serde(default)]
    domain_name: Option<String>,
    #[serde(rename = "RR")]
    rr: String,
    #[serde(rename = "Type")]
    record_type: String,
    value: String,
    #[serde(rename = "TTL")]
    ttl: Option<u32>,
    #[serde(default)]
    priority: Option<u16>,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DomainRecordsListWire {
    #[serde(default)]
    record: Vec<RecordWire>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DescribeDomainRecordsReply {
    total_count: usize,
    page_number: usize,
    page_size: usize,
    #[serde(default)]
    domain_records: Option<DomainRecordsListWire>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct AddDomainRecordReply {
    record_id: String,
}

pub(super) struct DomainScan {
    next_page: usize,
    total: Option<usize>,
    seen_domains: BTreeSet<String>,
    domains: Vec<AlidnsDomainInfo>,
}

impl Default for DomainScan {
    fn default() -> Self {
        Self {
            next_page: 1,
            total: None,
            seen_domains: BTreeSet::new(),
            domains: Vec::new(),
        }
    }
}

impl DomainScan {
    pub(super) const fn next_page(&self) -> usize {
        self.next_page
    }

    pub(super) fn accept(&mut self, body: &[u8]) -> Result<bool, AdapterError> {
        let reply: DescribeDomainsReply =
            serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
        if reply.page_number != self.next_page
            || reply.page_size == 0
            || reply.page_size > ALIDNS_ZONE_PAGE_SIZE
            || reply.total_count > MAX_ALIDNS_ZONES
            || self.total.is_some_and(|t| t != reply.total_count)
        {
            return Err(AdapterError::ProtocolRejected);
        }
        self.total = Some(reply.total_count);
        let items = reply.domains.map(|d| d.domain).unwrap_or_default();
        if items.len() > reply.page_size
            || self.domains.len().saturating_add(items.len()) > reply.total_count
        {
            return Err(AdapterError::ProtocolRejected);
        }
        if reply.total_count == 0 {
            return Ok(true);
        }
        if items.is_empty() {
            return Err(AdapterError::ProtocolRejected);
        }
        for item in items {
            let domain = canonical_alidns_domain(&item.domain_name, item.puny_code.as_deref())?;
            if !self.seen_domains.insert(domain.clone()) {
                return Err(AdapterError::ProtocolRejected);
            }
            let domain_id = validate_id(item.domain_id.as_deref().unwrap_or(&domain))?;
            let nameservers = parse_nameservers(item.dns_servers)?;
            let zone_status = zone_status_for(item.in_black_hole.unwrap_or(false), &nameservers);
            self.domains.push(AlidnsDomainInfo {
                domain_id,
                domain,
                zone_status,
                authoritative_nameservers: nameservers,
            });
        }
        self.next_page += 1;
        Ok(self.domains.len() == reply.total_count)
    }

    pub(super) fn into_domains(mut self) -> Vec<AlidnsDomainInfo> {
        self.domains
            .sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
        self.domains
    }
}

pub(super) struct RecordScan {
    zone: String,
    next_page: usize,
    total: Option<usize>,
    seen_ids: BTreeSet<String>,
    seen_count: usize,
    records: Vec<DnsRecordScanItem>,
}

impl RecordScan {
    pub(super) const fn new(zone: String) -> Self {
        Self {
            zone,
            next_page: 1,
            total: None,
            seen_ids: BTreeSet::new(),
            seen_count: 0,
            records: Vec::new(),
        }
    }

    pub(super) const fn next_page(&self) -> usize {
        self.next_page
    }

    pub(super) fn accept(&mut self, body: &[u8]) -> Result<bool, AdapterError> {
        let reply: DescribeDomainRecordsReply =
            serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
        if reply.page_number != self.next_page
            || reply.page_size == 0
            || reply.page_size > ALIDNS_RECORD_PAGE_SIZE
            || reply.total_count > MAX_ALIDNS_RECORDS
            || self.total.is_some_and(|t| t != reply.total_count)
        {
            return Err(AdapterError::ProtocolRejected);
        }
        self.total = Some(reply.total_count);
        let items = reply.domain_records.map(|r| r.record).unwrap_or_default();
        if items.len() > reply.page_size
            || self.seen_count.saturating_add(items.len()) > reply.total_count
        {
            return Err(AdapterError::ProtocolRejected);
        }
        if reply.total_count == 0 {
            return Ok(true);
        }
        if items.is_empty() {
            return Err(AdapterError::ProtocolRejected);
        }
        for row in items {
            self.seen_count += 1;
            let record_id = validate_id(&row.record_id)?;
            if !self.seen_ids.insert(record_id.clone()) {
                return Err(AdapterError::ProtocolRejected);
            }
            if let Some(ref dom) = row.domain_name
                && canonical_domain(dom).map_err(|_| AdapterError::ProtocolRejected)? != self.zone
            {
                return Err(AdapterError::ProtocolRejected);
            }
            if row
                .status
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case("DISABLE"))
            {
                continue;
            }
            let rtype = row.record_type.to_ascii_uppercase();
            if !is_supported_read_type(&rtype) {
                return Err(AdapterError::ProtocolRejected);
            }
            if row.value.is_empty()
                || row.value.len() > MAX_RECORD_VALUE_BYTES
                || row.value.chars().any(char::is_control)
            {
                return Err(AdapterError::ProtocolRejected);
            }
            let owner_name_ascii = project_relative_rr(&row.rr, &self.zone)
                .map_err(|_| AdapterError::ProtocolRejected)?;
            self.records.push(DnsRecordScanItem {
                record_key: record_id,
                record_type: rtype,
                owner_name_ascii,
                ttl_seconds: row.ttl.map(i64::from),
                priority: row.priority.map(i64::from),
                canonical_value: row.value,
                proxied: None,
            });
        }
        self.next_page += 1;
        Ok(self.seen_count == reply.total_count)
    }

    pub(super) fn into_records(self) -> Vec<DnsRecordScanItem> {
        self.records
    }
}

pub(super) fn parse_domain_info(
    body: &[u8],
    expected_domain: &str,
) -> Result<AlidnsDomainInfo, AdapterError> {
    let reply: DescribeDomainInfoReply =
        serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
    let domain = canonical_alidns_domain(&reply.domain_name, reply.puny_code.as_deref())?;
    if domain != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    let domain_id = validate_id(reply.domain_id.as_deref().unwrap_or(&domain))?;
    let nameservers = parse_nameservers(reply.dns_servers)?;
    let zone_status = zone_status_for(reply.in_black_hole.unwrap_or(false), &nameservers);
    Ok(AlidnsDomainInfo {
        domain_id,
        domain,
        zone_status,
        authoritative_nameservers: nameservers,
    })
}

pub(super) fn parse_add_domain(
    body: &[u8],
    expected_domain: &str,
) -> Result<AlidnsDomainInfo, AdapterError> {
    let reply: AddDomainReply =
        serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
    let domain = canonical_alidns_domain(&reply.domain_name, reply.puny_code.as_deref())?;
    if domain != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    let domain_id = validate_id(&reply.domain_id)?;
    let nameservers = parse_nameservers(reply.dns_servers)?;
    Ok(AlidnsDomainInfo {
        domain_id,
        domain,
        zone_status: "active",
        authoritative_nameservers: nameservers,
    })
}

pub(super) fn parse_delete_domain(body: &[u8], expected_domain: &str) -> Result<(), AdapterError> {
    let reply: DeleteDomainReply =
        serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
    let domain =
        canonical_domain(&reply.domain_name).map_err(|_| AdapterError::ProtocolRejected)?;
    if domain != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(())
}

pub(super) fn parse_add_record_id(body: &[u8]) -> Result<String, AdapterError> {
    let reply: AddDomainRecordReply =
        serde_json::from_slice(body).map_err(|_| AdapterError::ProtocolRejected)?;
    validate_id(&reply.record_id)
}

/// Projects an `Alidns`-returned relative `RR` (`@` or relative host label) to a canonical FQDN.
fn project_relative_rr(rr: &str, zone: &str) -> Result<String, AdapterError> {
    let trimmed = rr.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "@" {
        return Ok(zone.to_owned());
    }
    if !valid_relative_rr(&trimmed) {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(format!("{trimmed}.{zone}"))
}

/// Normalizes either an apex indicator (`""` / `"@"`), single relative label, wildcard label,
/// or FQDN within `zone` into `(full_owner_ascii, rr)` for `Alidns`.
pub(super) fn normalize_alidns_rr(
    owner: &str,
    zone: &str,
) -> Result<(String, String), AdapterError> {
    let trimmed = owner.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "@" || trimmed == zone {
        return Ok((zone.to_owned(), "@".to_owned()));
    }
    let relative = if let Some(prefix) = trimmed
        .strip_suffix(zone)
        .and_then(|rest| rest.strip_suffix('.'))
    {
        prefix
    } else if !trimmed.contains('.') {
        // Single relative host label (e.g. "www", "_spaceship").
        trimmed.as_str()
    } else if let Some(rest) = trimmed.strip_prefix("*.")
        && !rest.contains('.')
    {
        // Single-label relative wildcard (e.g. "*.shop").
        trimmed.as_str()
    } else {
        return Err(AdapterError::InputRejected);
    };
    if !valid_relative_rr(relative) {
        return Err(AdapterError::InputRejected);
    }
    Ok((format!("{relative}.{zone}"), relative.to_owned()))
}

pub(super) fn build_zone_scan_item(
    info: &AlidnsDomainInfo,
    records: Vec<DnsRecordScanItem>,
) -> DnsZoneScanItem {
    let mut hasher = Sha256::new();
    hasher.update(info.domain_id.as_bytes());
    hasher.update([0]);
    for rec in &records {
        hasher.update(rec.record_key.as_bytes());
        hasher.update([0]);
        hasher.update(rec.record_type.as_bytes());
        hasher.update([0]);
        hasher.update(rec.owner_name_ascii.as_bytes());
        hasher.update([0]);
        hasher.update(rec.canonical_value.as_bytes());
        hasher.update([0]);
    }
    let digest = lower_hex(&hasher.finalize());
    let token = format!(
        "ali-dns:{}:{}:{}",
        info.domain_id,
        records.len(),
        &digest[..16]
    );
    DnsZoneScanItem {
        domain: info.domain.clone(),
        zone_status: info.zone_status.to_owned(),
        authoritative_nameservers: info.authoritative_nameservers.clone(),
        dnssec_status: "unknown".to_owned(),
        availability: "available".to_owned(),
        records,
        provider_version_token: token,
        // `Alidns` DeleteDomain takes the canonical DomainName, not the numeric DomainId.
        external_zone_id: Some(info.domain.clone()),
    }
}

pub(super) fn clamp_alidns_ttl(ttl_seconds: u32) -> u32 {
    match ttl_seconds {
        0..=600 => 600,
        other => other.min(86_400),
    }
}

pub(super) fn existing_value_matches(record_type: &str, existing: &str, requested: &str) -> bool {
    if matches!(record_type, "CNAME" | "MX" | "AAAA") {
        existing
            .trim_end_matches('.')
            .eq_ignore_ascii_case(requested.trim_end_matches('.'))
    } else {
        existing == requested
    }
}

fn canonical_alidns_domain(
    domain_name: &str,
    puny_code: Option<&str>,
) -> Result<String, AdapterError> {
    let candidate = puny_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(domain_name);
    canonical_domain(candidate).map_err(|_| AdapterError::ProtocolRejected)
}

fn parse_nameservers(raw: Option<DnsServersWire>) -> Result<Vec<String>, AdapterError> {
    let Some(list) = raw else {
        return Ok(Vec::new());
    };
    if list.dns_server.len() > MAX_NAMESERVERS {
        return Err(AdapterError::ProtocolRejected);
    }
    let mut out = Vec::with_capacity(list.dns_server.len());
    for ns in list.dns_server {
        out.push(canonical_domain(&ns).map_err(|_| AdapterError::ProtocolRejected)?);
    }
    out.sort();
    out.dedup();
    Ok(out)
}

const fn zone_status_for(in_black_hole: bool, nameservers: &[String]) -> &'static str {
    if in_black_hole || nameservers.is_empty() {
        "unknown"
    } else {
        "active"
    }
}

fn validate_id(raw: &str) -> Result<String, AdapterError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || !trimmed.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(trimmed.to_owned())
}

fn valid_relative_rr(value: &str) -> bool {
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

fn is_supported_read_type(upper: &str) -> bool {
    matches!(
        upper,
        "A" | "AAAA"
            | "CNAME"
            | "MX"
            | "TXT"
            | "NS"
            | "SRV"
            | "CAA"
            | "SOA"
            | "PTR"
            | "HTTPS"
            | "SVCB"
            | "REDIRECT_URL"
            | "FORWARD_URL"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_paginated_domains_and_records_and_projects_zone_status() {
        let mut dscan = DomainScan::default();
        let domains_json = br#"{
            "TotalCount": 2,
            "PageNumber": 1,
            "PageSize": 100,
            "Domains": {
                "Domain": [
                    {
                        "DomainId": "d-1",
                        "DomainName": "example.com",
                        "PunyCode": "example.com",
                        "InBlackHole": false,
                        "DnsServers": { "DnsServer": ["dns2.hichina.com", "dns1.hichina.com"] }
                    },
                    {
                        "DomainId": "d-2",
                        "DomainName": "blackhole.example",
                        "InBlackHole": true,
                        "DnsServers": { "DnsServer": ["dns1.hichina.com"] }
                    }
                ]
            }
        }"#;
        assert!(dscan.accept(domains_json).unwrap());
        let domains = dscan.into_domains();
        assert_eq!(domains.len(), 2);
        assert_eq!(domains[0].domain, "blackhole.example");
        assert_eq!(domains[0].zone_status, "unknown");
        assert_eq!(domains[1].domain, "example.com");
        assert_eq!(domains[1].zone_status, "active");
        assert_eq!(
            domains[1].authoritative_nameservers,
            vec!["dns1.hichina.com", "dns2.hichina.com"]
        );

        let mut rscan = RecordScan::new("example.com".to_owned());
        let records_json = br#"{
            "TotalCount": 3,
            "PageNumber": 1,
            "PageSize": 500,
            "DomainRecords": {
                "Record": [
                    {"RecordId":"r1","DomainName":"example.com","RR":"@","Type":"A","Value":"192.0.2.1","TTL":600,"Status":"ENABLE"},
                    {"RecordId":"r2","DomainName":"example.com","RR":"_spaceship","Type":"TXT","Value":"tok=123","TTL":600,"Status":"ENABLE"},
                    {"RecordId":"r3","DomainName":"example.com","RR":"off","Type":"A","Value":"192.0.2.2","TTL":600,"Status":"DISABLE"}
                ]
            }
        }"#;
        assert!(rscan.accept(records_json).unwrap());
        let recs = rscan.into_records();
        assert_eq!(recs.len(), 2);
        assert_eq!(recs[0].owner_name_ascii, "example.com");
        assert_eq!(recs[1].owner_name_ascii, "_spaceship.example.com");
        assert_eq!(recs[1].canonical_value, "tok=123");

        let zone = build_zone_scan_item(&domains[1], recs);
        assert_eq!(zone.external_zone_id.as_deref(), Some("example.com"));
        assert!(zone.provider_version_token.starts_with("ali-dns:d-1:2:"));
    }

    #[test]
    fn rejects_malformed_pagination_duplicates_and_foreign_rr() {
        let mut rscan = RecordScan::new("example.com".to_owned());
        let dup_json = br#"{
            "TotalCount": 2,
            "PageNumber": 1,
            "PageSize": 500,
            "DomainRecords": {
                "Record": [
                    {"RecordId":"r1","RR":"@","Type":"A","Value":"1.1.1.1","TTL":600},
                    {"RecordId":"r1","RR":"www","Type":"A","Value":"1.1.1.2","TTL":600}
                ]
            }
        }"#;
        assert_eq!(rscan.accept(dup_json), Err(AdapterError::ProtocolRejected));

        let mut bad_dom = RecordScan::new("example.com".to_owned());
        let foreign = br#"{
            "TotalCount": 1,
            "PageNumber": 1,
            "PageSize": 500,
            "DomainRecords": {
                "Record": [
                    {"RecordId":"r1","DomainName":"evil.org","RR":"@","Type":"A","Value":"1.1.1.1","TTL":600}
                ]
            }
        }"#;
        assert_eq!(bad_dom.accept(foreign), Err(AdapterError::ProtocolRejected));

        assert_eq!(
            normalize_alidns_rr("@", "example.com").unwrap(),
            ("example.com".to_owned(), "@".to_owned())
        );
        assert_eq!(
            normalize_alidns_rr("_verify.example.com.", "example.com").unwrap(),
            ("_verify.example.com".to_owned(), "_verify".to_owned())
        );
        assert_eq!(
            normalize_alidns_rr("*.shop", "example.com").unwrap(),
            ("*.shop.example.com".to_owned(), "*.shop".to_owned())
        );
        assert_eq!(
            normalize_alidns_rr("_verify.other.com", "example.com"),
            Err(AdapterError::InputRejected)
        );
    }
}
