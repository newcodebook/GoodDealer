use super::{AliyunError, AliyunRegistration, MAX_REGISTRATIONS, PAGE_SIZE};
use serde::{Deserialize, Deserializer};
use std::collections::BTreeSet;
use time::OffsetDateTime;
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct InventoryScan {
    pages_read: usize,
    snapshot: Option<PageShape>,
    requests: BTreeSet<String>,
    names: BTreeSet<String>,
    registrations: Vec<AliyunRegistration>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
struct PageShape {
    total: usize,
    page_size: usize,
    page_count: usize,
    first_page_echo: usize,
}

impl InventoryScan {
    pub(super) const fn next_page(&self) -> usize {
        self.pages_read + 1
    }

    #[expect(
        clippy::too_many_lines,
        reason = "each page is checked against the whole scan before any registration is retained"
    )]
    pub(super) fn accept(&mut self, body: &[u8]) -> Result<bool, AliyunError> {
        let invalid = AliyunError::ProtocolRejected;
        // The official request example starts at one. The response example echoes zero on
        // the first page. Pin the returned convention for the entire scan.
        let page: ScanPageWire = serde_json::from_slice(body).map_err(|error| {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::aliyun] QueryDomainList wire mismatch classify={:?} line={} col={} len={}",
                error.classify(),
                error.line(),
                error.column(),
                body.len()
            );
            #[cfg(not(debug_assertions))]
            let _ = error;
            invalid
        })?;
        let first_page_echo = self
            .snapshot
            .map_or(page.current_page_num, |s| s.first_page_echo);
        let shape = PageShape {
            total: page.total_item_num,
            page_size: page.page_size,
            page_count: page.total_page_num,
            first_page_echo,
        };
        let entries = page.data.map(|d| d.domain).unwrap_or_default();
        if first_page_echo > 1
            || shape.total > MAX_REGISTRATIONS
            || self.snapshot.is_some_and(|initial| initial != shape)
            || !bounded_request_id(&page.request_id)
            || !self.requests.insert(page.request_id.to_ascii_lowercase())
        {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::aliyun] QueryDomainList header mismatch echo={} total={} page_size={} total_page={} current_page={}",
                first_page_echo,
                shape.total,
                shape.page_size,
                shape.page_count,
                page.current_page_num
            );
            return Err(invalid);
        }
        if shape.total == 0 {
            if self.pages_read != 0
                || shape.page_size > PAGE_SIZE
                || shape.page_count > 1
                || page.pre_page
                || page.next_page
                || !entries.is_empty()
            {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[gooddealer::aliyun] QueryDomainList empty scan mismatch page_size={} page_count={} pre={} next={} len={}",
                    shape.page_size,
                    shape.page_count,
                    page.pre_page,
                    page.next_page,
                    entries.len()
                );
                return Err(invalid);
            }
            self.snapshot = Some(shape);
            self.pages_read += 1;
            return Ok(true);
        }
        if !(1..=PAGE_SIZE).contains(&shape.page_size)
            || page.current_page_num != self.pages_read + first_page_echo
        {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::aliyun] QueryDomainList pagination mismatch page_size={} current_page={} expected={}",
                shape.page_size,
                page.current_page_num,
                self.pages_read + first_page_echo
            );
            return Err(invalid);
        }
        let calculated = shape.total.div_ceil(shape.page_size);
        let exact_count = calculated == shape.page_count;
        let ordinal = self.next_page();
        let more = ordinal < shape.page_count;
        let received = self.registrations.len();
        if !exact_count
            || ordinal > shape.page_count.max(1)
            || page.pre_page != (ordinal > 1)
            || page.next_page != more
            || received > shape.total
            || entries.len() != (shape.total - received).min(shape.page_size)
        {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::aliyun] QueryDomainList page mismatch ordinal={} calc={} page_count={} pre={} next={} entries={} received={} total={}",
                ordinal,
                calculated,
                shape.page_count,
                page.pre_page,
                page.next_page,
                entries.len(),
                received,
                shape.total
            );
            return Err(invalid);
        }
        self.snapshot = Some(shape);
        self.pages_read += 1;
        for domain in entries {
            let fact = domain.project()?;
            if !self.names.insert(fact.domain.clone()) {
                #[cfg(debug_assertions)]
                eprintln!("[gooddealer::aliyun] QueryDomainList duplicate domain rejected");
                return Err(invalid);
            }
            self.registrations.push(fact);
        }
        Ok(!more)
    }

    pub(super) fn into_registrations(mut self) -> Vec<AliyunRegistration> {
        self.registrations
            .sort_unstable_by(|a, b| a.domain.cmp(&b.domain));
        self.registrations
    }
}

