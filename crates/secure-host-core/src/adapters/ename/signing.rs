//! Request signing for eName (易名) private endpoints (`www.ename.net` and `auction.ename.com`).
//!
//! Zero external SHA-1 crate is required: uses `ring::digest::SHA1_FOR_LEGACY_USE_ONLY` (already a
//! workspace dependency) solely to match eName's legacy request signature scheme.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY, digest};
use time::OffsetDateTime;

/// Computes lowercase 40-character SHA-1 hex digest matching eName's client signing helper.
pub(super) fn sha1_hex(bytes: &[u8]) -> String {
    let out = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes);
    let mut hex = String::with_capacity(out.as_ref().len() * 2);
    for byte in out.as_ref() {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Extracts an exact cookie value from a raw `Cookie` header string, or `""` when absent.
pub(super) fn extract_cookie_value<'a>(cookie_header: &'a str, name: &str) -> &'a str {
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((key, value)) = trimmed.split_once('=')
            && key.trim() == name
        {
            return value.trim();
        }
    }
    ""
}

/// Returns current Unix epoch seconds as a decimal string.
pub(super) fn current_unix_seconds() -> String {
    OffsetDateTime::now_utc().unix_timestamp().to_string()
}

/// Computes eName's SHA-1 parameter signature:
/// `sha1_hex(clean_sorted_non_empty_values + token + sha1_hex(timestamp))`.
pub(super) fn sign_params(params: &[(String, String)], token: &str, timestamp: &str) -> String {
    let mut sorted = BTreeMap::new();
    for (key, value) in params {
        if !value.is_empty() {
            sorted.insert(key.as_str(), value.as_str());
        }
    }
    let mut joined = String::new();
    for value in sorted.into_values() {
        joined.push_str(value);
    }
    let stripped: String = joined.chars().filter(|ch| !ch.is_whitespace()).collect();
    let clean = stripped.replace("[objectObject]", "");
    let ts_hash = sha1_hex(timestamp.as_bytes());
    let mut preimage = String::with_capacity(clean.len() + token.len() + ts_hash.len());
    preimage.push_str(&clean);
    preimage.push_str(token);
    preimage.push_str(&ts_hash);
    sha1_hex(preimage.as_bytes())
}

/// Signs a `www.ename.net` request: inserts `t` before sorting/signing using `EncryptSaltVar`,
/// then appends `sign`.
pub(super) fn sign_manage_params(
    params: &mut Vec<(String, String)>,
    manage_cookie: &str,
    timestamp: &str,
) {
    params.push(("t".to_owned(), timestamp.to_owned()));
    let token = extract_cookie_value(manage_cookie, "EncryptSaltVar");
    let sign = sign_params(params, token, timestamp);
    params.push(("sign".to_owned(), sign));
}

/// Signs an `auction.ename.com` request: does NOT insert `t` into `params`; returns `(TimeStr, Sign)`
/// computed using `secure_key` from the auction cookie.
pub(super) fn sign_auction_headers(
    params: &[(String, String)],
    auction_cookie: &str,
    timestamp: &str,
) -> (String, String) {
    let token = extract_cookie_value(auction_cookie, "secure_key");
    let sign = sign_params(params, token, timestamp);
    (timestamp.to_owned(), sign)
}

/// Percent-encodes one query or `application/x-www-form-urlencoded` component per RFC 3986.
pub(super) fn encode_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

/// Encodes ordered `(key, value)` pairs into a query or form body string.
pub(super) fn encode_pairs(params: &[(String, String)]) -> String {
    let mut out = String::new();
    for (idx, (key, value)) in params.iter().enumerate() {
        if idx > 0 {
            out.push('&');
        }
        out.push_str(&encode_component(key));
        out.push('=');
        out.push_str(&encode_component(value));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_hex_matches_known_rfc_vector() {
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
    }

    #[test]
    fn extract_cookie_value_handles_exact_key_and_missing_cookie() {
        let header = "foo=1; EncryptSaltVar=salt_val_1; xEncryptSaltVar=wrong; secure_key=sec_2";
        assert_eq!(extract_cookie_value(header, "EncryptSaltVar"), "salt_val_1");
        assert_eq!(extract_cookie_value(header, "secure_key"), "sec_2");
        assert_eq!(extract_cookie_value(header, "absent"), "");
    }

    #[test]
    fn sign_manage_params_inserts_t_skips_empty_strips_ws_and_object_object() {
        let mut params = vec![
            ("page".to_owned(), "1".to_owned()),
            ("empty".to_owned(), String::new()),
            ("note".to_owned(), "a b\t[objectObject]c".to_owned()),
        ];
        sign_manage_params(&mut params, "EncryptSaltVar=tok9", "1700000000");
        assert_eq!(params[3], ("t".to_owned(), "1700000000".to_owned()));
        let expected_preimage = format!("abc11700000000tok9{}", sha1_hex(b"1700000000"));
        assert_eq!(
            params[4],
            ("sign".to_owned(), sha1_hex(expected_preimage.as_bytes()))
        );
    }

    #[test]
    fn sign_auction_headers_omits_t_from_params_and_uses_secure_key() {
        let params = vec![
            ("transtype".to_owned(), "0".to_owned()),
            ("pagesize".to_owned(), "30".to_owned()),
            ("page".to_owned(), "1".to_owned()),
        ];
        let (ts, sig) = sign_auction_headers(&params, "sid=abc; secure_key=sec1", "1700000001");
        assert_eq!(ts, "1700000001");
        let expected_preimage = format!("1300sec1{}", sha1_hex(b"1700000001"));
        assert_eq!(sig, sha1_hex(expected_preimage.as_bytes()));

        let (_, sig_no_key) = sign_auction_headers(&params, "sid=abc", "1700000001");
        let expected_no_key = format!("1300{}", sha1_hex(b"1700000001"));
        assert_eq!(sig_no_key, sha1_hex(expected_no_key.as_bytes()));
    }
}
