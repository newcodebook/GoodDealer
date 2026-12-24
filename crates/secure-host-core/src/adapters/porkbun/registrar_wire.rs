use std::collections::BTreeSet;

use serde::Deserialize;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use url::Host;

use super::{
    MAX_DOMAINS, PAGE_SIZE, PorkbunError, PorkbunRegistration, PorkbunRegistrationStanding,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListPage {
    status: String,
    #[serde(default)]
    count: Option<u64>,
    #[serde(default)]
    request_id: Option<String>,
    domains: Vec<DomainWire>,
}

#[derive(Clone, Copy)]
struct BinaryFlag(bool);

impl<'de> serde::Deserialize<'de> for BinaryFlag {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl serde::de::Visitor<'_> for Visitor {
            type Value = BinaryFlag;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("0, 1, \"0\", \"1\", or boolean")
            }

            fn visit_bool<E: serde::de::Error>(self, value: bool) -> Result<Self::Value, E> {
                Ok(BinaryFlag(value))
            }

            fn visit_u64<E: serde::de::Error>(self, value: u64) -> Result<Self::Value, E> {
                match value {
                    0 => Ok(BinaryFlag(false)),
                    1 => Ok(BinaryFlag(true)),
                    _ => Err(E::custom("expected binary flag 0 or 1")),
                }
            }

            fn visit_i64<E: serde::de::Error>(self, value: i64) -> Result<Self::Value, E> {
                match value {
                    0 => Ok(BinaryFlag(false)),
                    1 => Ok(BinaryFlag(true)),
                    _ => Err(E::custom("expected binary flag 0 or 1")),
                }
            }

            fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
                match value {
                    "0" => Ok(BinaryFlag(false)),
                    "1" => Ok(BinaryFlag(true)),
                    _ => Err(E::custom("expected binary flag \"0\" or \"1\"")),
                }
            }
        }
        deserializer.deserialize_any(Visitor)
    }
}

struct LabelId;

impl<'de> serde::Deserialize<'de> for LabelId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl serde::de::Visitor<'_> for Visitor {
            type Value = LabelId;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("string or integer label id")
            }

            fn visit_u64<E: serde::de::Error>(self, _value: u64) -> Result<Self::Value, E> {
                Ok(LabelId)
            }

            fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
                if value.len() <= 64 {
                    Ok(LabelId)
                } else {
                    Err(E::custom("label id exceeds length bound"))
                }
            }
        }
        deserializer.deserialize_any(Visitor)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PorkbunLabelWire {
    id: LabelId,
    title: String,
    color: String,
}

/// Additive documented v3 metadata fields (`requestId`, `labels`) are explicitly declared and
/// discarded inside Native; unknown fields fail closed.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DomainWire {
    domain: String,
    status: String,
    #[serde(default)]
    tld: Option<String>,
    create_date: String,
    #[serde(default)]
    added_date: Option<String>,
    #[serde(default)]
    expire_date: Option<String>,
    security_lock: BinaryFlag,
    #[serde(default)]
    whois_privacy: Option<BinaryFlag>,
    auto_renew: BinaryFlag,
    #[serde(default)]
    api_access: Option<BinaryFlag>,
    #[serde(default)]
    not_local: Option<BinaryFlag>,
    #[serde(default)]
    labels: Option<Vec<PorkbunLabelWire>>,
}

#[derive(Default)]
pub(super) struct InventoryScan {
    domains: BTreeSet<String>,
    registrations: Vec<PorkbunRegistration>,
}

impl InventoryScan {
    /// Accepts one offset page and reports whether another page must be read. Only a page
    /// shorter than the documented 1000-domain chunk is terminal; a full page is followed by
    /// the next offset, which may legitimately be empty.
    pub(super) fn accept(&mut self, body: &[u8]) -> Result<bool, PorkbunError> {
        let invalid = PorkbunError::ProtocolRejected;
        let page: ListPage = serde_json::from_slice(body).map_err(|error| {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::porkbun] listAll wire mismatch classify={:?} line={} col={} len={}",
                error.classify(),
                error.line(),
                error.column(),
                body.len()
            );
            #[cfg(not(debug_assertions))]
            let _ = error;
            invalid
        })?;
        let _ = &page.request_id;
        if page.status != "SUCCESS"
            || page.domains.len() > PAGE_SIZE
            || page.domains.len() > MAX_DOMAINS - self.registrations.len()
            || page
                .count
                .is_some_and(|count| usize::try_from(count) != Ok(page.domains.len()))
        {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::porkbun] listAll envelope invalid status_ok={} domains_len={} count_present={}",
                page.status == "SUCCESS",
                page.domains.len(),
                page.count.is_some()
            );
            return Err(invalid);
        }
        let more = page.domains.len() == PAGE_SIZE;
        for row in page.domains {
            let domain = row.domain.to_ascii_lowercase();
            let projected = row.project()?;
            if !self.domains.insert(domain) {
                #[cfg(debug_assertions)]
                eprintln!("[gooddealer::porkbun] listAll duplicate domain rejected");
                return Err(invalid);
            }
            if let Some(item) = projected {
                self.registrations.push(item);
            }
        }
        // At the cap a full page still needs the terminal empty page; any further domain then
        // fails the capacity check above instead of being silently dropped.
        Ok(more)
    }

    pub(super) fn into_registrations(self) -> Vec<PorkbunRegistration> {
        self.registrations
    }
}