fn bounded_request_id(value: &str) -> bool {
    (1..=128).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_graphic())
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct ScanPageWire {
    pre_page: bool,
    current_page_num: usize,
    request_id: String,
    page_size: usize,
    total_page_num: usize,
    #[serde(default)]
    data: Option<Domains>,
    total_item_num: usize,
    next_page: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Domains {
    #[serde(default)]
    domain: Vec<RegistrationWire>,
}

/// Extra Native-only Aliyun fields (`Tag`, `DnsList`, `DomainAuditStatus`, `PunyCode`, etc.)
/// are ignored and never leave this boundary.
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RegistrationWire {
    domain_name: String,
    registration_date_long: i64,
    expiration_date_long: i64,
    domain_status: CatalogCode,
    expiration_date_status: CatalogCode,
    #[serde(default)]
    auto_renew_enabled: Option<bool>,
}

impl RegistrationWire {
    fn project(self) -> Result<AliyunRegistration, AliyunError> {
        let invalid = AliyunError::ProtocolRejected;
        let domain = canonical_domain(&self.domain_name).ok_or_else(|| {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::aliyun] QueryDomainList invalid domain name");
            invalid
        })?;
        let registered = date(self.registration_date_long).ok_or_else(|| {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::aliyun] QueryDomainList invalid RegistrationDateLong");
            invalid
        })?;
        let expires = date(self.expiration_date_long).ok_or_else(|| {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::aliyun] QueryDomainList invalid ExpirationDateLong");
            invalid
        })?;
        let domain_status = self.domain_status.value();
        let expiration_status = self.expiration_date_status.value();
        let active = match (domain_status, expiration_status) {
            (Some(1 | 3), Some(1)) => true,
            (Some(2), Some(1)) | (Some(1..=3), Some(2)) => false,
            _ => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[gooddealer::aliyun] QueryDomainList rejected status domain_status={domain_status:?} expiration_status={expiration_status:?}"
                );
                return Err(invalid);
            }
        };
        if expires < registered {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::aliyun] QueryDomainList expiration < registration");
            return Err(invalid);
        }
        Ok(AliyunRegistration {
            domain,
            registered_on: registered.date().to_string(),
            expires_on: expires.date().to_string(),
            auto_renew: self.auto_renew_enabled,
            active,
        })
    }
}

fn date(milliseconds: i64) -> Option<OffsetDateTime> {
    let date =
        OffsetDateTime::from_unix_timestamp_nanos(i128::from(milliseconds) * 1_000_000).ok()?;
    (1..=9999).contains(&date.year()).then_some(date)
}

fn canonical_domain(value: &str) -> Option<String> {
    if value.len() > 1024
        || value.contains(['%', '/', '\\', '@', '?', '#', ':'])
        || value
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return None;
    }
    let url::Host::Domain(name) = url::Host::parse(value).ok()? else {
        return None;
    };
    if name.len() > 253
        || !name.contains('.')
        || !name.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return None;
    }
    Some(name)
}

// The SDK declares string codes and the official sample includes JSON numbers.
#[derive(Deserialize)]
#[serde(untagged)]
enum CatalogCode {
    Number(u64),
    Text(NativeText),
}

impl CatalogCode {
    fn value(&self) -> Option<u64> {
        match self {
            Self::Number(code) => Some(*code),
            Self::Text(code)
                if (1..=10).contains(&code.0.len())
                    && code.0.bytes().all(|byte| byte.is_ascii_digit()) =>
            {
                code.0.parse().ok()
            }
            Self::Text(_) => None,
        }
    }
}

struct NativeText(Zeroizing<String>);

