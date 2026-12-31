//! Strict streaming XML parser, `SLD`/`TLD` splitter, `setHosts` lossless preservation planner,
//! and error classifier for the official Namecheap XML API (`https://api.namecheap.com/xml.response`).

use std::collections::BTreeSet;

use gooddealer_local_storage::{DnsRecordScanItem, RegistrarScanItem};
use quick_xml::{Reader, events::Event};
use sha2::{Digest, Sha256};
use time::{Date, Month};
use url::form_urlencoded;
use zeroize::Zeroizing;

use crate::adapters::http::{canonical_domain, canonical_nameservers};
use crate::adapters::traits::AdapterError;

pub(super) const MAX_XML_BYTES: usize = 2 * 1024 * 1024;
pub(super) const MAX_DOMAIN_PAGES: u32 = 200;
pub(super) const DOMAIN_PAGE_SIZE: u32 = 100;
pub(super) const MAX_HOSTS_FOR_WRITE: usize = 799;
const MAX_XML_DEPTH: usize = 16;
const MAX_XML_ELEMENTS: usize = 10_000;
const MAX_TXT_VALUE_BYTES: usize = 512;

/// Lossless `setHosts` round-trip allowlist from Namecheap's official API documentation.
/// Any existing host outside this list (e.g. `SRV` or unknown future types) aborts `setHosts`
/// rather than silently dropping or corrupting zone records.
const LOSSLESS_HOST_TYPES: &[&str] = &[
    "A", "AAAA", "ALIAS", "CAA", "CNAME", "FRAME", "MX", "MXE", "NS", "TXT", "URL", "URL301",
];

/// Curated multi-label public suffixes recognized by Namecheap's `SLD`/`TLD` split contract.
/// Domains with 3 labels outside this table fail closed rather than mis-splitting.
const MULTI_LABEL_TLDS: &[&str] = &[
    "ac.uk", "asn.au", "biz.pl", "cn.com", "co.ag", "co.bw", "co.id", "co.il", "co.in", "co.jp",
    "co.ke", "co.kr", "co.lc", "co.nz", "co.th", "co.tz", "co.ug", "co.uk", "co.za", "co.zw",
    "com.ag", "com.ai", "com.ar", "com.au", "com.bo", "com.br", "com.bz", "com.cn", "com.co",
    "com.cy", "com.de", "com.do", "com.ec", "com.eg", "com.es", "com.gh", "com.gr", "com.gt",
    "com.hk", "com.hn", "com.ke", "com.lc", "com.mt", "com.mx", "com.my", "com.ng", "com.ni",
    "com.pa", "com.pe", "com.ph", "com.pk", "com.pl", "com.pr", "com.pt", "com.py", "com.ro",
    "com.sa", "com.sc", "com.sg", "com.sv", "com.tr", "com.tw", "com.ua", "com.uy", "com.vc",
    "com.ve", "com.vn", "de.com", "edu.au", "eu.com", "firm.in", "gb.net", "geek.nz", "gen.in",
    "gen.nz", "gov.uk", "id.au", "in.net", "in.th", "in.ua", "ind.in", "info.pl", "jpn.com",
    "kiwi.nz", "ltd.uk", "me.uk", "ne.jp", "net.ag", "net.ai", "net.au", "net.bz", "net.cn",
    "net.co", "net.in", "net.lc", "net.nz", "net.pe", "net.pl", "net.sc", "net.uk", "net.vc",
    "nom.co", "nom.es", "or.jp", "org.ag", "org.ai", "org.au", "org.bz", "org.cn", "org.es",
    "org.il", "org.in", "org.lc", "org.nz", "org.pe", "org.pl", "org.sc", "org.uk", "org.vc",
    "plc.uk", "uk.com", "uk.net", "us.com",
];

#[derive(Clone, Debug)]
struct XmlNode {
    name: String,
    attrs: Vec<(String, String)>,
    text: String,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn attr(&self, key: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }

    fn child(&self, name: &str) -> Option<&Self> {
        self.children
            .iter()
            .find(|node| node.name.eq_ignore_ascii_case(name))
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Self> {
        self.children
            .iter()
            .filter(move |node| node.name.eq_ignore_ascii_case(name))
    }
}

/// Splits a canonicalized registrable domain into `(SLD, TLD)` per Namecheap's XML API contract.
///
/// # Errors
///
/// Returns [`AdapterError::InputRejected`] for invalid domains, subdomains, 4+ labels, or
/// unrecognized 3-label suffixes.
pub(super) fn split_namecheap_sld_tld(domain: &str) -> Result<(&str, &str), AdapterError> {
    let labels: Vec<&str> = domain.split('.').collect();
    match labels.as_slice() {
        [sld, tld] if !sld.is_empty() && !tld.is_empty() => Ok((sld, tld)),
        [sld, sub, root] if !sld.is_empty() && !sub.is_empty() && !root.is_empty() => {
            let suffix = &domain[sld.len() + 1..];
            if MULTI_LABEL_TLDS.binary_search(&suffix).is_ok() {
                Ok((sld, suffix))
            } else {
                Err(AdapterError::InputRejected)
            }
        }
        _ => Err(AdapterError::InputRejected),
    }
}

/// Normalizes an ownership verification TXT owner FQDN to `(canonical_fqdn, namecheap_host_name)`.
///
/// Rejects foreign FQDNs outside `zone`.
pub(super) fn normalize_namecheap_relative_owner(
    owner_fqdn: &str,
    zone: &str,
) -> Result<(String, String), AdapterError> {
    let normalized = owner_fqdn.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty() || normalized.len() > 253 {
        return Err(AdapterError::InputRejected);
    }
    let valid_labels = normalized.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    });
    if !valid_labels {
        return Err(AdapterError::InputRejected);
    }
    if normalized == zone {
        return Ok((zone.to_owned(), "@".to_owned()));
    }
    let suffix = format!(".{zone}");
    let rel = normalized
        .strip_suffix(&suffix)
        .ok_or(AdapterError::InputRejected)?;
    if rel.is_empty() {
        return Err(AdapterError::InputRejected);
    }
    let rel = rel.to_owned();
    Ok((normalized, rel))
}

/// Validates and converts Namecheap's `MM/DD/YYYY` date string to `YYYY-MM-DD`.
pub(super) fn parse_mmddyyyy_date(raw: &str) -> Result<String, AdapterError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[2] != b'/' || bytes[5] != b'/' {
        return Err(AdapterError::ProtocolRejected);
    }
    let month_num: u8 = raw[0..2]
        .parse()
        .map_err(|_| AdapterError::ProtocolRejected)?;
    let day_num: u8 = raw[3..5]
        .parse()
        .map_err(|_| AdapterError::ProtocolRejected)?;
    let year_num: i32 = raw[6..10]
        .parse()
        .map_err(|_| AdapterError::ProtocolRejected)?;
    let month = Month::try_from(month_num).map_err(|_| AdapterError::ProtocolRejected)?;
    let date = Date::from_calendar_date(year_num, month, day_num)
        .map_err(|_| AdapterError::ProtocolRejected)?;
    Ok(format!(
        "{:04}-{:02}-{:02}",
        date.year(),
        u8::from(date.month()),
        date.day()
    ))
}

/// Encodes POST form parameters using `application/x-www-form-urlencoded` inside `Zeroizing`.
pub(super) fn encode_form_body(pairs: &[(&str, &str)]) -> Zeroizing<String> {
    let mut serializer = form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        serializer.append_pair(k, v);
    }
    Zeroizing::new(serializer.finish())
}

fn parse_bool(raw: &str) -> Result<bool, AdapterError> {
    if raw.eq_ignore_ascii_case("true") {
        Ok(true)
    } else if raw.eq_ignore_ascii_case("false") {
        Ok(false)
    } else {
        Err(AdapterError::ProtocolRejected)
    }
}

fn version_token(seed: &[&str]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"gooddealer/namecheap/v1\0");
    for part in seed {
        hasher.update(part.as_bytes());
        hasher.update(b"\0");
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn decode_attrs(
    tag: &quick_xml::events::BytesStart<'_>,
) -> Result<Vec<(String, String)>, AdapterError> {
    let mut attrs = Vec::new();
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| AdapterError::ProtocolRejected)?;
        let key = attr.key.as_ref().to_owned();
        let val = attr
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map_err(|_| AdapterError::ProtocolRejected)?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(attrs)
}

