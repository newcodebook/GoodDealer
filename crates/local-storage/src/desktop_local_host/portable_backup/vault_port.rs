//! Hexagonal port and strict canonical wire codec for the optional encrypted Provider credential
//! vault stored inside user-owned offline portable backups (`GDBK\0V3\0`, ADR-0037).
//!
//! Plaintext credential payloads stay strictly inside `Zeroizing` buffers and isolated `SQLCipher`
//! storage. They never enter Cloud Sync, Renderer IPC, logs, `Debug` output, or JSON exports.

use std::collections::BTreeSet;
use std::fmt;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::codec::PortableArtifactRejected;
use crate::{DesktopBackupError, ProviderConnectionRecord};

pub(super) const MAX_VAULT_ENTRIES: usize = 64;
const MAX_ROLES_PER_ENTRY: usize = 8;
const MAX_CREDENTIAL_PAYLOAD_BYTES: usize = 12 * 1024;
const MAX_VAULT_WIRE_BYTES: usize = 512 * 1024;
const VAULT_SCHEMA_VERSION: u8 = 1;

const ALLOWED_PLATFORMS: &[&str] = &[
    "22cn",
    "afternic",
    "aliyun",
    "atom",
    "cloudflare",
    "ename",
    "godaddy",
    "namecheap",
    "porkbun",
    "sedo",
    "spaceship",
];

const ALLOWED_ROLES: &[&str] = &["acquisition", "dns", "marketplace", "registrar"];

/// One platform connection manifest entry plus optional raw portable credential payload.
///
/// The manual `Debug` implementation redacts `credential_payload` unconditionally.
#[derive(Clone, PartialEq, Eq)]
pub struct PortableVaultCredentialEntry {
    pub platform: String,
    pub display_label: String,
    pub roles: Vec<String>,
    pub credential_payload: Option<Zeroizing<Vec<u8>>>,
}

impl fmt::Debug for PortableVaultCredentialEntry {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PortableVaultCredentialEntry")
            .field("platform", &self.platform)
            .field("display_label", &self.display_label)
            .field("roles", &self.roles)
            .field(
                "credential_payload",
                &if self.credential_payload.is_some() {
                    "[REDACTED]"
                } else {
                    "None"
                },
            )
            .finish()
    }
}

/// Non-secret connection summary safe to return to the Desktop Renderer during offline view.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortableConnectionSummary {
    pub platform: String,
    pub display_label: String,
    pub roles: Vec<String>,
    pub has_credential: bool,
}

/// Non-secret per-connection failure recorded during portable vault restoration.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortableCredentialRestoreFailure {
    pub platform: String,
    pub display_label: String,
    pub reason: String,
}

/// Aggregated non-secret outcome of restoring vaulted Provider credentials into this workspace.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortableCredentialRestoreSummary {
    pub restored: usize,
    pub already_connected: usize,
    pub failed: Vec<PortableCredentialRestoreFailure>,
}

/// Native adapter port attached once by Desktop composition to bridge OS Keyring and live
/// Provider probes without introducing a dependency from `local-storage` to `secure-host-core`.
pub trait PortableCredentialVaultPort: Send + Sync {
    /// Reads and encodes the credential payloads for every supplied active connection record.
    ///
    /// # Errors
    ///
    /// Fails closed if authority is unavailable or any active connection's stored credential
    /// cannot be loaded and validated.
    fn snapshot_credentials(
        &self,
        connections: &[ProviderConnectionRecord],
    ) -> Result<Vec<PortableVaultCredentialEntry>, DesktopBackupError>;

    /// Re-probes and restores each entry containing a credential payload into local OS custody
    /// and local connection tables (never into Cloud Sync).
    ///
    /// # Errors
    ///
    /// Aborts immediately with [`DesktopBackupError::AuthorityRejected`] on stale authority;
    /// individual Provider validation/network errors are captured inside the returned summary.
    fn restore_credentials(
        &self,
        entries: &[PortableVaultCredentialEntry],
    ) -> Result<PortableCredentialRestoreSummary, DesktopBackupError>;
}

struct SecretB64(Zeroizing<String>);

impl Serialize for SecretB64 {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.0.as_str())
    }
}