impl<'de> Deserialize<'de> for NativeText {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Zeroizing::new(String::deserialize(deserializer)?);
        if value.len() > 4096 || value.contains('\0') {
            return Err(serde::de::Error::custom("invalid Alibaba Cloud text field"));
        }
        Ok(Self(value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn entry(name: &str) -> Value {
        json!({
            "DomainName": name,
            "RegistrationDateLong": 1_704_067_200_000_i64,
            "ExpirationDateLong": 1_830_297_600_000_i64,
            "DomainStatus": "3",
            "ExpirationDateStatus": 1,
            "AutoRenewEnabled": false,
            "Registrar": "Alibaba Cloud",
            "Tag": {"Tag": [{"Key": "private-note", "Value": "Native only"}]},
            "DnsList": {"DnsList": ["example-dns.test"]},
            "Ccompany": "Native only",
        })
    }

    fn page(index: usize, zero_based: bool, entries: &Value) -> Value {
        json!({
            "PrePage": index > 1,
            "CurrentPageNum": if zero_based { index - 1 } else { index },
            "RequestId": format!("00000000-0000-0000-0000-{index:012x}"),
            "PageSize": 1, "TotalPageNum": 2, "TotalItemNum": 2,
            "NextPage": index == 1,
            "Data": {"Domain": entries},
        })
    }

    fn accept(scan: &mut InventoryScan, payload: &Value) -> Result<bool, AliyunError> {
        scan.accept(&serde_json::to_vec(payload).unwrap())
    }

    #[test]
    fn complete_pages_validate_both_documented_echo_shapes_and_project_only_registrations() {
        for zero_based in [false, true] {
            let mut scan = InventoryScan::default();
            let first = page(1, zero_based, &json!([entry("BÜCHER.Test")]));
            assert_eq!(accept(&mut scan, &first), Ok(false));
            let mut expired = entry("other.test");
            expired["ExpirationDateStatus"] = json!("2");
            expired.as_object_mut().unwrap().remove("AutoRenewEnabled");
            assert_eq!(
                accept(&mut scan, &page(2, zero_based, &json!([expired]))),
                Ok(true)
            );
            let facts = scan.into_registrations();
            assert_eq!(facts[0].domain, "other.test");
            assert!(!facts[0].active);
            assert_eq!(facts[0].auto_renew, None);
            assert_eq!(facts[1].domain, "xn--bcher-kva.test");
            assert!(facts[1].active);
            assert_eq!(facts[1].auto_renew, Some(false));
            assert_eq!(facts[1].registered_on, "2024-01-01");
        }
    }

    #[test]
    fn inconsistent_page_or_duplicate_domain_never_completes() {
        let first = page(1, false, &json!([entry("example.test")]));
        let next = page(2, false, &json!([entry("other.test")]));
        for (field, invalid) in [
            ("TotalItemNum", json!(3)),
            ("CurrentPageNum", json!(1)),
            ("PrePage", json!(false)),
            ("RequestId", first["RequestId"].clone()),
            ("NextPage", json!(true)),
            ("Data", json!({"Domain": [entry("EXAMPLE.test")]})),
            ("Data", json!({"Domain": []})),
            ("Data", json!({"Domain": [entry("https://other.test")]})),
        ] {
            let mut scan = InventoryScan::default();
            assert_eq!(accept(&mut scan, &first), Ok(false));
            let mut bad = next.clone();
            bad[field] = invalid;
            assert_eq!(
                accept(&mut scan, &bad),
                Err(AliyunError::ProtocolRejected),
                "{field}"
            );
        }
    }

    #[test]
    fn duplicate_wire_keys_and_invalid_status_fail_closed() {
        let raw = page(1, false, &json!([entry("example.test")])).to_string();
        let raw = raw.replacen("\"PrePage\":false", "\"PrePage\":true,\"PrePage\":false", 1);
        assert_eq!(
            InventoryScan::default().accept(raw.as_bytes()),
            Err(AliyunError::ProtocolRejected)
        );
        let mut domain = entry("example.test");
        domain["DomainStatus"] = json!(4);
        assert_eq!(
            accept(
                &mut InventoryScan::default(),
                &page(1, false, &json!([domain]))
            ),
            Err(AliyunError::ProtocolRejected)
        );
    }

    #[test]
    fn accepts_empty_account_empty_wrappers_redemption_status_and_additive_fields() {
        let empty = json!({
            "PrePage": false,
            "CurrentPageNum": 1,
            "RequestId": "req-empty-1",
            "PageSize": 0,
            "TotalPageNum": 0,
            "Data": {},
            "TotalItemNum": 0,
            "NextPage": false
        });
        assert_eq!(accept(&mut InventoryScan::default(), &empty), Ok(true));

        let mut row = entry("example.test");
        row["Tag"] = json!({});
        row["DnsList"] = json!({"Dns": ["ns1.alidns.com"]});
        row["DomainAuditStatus"] = json!("");
        row["PunyCode"] = json!("example.test");
        row["LongTerm"] = json!(false);
        row["DomainStatus"] = json!("2");
        row["ExpirationDateStatus"] = json!("1");
        let page = json!({
            "PrePage": false,
            "CurrentPageNum": 1,
            "RequestId": "req-redemption-1",
            "PageSize": 50,
            "TotalPageNum": 1,
            "TotalItemNum": 1,
            "NextPage": false,
            "Data": {"Domain": [row]}
        });
        let mut scan = InventoryScan::default();
        assert_eq!(accept(&mut scan, &page), Ok(true));
        let rows = scan.into_registrations();
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].active);
    }

    /// `ExpirationDateLong` is epoch milliseconds; the stored expiry is its UTC date even where the
    /// account's local date (for example UTC+8) is already the next day.
    #[test]
    fn expiry_is_the_utc_date_of_the_epoch_instant() {
        // 2027-06-11T23:30:00Z, which is 2027-06-12 in Beijing.
        let expires = date(1_812_756_600_000).unwrap();
        assert_eq!(expires.date().to_string(), "2027-06-11");
    }
}
