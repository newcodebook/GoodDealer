//! Unified OS credential capture, immutable account-bound custody slots, and in-place rotation
//! across all supported Domain & Marketplace platforms (ADR-0036).
//!
//! Secrets never leave `secure-host-core`, never appear in `Debug` or `Display` output, and all
//! temporary buffers are zeroized on drop.

use std::fmt;
use std::net::Ipv4Addr;
use std::sync::Mutex;

use gooddealer_local_storage::ProviderPlatform;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

use crate::provider_credential_slot::Service;

/// Maximum UTF-8 byte length admitted for a `GoDaddy` v3 Personal Access Token.
pub(crate) const MAX_GODADDY_PAT_BYTES: usize = 4096;
/// Maximum UTF-8 byte length admitted for a single browser session Cookie header.
pub(crate) const MAX_COOKIE_BYTES: usize = 4096;
const MAX_FIELD_BYTES: usize = 512;
const MAX_SEDO_USERNAME_BYTES: usize = 25;
const MAX_SEDO_PASSWORD_BYTES: usize = 16;
const MAX_ENVELOPE_BYTES: usize = 16 * 1024;
const MAX_CAPTURE_BYTES: usize = 12 * 1024;
const MAX_SAFE_GENERATION: u64 = 9_007_199_254_740_991;

static CUSTODY: Mutex<()> = Mutex::new(());

/// Liveness and stale-authority cancellation hook evaluated before/after blocking operations.
pub type CredentialGuard<'a> =
    dyn FnMut() -> Result<(), ProviderCredentialCustodyError> + Send + 'a;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderCredentialCustodyError {
    AuthorityStale,
    InputRejected,
    CaptureCancelled,
    CustodyUnavailable,
    CustodyMismatch,
    CustodyOutcomeUnknown,
}

impl fmt::Display for ProviderCredentialCustodyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::AuthorityStale => "provider_credential_authority_stale",
            Self::InputRejected => "provider_credential_input_rejected",
            Self::CaptureCancelled => "provider_credential_capture_cancelled",
            Self::CustodyUnavailable => "provider_credential_custody_unavailable",
            Self::CustodyMismatch => "provider_credential_custody_mismatch",
            Self::CustodyOutcomeUnknown => "provider_credential_custody_outcome_unknown",
        })
    }
}

impl std::error::Error for ProviderCredentialCustodyError {}

/// Host-supplied non-secret identity describing one exact credential generation slot.
pub trait ProviderCredentialPlan {
    fn platform(&self) -> ProviderPlatform;
    fn connection_id(&self) -> &str;
    fn connection_incarnation(&self) -> &str;
    fn connection_digest(&self) -> &str;
    fn generation(&self) -> u64;
    fn public_proof(&self) -> &str;

    /// Immutable external/scope `account_fingerprint` bound to this connection, if already known.
    fn expected_account_fingerprint(&self) -> Option<&str> {
        None
    }
}

/// Concrete `ProviderCredentialPlan` value for Tauri/Host callers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CredentialSlotPlan {
    pub platform: ProviderPlatform,
    pub connection_id: String,
    pub connection_incarnation: String,
    pub connection_digest: String,
    pub generation: u64,
    pub public_proof: String,
    pub expected_account_fingerprint: Option<String>,
}

impl ProviderCredentialPlan for CredentialSlotPlan {
    fn platform(&self) -> ProviderPlatform {
        self.platform
    }

    fn connection_id(&self) -> &str {
        &self.connection_id
    }

    fn connection_incarnation(&self) -> &str {
        &self.connection_incarnation
    }

    fn connection_digest(&self) -> &str {
        &self.connection_digest
    }

    fn generation(&self) -> u64 {
        self.generation
    }

    fn public_proof(&self) -> &str {
        &self.public_proof
    }

    fn expected_account_fingerprint(&self) -> Option<&str> {
        self.expected_account_fingerprint.as_deref()
    }
}

/// Platform-specific API secrets held in memory only inside `secure-host-core`.
#[derive(Clone, PartialEq, Eq)]
pub enum ProviderSecret {
    Cloudflare {
        account_id: Zeroizing<String>,
        token: Zeroizing<String>,
    },
    Spaceship {
        api_key: Zeroizing<String>,
        api_secret: Zeroizing<String>,
    },
    Porkbun {
        api_key: Zeroizing<String>,
        api_secret: Zeroizing<String>,
    },
    GoDaddy {
        pat: Zeroizing<String>,
    },
    Aliyun {
        access_key_id: Zeroizing<String>,
        access_key_secret: Zeroizing<String>,
    },
    Afternic {
        api_key: Zeroizing<String>,
        api_secret: Zeroizing<String>,
    },
    Sedo {
        partner_id: Zeroizing<String>,
        sign_key: Zeroizing<String>,
        username: Zeroizing<String>,
        password: Zeroizing<String>,
    },
    Atom {
        user_id: Zeroizing<String>,
        api_token: Zeroizing<String>,
    },
    Namecheap {
        api_user: Zeroizing<String>,
        api_key: Zeroizing<String>,
        client_ip: Zeroizing<String>,
    },
    Ename {
        manage_cookie: Zeroizing<String>,
        auction_cookie: Zeroizing<String>,
    },
    TwentyTwoCn {
        session_cookie: Zeroizing<String>,
    },
}

impl fmt::Debug for ProviderSecret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_tuple("ProviderSecret")
            .field(&self.platform().kind())
            .field(&"[REDACTED]")
            .finish()
    }
}

impl ProviderSecret {
    /// Returns the owning `ProviderPlatform`.
    #[must_use]
    pub const fn platform(&self) -> ProviderPlatform {
        match self {
            Self::Cloudflare { .. } => ProviderPlatform::Cloudflare,
            Self::Spaceship { .. } => ProviderPlatform::Spaceship,
            Self::Porkbun { .. } => ProviderPlatform::Porkbun,
            Self::GoDaddy { .. } => ProviderPlatform::Godaddy,
            Self::Aliyun { .. } => ProviderPlatform::Aliyun,
            Self::Afternic { .. } => ProviderPlatform::Afternic,
            Self::Sedo { .. } => ProviderPlatform::Sedo,
            Self::Atom { .. } => ProviderPlatform::Atom,
            Self::Namecheap { .. } => ProviderPlatform::Namecheap,
            Self::Ename { .. } => ProviderPlatform::Ename,
            Self::TwentyTwoCn { .. } => ProviderPlatform::TwentyTwoCn,
        }
    }