fn append_general_ref(target: &mut String, reference: &str) -> Result<(), AdapterError> {
    match reference {
        "amp" => target.push('&'),
        "lt" => target.push('<'),
        "gt" => target.push('>'),
        "quot" => target.push('"'),
        "apos" => target.push('\''),
        _ => return Err(AdapterError::ProtocolRejected),
    }
    Ok(())
}

/// Parses a bounded Namecheap XML document, rejecting `<!DOCTYPE`, unknown entity references,
/// deeply nested trees, and excessive element counts.
fn parse_xml_root(bytes: &[u8]) -> Result<XmlNode, AdapterError> {
    if bytes.is_empty() || bytes.len() > MAX_XML_BYTES {
        return Err(AdapterError::ProtocolRejected);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| AdapterError::ProtocolRejected)?;
    let mut reader = Reader::from_str(text);
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut root: Option<XmlNode> = None;
    let mut element_count = 0usize;
    let mut decl_seen = false;

    loop {
        match reader
            .read_event()
            .map_err(|_| AdapterError::ProtocolRejected)?
        {
            Event::Decl(_) if root.is_none() && stack.is_empty() && !decl_seen => {
                decl_seen = true;
            }
            Event::Start(ref tag) => {
                element_count += 1;
                if element_count > MAX_XML_ELEMENTS || stack.len() >= MAX_XML_DEPTH {
                    return Err(AdapterError::ProtocolRejected);
                }
                stack.push(XmlNode {
                    name: tag.name().as_ref().to_owned(),
                    attrs: decode_attrs(tag)?,
                    text: String::new(),
                    children: Vec::new(),
                });
            }
            Event::Empty(ref tag) => {
                element_count += 1;
                if element_count > MAX_XML_ELEMENTS || stack.len() >= MAX_XML_DEPTH {
                    return Err(AdapterError::ProtocolRejected);
                }
                let node = XmlNode {
                    name: tag.name().as_ref().to_owned(),
                    attrs: decode_attrs(tag)?,
                    text: String::new(),
                    children: Vec::new(),
                };
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else if root.is_none() {
                    root = Some(node);
                } else {
                    return Err(AdapterError::ProtocolRejected);
                }
            }
            Event::End(ref tag) => {
                let node = stack.pop().ok_or(AdapterError::ProtocolRejected)?;
                if !node.name.eq_ignore_ascii_case(tag.name().as_ref()) {
                    return Err(AdapterError::ProtocolRejected);
                }
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else if root.is_none() {
                    root = Some(node);
                } else {
                    return Err(AdapterError::ProtocolRejected);
                }
            }
            Event::Text(t) => {
                if let Some(parent) = stack.last_mut() {
                    parent.text.push_str(t.as_ref());
                } else if !t.as_ref().bytes().all(|b| b.is_ascii_whitespace()) {
                    return Err(AdapterError::ProtocolRejected);
                }
            }
            Event::GeneralRef(reference) => {
                let parent = stack.last_mut().ok_or(AdapterError::ProtocolRejected)?;
                append_general_ref(&mut parent.text, reference.as_ref())?;
            }
            Event::Comment(_) => {}
            Event::Eof => {
                if !stack.is_empty() {
                    return Err(AdapterError::ProtocolRejected);
                }
                return root.ok_or(AdapterError::ProtocolRejected);
            }
            _ => return Err(AdapterError::ProtocolRejected),
        }
    }
}

fn classify_api_error_number(number: &str, mutation: bool) -> AdapterError {
    match number.trim() {
        "1010101" | "1010102" | "1011102" | "1011105" => AdapterError::AuthenticationRequired,
        "1010104" | "1011150" | "1017150" | "1030408" => AdapterError::Forbidden,
        "500000" => AdapterError::RateLimited {
            retry_after_seconds: 60,
        },
        "2019166" => AdapterError::NotFound,
        n if n.starts_with('5') => {
            if mutation {
                AdapterError::OutcomeUnknown
            } else {
                AdapterError::Unavailable
            }
        }
        _ => AdapterError::ProviderRejected,
    }
}