impl DomainWire {
    fn project(self) -> Result<Option<PorkbunRegistration>, PorkbunError> {
        let invalid = PorkbunError::ProtocolRejected;
        let _ = (
            self.whois_privacy,
            self.labels
                .as_ref()
                .map(|items| items.iter().for_each(|l| _ = (&l.id, &l.title, &l.color))),
        );
        let domain = self.domain.to_ascii_lowercase();
        let status = self.status.trim();
        let status_upper = status.to_ascii_uppercase();
        if status.is_empty()
            || status.len() > 64
            || !status
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b' '))
        {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::porkbun] listAll domain invalid status shape");
            return Err(invalid);
        }
        let not_local = self.not_local.is_some_and(|flag| flag.0);
        // `notLocal: 1` marks external/transferred-out domains that Porkbun does not register.
        // Downgrade them to `Inactive` (`evidence_status='unknown'`) so they never collide with
        // the gaining registrar in `registrar_inventory_read_facts`, while keeping valid-date
        // rows linked in the scan so Porkbun DNS observation still works for external NS zones.
        let standing = if not_local {
            PorkbunRegistrationStanding::Inactive
        } else if status_upper == "ACTIVE" {
            PorkbunRegistrationStanding::Active
        } else if status_upper == "PENDING" || status_upper.starts_with("PENDING") {
            PorkbunRegistrationStanding::Pending
        } else {
            PorkbunRegistrationStanding::Inactive
        };
        if !valid_hostname(&domain)
            || self
                .tld
                .as_deref()
                .filter(|tld| !tld.is_empty())
                .is_some_and(|tld| !domain.ends_with(&format!(".{}", tld.to_ascii_lowercase())))
            || self
                .added_date
                .as_deref()
                .filter(|value| !value.is_empty())
                .is_some_and(|value| date(value).is_none())
        {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::porkbun] listAll domain rejected host_ok={}",
                valid_hostname(&domain)
            );
            return Err(invalid);
        }
        let registered_on = date(&self.create_date);
        let expires_on = self
            .expire_date
            .as_deref()
            .filter(|value| !value.is_empty())
            .map(date);
        if not_local && (registered_on.is_none() || matches!(expires_on, None | Some(None))) {
            #[cfg(debug_assertions)]
            eprintln!(
                "[gooddealer::porkbun] skipping external notLocal domain without registrar dates"
            );
            return Ok(None);
        }
        let registered_on = registered_on.ok_or_else(|| {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::porkbun] listAll domain invalid createDate");
            invalid
        })?;
        let expires_on = match expires_on {
            Some(Some(expiry)) => Some(expiry),
            Some(None) => {
                #[cfg(debug_assertions)]
                eprintln!("[gooddealer::porkbun] listAll domain invalid expireDate");
                return Err(invalid);
            }
            None if standing == PorkbunRegistrationStanding::Pending => None,
            None => {
                #[cfg(debug_assertions)]
                eprintln!("[gooddealer::porkbun] listAll domain missing expireDate");
                return Err(invalid);
            }
        };
        if expires_on
            .as_ref()
            .is_some_and(|expiry| expiry < &registered_on)
        {
            #[cfg(debug_assertions)]
            eprintln!("[gooddealer::porkbun] listAll domain createDate > expireDate");
            return Err(invalid);
        }
        Ok(Some(PorkbunRegistration {
            domain,
            registered_on,
            expires_on,
            auto_renew: self.auto_renew.0,
            transfer_locked: self.security_lock.0,
            api_access: self.api_access.is_some_and(|flag| flag.0),
            standing,
        }))
    }
}