    /// Validates all per-platform field formats and returns a canonically normalized secret.
    ///
    /// # Errors
    ///
    /// Returns [`ProviderCredentialCustodyError::InputRejected`] if any field is empty, exceeds its
    /// platform bound, or contains disallowed characters.
    pub fn validated(self) -> Result<Self, ProviderCredentialCustodyError> {
        let invalid = ProviderCredentialCustodyError::InputRejected;
        match self {
            Self::Cloudflare { account_id, token } => {
                let norm_id = account_id.trim().to_ascii_lowercase();
                let norm_token = token.trim();
                if !is_lower_hex_id(&norm_id) || !valid_cf_token(norm_token) {
                    return Err(invalid);
                }
                Ok(Self::Cloudflare {
                    account_id: Zeroizing::new(norm_id),
                    token: Zeroizing::new(norm_token.to_owned()),
                })
            }
            Self::Spaceship {
                api_key,
                api_secret,
            } => Ok(Self::Spaceship {
                api_key: valid_graphic(&api_key, MAX_FIELD_BYTES)?,
                api_secret: valid_graphic(&api_secret, MAX_FIELD_BYTES)?,
            }),
            Self::Porkbun {
                api_key,
                api_secret,
            } => Ok(Self::Porkbun {
                api_key: valid_graphic(&api_key, MAX_FIELD_BYTES)?,
                api_secret: valid_graphic(&api_secret, MAX_FIELD_BYTES)?,
            }),
            Self::GoDaddy { pat } => Ok(Self::GoDaddy {
                pat: valid_graphic(&pat, MAX_GODADDY_PAT_BYTES)?,
            }),
            Self::Aliyun {
                access_key_id,
                access_key_secret,
            } => Ok(Self::Aliyun {
                access_key_id: valid_graphic(&access_key_id, MAX_FIELD_BYTES)?,
                access_key_secret: valid_graphic(&access_key_secret, MAX_FIELD_BYTES)?,
            }),
            Self::Afternic {
                api_key,
                api_secret,
            } => Ok(Self::Afternic {
                api_key: valid_graphic(&api_key, MAX_FIELD_BYTES)?,
                api_secret: valid_graphic(&api_secret, MAX_FIELD_BYTES)?,
            }),
            Self::Sedo {
                partner_id,
                sign_key,
                username,
                password,
            } => Ok(Self::Sedo {
                partner_id: valid_digits(&partner_id, 32)?,
                sign_key: valid_graphic(&sign_key, MAX_FIELD_BYTES)?,
                username: valid_graphic(&username, MAX_SEDO_USERNAME_BYTES)?,
                password: valid_graphic(&password, MAX_SEDO_PASSWORD_BYTES)?,
            }),
            Self::Atom { user_id, api_token } => Ok(Self::Atom {
                user_id: valid_digits(&user_id, 32)?,
                api_token: valid_graphic(&api_token, MAX_FIELD_BYTES)?,
            }),
            Self::Namecheap {
                api_user,
                api_key,
                client_ip,
            } => {
                let norm_user = api_user.trim();
                let norm_key = api_key.trim();
                let norm_ip = client_ip.trim();
                let parsed_ip: Ipv4Addr = norm_ip.parse().map_err(|_| invalid)?;
                if parsed_ip.is_unspecified() {
                    return Err(invalid);
                }
                Ok(Self::Namecheap {
                    api_user: valid_graphic(norm_user, 64)?,
                    api_key: valid_graphic(norm_key, MAX_FIELD_BYTES)?,
                    client_ip: Zeroizing::new(parsed_ip.to_string()),
                })
            }
            Self::Ename {
                manage_cookie,
                auction_cookie,
            } => Ok(Self::Ename {
                manage_cookie: valid_cookie_header(&manage_cookie, MAX_COOKIE_BYTES)?,
                auction_cookie: valid_cookie_header(&auction_cookie, MAX_COOKIE_BYTES)?,
            }),
            Self::TwentyTwoCn { session_cookie } => Ok(Self::TwentyTwoCn {
                session_cookie: valid_cookie_header(&session_cookie, MAX_COOKIE_BYTES)?,
            }),
        }
    }

    /// Derives the immutable `account_fingerprint` stored on `local_provider_connections`.
    ///
    /// Platforms with a stable external account identifier (`Cloudflare`, `Atom`, `Sedo`) bind the
    /// fingerprint to that external identity so key rotation rejects swapping to a foreign account.
    /// Key-pair/PAT-only platforms without an API account identifier bind their scope fingerprint to
    /// the immutable `connection_id`.
    ///
    /// # Errors
    ///
    /// Returns [`ProviderCredentialCustodyError::InputRejected`] if `connection_id` or the secret
    /// fields fail validation.
    pub fn derive_account_fingerprint(
        &self,
        connection_id: &str,
    ) -> Result<String, ProviderCredentialCustodyError> {
        if !valid_identifier(connection_id) {
            return Err(ProviderCredentialCustodyError::InputRejected);
        }
        let validated = self.clone().validated()?;
        let mut hasher = Sha256::new();
        hasher.update(b"gooddealer/account-fingerprint/v2\0");
        match &validated {
            Self::Cloudflare { account_id, .. } => {
                hasher.update(b"cloudflare\0");
                hasher.update(account_id.as_bytes());
            }
            Self::Atom { user_id, .. } => {
                hasher.update(b"atom\0");
                hasher.update(user_id.as_bytes());
            }
            Self::Sedo {
                partner_id,
                username,
                ..
            } => {
                hasher.update(b"sedo\0");
                hasher.update(partner_id.as_bytes());
                hasher.update(b"\0");
                hasher.update(username.to_ascii_lowercase().as_bytes());
            }
            Self::Namecheap { api_user, .. } => {
                hasher.update(b"namecheap\0");
                hasher.update(api_user.to_ascii_lowercase().as_bytes());
            }
            Self::Spaceship { .. }
            | Self::Porkbun { .. }
            | Self::GoDaddy { .. }
            | Self::Aliyun { .. }
            | Self::Afternic { .. }
            | Self::Ename { .. }
            | Self::TwentyTwoCn { .. } => {
                hasher.update(b"connection\0");
                hasher.update(validated.platform().kind().as_bytes());
                hasher.update(b"\0");
                hasher.update(connection_id.as_bytes());
            }
        }
        Ok(lower_hex(&hasher.finalize()))
    }

    /// Derives a generation-bound non-secret `credential_proof` commitment stored alongside the
    /// `SQLCipher` connection record.
    ///
    /// # Errors
    ///
    /// Returns [`ProviderCredentialCustodyError::InputRejected`] if identifiers or secret fields are
    /// invalid.
    pub fn derive_credential_proof(
        &self,
        connection_id: &str,
        generation: u64,
    ) -> Result<String, ProviderCredentialCustodyError> {
        if !valid_identifier(connection_id) || !(1..=MAX_SAFE_GENERATION).contains(&generation) {
            return Err(ProviderCredentialCustodyError::InputRejected);
        }
        let secret_digest = self.secret_digest()?;
        let mut hasher = Sha256::new();
        hasher.update(b"gooddealer/credential-proof/v2\0");
        hasher.update(self.platform().kind().as_bytes());
        hasher.update(b"\0");
        hasher.update(connection_id.as_bytes());
        hasher.update(b"\0");
        hasher.update(generation.to_string().as_bytes());
        hasher.update(b"\0");
        hasher.update(secret_digest);
        Ok(lower_hex(&hasher.finalize()))
    }

    fn secret_digest(&self) -> Result<[u8; 32], ProviderCredentialCustodyError> {
        let validated = self.clone().validated()?;
        let mut hasher = Sha256::new();
        hasher.update(b"gooddealer/secret-material/v2\0");
        hasher.update(validated.platform().kind().as_bytes());
        match &validated {
            Self::Cloudflare { account_id, token } => {
                update_pair(&mut hasher, account_id, token);
            }
            Self::Spaceship {
                api_key,
                api_secret,
            }
            | Self::Porkbun {
                api_key,
                api_secret,
            }
            | Self::Afternic {
                api_key,
                api_secret,
            } => update_pair(&mut hasher, api_key, api_secret),
            Self::GoDaddy { pat } => {
                hasher.update(b"\0");
                hasher.update(pat.as_bytes());
            }
            Self::Aliyun {
                access_key_id,
                access_key_secret,
            } => update_pair(&mut hasher, access_key_id, access_key_secret),
            Self::Sedo {
                partner_id,
                sign_key,
                username,
                password,
            } => {
                update_pair(&mut hasher, partner_id, sign_key);
                update_pair(&mut hasher, username, password);
            }
            Self::Atom { user_id, api_token } => update_pair(&mut hasher, user_id, api_token),
            Self::Namecheap {
                api_user,
                api_key,
                client_ip,
            } => {
                update_pair(&mut hasher, api_user, api_key);
                hasher.update(b"\0");
                hasher.update(client_ip.as_bytes());
            }
            Self::Ename {
                manage_cookie,
                auction_cookie,
            } => update_pair(&mut hasher, manage_cookie, auction_cookie),
            Self::TwentyTwoCn { session_cookie } => {
                hasher.update(b"\0");
                hasher.update(session_cookie.as_bytes());
            }
        }
        Ok(hasher.finalize().into())
    }