impl<'de> Deserialize<'de> for SecretB64 {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        String::deserialize(deserializer).map(|value| Self(Zeroizing::new(value)))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VaultWire {
    schema_version: u8,
    entries: Vec<VaultWireEntry>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VaultWireEntry {
    platform: String,
    display_label: String,
    roles: Vec<String>,
    credential_b64: Option<SecretB64>,
}

pub(super) fn validate_entry_metadata(
    platform: &str,
    display_label: &str,
    roles: &[String],
) -> Result<(String, String, Vec<String>), PortableArtifactRejected> {
    if !ALLOWED_PLATFORMS.contains(&platform) {
        return Err(PortableArtifactRejected);
    }
    let trimmed = display_label.trim();
    if trimmed.is_empty() || !crate::portfolio_projection::valid_connection_label(trimmed) {
        return Err(PortableArtifactRejected);
    }
    if roles.len() > MAX_ROLES_PER_ENTRY {
        return Err(PortableArtifactRejected);
    }
    let mut unique = BTreeSet::new();
    for role in roles {
        if !ALLOWED_ROLES.contains(&role.as_str()) || !unique.insert(role.clone()) {
            return Err(PortableArtifactRejected);
        }
    }
    Ok((
        platform.to_owned(),
        trimmed.to_owned(),
        unique.into_iter().collect(),
    ))
}

pub(super) fn encode_vault_bytes(
    entries: &[PortableVaultCredentialEntry],
) -> Result<Zeroizing<Vec<u8>>, PortableArtifactRejected> {
    if entries.len() > MAX_VAULT_ENTRIES {
        return Err(PortableArtifactRejected);
    }
    let mut wire_entries = Vec::with_capacity(entries.len());
    for entry in entries {
        let (platform, display_label, roles) =
            validate_entry_metadata(&entry.platform, &entry.display_label, &entry.roles)?;
        let credential_b64 = match entry.credential_payload.as_ref() {
            Some(payload) => {
                if payload.is_empty() || payload.len() > MAX_CREDENTIAL_PAYLOAD_BYTES {
                    return Err(PortableArtifactRejected);
                }
                Some(SecretB64(Zeroizing::new(
                    URL_SAFE_NO_PAD.encode(payload.as_slice()),
                )))
            }
            None => None,
        };
        wire_entries.push(VaultWireEntry {
            platform,
            display_label,
            roles,
            credential_b64,
        });
    }
    let wire = VaultWire {
        schema_version: VAULT_SCHEMA_VERSION,
        entries: wire_entries,
    };
    let mut out = Zeroizing::new(Vec::new());
    serde_json::to_writer(&mut *out, &wire).map_err(|_| PortableArtifactRejected)?;
    if out.is_empty() || out.len() > MAX_VAULT_WIRE_BYTES {
        return Err(PortableArtifactRejected);
    }
    Ok(out)
}

pub(super) fn decode_vault_bytes(
    bytes: &[u8],
) -> Result<Vec<PortableVaultCredentialEntry>, PortableArtifactRejected> {
    if bytes.is_empty() || bytes.len() > MAX_VAULT_WIRE_BYTES {
        return Err(PortableArtifactRejected);
    }
    let wire: VaultWire = serde_json::from_slice(bytes).map_err(|_| PortableArtifactRejected)?;
    if wire.schema_version != VAULT_SCHEMA_VERSION || wire.entries.len() > MAX_VAULT_ENTRIES {
        return Err(PortableArtifactRejected);
    }
    let mut entries = Vec::with_capacity(wire.entries.len());
    for item in wire.entries {
        let (platform, display_label, roles) =
            validate_entry_metadata(&item.platform, &item.display_label, &item.roles)?;
        let credential_payload = match item.credential_b64 {
            Some(SecretB64(b64)) => {
                if b64.is_empty() {
                    return Err(PortableArtifactRejected);
                }
                let decoded = Zeroizing::new(
                    URL_SAFE_NO_PAD
                        .decode(b64.as_bytes())
                        .map_err(|_| PortableArtifactRejected)?,
                );
                if decoded.is_empty()
                    || decoded.len() > MAX_CREDENTIAL_PAYLOAD_BYTES
                    || URL_SAFE_NO_PAD.encode(decoded.as_slice()) != b64.as_str()
                {
                    return Err(PortableArtifactRejected);
                }
                Some(decoded)
            }
            None => None,
        };
        entries.push(PortableVaultCredentialEntry {
            platform,
            display_label,
            roles,
            credential_payload,
        });
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_codec_round_trips_and_debug_redacts_secrets() {
        let secret_bytes = b"cf-account-hex\ncf-secret-token-value";
        let entries = vec![
            PortableVaultCredentialEntry {
                platform: "cloudflare".to_owned(),
                display_label: "Main CF".to_owned(),
                roles: vec!["registrar".to_owned(), "dns".to_owned()],
                credential_payload: Some(Zeroizing::new(secret_bytes.to_vec())),
            },
            PortableVaultCredentialEntry {
                platform: "godaddy".to_owned(),
                display_label: "GD Manifest".to_owned(),
                roles: vec!["registrar".to_owned()],
                credential_payload: None,
            },
            PortableVaultCredentialEntry {
                platform: "namecheap".to_owned(),
                display_label: "NC Manifest".to_owned(),
                roles: vec!["registrar".to_owned(), "dns".to_owned()],
                credential_payload: None,
            },
            PortableVaultCredentialEntry {
                platform: "ename".to_owned(),
                display_label: "eName Manifest".to_owned(),
                roles: vec![
                    "registrar".to_owned(),
                    "dns".to_owned(),
                    "marketplace".to_owned(),
                ],
                credential_payload: None,
            },
            PortableVaultCredentialEntry {
                platform: "22cn".to_owned(),
                display_label: "22cn Manifest".to_owned(),
                roles: vec![
                    "registrar".to_owned(),
                    "dns".to_owned(),
                    "marketplace".to_owned(),
                ],
                credential_payload: None,
            },
        ];
        let dbg = format!("{:?}", entries[0]);
        assert!(!dbg.contains("cf-secret-token-value"));
        assert!(dbg.contains("[REDACTED]"));

        let wire = encode_vault_bytes(&entries).expect("encode vault");
        let decoded = decode_vault_bytes(&wire).expect("decode vault");
        assert_eq!(decoded.len(), 5);
        assert_eq!(decoded[0].platform, "cloudflare");
        assert_eq!(decoded[0].roles, vec!["dns", "registrar"]);
        assert_eq!(
            decoded[0].credential_payload.as_deref().map(Vec::as_slice),
            Some(secret_bytes.as_slice())
        );
        assert_eq!(decoded[1].credential_payload, None);
        assert_eq!(decoded[2].platform, "namecheap");
        assert_eq!(decoded[2].roles, vec!["dns", "registrar"]);
        assert_eq!(decoded[3].platform, "ename");
        assert_eq!(decoded[4].platform, "22cn");
    }

    #[test]
    fn vault_codec_rejects_bad_schema_unknown_fields_and_invalid_values() {
        for bad in [
            br#"{"schemaVersion":2,"entries":[]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[],"extra":true}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"unknown","displayLabel":"x","roles":[],"credentialB64":null}]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"dynadot","displayLabel":"x","roles":[],"credentialB64":null}]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"cloudflare","displayLabel":"  ","roles":[],"credentialB64":null}]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"cloudflare","displayLabel":"ok","roles":["dns","dns"],"credentialB64":null}]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"cloudflare","displayLabel":"ok","roles":["invalid"],"credentialB64":null}]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"cloudflare","displayLabel":"ok","roles":[],"credentialB64":"not+url/safe="}]}"#.as_slice(),
            br#"{"schemaVersion":1,"entries":[{"platform":"cloudflare","displayLabel":"ok","roles":[],"credentialB64":""}]}"#.as_slice(),
        ] {
            assert!(decode_vault_bytes(bad).is_err(), "expected rejection for {}", String::from_utf8_lossy(bad));
        }

        let cjk_60 = "中文账号".repeat(15);
        assert_eq!(cjk_60.encode_utf16().count(), 60);
        assert_eq!(cjk_60.len(), 180);
        let cjk_entry = vec![PortableVaultCredentialEntry {
            platform: "cloudflare".to_owned(),
            display_label: cjk_60.clone(),
            roles: vec!["dns".to_owned()],
            credential_payload: None,
        }];
        let encoded_cjk = encode_vault_bytes(&cjk_entry).expect("encode 60-unit CJK label");
        let decoded_cjk = decode_vault_bytes(&encoded_cjk).expect("decode 60-unit CJK label");
        assert_eq!(decoded_cjk[0].display_label, cjk_60);

        for bad_label in [
            "a".repeat(121),
            "bad\u{202E}rtl".to_owned(),
            "bad\u{200B}zwsp".to_owned(),
        ] {
            let entry = vec![PortableVaultCredentialEntry {
                platform: "cloudflare".to_owned(),
                display_label: bad_label.clone(),
                roles: vec![],
                credential_payload: None,
            }];
            assert!(
                encode_vault_bytes(&entry).is_err(),
                "expected encode rejection for {bad_label:?}"
            );
            let wire = serde_json::json!({
                "schemaVersion": 1,
                "entries": [{
                    "platform": "cloudflare",
                    "displayLabel": bad_label,
                    "roles": [],
                    "credentialB64": null,
                }]
            });
            assert!(
                decode_vault_bytes(wire.to_string().as_bytes()).is_err(),
                "expected decode rejection for {bad_label:?}"
            );
        }
    }
}