fn parse_command_response<'a>(
    root: &'a XmlNode,
    expected_command: &str,
    mutation: bool,
) -> Result<&'a XmlNode, AdapterError> {
    if !root.name.eq_ignore_ascii_case("ApiResponse") {
        return Err(AdapterError::ProtocolRejected);
    }
    let status = root.attr("Status").ok_or(AdapterError::ProtocolRejected)?;
    if status.eq_ignore_ascii_case("ERROR") {
        let first_code = root
            .child("Errors")
            .and_then(|errors| errors.children_named("Error").next())
            .and_then(|err| err.attr("Number"))
            .unwrap_or("");
        return Err(classify_api_error_number(first_code, mutation));
    }
    if !status.eq_ignore_ascii_case("OK") {
        return Err(AdapterError::ProtocolRejected);
    }
    let resp = root
        .child("CommandResponse")
        .ok_or(AdapterError::ProtocolRejected)?;
    if let Some(resp_type) = resp.attr("Type")
        && !resp_type.eq_ignore_ascii_case(expected_command)
    {
        return Err(AdapterError::ProtocolRejected);
    }
    Ok(resp)
}

/// Paginated accumulator for `namecheap.domains.getList`.
#[derive(Default)]
pub(super) struct DomainListScan {
    expected_total: Option<u32>,
    next_page: u32,
    seen_domains: BTreeSet<String>,
    items: Vec<RegistrarScanItem>,
}

impl DomainListScan {
    pub(super) fn new() -> Self {
        Self {
            expected_total: None,
            next_page: 1,
            seen_domains: BTreeSet::new(),
            items: Vec::new(),
        }
    }

    pub(super) const fn next_page(&self) -> u32 {
        self.next_page
    }

    /// Parses one page and returns `Ok(true)` when all items across pages have been collected.
    pub(super) fn accept_page(&mut self, bytes: &[u8]) -> Result<bool, AdapterError> {
        let root = parse_xml_root(bytes)?;
        let resp = parse_command_response(&root, "namecheap.domains.getList", false)?;
        let list_node = resp
            .child("DomainGetListResult")
            .ok_or(AdapterError::ProtocolRejected)?;
        let paging = resp.child("Paging").ok_or(AdapterError::ProtocolRejected)?;

        let total_items: u32 = paging
            .child("TotalItems")
            .ok_or(AdapterError::ProtocolRejected)?
            .text
            .trim()
            .parse()
            .map_err(|_| AdapterError::ProtocolRejected)?;
        let current_page: u32 = paging
            .child("CurrentPage")
            .ok_or(AdapterError::ProtocolRejected)?
            .text
            .trim()
            .parse()
            .map_err(|_| AdapterError::ProtocolRejected)?;
        if current_page != self.next_page {
            return Err(AdapterError::ProtocolRejected);
        }
        if let Some(expected) = self.expected_total {
            if expected != total_items {
                return Err(AdapterError::ProtocolRejected);
            }
        } else {
            self.expected_total = Some(total_items);
        }

        let mut page_count = 0usize;
        for dom in list_node.children_named("Domain") {
            let item = parse_domain_item(dom)?;
            if !self.seen_domains.insert(item.domain.clone()) {
                return Err(AdapterError::ProtocolRejected);
            }
            self.items.push(item);
            page_count += 1;
        }
        if total_items == 0 {
            return Ok(page_count == 0);
        }
        if page_count == 0 {
            return Err(AdapterError::ProtocolRejected);
        }
        let collected =
            u32::try_from(self.items.len()).map_err(|_| AdapterError::ProtocolRejected)?;
        if collected > total_items {
            return Err(AdapterError::ProtocolRejected);
        }
        if collected == total_items {
            return Ok(true);
        }
        self.next_page += 1;
        if self.next_page > MAX_DOMAIN_PAGES {
            return Err(AdapterError::ProtocolRejected);
        }
        Ok(false)
    }

    pub(super) fn into_items(mut self) -> Vec<RegistrarScanItem> {
        self.items.sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
        self.items
    }
}