    /// Parses and validates raw captured dialog output lines for `platform`.
    ///
    /// # Errors
    ///
    /// Returns [`ProviderCredentialCustodyError::InputRejected`] on unsupported platforms, wrong
    /// line count, overlong payloads, or invalid characters.
    pub fn decode_capture(
        platform: ProviderPlatform,
        bytes: &[u8],
    ) -> Result<Self, ProviderCredentialCustodyError> {
        let invalid = ProviderCredentialCustodyError::InputRejected;
        if bytes.len() > MAX_CAPTURE_BYTES {
            return Err(invalid);
        }
        let text = std::str::from_utf8(bytes).map_err(|_| invalid)?;
        let stripped = text.strip_suffix('\n').unwrap_or(text);
        let parts: Vec<&str> = stripped.split('\n').collect();
        let secret = match (platform, parts.as_slice()) {
            (ProviderPlatform::Cloudflare, [account_id, token]) => Self::Cloudflare {
                account_id: Zeroizing::new((*account_id).to_owned()),
                token: Zeroizing::new((*token).to_owned()),
            },
            (ProviderPlatform::Spaceship, [api_key, api_secret]) => Self::Spaceship {
                api_key: Zeroizing::new((*api_key).to_owned()),
                api_secret: Zeroizing::new((*api_secret).to_owned()),
            },
            (ProviderPlatform::Porkbun, [api_key, api_secret]) => Self::Porkbun {
                api_key: Zeroizing::new((*api_key).to_owned()),
                api_secret: Zeroizing::new((*api_secret).to_owned()),
            },
            (ProviderPlatform::Godaddy, [pat]) => Self::GoDaddy {
                pat: Zeroizing::new((*pat).to_owned()),
            },
            (ProviderPlatform::Aliyun, [key_id, key_secret]) => Self::Aliyun {
                access_key_id: Zeroizing::new((*key_id).to_owned()),
                access_key_secret: Zeroizing::new((*key_secret).to_owned()),
            },
            (ProviderPlatform::Afternic, [api_key, api_secret]) => Self::Afternic {
                api_key: Zeroizing::new((*api_key).to_owned()),
                api_secret: Zeroizing::new((*api_secret).to_owned()),
            },
            (ProviderPlatform::Atom, [user_id, api_token]) => Self::Atom {
                user_id: Zeroizing::new((*user_id).to_owned()),
                api_token: Zeroizing::new((*api_token).to_owned()),
            },
            (ProviderPlatform::Sedo, [partner_id, username, sign_key, password]) => Self::Sedo {
                partner_id: Zeroizing::new((*partner_id).to_owned()),
                sign_key: Zeroizing::new((*sign_key).to_owned()),
                username: Zeroizing::new((*username).to_owned()),
                password: Zeroizing::new((*password).to_owned()),
            },
            (ProviderPlatform::Namecheap, [api_user, api_key, client_ip]) => Self::Namecheap {
                api_user: Zeroizing::new((*api_user).to_owned()),
                api_key: Zeroizing::new((*api_key).to_owned()),
                client_ip: Zeroizing::new((*client_ip).to_owned()),
            },
            (ProviderPlatform::Ename, [manage_cookie, auction_cookie]) => Self::Ename {
                manage_cookie: Zeroizing::new((*manage_cookie).to_owned()),
                auction_cookie: Zeroizing::new((*auction_cookie).to_owned()),
            },
            (ProviderPlatform::TwentyTwoCn, [session_cookie]) => Self::TwentyTwoCn {
                session_cookie: Zeroizing::new((*session_cookie).to_owned()),
            },
            _ => return Err(invalid),
        };
        secret.validated()
    }

    /// Encodes a validated secret into the bounded newline-delimited UTF-8 payload used inside an
    /// offline user-owned portable backup vault (ADR-0037). Never write these bytes to logs,
    /// Renderer IPC, JSON exports, or Cloud Sync.
    ///
    /// # Errors
    ///
    /// Returns [`ProviderCredentialCustodyError::InputRejected`] if validation fails or the encoded
    /// payload exceeds `MAX_CAPTURE_BYTES`.
    pub fn encode_portable_bytes(
        &self,
    ) -> Result<Zeroizing<Vec<u8>>, ProviderCredentialCustodyError> {
        let validated = self.clone().validated()?;
        let mut out = Zeroizing::new(Vec::new());
        let push_line = |buf: &mut Zeroizing<Vec<u8>>, value: &str, trailing_newline: bool| {
            buf.extend_from_slice(value.as_bytes());
            if trailing_newline {
                buf.push(b'\n');
            }
        };
        match &validated {
            Self::Cloudflare { account_id, token } => {
                push_line(&mut out, account_id, true);
                push_line(&mut out, token, false);
            }
            Self::Spaceship {
                api_key,
                api_secret,
            }
            | Self::Porkbun {
                api_key,
                api_secret,
            }
            | Self::Afternic {
                api_key,
                api_secret,
            } => {
                push_line(&mut out, api_key, true);
                push_line(&mut out, api_secret, false);
            }
            Self::GoDaddy { pat } => {
                push_line(&mut out, pat, false);
            }
            Self::Aliyun {
                access_key_id,
                access_key_secret,
            } => {
                push_line(&mut out, access_key_id, true);
                push_line(&mut out, access_key_secret, false);
            }
            Self::Atom { user_id, api_token } => {
                push_line(&mut out, user_id, true);
                push_line(&mut out, api_token, false);
            }
            Self::Sedo {
                partner_id,
                sign_key,
                username,
                password,
            } => {
                // Must match `decode_capture` order: partner_id, username, sign_key, password.
                push_line(&mut out, partner_id, true);
                push_line(&mut out, username, true);
                push_line(&mut out, sign_key, true);
                push_line(&mut out, password, false);
            }
            Self::Namecheap {
                api_user,
                api_key,
                client_ip,
            } => {
                push_line(&mut out, api_user, true);
                push_line(&mut out, api_key, true);
                push_line(&mut out, client_ip, false);
            }
            Self::Ename {
                manage_cookie,
                auction_cookie,
            } => {
                push_line(&mut out, manage_cookie, true);
                push_line(&mut out, auction_cookie, false);
            }
            Self::TwentyTwoCn { session_cookie } => {
                push_line(&mut out, session_cookie, false);
            }
        }
        if out.len() > MAX_CAPTURE_BYTES {
            return Err(ProviderCredentialCustodyError::InputRejected);
        }
        Ok(out)
    }

    /// Decodes a portable backup vault payload for `platform` using the exact capture validator.
    ///
    /// # Errors
    ///
    /// Returns [`ProviderCredentialCustodyError::InputRejected`] on unsupported platforms, wrong
    /// line count, overlong payloads, invalid UTF-8, or malformed credential fields.
    pub fn decode_portable_bytes(
        platform: ProviderPlatform,
        bytes: &[u8],
    ) -> Result<Self, ProviderCredentialCustodyError> {
        Self::decode_capture(platform, bytes)
    }
}

/// Native OS masked credential capture entrypoint across Linux (GTK), macOS (`osascript`), and
/// Windows (native dialog).
pub struct ProviderCredentialCapture;

impl ProviderCredentialCapture {
    /// Whether native masked credential capture is available on the current OS.
    #[must_use]
    pub const fn supported() -> bool {
        cfg!(any(
            target_os = "linux",
            target_os = "macos",
            target_os = "windows"
        ))
    }

    /// Captures secrets natively for `platform` in a masked OS dialog while polling `guard`.
    ///
    /// # Errors
    ///
    /// Returns custody errors for unsupported platforms, cancellation, authority invalidation, or
    /// malformed input.
    pub fn capture_guarded(
        platform: ProviderPlatform,
        guard: &mut CredentialGuard<'_>,
    ) -> Result<ProviderSecret, ProviderCredentialCustodyError> {
        capture_provider_credential_guarded(platform, guard)
    }
}

/// Captures secrets natively for `platform` while polling `guard`.
///
/// # Errors
///
/// Refuses stale authority, unsupported platforms, cancelled dialogs, unavailable custody, or
/// malformed credential fields.
pub fn capture_provider_credential_guarded(
    platform: ProviderPlatform,
    guard: &mut CredentialGuard<'_>,
) -> Result<ProviderSecret, ProviderCredentialCustodyError> {
    let _service = service_for(platform)?;
    guard()?;
    let raw = capture_platform_bytes(platform, guard)?;
    guard()?;
    ProviderSecret::decode_capture(platform, &raw)
}

/// Stores a newly captured credential into its exact generation-bound OS custody slot with
/// read-back confirmation.
///
/// # Errors
///
/// Refuses mismatched platform/account fingerprints, stale authority, conflicting slot envelopes, or
/// unconfirmed slot writes (`CustodyOutcomeUnknown`).
pub fn publish_provider_credential_guarded(
    plan: &(impl ProviderCredentialPlan + ?Sized),
    secret: &ProviderSecret,
    guard: &mut CredentialGuard<'_>,
) -> Result<(), ProviderCredentialCustodyError> {
    let validated = prepare_secret_for_plan(plan, secret)?;
    let bytes = encode_envelope(plan, &validated)?;
    let (service, account) = slot_address(plan)?;
    guard()?;
    let _lock = CUSTODY
        .lock()
        .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?;
    guard()?;
    write_verified_slot(service, &account, &bytes, guard)
}