fn valid_hostname(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        })
        && matches!(Host::parse(value), Ok(Host::Domain(ascii)) if ascii == value)
}

/// Porkbun dates are UTC `YYYY-MM-DD HH:MM:SS` (or RFC3339 UTC `...Z`). Offsets and date-only strings are refused.
fn date(value: &str) -> Option<String> {
    if !value.is_ascii() {
        return None;
    }
    let bytes = value.as_bytes();
    let utc = if bytes.len() == 19 && bytes[10] == b' ' {
        let rfc3339 = format!("{}T{}Z", &value[..10], &value[11..]);
        OffsetDateTime::parse(&rfc3339, &Rfc3339).ok()?
    } else if bytes.len() >= 20 && bytes[10] == b'T' && bytes.ends_with(b"Z") {
        OffsetDateTime::parse(value, &Rfc3339).ok()?
    } else {
        return None;
    };
    (1..=9999)
        .contains(&utc.year())
        .then(|| utc.date().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn item(domain: &str) -> Value {
        json!({
            "domain": domain, "status": "ACTIVE", "tld": "com",
            "createDate": "2021-01-15 10:00:00", "addedDate": "2026-10-16 07:06:17",
            "expireDate": "2027-01-15 10:00:00", "securityLock": 1, "whoisPrivacy": 1,
            "autoRenew": 0, "apiAccess": 1, "notLocal": 0
        })
    }

    fn page(items: &[Value]) -> Vec<u8> {
        serde_json::to_vec(&json!({"status":"SUCCESS","count":items.len(),"domains":items}))
            .unwrap()
    }

    #[test]
    fn projects_documented_fields_and_stops_only_on_a_short_page() {
        let mut scan = InventoryScan::default();
        let full: Vec<Value> = (0..PAGE_SIZE).map(|n| item(&format!("d{n}.com"))).collect();
        assert!(scan.accept(&page(&full)).unwrap());
        let mut last: Value = serde_json::from_slice(&page(&[item("Example.COM")])).unwrap();
        last.as_object_mut().unwrap().remove("count");
        assert!(!scan.accept(&serde_json::to_vec(&last).unwrap()).unwrap());
        let rows = scan.into_registrations();
        assert_eq!(rows.len(), PAGE_SIZE + 1);
        let row = &rows[PAGE_SIZE];
        assert_eq!(row.domain, "example.com");
        assert_eq!(
            (row.registered_on.as_str(), row.expires_on.as_deref()),
            ("2021-01-15", Some("2027-01-15"))
        );
        assert!(
            row.transfer_locked
                && !row.auto_renew
                && row.api_access
                && row.standing == PorkbunRegistrationStanding::Active
        );
        let mut empty = InventoryScan::default();
        assert!(
            !empty
                .accept(br#"{"status":"SUCCESS","domains":[]}"#)
                .unwrap()
        );

        let v3123_page = json!({
            "status": "SUCCESS",
            "count": 5,
            "requestId": "req-3123-id",
            "domains": [
                {
                    "domain": "strflag.com",
                    "status": "ACTIVE",
                    "tld": "com",
                    "createDate": "2021-01-15T10:00:00Z",
                    "expireDate": "2027-01-15 10:00:00",
                    "securityLock": "1",
                    "whoisPrivacy": "0",
                    "autoRenew": "0",
                    "notLocal": "0",
                    "labels": [{"id": "1", "title": "ignored", "color": "red"}]
                },
                {
                    "domain": "expired-one.com",
                    "status": "EXPIRED",
                    "createDate": "2021-01-15 10:00:00",
                    "expireDate": "2024-01-15 10:00:00",
                    "securityLock": 0,
                    "autoRenew": 0
                },
                {
                    "domain": "pending-one.com",
                    "status": "PENDING_TRANSFER",
                    "createDate": "2025-01-15 10:00:00",
                    "expireDate": null,
                    "securityLock": 1,
                    "autoRenew": 1,
                    "apiAccess": null
                },
                {
                    "domain": "external-dns.com",
                    "status": "ACTIVE",
                    "createDate": "0000-00-00 00:00:00",
                    "expireDate": "0000-00-00 00:00:00",
                    "securityLock": 0,
                    "autoRenew": 0,
                    "notLocal": 1
                },
                {
                    "domain": "transferred-out.com",
                    "status": "ACTIVE",
                    "createDate": "2022-01-15 10:00:00",
                    "expireDate": "2028-01-15 10:00:00",
                    "securityLock": 0,
                    "autoRenew": 0,
                    "notLocal": 1
                }
            ]
        });
        let mut v3123_scan = InventoryScan::default();
        assert!(
            !v3123_scan
                .accept(&serde_json::to_vec(&v3123_page).unwrap())
                .unwrap()
        );
        let parsed = v3123_scan.into_registrations();
        assert_eq!(parsed.len(), 4);
        assert!(parsed[0].transfer_locked && !parsed[0].auto_renew && !parsed[0].api_access);
        assert_eq!(parsed[1].standing, PorkbunRegistrationStanding::Inactive);
        assert_eq!(parsed[2].standing, PorkbunRegistrationStanding::Pending);
        assert_eq!(parsed[2].expires_on, None);
        assert_eq!(parsed[3].domain, "transferred-out.com");
        assert_eq!(parsed[3].standing, PorkbunRegistrationStanding::Inactive);
    }

    #[test]
    fn rejects_errors_inconsistent_counts_and_unknown_shapes() {
        for body in [
            json!({"status":"ERROR","message":"Invalid API key."}),
            json!({"status":"SUCCESS"}),
            json!({"status":"SUCCESS","count":2,"domains":[item("a.com")]}),
            json!({"status":"SUCCESS","domains":[],"unexpectedPageField":true}),
        ] {
            assert!(
                InventoryScan::default()
                    .accept(&serde_json::to_vec(&body).unwrap())
                    .is_err()
            );
        }
        for (field, value) in [
            ("status", json!("")),
            ("tld", json!("net")),
            ("createDate", json!("2021-01-15 10:00:00+08:00")),
            ("expireDate", json!("2027-02-31 00:00:00")),
            ("addedDate", json!("yesterday")),
            ("securityLock", json!(2)),
            ("autoRenew", json!("2")),
            ("apiAccess", json!("yes")),
            ("domain", json!("not a domain")),
            ("unexpectedDomainField", json!("reject")),
            (
                "labels",
                json!([{"id": "1", "title": "t", "color": "red", "extra": "reject"}]),
            ),
        ] {
            let mut row = item("a.com");
            row[field] = value;
            assert!(
                InventoryScan::default().accept(&page(&[row])).is_err(),
                "{field} must be rejected"
            );
        }
        let mut inverted = item("a.com");
        inverted["createDate"] = json!("2028-01-01 00:00:00");
        assert!(InventoryScan::default().accept(&page(&[inverted])).is_err());
    }

    #[test]
    fn rejects_duplicates_within_and_across_pages() {
        assert!(
            InventoryScan::default()
                .accept(&page(&[item("a.com"), item("A.com")]))
                .is_err()
        );
        let mut scan = InventoryScan::default();
        let full: Vec<Value> = (0..PAGE_SIZE).map(|n| item(&format!("d{n}.com"))).collect();
        scan.accept(&page(&full)).unwrap();
        assert!(scan.accept(&page(&[item("d7.com")])).is_err());
    }

    #[test]
    fn a_capped_account_must_end_with_an_empty_page() {
        let fill = |scan: &mut InventoryScan| {
            for chunk in 0..MAX_DOMAINS / PAGE_SIZE {
                let rows: Vec<Value> = (0..PAGE_SIZE)
                    .map(|n| item(&format!("d{chunk}x{n}.com")))
                    .collect();
                assert!(scan.accept(&page(&rows)).unwrap());
            }
        };
        let mut exact = InventoryScan::default();
        fill(&mut exact);
        assert!(!exact.accept(&page(&[])).unwrap());
        assert_eq!(exact.into_registrations().len(), MAX_DOMAINS);
        let mut over = InventoryScan::default();
        fill(&mut over);
        assert!(over.accept(&page(&[item("extra.com")])).is_err());
    }

    /// Renewal windows count UTC days, so the stored expiry is the UTC date of the documented UTC
    /// timestamp, even one second before midnight.
    #[test]
    fn expiry_is_the_utc_date_of_the_documented_utc_timestamp() {
        assert_eq!(date("2027-01-15 23:59:59").as_deref(), Some("2027-01-15"));
        assert_eq!(date("2027-01-15T23:59:59Z").as_deref(), Some("2027-01-15"));
        assert_eq!(date("2027-01-16 00:00:00").as_deref(), Some("2027-01-16"));
        for bad in [
            "2027-01-15T23:59:59+08:00",
            "2027-01-15 23:59:59+08:00",
            "2027-01-15",
        ] {
            assert_eq!(date(bad), None, "{bad}");
        }
    }
}