fn parse_domain_item(node: &XmlNode) -> Result<RegistrarScanItem, AdapterError> {
    let raw_name = node.attr("Name").ok_or(AdapterError::ProtocolRejected)?;
    let domain = canonical_domain(raw_name)?;
    let id = node.attr("ID").unwrap_or("");
    let registered_on = node.attr("Created").map(parse_mmddyyyy_date).transpose()?;
    let expires_on = node.attr("Expires").map(parse_mmddyyyy_date).transpose()?;
    let is_expired = node
        .attr("IsExpired")
        .map(parse_bool)
        .transpose()?
        .unwrap_or(false);
    let registrar_lock = node.attr("IsLocked").map(parse_bool).transpose()?;
    let auto_renew = node.attr("AutoRenew").map(parse_bool).transpose()?;
    let version = version_token(&[
        id,
        &domain,
        expires_on.as_deref().unwrap_or(""),
        if is_expired { "expired" } else { "active" },
        auto_renew.map_or("", |v| if v { "1" } else { "0" }),
        registrar_lock.map_or("", |v| if v { "1" } else { "0" }),
    ]);
    Ok(RegistrarScanItem {
        domain,
        registrar_name: Some("namecheap".to_owned()),
        registered_on,
        expires_on,
        auto_renew,
        registrar_lock,
        authoritative_nameservers: Vec::new(),
        provider_version_token: version,
        is_active_registration: !is_expired,
    })
}

pub(super) fn parse_dns_nameservers(
    bytes: &[u8],
    expected_domain: &str,
) -> Result<Vec<String>, AdapterError> {
    let root = parse_xml_root(bytes)?;
    let resp = parse_command_response(&root, "namecheap.domains.dns.getList", false)?;
    let res = resp
        .child("DomainDNSGetListResult")
        .ok_or(AdapterError::ProtocolRejected)?;
    let dom = canonical_domain(res.attr("Domain").ok_or(AdapterError::ProtocolRejected)?)?;
    if dom != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    let raw_ns: Vec<String> = res
        .children_named("Nameserver")
        .map(|node| node.text.trim().to_owned())
        .collect();
    canonical_nameservers(&raw_ns)
}