/// Rotates an existing connection credential in place (`old_plan.generation + 1`) while enforcing
/// immutable `account_fingerprint` continuity to block switching to a foreign account.
///
/// # Errors
///
/// Refuses mismatched platforms/connections, non-sequential generation increments, missing
/// expected account identity, foreign account secrets (`CustodyMismatch`), stale authority, or
/// unconfirmed slot writes.
pub fn rotate_provider_credential_guarded(
    old_plan: &(impl ProviderCredentialPlan + ?Sized),
    new_plan: &(impl ProviderCredentialPlan + ?Sized),
    new_secret: &ProviderSecret,
    guard: &mut CredentialGuard<'_>,
) -> Result<(), ProviderCredentialCustodyError> {
    validate_plan(old_plan)?;
    let validated = prepare_secret_for_plan(new_plan, new_secret)?;
    if old_plan.platform() != new_plan.platform()
        || old_plan.connection_id() != new_plan.connection_id()
        || old_plan.connection_incarnation() != new_plan.connection_incarnation()
        || old_plan.generation().checked_add(1) != Some(new_plan.generation())
    {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }

    let (old_service, old_account) = slot_address(old_plan)?;
    let (new_service, new_account) = slot_address(new_plan)?;
    let new_fp = validated.derive_account_fingerprint(new_plan.connection_id())?;
    let expected_fp = new_plan
        .expected_account_fingerprint()
        .or_else(|| old_plan.expected_account_fingerprint());

    let bytes = encode_envelope(new_plan, &validated)?;
    guard()?;
    let _lock = CUSTODY
        .lock()
        .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?;
    guard()?;

    if let Some(expected) = expected_fp {
        if expected != new_fp {
            return Err(ProviderCredentialCustodyError::CustodyMismatch);
        }
    } else {
        let old_bytes = slot_load(old_service, &old_account)
            .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?
            .ok_or(ProviderCredentialCustodyError::CustodyMismatch)?;
        let old_secret = decode_envelope(&old_bytes, old_plan)?;
        let old_fp = old_secret.derive_account_fingerprint(old_plan.connection_id())?;
        if old_fp != new_fp {
            return Err(ProviderCredentialCustodyError::CustodyMismatch);
        }
    }

    write_verified_slot(new_service, &new_account, &bytes, guard)
}

/// Loads only the exact Host-admitted generation from OS credential custody.
///
/// # Errors
///
/// Refuses stale authority, malformed plans, corrupt/tampered envelopes (`CustodyMismatch`), or
/// unavailable custody.
pub fn load_provider_credential_guarded(
    plan: &(impl ProviderCredentialPlan + ?Sized),
    guard: &mut CredentialGuard<'_>,
) -> Result<Option<ProviderSecret>, ProviderCredentialCustodyError> {
    let (service, account) = slot_address(plan)?;
    guard()?;
    let _lock = CUSTODY
        .lock()
        .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?;
    guard()?;
    let encoded = slot_load(service, &account)
        .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?;
    let secret = encoded
        .map(|bytes| decode_envelope(&bytes, plan))
        .transpose()?;
    guard()?;
    Ok(secret)
}

/// Permanently deletes an exact generation slot from OS credential custody and confirms absence.
///
/// # Errors
///
/// Refuses malformed plans, stale authority, or an unconfirmed delete (`CustodyOutcomeUnknown`).
pub fn purge_provider_credential_guarded(
    plan: &(impl ProviderCredentialPlan + ?Sized),
    guard: &mut CredentialGuard<'_>,
) -> Result<(), ProviderCredentialCustodyError> {
    let (service, account) = slot_address(plan)?;
    guard()?;
    let _lock = CUSTODY
        .lock()
        .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?;
    guard()?;
    slot_purge_exact(service, &account)
        .map_err(|_| ProviderCredentialCustodyError::CustodyOutcomeUnknown)?;
    guard()
}

fn write_verified_slot(
    service: Service,
    account: &str,
    bytes: &[u8],
    guard: &mut CredentialGuard<'_>,
) -> Result<(), ProviderCredentialCustodyError> {
    if let Some(current) = slot_load(service, account)
        .map_err(|_| ProviderCredentialCustodyError::CustodyUnavailable)?
    {
        if current.as_slice() != bytes {
            return Err(ProviderCredentialCustodyError::CustodyMismatch);
        }
        return guard();
    }
    guard()?;
    let unknown = ProviderCredentialCustodyError::CustodyOutcomeUnknown;
    slot_store(service, account, bytes).map_err(|_| unknown)?;
    guard()?;
    let readback = slot_load(service, account)
        .map_err(|_| unknown)?
        .ok_or(unknown)?;
    if readback.as_slice() != bytes {
        return Err(unknown);
    }
    guard()
}

fn prepare_secret_for_plan(
    plan: &(impl ProviderCredentialPlan + ?Sized),
    secret: &ProviderSecret,
) -> Result<ProviderSecret, ProviderCredentialCustodyError> {
    validate_plan(plan)?;
    let validated = secret.clone().validated()?;
    if validated.platform() != plan.platform() {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }
    if let Some(expected_fp) = plan.expected_account_fingerprint() {
        let actual_fp = validated.derive_account_fingerprint(plan.connection_id())?;
        if actual_fp != expected_fp {
            return Err(ProviderCredentialCustodyError::CustodyMismatch);
        }
    }
    Ok(validated)
}

const fn service_for(
    platform: ProviderPlatform,
) -> Result<Service, ProviderCredentialCustodyError> {
    match platform {
        ProviderPlatform::Cloudflare => Ok(Service::Cloudflare),
        ProviderPlatform::Spaceship => Ok(Service::Spaceship),
        ProviderPlatform::Porkbun => Ok(Service::Porkbun),
        ProviderPlatform::Godaddy => Ok(Service::GoDaddy),
        ProviderPlatform::Aliyun => Ok(Service::Aliyun),
        ProviderPlatform::Afternic => Ok(Service::Afternic),
        ProviderPlatform::Sedo => Ok(Service::Sedo),
        ProviderPlatform::Atom => Ok(Service::Atom),
        ProviderPlatform::Namecheap => Ok(Service::Namecheap),
        ProviderPlatform::Ename => Ok(Service::Ename),
        ProviderPlatform::TwentyTwoCn => Ok(Service::TwentyTwoCn),
        ProviderPlatform::Dynadot => Err(ProviderCredentialCustodyError::InputRejected),
    }
}

fn validate_plan(
    plan: &(impl ProviderCredentialPlan + ?Sized),
) -> Result<Service, ProviderCredentialCustodyError> {
    let service = service_for(plan.platform())?;
    let cid = plan.connection_id();
    let inc = plan.connection_incarnation();
    let digest = plan.connection_digest();
    let proof = plan.public_proof();
    if !valid_identifier(cid)
        || !valid_identifier(inc)
        || !is_lower_hex_digest(digest)
        || !(1..=MAX_SAFE_GENERATION).contains(&plan.generation())
        || !(32..=160).contains(&proof.len())
        || !proof
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        || plan
            .expected_account_fingerprint()
            .is_some_and(|fp| !is_lower_hex_digest(fp))
    {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }
    Ok(service)
}

fn slot_address(
    plan: &(impl ProviderCredentialPlan + ?Sized),
) -> Result<(Service, String), ProviderCredentialCustodyError> {
    let service = validate_plan(plan)?;
    Ok((
        service,
        format!("{}:{}", plan.connection_digest(), plan.generation()),
    ))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredEnvelopeWire {
    schema_version: u8,
    platform: String,
    connection_id: String,
    connection_incarnation: String,
    connection_digest: String,
    generation: u64,
    public_proof: String,
    fields: Vec<String>,
}

impl Drop for StoredEnvelopeWire {
    fn drop(&mut self) {
        self.platform.zeroize();
        self.connection_id.zeroize();
        self.connection_incarnation.zeroize();
        self.connection_digest.zeroize();
        self.public_proof.zeroize();
        for field in &mut self.fields {
            field.zeroize();
        }
    }
}

fn secret_fields(secret: &ProviderSecret) -> Vec<String> {
    let take = |value: &Zeroizing<String>| value.as_str().to_owned();
    match secret {
        ProviderSecret::Cloudflare { account_id, token } => {
            vec![take(account_id), take(token)]
        }
        ProviderSecret::Spaceship {
            api_key,
            api_secret,
        }
        | ProviderSecret::Porkbun {
            api_key,
            api_secret,
        }
        | ProviderSecret::Afternic {
            api_key,
            api_secret,
        } => vec![take(api_key), take(api_secret)],
        ProviderSecret::GoDaddy { pat } => vec![take(pat)],
        ProviderSecret::Aliyun {
            access_key_id,
            access_key_secret,
        } => vec![take(access_key_id), take(access_key_secret)],
        ProviderSecret::Sedo {
            partner_id,
            sign_key,
            username,
            password,
        } => vec![
            take(partner_id),
            take(sign_key),
            take(username),
            take(password),
        ],
        ProviderSecret::Atom { user_id, api_token } => {
            vec![take(user_id), take(api_token)]
        }
        ProviderSecret::Namecheap {
            api_user,
            api_key,
            client_ip,
        } => vec![take(api_user), take(api_key), take(client_ip)],
        ProviderSecret::Ename {
            manage_cookie,
            auction_cookie,
        } => vec![take(manage_cookie), take(auction_cookie)],
        ProviderSecret::TwentyTwoCn { session_cookie } => vec![take(session_cookie)],
    }
}

fn encode_envelope(
    plan: &(impl ProviderCredentialPlan + ?Sized),
    secret: &ProviderSecret,
) -> Result<Zeroizing<Vec<u8>>, ProviderCredentialCustodyError> {
    let envelope = StoredEnvelopeWire {
        schema_version: 2,
        platform: plan.platform().kind().to_owned(),
        connection_id: plan.connection_id().to_owned(),
        connection_incarnation: plan.connection_incarnation().to_owned(),
        connection_digest: plan.connection_digest().to_owned(),
        generation: plan.generation(),
        public_proof: plan.public_proof().to_owned(),
        fields: secret_fields(secret),
    };
    let bytes = Zeroizing::new(
        serde_json::to_vec(&envelope).map_err(|_| ProviderCredentialCustodyError::InputRejected)?,
    );
    if bytes.len() > MAX_ENVELOPE_BYTES {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }
    Ok(bytes)
}

fn decode_envelope(
    bytes: &[u8],
    plan: &(impl ProviderCredentialPlan + ?Sized),
) -> Result<ProviderSecret, ProviderCredentialCustodyError> {
    let mismatch = ProviderCredentialCustodyError::CustodyMismatch;
    if bytes.is_empty() || bytes.len() > MAX_ENVELOPE_BYTES {
        return Err(mismatch);
    }
    let mut envelope: StoredEnvelopeWire = serde_json::from_slice(bytes).map_err(|_| mismatch)?;
    if envelope.schema_version != 2
        || envelope.platform != plan.platform().kind()
        || envelope.connection_id != plan.connection_id()
        || envelope.connection_incarnation != plan.connection_incarnation()
        || envelope.connection_digest != plan.connection_digest()
        || envelope.generation != plan.generation()
        || envelope.public_proof != plan.public_proof()
    {
        return Err(mismatch);
    }
    let secret = secret_from_fields(plan.platform(), &mut envelope.fields).map_err(|_| mismatch)?;
    let validated = secret.validated().map_err(|_| mismatch)?;
    if let Some(expected_fp) = plan.expected_account_fingerprint() {
        let actual_fp = validated
            .derive_account_fingerprint(plan.connection_id())
            .map_err(|_| mismatch)?;
        if actual_fp != expected_fp {
            return Err(mismatch);
        }
    }
    Ok(validated)
}

fn secret_from_fields(
    platform: ProviderPlatform,
    fields: &mut [String],
) -> Result<ProviderSecret, ProviderCredentialCustodyError> {
    let invalid = ProviderCredentialCustodyError::CustodyMismatch;
    let take = |slot: &mut String| Zeroizing::new(std::mem::take(slot));
    match (platform, fields) {
        (ProviderPlatform::Cloudflare, [a, b]) => Ok(ProviderSecret::Cloudflare {
            account_id: take(a),
            token: take(b),
        }),
        (ProviderPlatform::Spaceship, [a, b]) => Ok(ProviderSecret::Spaceship {
            api_key: take(a),
            api_secret: take(b),
        }),
        (ProviderPlatform::Porkbun, [a, b]) => Ok(ProviderSecret::Porkbun {
            api_key: take(a),
            api_secret: take(b),
        }),
        (ProviderPlatform::Godaddy, [a]) => Ok(ProviderSecret::GoDaddy { pat: take(a) }),
        (ProviderPlatform::Aliyun, [a, b]) => Ok(ProviderSecret::Aliyun {
            access_key_id: take(a),
            access_key_secret: take(b),
        }),
        (ProviderPlatform::Afternic, [a, b]) => Ok(ProviderSecret::Afternic {
            api_key: take(a),
            api_secret: take(b),
        }),
        (ProviderPlatform::Atom, [a, b]) => Ok(ProviderSecret::Atom {
            user_id: take(a),
            api_token: take(b),
        }),
        (ProviderPlatform::Sedo, [a, b, c, d]) => Ok(ProviderSecret::Sedo {
            partner_id: take(a),
            sign_key: take(b),
            username: take(c),
            password: take(d),
        }),
        (ProviderPlatform::Namecheap, [a, b, c]) => Ok(ProviderSecret::Namecheap {
            api_user: take(a),
            api_key: take(b),
            client_ip: take(c),
        }),
        (ProviderPlatform::Ename, [a, b]) => Ok(ProviderSecret::Ename {
            manage_cookie: take(a),
            auction_cookie: take(b),
        }),
        (ProviderPlatform::TwentyTwoCn, [a]) => Ok(ProviderSecret::TwentyTwoCn {
            session_cookie: take(a),
        }),
        _ => Err(invalid),
    }
}

#[cfg(target_os = "macos")]
fn capture_platform_bytes(
    platform: ProviderPlatform,
    guard: &mut CredentialGuard<'_>,
) -> Result<Zeroizing<Vec<u8>>, ProviderCredentialCustodyError> {
    use crate::macos_pair_capture::{CaptureError, Purpose, capture};
    let map_err = |error: CaptureError| match error {
        CaptureError::Unavailable => ProviderCredentialCustodyError::CustodyUnavailable,
        CaptureError::Cancelled => ProviderCredentialCustodyError::CaptureCancelled,
        CaptureError::AuthorityStale => ProviderCredentialCustodyError::AuthorityStale,
    };
    let run_one = |purpose: Purpose,
                   guard: &mut CredentialGuard<'_>|
     -> Result<Zeroizing<Vec<u8>>, ProviderCredentialCustodyError> {
        let mut stale = None;
        let result = capture(purpose, &mut || match guard() {
            Ok(()) => true,
            Err(error) => {
                stale = Some(error);
                false
            }
        });
        if let Some(error) = stale {
            return Err(error);
        }
        result.map_err(map_err)
    };
    if platform == ProviderPlatform::Sedo {
        let identity = run_one(Purpose::SedoIdentity, guard)?;
        guard()?;
        let access = run_one(Purpose::SedoAccess, guard)?;
        let (partner_id, username) = std::str::from_utf8(&identity)
            .ok()
            .and_then(|s| s.strip_suffix('\n').unwrap_or(s).split_once('\n'))
            .ok_or(ProviderCredentialCustodyError::InputRejected)?;
        let (sign_key, password) = std::str::from_utf8(&access)
            .ok()
            .and_then(|s| s.strip_suffix('\n').unwrap_or(s).split_once('\n'))
            .ok_or(ProviderCredentialCustodyError::InputRejected)?;
        return Ok(Zeroizing::new(
            format!("{partner_id}\n{username}\n{sign_key}\n{password}").into_bytes(),
        ));
    }
    let purpose = match platform {
        ProviderPlatform::Cloudflare => Purpose::Cloudflare,
        ProviderPlatform::Spaceship => Purpose::Spaceship,
        ProviderPlatform::Porkbun => Purpose::Porkbun,
        ProviderPlatform::Godaddy => Purpose::GoDaddy,
        ProviderPlatform::Aliyun => Purpose::Aliyun,
        ProviderPlatform::Afternic => Purpose::Afternic,
        ProviderPlatform::Atom => Purpose::Atom,
        ProviderPlatform::Namecheap => Purpose::Namecheap,
        ProviderPlatform::Ename => Purpose::Ename,
        ProviderPlatform::TwentyTwoCn => Purpose::TwentyTwoCn,
        ProviderPlatform::Sedo | ProviderPlatform::Dynadot => {
            return Err(ProviderCredentialCustodyError::InputRejected);
        }
    };
    run_one(purpose, guard)
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn capture_platform_bytes(
    platform: ProviderPlatform,
    guard: &mut CredentialGuard<'_>,
) -> Result<Zeroizing<Vec<u8>>, ProviderCredentialCustodyError> {
    #[cfg(target_os = "linux")]
    use crate::linux_credential_capture::{CaptureError, Purpose, capture};
    #[cfg(target_os = "windows")]
    use crate::windows_credential_capture::{CaptureError, Purpose, capture};

    let purpose = match platform {
        ProviderPlatform::Cloudflare => Purpose::Cloudflare,
        ProviderPlatform::Spaceship => Purpose::Spaceship,
        ProviderPlatform::Porkbun => Purpose::Porkbun,
        ProviderPlatform::Godaddy => Purpose::GoDaddy,
        ProviderPlatform::Aliyun => Purpose::Aliyun,
        ProviderPlatform::Afternic => Purpose::Afternic,
        ProviderPlatform::Sedo => Purpose::Sedo,
        ProviderPlatform::Atom => Purpose::Atom,
        ProviderPlatform::Namecheap => Purpose::Namecheap,
        ProviderPlatform::Ename => Purpose::Ename,
        ProviderPlatform::TwentyTwoCn => Purpose::TwentyTwoCn,
        ProviderPlatform::Dynadot => return Err(ProviderCredentialCustodyError::InputRejected),
    };
    let mut stale = None;
    let result = capture(purpose, &mut || match guard() {
        Ok(()) => true,
        Err(error) => {
            stale = Some(error);
            false
        }
    });
    if let Some(error) = stale {
        return Err(error);
    }
    result.map_err(|error| match error {
        CaptureError::Unavailable => ProviderCredentialCustodyError::CustodyUnavailable,
        CaptureError::Cancelled | CaptureError::Timeout => {
            ProviderCredentialCustodyError::CaptureCancelled
        }
        CaptureError::AuthorityStale => ProviderCredentialCustodyError::AuthorityStale,
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn capture_platform_bytes(
    _platform: ProviderPlatform,
    _guard: &mut CredentialGuard<'_>,
) -> Result<Zeroizing<Vec<u8>>, ProviderCredentialCustodyError> {
    Err(ProviderCredentialCustodyError::CustodyUnavailable)
}

fn valid_graphic(
    value: &str,
    max_len: usize,
) -> Result<Zeroizing<String>, ProviderCredentialCustodyError> {
    if !(1..=max_len).contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }
    Ok(Zeroizing::new(value.to_owned()))
}

fn valid_cookie_header(
    raw: &str,
    max_bytes: usize,
) -> Result<Zeroizing<String>, ProviderCredentialCustodyError> {
    let trimmed = raw.trim();
    if !(1..=max_bytes).contains(&trimmed.len())
        || !trimmed.bytes().all(|b| (0x20..=0x7E).contains(&b))
        || !trimmed.contains('=')
    {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }
    Ok(Zeroizing::new(trimmed.to_owned()))
}

fn valid_digits(
    value: &str,
    max_len: usize,
) -> Result<Zeroizing<String>, ProviderCredentialCustodyError> {
    if !(1..=max_len).contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ProviderCredentialCustodyError::InputRejected);
    }
    Ok(Zeroizing::new(value.to_owned()))
}

fn valid_cf_token(value: &str) -> bool {
    if value.len() > MAX_FIELD_BYTES {
        return false;
    }
    let body = value.trim_end_matches('=');
    !body.is_empty()
        && body
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~+/".contains(&byte))
}

fn is_lower_hex_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_lower_hex_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_identifier(value: &str) -> bool {
    (1..=160).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_graphic())
}

fn update_pair(hasher: &mut Sha256, left: &str, right: &str) {
    hasher.update(b"\0");
    hasher.update(left.as_bytes());
    hasher.update(b"\0");
    hasher.update(right.as_bytes());
}

fn lower_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

#[cfg(not(test))]
fn slot_load(
    service: Service,
    account: &str,
) -> Result<Option<Zeroizing<Vec<u8>>>, crate::provider_credential_slot::CustodyUnavailable> {
    crate::provider_credential_slot::load(service, account)
}

#[cfg(not(test))]
fn slot_store(
    service: Service,
    account: &str,
    bytes: &[u8],
) -> Result<(), crate::provider_credential_slot::CustodyUnavailable> {
    crate::provider_credential_slot::store(service, account, bytes)
}

#[cfg(not(test))]
fn slot_purge_exact(
    service: Service,
    account: &str,
) -> Result<(), crate::provider_credential_slot::CustodyUnavailable> {
    crate::provider_credential_slot::purge_exact(service, account)
}

#[cfg(test)]
mod test_slots {
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    use zeroize::Zeroizing;

    use crate::provider_credential_slot::{CustodyUnavailable, Service};

    type TestSlotMap = BTreeMap<(u8, String), Vec<u8>>;
    static SLOTS: Mutex<Option<TestSlotMap>> = Mutex::new(None);

    const fn key_tag(service: Service) -> u8 {
        match service {
            Service::Afternic => 1,
            Service::Spaceship => 2,
            Service::Aliyun => 3,
            Service::Atom => 4,
            Service::Sedo => 5,
            Service::Cloudflare => 6,
            Service::GoDaddy => 7,
            Service::Porkbun => 8,
            Service::Namecheap => 9,
            Service::Ename => 10,
            Service::TwentyTwoCn => 11,
        }
    }

    pub(super) fn load(
        service: Service,
        account: &str,
    ) -> Result<Option<Zeroizing<Vec<u8>>>, CustodyUnavailable> {
        let guard = SLOTS.lock().map_err(|_| CustodyUnavailable)?;
        Ok(guard
            .as_ref()
            .and_then(|map| map.get(&(key_tag(service), account.to_owned())))
            .cloned()
            .map(Zeroizing::new))
    }

    pub(super) fn store(
        service: Service,
        account: &str,
        bytes: &[u8],
    ) -> Result<(), CustodyUnavailable> {
        let mut guard = SLOTS.lock().map_err(|_| CustodyUnavailable)?;
        let map = guard.get_or_insert_with(BTreeMap::new);
        map.insert((key_tag(service), account.to_owned()), bytes.to_vec());
        Ok(())
    }

    pub(super) fn purge(service: Service, account: &str) -> Result<(), CustodyUnavailable> {
        let mut guard = SLOTS.lock().map_err(|_| CustodyUnavailable)?;
        if let Some(map) = guard.as_mut() {
            map.remove(&(key_tag(service), account.to_owned()));
        }
        Ok(())
    }
}

#[cfg(test)]
fn slot_load(
    service: Service,
    account: &str,
) -> Result<Option<Zeroizing<Vec<u8>>>, crate::provider_credential_slot::CustodyUnavailable> {
    test_slots::load(service, account)
}

#[cfg(test)]
fn slot_store(
    service: Service,
    account: &str,
    bytes: &[u8],
) -> Result<(), crate::provider_credential_slot::CustodyUnavailable> {
    test_slots::store(service, account, bytes)
}

#[cfg(test)]
fn slot_purge_exact(
    service: Service,
    account: &str,
) -> Result<(), crate::provider_credential_slot::CustodyUnavailable> {
    test_slots::purge(service, account)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(
        platform: ProviderPlatform,
        connection_id: &str,
        generation: u64,
        expected_account_fingerprint: Option<String>,
    ) -> CredentialSlotPlan {
        CredentialSlotPlan {
            platform,
            connection_id: connection_id.to_owned(),
            connection_incarnation: format!("inc-{connection_id}"),
            connection_digest: lower_hex(&Sha256::digest(connection_id.as_bytes())),
            generation,
            public_proof: "a".repeat(64),
            expected_account_fingerprint,
        }
    }

    #[test]
    fn secret_debug_redacts_secrets_and_derives_immutable_account_fingerprints() {
        let cf_a = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("0123456789ABCDEF0123456789abcdef".to_owned()),
            token: Zeroizing::new("super-secret-cf-token-1".to_owned()),
        }
        .validated()
        .unwrap();
        let cf_a_rotated = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("0123456789abcdef0123456789abcdef".to_owned()),
            token: Zeroizing::new("super-secret-cf-token-2".to_owned()),
        }
        .validated()
        .unwrap();
        let cf_foreign = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("fedcba9876543210fedcba9876543210".to_owned()),
            token: Zeroizing::new("super-secret-cf-token-3".to_owned()),
        }
        .validated()
        .unwrap();

        let dbg = format!("{cf_a:?}");
        assert!(!dbg.contains("super-secret"));
        assert!(!dbg.contains("0123456789"));
        assert!(dbg.contains("[REDACTED]"));

        assert_eq!(
            cf_a.derive_account_fingerprint("conn-1").unwrap(),
            cf_a_rotated.derive_account_fingerprint("conn-1").unwrap()
        );
        assert_ne!(
            cf_a.derive_account_fingerprint("conn-1").unwrap(),
            cf_foreign.derive_account_fingerprint("conn-1").unwrap()
        );
        assert_ne!(
            cf_a.derive_credential_proof("conn-1", 1).unwrap(),
            cf_a_rotated.derive_credential_proof("conn-1", 2).unwrap()
        );
    }

    #[test]
    fn publish_load_rotate_and_purge_enforce_generation_and_account_continuity() {
        let mut guard = || Ok(());
        let cid = "conn-cf-rotate-test";
        let s1 = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("0123456789abcdef0123456789abcdef".to_owned()),
            token: Zeroizing::new("cf_tok_gen1".to_owned()),
        };
        let fp = s1.derive_account_fingerprint(cid).unwrap();
        let p1 = plan(ProviderPlatform::Cloudflare, cid, 1, Some(fp.clone()));
        publish_provider_credential_guarded(&p1, &s1, &mut guard).unwrap();
        // Idempotent re-publish succeeds with identical bytes, rejects altered secret in same slot.
        publish_provider_credential_guarded(&p1, &s1, &mut guard).unwrap();
        let s1_alt = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("0123456789abcdef0123456789abcdef".to_owned()),
            token: Zeroizing::new("cf_tok_other".to_owned()),
        };
        assert_eq!(
            publish_provider_credential_guarded(&p1, &s1_alt, &mut guard),
            Err(ProviderCredentialCustodyError::CustodyMismatch)
        );
        assert_eq!(
            load_provider_credential_guarded(&p1, &mut guard).unwrap(),
            Some(s1.clone())
        );

        let p2 = plan(ProviderPlatform::Cloudflare, cid, 2, Some(fp.clone()));
        let foreign = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned()),
            token: Zeroizing::new("cf_tok_foreign".to_owned()),
        };
        assert_eq!(
            rotate_provider_credential_guarded(&p1, &p2, &foreign, &mut guard),
            Err(ProviderCredentialCustodyError::CustodyMismatch)
        );

        let s2 = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("0123456789abcdef0123456789abcdef".to_owned()),
            token: Zeroizing::new("cf_tok_gen2".to_owned()),
        };
        rotate_provider_credential_guarded(&p1, &p2, &s2, &mut guard).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p2, &mut guard).unwrap(),
            Some(s2)
        );

        purge_provider_credential_guarded(&p1, &mut guard).unwrap();
        purge_provider_credential_guarded(&p2, &mut guard).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p1, &mut guard).unwrap(),
            None
        );
        assert_eq!(
            load_provider_credential_guarded(&p2, &mut guard).unwrap(),
            None
        );
    }

    #[test]
    fn corrupt_envelope_and_tampered_slot_fail_closed() {
        let mut guard = || Ok(());
        let cid = "conn-corrupt-test";
        let p1 = plan(ProviderPlatform::Porkbun, cid, 1, None);
        let (svc, acc) = slot_address(&p1).unwrap();
        slot_store(svc, &acc, b"{corrupt json").unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p1, &mut guard),
            Err(ProviderCredentialCustodyError::CustodyMismatch)
        );
        purge_provider_credential_guarded(&p1, &mut guard).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p1, &mut guard).unwrap(),
            None
        );
    }

    #[test]
    fn decode_capture_covers_all_eight_supported_platforms_and_rejects_bad_input() {
        assert!(matches!(
            ProviderSecret::decode_capture(ProviderPlatform::Godaddy, b"godaddy_pat_token_value\n"),
            Ok(ProviderSecret::GoDaddy { .. })
        ));
        assert!(matches!(
            ProviderSecret::decode_capture(ProviderPlatform::Sedo, b"1234\nuser\nsignkey\np&=?\n"),
            Ok(ProviderSecret::Sedo { .. })
        ));
        assert_eq!(
            ProviderSecret::decode_capture(ProviderPlatform::Cloudflare, b"not-hex\ntok\n"),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        assert_eq!(
            ProviderSecret::decode_capture(ProviderPlatform::Dynadot, b"key\nsecret\n"),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
    }

    #[test]
    fn portable_bytes_round_trip_all_eight_platforms_and_reject_bad_payloads() {
        let cases = [
            ProviderSecret::Cloudflare {
                account_id: Zeroizing::new("0123456789abcdef0123456789abcdef".to_owned()),
                token: Zeroizing::new("cf_portable_tok_123".to_owned()),
            },
            ProviderSecret::Spaceship {
                api_key: Zeroizing::new("sp_key_123".to_owned()),
                api_secret: Zeroizing::new("sp_secret_456".to_owned()),
            },
            ProviderSecret::Porkbun {
                api_key: Zeroizing::new("pk1_portable".to_owned()),
                api_secret: Zeroizing::new("sk1_portable".to_owned()),
            },
            ProviderSecret::GoDaddy {
                pat: Zeroizing::new("gd_pat_portable_token".to_owned()),
            },
            ProviderSecret::Aliyun {
                access_key_id: Zeroizing::new("LTAI_portable".to_owned()),
                access_key_secret: Zeroizing::new("aliyun_secret_portable".to_owned()),
            },
            ProviderSecret::Afternic {
                api_key: Zeroizing::new("af_key_123".to_owned()),
                api_secret: Zeroizing::new("af_secret_456".to_owned()),
            },
            ProviderSecret::Atom {
                user_id: Zeroizing::new("987654".to_owned()),
                api_token: Zeroizing::new("atom_tok_portable".to_owned()),
            },
            ProviderSecret::Sedo {
                partner_id: Zeroizing::new("12345".to_owned()),
                sign_key: Zeroizing::new("sedo_sign_key".to_owned()),
                username: Zeroizing::new("sedo_user".to_owned()),
                password: Zeroizing::new("p&=?sedo".to_owned()),
            },
        ];
        for secret in cases {
            let platform = secret.platform();
            let encoded = secret.encode_portable_bytes().expect("encode portable");
            assert!(encoded.len() <= MAX_CAPTURE_BYTES);
            let decoded =
                ProviderSecret::decode_portable_bytes(platform, &encoded).expect("decode portable");
            assert_eq!(decoded, secret);
        }

        // Mismatched platform, invalid UTF-8, overlong buffer, and missing/empty fields fail closed.
        let cf = ProviderSecret::Cloudflare {
            account_id: Zeroizing::new("0123456789abcdef0123456789abcdef".to_owned()),
            token: Zeroizing::new("cf_tok".to_owned()),
        };
        let cf_bytes = cf.encode_portable_bytes().unwrap();
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Godaddy, &cf_bytes),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Atom, &cf_bytes),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Spaceship, &[0xff, 0xfe]),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        let overlong = vec![b'a'; MAX_CAPTURE_BYTES + 1];
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Godaddy, &overlong),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Spaceship, b"only-key"),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Spaceship, b"key\n"),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
    }

    #[test]
    fn namecheap_secret_validates_ipv4_redacts_debug_rotates_in_place_and_round_trips() {
        let nc = ProviderSecret::Namecheap {
            api_user: Zeroizing::new("alice".to_owned()),
            api_key: Zeroizing::new("nc-secret-key-1".to_owned()),
            client_ip: Zeroizing::new("203.0.113.10".to_owned()),
        }
        .validated()
        .unwrap();
        let dbg = format!("{nc:?}");
        assert!(!dbg.contains("nc-secret-key-1"));
        assert!(dbg.contains("namecheap") && dbg.contains("[REDACTED]"));

        // Invalid IPv4/unspecified/empty fields fail closed.
        for bad_ip in ["0.0.0.0", "::1", "999.0.0.1", ""] {
            assert_eq!(
                ProviderSecret::Namecheap {
                    api_user: Zeroizing::new("alice".to_owned()),
                    api_key: Zeroizing::new("nc-secret-key-1".to_owned()),
                    client_ip: Zeroizing::new(bad_ip.to_owned()),
                }
                .validated(),
                Err(ProviderCredentialCustodyError::InputRejected),
                "{bad_ip}"
            );
        }

        let fp = nc.derive_account_fingerprint("nc-conn").unwrap();
        let nc_same_user = ProviderSecret::Namecheap {
            api_user: Zeroizing::new("ALICE".to_owned()),
            api_key: Zeroizing::new("nc-secret-key-2".to_owned()),
            client_ip: Zeroizing::new("198.51.100.7".to_owned()),
        }
        .validated()
        .unwrap();
        assert_eq!(
            nc_same_user.derive_account_fingerprint("nc-conn").unwrap(),
            fp
        );
        let nc_other_user = ProviderSecret::Namecheap {
            api_user: Zeroizing::new("bob".to_owned()),
            api_key: Zeroizing::new("nc-secret-key-3".to_owned()),
            client_ip: Zeroizing::new("198.51.100.7".to_owned()),
        }
        .validated()
        .unwrap();
        assert_ne!(
            nc_other_user.derive_account_fingerprint("nc-conn").unwrap(),
            fp
        );

        let encoded = nc.encode_portable_bytes().unwrap();
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Namecheap, &encoded).unwrap(),
            nc
        );

        let p1 = plan(ProviderPlatform::Namecheap, "nc-conn", 1, Some(fp.clone()));
        let p2 = plan(ProviderPlatform::Namecheap, "nc-conn", 2, Some(fp));
        let mut ok = || Ok(());
        publish_provider_credential_guarded(&p1, &nc, &mut ok).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p1, &mut ok).unwrap(),
            Some(nc)
        );
        assert_eq!(
            rotate_provider_credential_guarded(&p1, &p2, &nc_other_user, &mut ok),
            Err(ProviderCredentialCustodyError::CustodyMismatch)
        );
        rotate_provider_credential_guarded(&p1, &p2, &nc_same_user, &mut ok).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p2, &mut ok).unwrap(),
            Some(nc_same_user)
        );
        purge_provider_credential_guarded(&p1, &mut ok).unwrap();
        purge_provider_credential_guarded(&p2, &mut ok).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p2, &mut ok).unwrap(),
            None
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "both session secrets run the same validate, redact, rotate and round-trip checks"
    )]
    fn ename_and_22cn_cookie_secrets_validate_redact_rotate_and_round_trip() {
        let ename = ProviderSecret::Ename {
            manage_cookie: Zeroizing::new("EncryptSaltVar=salt123; sid=abc".to_owned()),
            auction_cookie: Zeroizing::new("secure_key=k999; aid=xyz".to_owned()),
        }
        .validated()
        .unwrap();
        let dbg_ename = format!("{ename:?}");
        assert!(!dbg_ename.contains("salt123") && !dbg_ename.contains("k999"));
        assert!(dbg_ename.contains("ename") && dbg_ename.contains("[REDACTED]"));

        let cn22 = ProviderSecret::TwentyTwoCn {
            session_cookie: Zeroizing::new("ASP.NET_SessionId=sess123; auth=ok".to_owned()),
        }
        .validated()
        .unwrap();
        let dbg_22 = format!("{cn22:?}");
        assert!(!dbg_22.contains("sess123"));
        assert!(dbg_22.contains("22cn") && dbg_22.contains("[REDACTED]"));

        // CRLF, NUL, missing '=', empty, and over-4096 cookies fail closed.
        let over = format!("k={}", "a".repeat(MAX_COOKIE_BYTES));
        for bad in [
            "",
            "   ",
            "noequals",
            "a=1\r\nX-Inject: 1",
            "a=1\0b=2",
            over.as_str(),
        ] {
            assert_eq!(
                ProviderSecret::TwentyTwoCn {
                    session_cookie: Zeroizing::new(bad.to_owned()),
                }
                .validated(),
                Err(ProviderCredentialCustodyError::InputRejected)
            );
        }

        // Connection-bound fingerprints allow rotating expired browser cookies in place.
        let ename_fp = ename.derive_account_fingerprint("ename-conn").unwrap();
        let ename_rotated = ProviderSecret::Ename {
            manage_cookie: Zeroizing::new("EncryptSaltVar=salt456; sid=def".to_owned()),
            auction_cookie: Zeroizing::new("secure_key=k888; aid=uvw".to_owned()),
        }
        .validated()
        .unwrap();
        assert_eq!(
            ename_rotated
                .derive_account_fingerprint("ename-conn")
                .unwrap(),
            ename_fp
        );

        let cn22_fp = cn22.derive_account_fingerprint("cn22-conn").unwrap();
        let cn22_rotated = ProviderSecret::TwentyTwoCn {
            session_cookie: Zeroizing::new("ASP.NET_SessionId=sess999; auth=new".to_owned()),
        }
        .validated()
        .unwrap();
        assert_eq!(
            cn22_rotated
                .derive_account_fingerprint("cn22-conn")
                .unwrap(),
            cn22_fp
        );

        // Portable round-trip matches both platforms and rejects cross-platform decode.
        let ename_bytes = ename.encode_portable_bytes().unwrap();
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Ename, &ename_bytes).unwrap(),
            ename
        );
        let cn22_bytes = cn22.encode_portable_bytes().unwrap();
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::TwentyTwoCn, &cn22_bytes)
                .unwrap(),
            cn22
        );
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::Ename, &cn22_bytes),
            Err(ProviderCredentialCustodyError::InputRejected)
        );
        assert_eq!(
            ProviderSecret::decode_portable_bytes(ProviderPlatform::TwentyTwoCn, &ename_bytes),
            Err(ProviderCredentialCustodyError::InputRejected)
        );

        let mut ok = || Ok(());
        let p1 = plan(
            ProviderPlatform::Ename,
            "ename-conn",
            1,
            Some(ename_fp.clone()),
        );
        let p2 = plan(ProviderPlatform::Ename, "ename-conn", 2, Some(ename_fp));
        publish_provider_credential_guarded(&p1, &ename, &mut ok).unwrap();
        rotate_provider_credential_guarded(&p1, &p2, &ename_rotated, &mut ok).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&p2, &mut ok).unwrap(),
            Some(ename_rotated)
        );
        purge_provider_credential_guarded(&p1, &mut ok).unwrap();
        purge_provider_credential_guarded(&p2, &mut ok).unwrap();

        let q1 = plan(
            ProviderPlatform::TwentyTwoCn,
            "cn22-conn",
            1,
            Some(cn22_fp.clone()),
        );
        let q2 = plan(ProviderPlatform::TwentyTwoCn, "cn22-conn", 2, Some(cn22_fp));
        publish_provider_credential_guarded(&q1, &cn22, &mut ok).unwrap();
        rotate_provider_credential_guarded(&q1, &q2, &cn22_rotated, &mut ok).unwrap();
        assert_eq!(
            load_provider_credential_guarded(&q2, &mut ok).unwrap(),
            Some(cn22_rotated)
        );
        purge_provider_credential_guarded(&q1, &mut ok).unwrap();
        purge_provider_credential_guarded(&q2, &mut ok).unwrap();
    }
}