pub(super) fn parse_set_custom_result(
    bytes: &[u8],
    expected_domain: &str,
) -> Result<(), AdapterError> {
    let root = parse_xml_root(bytes)?;
    let resp = parse_command_response(&root, "namecheap.domains.dns.setCustom", true)?;
    let res = resp
        .child("DomainDNSSetCustomResult")
        .ok_or(AdapterError::ProtocolRejected)?;
    let dom = canonical_domain(res.attr("Domain").ok_or(AdapterError::ProtocolRejected)?)?;
    if dom != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    let updated = parse_bool(res.attr("Updated").ok_or(AdapterError::ProtocolRejected)?)?;
    if !updated {
        return Err(AdapterError::ProviderRejected);
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct NamecheapHost {
    pub host_id: Option<String>,
    pub name: String,
    pub record_type: String,
    pub address: String,
    pub mx_pref: Option<u16>,
    pub ttl: u32,
    pub is_active: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct HostsSnapshot {
    pub email_type: Option<String>,
    pub is_using_our_dns: bool,
    pub hosts: Vec<NamecheapHost>,
}

pub(super) fn parse_hosts_result(
    bytes: &[u8],
    expected_domain: &str,
) -> Result<HostsSnapshot, AdapterError> {
    let root = parse_xml_root(bytes)?;
    let resp = parse_command_response(&root, "namecheap.domains.dns.getHosts", false)?;
    let res = resp
        .child("DomainDNSGetHostsResult")
        .ok_or(AdapterError::ProtocolRejected)?;
    let dom = canonical_domain(res.attr("Domain").ok_or(AdapterError::ProtocolRejected)?)?;
    if dom != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    let is_using_our_dns = res
        .attr("IsUsingOurDNS")
        .map(parse_bool)
        .transpose()?
        .unwrap_or(false);
    if !is_using_our_dns {
        return Err(AdapterError::ProviderRejected);
    }
    let email_type = res
        .attr("EmailType")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let mut hosts = Vec::new();
    for node in res.children_named("host") {
        let name = node
            .attr("Name")
            .ok_or(AdapterError::ProtocolRejected)?
            .to_owned();
        let record_type = node
            .attr("Type")
            .ok_or(AdapterError::ProtocolRejected)?
            .to_ascii_uppercase();
        let address = node
            .attr("Address")
            .ok_or(AdapterError::ProtocolRejected)?
            .to_owned();
        let mx_pref = node
            .attr("MXPref")
            .filter(|s| !s.is_empty())
            .map(|s| s.parse::<u16>().map_err(|_| AdapterError::ProtocolRejected))
            .transpose()?;
        let ttl: u32 = node
            .attr("TTL")
            .unwrap_or("1800")
            .parse()
            .map_err(|_| AdapterError::ProtocolRejected)?;
        let is_active = node.attr("IsActive").map(parse_bool).transpose()?;
        hosts.push(NamecheapHost {
            host_id: node.attr("HostId").map(str::to_owned),
            name,
            record_type,
            address,
            mx_pref,
            ttl,
            is_active,
        });
    }
    Ok(HostsSnapshot {
        email_type,
        is_using_our_dns,
        hosts,
    })
}

pub(super) fn project_host_records(
    domain: &str,
    snapshot: &HostsSnapshot,
) -> Vec<DnsRecordScanItem> {
    let mut out = Vec::new();
    for (idx, host) in snapshot.hosts.iter().enumerate() {
        if host.is_active == Some(false) {
            continue;
        }
        let owner_name_ascii = if host.name == "@" || host.name.is_empty() {
            domain.to_owned()
        } else {
            format!(
                "{}.{domain}",
                host.name.trim_end_matches('.').to_ascii_lowercase()
            )
        };
        let priority = matches!(host.record_type.as_str(), "MX" | "MXE")
            .then_some(host.mx_pref)
            .flatten()
            .map(i64::from);
        let record_key = host
            .host_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .map_or_else(|| format!("nc-{idx}"), str::to_owned);
        out.push(DnsRecordScanItem {
            record_key,
            record_type: host.record_type.clone(),
            owner_name_ascii,
            ttl_seconds: Some(i64::from(host.ttl)),
            priority,
            canonical_value: host.address.clone(),
            proxied: None,
        });
    }
    out
}

/// Plans a lossless `namecheap.domains.dns.setHosts` append of one TXT record.
///
/// Returns `Ok(None)` if the exact active TXT record already exists (idempotent no-op).
/// Fails closed with [`AdapterError::ProviderRejected`] if `!is_using_our_dns`, any host is
/// inactive, any existing host type is outside [`LOSSLESS_HOST_TYPES`], or count >= 799.
pub(super) fn plan_set_hosts_append_txt(
    domain: &str,
    snapshot: &HostsSnapshot,
    rel_owner: &str,
    txt_value: &str,
) -> Result<Option<Vec<(String, String)>>, AdapterError> {
    if txt_value.is_empty()
        || txt_value.len() > MAX_TXT_VALUE_BYTES
        || txt_value.bytes().any(|b| b.is_ascii_control())
    {
        return Err(AdapterError::InputRejected);
    }
    if !snapshot.is_using_our_dns {
        return Err(AdapterError::ProviderRejected);
    }
    if snapshot.hosts.iter().any(|h| {
        h.record_type == "TXT"
            && h.is_active != Some(false)
            && h.name.eq_ignore_ascii_case(rel_owner)
            && h.address == txt_value
    }) {
        return Ok(None);
    }
    if snapshot.hosts.len() >= MAX_HOSTS_FOR_WRITE {
        return Err(AdapterError::ProviderRejected);
    }
    for host in &snapshot.hosts {
        if host.is_active == Some(false)
            || !LOSSLESS_HOST_TYPES.contains(&host.record_type.as_str())
        {
            return Err(AdapterError::ProviderRejected);
        }
    }

    let (sld, tld) = split_namecheap_sld_tld(domain)?;
    let mut params = vec![
        ("SLD".to_owned(), sld.to_owned()),
        ("TLD".to_owned(), tld.to_owned()),
    ];
    if let Some(email_type) = snapshot.email_type.as_deref()
        && !email_type.is_empty()
    {
        params.push(("EmailType".to_owned(), email_type.to_owned()));
    }
    for (idx, host) in snapshot.hosts.iter().enumerate() {
        let n = idx + 1;
        params.push((format!("HostName{n}"), host.name.clone()));
        params.push((format!("RecordType{n}"), host.record_type.clone()));
        params.push((format!("Address{n}"), host.address.clone()));
        params.push((format!("TTL{n}"), host.ttl.to_string()));
        if matches!(host.record_type.as_str(), "MX" | "MXE")
            && let Some(pref) = host.mx_pref
        {
            params.push((format!("MXPref{n}"), pref.to_string()));
        }
    }
    let next = snapshot.hosts.len() + 1;
    params.push((format!("HostName{next}"), rel_owner.to_owned()));
    params.push((format!("RecordType{next}"), "TXT".to_owned()));
    params.push((format!("Address{next}"), txt_value.to_owned()));
    params.push((format!("TTL{next}"), "1800".to_owned()));
    Ok(Some(params))
}

pub(super) fn parse_set_hosts_result(
    bytes: &[u8],
    expected_domain: &str,
) -> Result<(), AdapterError> {
    let root = parse_xml_root(bytes)?;
    let resp = parse_command_response(&root, "namecheap.domains.dns.setHosts", true)?;
    let res = resp
        .child("DomainDNSSetHostsResult")
        .ok_or(AdapterError::ProtocolRejected)?;
    let dom = canonical_domain(res.attr("Domain").ok_or(AdapterError::ProtocolRejected)?)?;
    if dom != expected_domain {
        return Err(AdapterError::ProtocolRejected);
    }
    let ok = parse_bool(
        res.attr("IsSuccess")
            .ok_or(AdapterError::ProtocolRejected)?,
    )?;
    if !ok {
        return Err(AdapterError::ProviderRejected);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_single_and_multi_label_tlds_and_rejects_ambiguous_names() {
        assert_eq!(
            split_namecheap_sld_tld("example.com").unwrap(),
            ("example", "com")
        );
        assert_eq!(
            split_namecheap_sld_tld("shop.co.uk").unwrap(),
            ("shop", "co.uk")
        );
        assert_eq!(
            split_namecheap_sld_tld("brand.com.cn").unwrap(),
            ("brand", "com.cn")
        );
        assert_eq!(
            split_namecheap_sld_tld("sub.example.com"),
            Err(AdapterError::InputRejected)
        );
        assert_eq!(
            split_namecheap_sld_tld("a.b.co.uk"),
            Err(AdapterError::InputRejected)
        );
    }

    #[test]
    fn validates_mmddyyyy_dates_and_rejects_impossible_calendar_values() {
        assert_eq!(parse_mmddyyyy_date("02/28/2027").unwrap(), "2027-02-28");
        assert_eq!(parse_mmddyyyy_date("02/29/2028").unwrap(), "2028-02-29");
        assert!(parse_mmddyyyy_date("02/29/2027").is_err());
        assert!(parse_mmddyyyy_date("2027-02-28").is_err());
    }

    #[test]
    fn rejects_doctype_and_maps_documented_error_numbers() {
        let doctype = br#"<!DOCTYPE ApiResponse [<!ENTITY x "y">]><ApiResponse Status="OK"/>"#;
        assert_eq!(
            parse_xml_root(doctype).unwrap_err(),
            AdapterError::ProtocolRejected
        );

        let err_xml = |code: &str| {
            format!(
                r#"<?xml version="1.0" encoding="utf-8"?><ApiResponse Status="ERROR"><Errors><Error Number="{code}">msg</Error></Errors></ApiResponse>"#
            )
        };
        assert_eq!(
            parse_dns_nameservers(err_xml("1011102").as_bytes(), "a.com").unwrap_err(),
            AdapterError::AuthenticationRequired
        );
        assert_eq!(
            parse_dns_nameservers(err_xml("1011150").as_bytes(), "a.com").unwrap_err(),
            AdapterError::Forbidden
        );
        assert_eq!(
            parse_dns_nameservers(err_xml("2019166").as_bytes(), "a.com").unwrap_err(),
            AdapterError::NotFound
        );
        assert_eq!(
            parse_dns_nameservers(err_xml("2030288").as_bytes(), "a.com").unwrap_err(),
            AdapterError::ProviderRejected
        );
        assert_eq!(
            parse_dns_nameservers(err_xml("500000").as_bytes(), "a.com").unwrap_err(),
            AdapterError::RateLimited {
                retry_after_seconds: 60
            }
        );
        assert_eq!(
            parse_set_hosts_result(err_xml("500999").as_bytes(), "a.com").unwrap_err(),
            AdapterError::OutcomeUnknown
        );
    }

    #[test]
    fn domain_list_scan_enforces_pagination_and_uniqueness() {
        let page1 = br#"<ApiResponse Status="OK"><Errors /><RequestedCommand>namecheap.domains.getlist</RequestedCommand><CommandResponse Type="namecheap.domains.getList"><DomainGetListResult><Domain ID="1" Name="b.com" Created="01/02/2025" Expires="01/02/2027" IsExpired="false" IsLocked="true" AutoRenew="true" /></DomainGetListResult><Paging><TotalItems>2</TotalItems><CurrentPage>1</CurrentPage><PageSize>1</PageSize></Paging></CommandResponse></ApiResponse>"#;
        let page2 = br#"<ApiResponse Status="OK"><Errors /><CommandResponse Type="namecheap.domains.getList"><DomainGetListResult><Domain ID="2" Name="a.com" Created="03/04/2025" Expires="03/04/2028" IsExpired="true" IsLocked="false" AutoRenew="false" /></DomainGetListResult><Paging><TotalItems>2</TotalItems><CurrentPage>2</CurrentPage><PageSize>1</PageSize></Paging></CommandResponse></ApiResponse>"#;
        let mut scan = DomainListScan::new();
        assert!(!scan.accept_page(page1).unwrap());
        assert!(scan.accept_page(page2).unwrap());
        let items = scan.into_items();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].domain, "a.com");
        assert!(!items[0].is_active_registration);
        assert_eq!(items[1].domain, "b.com");
        assert_eq!(items[1].registrar_lock, Some(true));

        let mut dup = DomainListScan::new();
        assert!(!dup.accept_page(page1).unwrap());
        let dup_p2 = br#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.getList"><DomainGetListResult><Domain ID="1" Name="b.com" /></DomainGetListResult><Paging><TotalItems>2</TotalItems><CurrentPage>2</CurrentPage><PageSize>1</PageSize></Paging></CommandResponse></ApiResponse>"#;
        assert_eq!(
            dup.accept_page(dup_p2).unwrap_err(),
            AdapterError::ProtocolRejected
        );
    }

    #[test]
    fn set_hosts_planner_preserves_records_is_idempotent_and_fails_closed() {
        let xml = br#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.getHosts"><DomainDNSGetHostsResult Domain="example.com" EmailType="MX" IsUsingOurDNS="true"><host HostId="1" Name="@" Type="A" Address="192.0.2.1" MXPref="10" TTL="1800" IsActive="true" /><host HostId="2" Name="@" Type="MX" Address="mail.example.com." MXPref="20" TTL="1800" IsActive="true" /><host HostId="3" Name="_existing" Type="TXT" Address="already=here" MXPref="10" TTL="1800" IsActive="true" /></DomainDNSGetHostsResult></CommandResponse></ApiResponse>"#;
        let snap = parse_hosts_result(xml, "example.com").unwrap();
        assert_eq!(
            plan_set_hosts_append_txt("example.com", &snap, "_existing", "already=here").unwrap(),
            None
        );
        let planned = plan_set_hosts_append_txt("example.com", &snap, "_spaceship", "tok=123")
            .unwrap()
            .unwrap();
        assert!(planned.iter().any(|(k, v)| k == "EmailType" && v == "MX"));
        assert!(planned.iter().any(|(k, v)| k == "MXPref2" && v == "20"));
        assert!(
            planned
                .iter()
                .any(|(k, v)| k == "HostName4" && v == "_spaceship")
        );
        assert!(
            planned
                .iter()
                .any(|(k, v)| k == "Address4" && v == "tok=123")
        );

        let mut inactive = snap.clone();
        inactive.hosts[0].is_active = Some(false);
        assert_eq!(
            plan_set_hosts_append_txt("example.com", &inactive, "_spaceship", "tok=123")
                .unwrap_err(),
            AdapterError::ProviderRejected
        );

        let mut srv = snap;
        srv.hosts[0].record_type = "SRV".to_owned();
        assert_eq!(
            plan_set_hosts_append_txt("example.com", &srv, "_spaceship", "tok=123").unwrap_err(),
            AdapterError::ProviderRejected
        );
    }
}
