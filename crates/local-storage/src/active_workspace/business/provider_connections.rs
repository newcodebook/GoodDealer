//! Unified provider connection lifecycle, in-place credential rotation, and normalized role scans.
//! All secrets stay outside `SQLCipher`; `SQLite` stores only non-secret descriptors, fingerprints,
//! credential generation counters, and normalized provider observations.

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::assets::import_discovered_asset;
use super::provider_action_evidence::random_id;
use super::provider_observations::{
    CloudflareDnsProjectionEntry, append_cloudflare_dns_projection_outbox_and_head,
    reconcile_live_zone_binding_with_delegation,
    reconcile_live_zone_binding_with_latest_delegation,
};
use super::{
    BusinessDatabase, BusinessDatabaseError, hex_digest, is_uuid_v4, validate_domain_asset_id,
    validate_sha256_hex, validate_timestamp,
};
use crate::active_workspace::launch_platforms::LAUNCH_PLATFORMS;

const VALID_ROLES: [&str; 4] = ["registrar", "dns", "marketplace", "acquisition"];
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnectionRecord {
    pub connection_id: String,
    pub connection_incarnation_id: String,
    pub platform: String,
    pub display_label: String,
    pub roles: Vec<String>,
    pub granted_capabilities: Vec<String>,
    pub credential_generation: u64,
    pub credential_use_state: String,
    pub lifecycle_status: String,
    pub validation_status: String,
    pub account_fingerprint: Option<String>,
    pub credential_proof: Option<String>,
    pub last_validated_at: Option<String>,
    pub active_credential_changed_at: String,
    pub purged_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ConnectProviderInput<'a> {
    pub connection_id: &'a str,
    pub connection_incarnation_id: Option<&'a str>,
    pub platform: &'a str,
    pub display_label: &'a str,
    pub roles: &'a [String],
    pub granted_capabilities: &'a [String],
    pub account_fingerprint: &'a str,
    pub credential_proof: Option<&'a str>,
    pub validation_status: &'a str,
    pub at: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RotateProviderInput<'a> {
    pub connection_id: &'a str,
    pub display_label: Option<&'a str>,
    pub roles: &'a [String],
    pub granted_capabilities: &'a [String],
    pub account_fingerprint: &'a str,
    pub credential_proof: Option<&'a str>,
    pub validation_status: &'a str,
    pub at: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrarScanItem {
    pub domain: String,
    pub registrar_name: Option<String>,
    pub registered_on: Option<String>,
    pub expires_on: Option<String>,
    pub auto_renew: Option<bool>,
    pub registrar_lock: Option<bool>,
    pub authoritative_nameservers: Vec<String>,
    pub provider_version_token: String,
    #[serde(default = "default_true")]
    pub is_active_registration: bool,
}

const fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsRecordScanItem {
    pub record_key: String,
    pub record_type: String,
    pub owner_name_ascii: String,
    pub ttl_seconds: Option<i64>,
    pub priority: Option<i64>,
    pub canonical_value: String,
    pub proxied: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsZoneScanItem {
    pub domain: String,
    pub zone_status: String,
    pub authoritative_nameservers: Vec<String>,
    pub dnssec_status: String,
    pub availability: String,
    pub records: Vec<DnsRecordScanItem>,
    pub provider_version_token: String,
    pub external_zone_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceListingScanItem {
    pub domain: String,
    pub listing_status: String,
    pub asking_price_currency: Option<String>,
    pub asking_price_amount: Option<String>,
    pub for_sale: Option<bool>,
    pub fixed_price: Option<bool>,
    pub availability: String,
    pub provider_version_token: String,
    pub external_listing_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "role", content = "items", rename_all = "snake_case")]
pub enum RoleScanPayload {
    Registrar(Vec<RegistrarScanItem>),
    Dns(Vec<DnsZoneScanItem>),
    Marketplace(Vec<MarketplaceListingScanItem>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RoleScanCommitInput<'a> {
    pub connection_id: &'a str,
    pub device_id: &'a str,
    pub lease_epoch: u64,
    pub observed_at: &'a str,
    pub account_scope_digest: Option<&'a str>,
    pub payload: RoleScanPayload,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleScanReceipt {
    pub scan_id: String,
    pub observation_run_id: Option<String>,
    pub platform: String,
    pub role: String,
    pub observed: u32,
    pub imported: u32,
    pub skipped: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DelegationObservationInput<'a> {
    pub entity_id: &'a str,
    pub connection_id: &'a str,
    pub nameservers: &'a [String],
    pub observed_at: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ImmediateListingAnchorInput<'a> {
    pub platform: &'a str,
    pub connection_id: &'a str,
    pub entity_id: &'a str,
    pub listing_status: &'a str,
    pub currency: Option<&'a str>,
    pub amount: Option<&'a str>,
    pub for_sale: Option<bool>,
    pub fixed_price: Option<bool>,
    pub observed_at: &'a str,
    pub provider_version_token: &'a str,
    pub external_listing_id: Option<&'a str>,
}

fn validate_platform(platform: &str) -> Result<(), BusinessDatabaseError> {
    if LAUNCH_PLATFORMS.contains(&platform) {
        Ok(())
    } else {
        Err(BusinessDatabaseError::InvalidInput)
    }
}

fn validate_label(label: &str) -> Result<(), BusinessDatabaseError> {
    if crate::portfolio_projection::valid_connection_label(label) {
        Ok(())
    } else {
        Err(BusinessDatabaseError::InvalidInput)
    }
}

pub(super) fn validate_ts(at: &str) -> Result<(), BusinessDatabaseError> {
    validate_timestamp(Some(at.to_owned()))
        .map(|_| ())
        .map_err(|_| BusinessDatabaseError::InvalidInput)
}

fn validate_credential_proof(proof: Option<&str>) -> Result<(), BusinessDatabaseError> {
    if let Some(value) = proof
        && (!(32..=160).contains(&value.len())
            || !value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    Ok(())
}

fn validate_roles(roles: &[String]) -> Result<Vec<String>, BusinessDatabaseError> {
    if roles.is_empty() {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let mut set = BTreeSet::new();
    for role in roles {
        if !VALID_ROLES.contains(&role.as_str()) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        set.insert(role.clone());
    }
    Ok(set.into_iter().collect())
}

fn validate_granted_capabilities(
    platform: &str,
    roles: &[String],
    caps: &[String],
) -> Result<Vec<String>, BusinessDatabaseError> {
    let mut set = BTreeSet::new();
    for cap in caps {
        let mut parts = cap.split(':');
        let (Some(p), Some(role), Some(effect), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(BusinessDatabaseError::InvalidInput);
        };
        if p != platform
            || !roles.iter().any(|r| r == role)
            || !matches!(effect, "observe" | "write")
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        set.insert(cap.clone());
    }
    for cap in &set {
        if let Some(prefix) = cap.strip_suffix(":write") {
            let observe = format!("{prefix}:observe");
            if !set.contains(&observe) {
                return Err(BusinessDatabaseError::InvalidInput);
            }
        }
    }
    Ok(set.into_iter().collect())
}

fn validate_validation_status(status: &str) -> Result<(), BusinessDatabaseError> {
    if matches!(
        status,
        "unknown" | "valid" | "invalid" | "insufficient_scope" | "unreachable"
    ) {
        Ok(())
    } else {
        Err(BusinessDatabaseError::InvalidInput)
    }
}

pub(crate) fn canonical_resource_digest(domain: &str, parts: &[&str]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(domain.as_bytes());
    hasher.update([0]);
    for part in parts {
        hasher.update(u64::try_from(part.len()).unwrap_or(u64::MAX).to_be_bytes());
        hasher.update(part.as_bytes());
    }
    hex_digest(&hasher.finalize())
}

pub(crate) fn validate_nameserver_host(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

pub(super) fn validate_nameservers(ns: &[String]) -> Result<Vec<String>, BusinessDatabaseError> {
    if ns.len() > 16 {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let mut set = BTreeSet::new();
    for host in ns {
        if !validate_nameserver_host(host) || !set.insert(host.clone()) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
    }
    Ok(set.into_iter().collect())
}

pub(super) fn next_local_commit_sequence(
    tx: &Connection,
    at: &str,
) -> Result<i64, BusinessDatabaseError> {
    tx.query_row(
        "UPDATE active_workspace_metadata
            SET local_commit_sequence = local_commit_sequence + 1, updated_at = ?1
          WHERE singleton = 1
        RETURNING local_commit_sequence",
        [at],
        |row| row.get(0),
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)
}

fn check_asset_domain(domain: &str) -> Result<(), BusinessDatabaseError> {
    validate_domain_asset_id(domain).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    if !domain
        .rsplit('.')
        .next()
        .is_some_and(|tld| tld.bytes().any(|b| b.is_ascii_lowercase()))
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    Ok(())
}

fn parse_string_array(raw: &str) -> Result<Vec<String>, BusinessDatabaseError> {
    serde_json::from_str(raw).map_err(|_| BusinessDatabaseError::StorageRejected)
}

pub(super) fn load_connection_tx(
    conn: &Connection,
    workspace_id: &str,
    connection_id: &str,
) -> Result<ProviderConnectionRecord, BusinessDatabaseError> {
    type Row = (
        String,
        String,
        String,
        String,
        String,
        String,
        i64,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
    );
    let row: Row = conn
        .query_row(
            "SELECT connection_id, connection_incarnation_id, provider_kind, display_label,
                    capabilities_json, granted_capabilities_json, credential_generation,
                    credential_use_state, lifecycle_status, validation_status,
                    account_fingerprint, credential_proof, last_validated_at,
                    active_credential_changed_at, purged_at
             FROM local_provider_connections
             WHERE workspace_id = ?1 AND connection_id = ?2 AND deleted_at IS NULL",
            params![workspace_id, connection_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                    r.get(13)?,
                    r.get(14)?,
                ))
            },
        )
        .map_err(|_| BusinessDatabaseError::AssetNotFound)?;
    Ok(ProviderConnectionRecord {
        connection_id: row.0,
        connection_incarnation_id: row.1,
        platform: row.2,
        display_label: row.3,
        roles: parse_string_array(&row.4)?,
        granted_capabilities: parse_string_array(&row.5)?,
        credential_generation: u64::try_from(row.6)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?,
        credential_use_state: row.7,
        lifecycle_status: row.8,
        validation_status: row.9,
        account_fingerprint: row.10,
        credential_proof: row.11,
        last_validated_at: row.12,
        active_credential_changed_at: row.13,
        purged_at: row.14,
    })
}

impl BusinessDatabase {
    pub(crate) fn list_provider_connections(
        &self,
    ) -> Result<Vec<ProviderConnectionRecord>, BusinessDatabaseError> {
        let conn = self.store.raw_connection();
        let mut stmt = conn
            .prepare(
                "SELECT connection_id
                 FROM local_provider_connections
                 WHERE workspace_id = ?1 AND deleted_at IS NULL AND lifecycle_status <> 'deleted'
                 ORDER BY provider_kind COLLATE BINARY, display_label COLLATE BINARY, connection_id COLLATE BINARY",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let ids: Vec<String> = stmt
            .query_map([&self.workspace_id], |row| row.get(0))
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        ids.iter()
            .map(|id| load_connection_tx(conn, &self.workspace_id, id))
            .collect()
    }

    pub(crate) fn load_provider_connection(
        &self,
        connection_id: &str,
    ) -> Result<ProviderConnectionRecord, BusinessDatabaseError> {
        load_connection_tx(
            self.store.raw_connection(),
            &self.workspace_id,
            connection_id,
        )
    }

    pub(crate) fn list_connection_bound_domains(
        &self,
        connection_id: &str,
    ) -> Result<Vec<String>, BusinessDatabaseError> {
        if !is_uuid_v4(connection_id) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let conn = self.store.raw_connection();
        let _ = load_connection_tx(conn, &self.workspace_id, connection_id)?;
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT entity_id
                 FROM domain_asset_provider_bindings
                 WHERE workspace_id = ?1
                   AND connection_id = ?2
                   AND validation_status != 'detached'
                 ORDER BY entity_id COLLATE BINARY",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        stmt.query_map(params![&self.workspace_id, connection_id], |row| row.get(0))
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<String>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    pub(crate) fn connect_provider_connection_guarded(
        &mut self,
        input: &ConnectProviderInput<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<ProviderConnectionRecord, BusinessDatabaseError> {
        if !is_uuid_v4(input.connection_id) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_platform(input.platform)?;
        validate_label(input.display_label)?;
        validate_sha256_hex(input.account_fingerprint)?;
        validate_credential_proof(input.credential_proof)?;
        validate_validation_status(input.validation_status)?;
        validate_ts(input.at)?;
        let roles = validate_roles(input.roles)?;
        let caps =
            validate_granted_capabilities(input.platform, &roles, input.granted_capabilities)?;
        let roles_json =
            serde_json::to_string(&roles).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let caps_json =
            serde_json::to_string(&caps).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let incarnation_id = match input.connection_incarnation_id {
            Some(id) => {
                if !is_uuid_v4(id) {
                    return Err(BusinessDatabaseError::InvalidInput);
                }
                id.to_owned()
            }
            None => random_id()?,
        };

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        tx.execute(
            "INSERT INTO local_provider_connections
             (workspace_id, connection_id, connection_incarnation_id, provider_kind, display_label,
              active_credential_changed_at, lifecycle_status, capabilities_json, granted_capabilities_json,
              created_at, last_validated_at, validation_status, credential_generation,
              credential_use_state, account_fingerprint, credential_proof)
             VALUES (?1,?2,?3,?4,?5,?6,'active',?7,?8,?6,?6,?9,1,'active',?10,?11)",
            params![
                self.workspace_id,
                input.connection_id,
                incarnation_id,
                input.platform,
                input.display_label,
                input.at,
                roles_json,
                caps_json,
                input.validation_status,
                input.account_fingerprint,
                input.credential_proof,
            ],
        )
        .map_err(|_| BusinessDatabaseError::MutationConflict)?;
        let record = load_connection_tx(&tx, &self.workspace_id, input.connection_id)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(record)
    }

    /// Rotates credentials in place on an active connection without severing domain bindings.
    /// Rejects cross-account replacement at both the application guard and SQLite trigger layers.
    pub(crate) fn rotate_provider_connection_guarded(
        &mut self,
        input: &RotateProviderInput<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<ProviderConnectionRecord, BusinessDatabaseError> {
        if !is_uuid_v4(input.connection_id) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_sha256_hex(input.account_fingerprint)?;
        validate_credential_proof(input.credential_proof)?;
        validate_validation_status(input.validation_status)?;
        validate_ts(input.at)?;
        let roles = validate_roles(input.roles)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let current = load_connection_tx(&tx, &self.workspace_id, input.connection_id)?;
        if current.lifecycle_status != "active"
            || current.credential_use_state == "revoked"
            || current.credential_generation >= MAX_SAFE_INTEGER
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if current
            .account_fingerprint
            .as_deref()
            .is_some_and(|existing| existing != input.account_fingerprint)
        {
            return Err(BusinessDatabaseError::MutationConflict);
        }
        let label = match input.display_label {
            Some(value) => {
                validate_label(value)?;
                value.to_owned()
            }
            None => current.display_label.clone(),
        };
        let caps =
            validate_granted_capabilities(&current.platform, &roles, input.granted_capabilities)?;
        let roles_json =
            serde_json::to_string(&roles).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let caps_json =
            serde_json::to_string(&caps).map_err(|_| BusinessDatabaseError::InvalidInput)?;

        let updated = tx
            .execute(
                "UPDATE local_provider_connections
                 SET display_label = ?1,
                     capabilities_json = ?2,
                     granted_capabilities_json = ?3,
                     credential_generation = credential_generation + 1,
                     credential_use_state = 'active',
                     validation_status = ?4,
                     account_fingerprint = ?5,
                     credential_proof = COALESCE(?6, credential_proof),
                     last_validated_at = ?7,
                     active_credential_changed_at = ?7
                 WHERE workspace_id = ?8
                   AND connection_id = ?9
                   AND credential_generation = ?10
                   AND lifecycle_status = 'active'",
                params![
                    label,
                    roles_json,
                    caps_json,
                    input.validation_status,
                    input.account_fingerprint,
                    input.credential_proof,
                    input.at,
                    self.workspace_id,
                    input.connection_id,
                    i64::try_from(current.credential_generation)
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                ],
            )
            .map_err(|_| BusinessDatabaseError::MutationConflict)?;
        if updated != 1 {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let record = load_connection_tx(&tx, &self.workspace_id, input.connection_id)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(record)
    }

    pub(crate) fn revoke_provider_connection_guarded(
        &mut self,
        connection_id: &str,
        at: &str,
        purged: bool,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<ProviderConnectionRecord, BusinessDatabaseError> {
        validate_ts(at)?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let current = load_connection_tx(&tx, &self.workspace_id, connection_id)?;
        let next_use_state = if purged { "revoked" } else { "revoking" };
        let purged_at = purged.then_some(at);
        if current.lifecycle_status != "revoked" || (purged && current.purged_at.is_none()) {
            tx.execute(
                "UPDATE local_provider_connections
                 SET lifecycle_status = 'revoked',
                     credential_use_state = ?1,
                     revoked_at = COALESCE(revoked_at, ?2),
                     purged_at = COALESCE(purged_at, ?3),
                     active_credential_changed_at = ?2
                 WHERE workspace_id = ?4 AND connection_id = ?5",
                params![
                    next_use_state,
                    at,
                    purged_at,
                    self.workspace_id,
                    connection_id
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
        let record = load_connection_tx(&tx, &self.workspace_id, connection_id)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(record)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "normalized role scan commit updates runs, observations, bindings, and Cloudflare projections in one atomic transaction"
    )]
    pub(crate) fn record_provider_role_scan_guarded(
        &mut self,
        input: &RoleScanCommitInput<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<RoleScanReceipt, BusinessDatabaseError> {
        if !is_uuid_v4(input.connection_id)
            || input.device_id.is_empty()
            || input.lease_epoch == 0
            || input.lease_epoch > MAX_SAFE_INTEGER
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        if let Some(digest) = input.account_scope_digest {
            validate_sha256_hex(digest)?;
        }
        validate_ts(input.observed_at)?;
        let role_name = match &input.payload {
            RoleScanPayload::Registrar(_) => "registrar",
            RoleScanPayload::Dns(_) => "dns",
            RoleScanPayload::Marketplace(_) => "marketplace",
        };
        let scan_id = random_id()?;
        let run_id = random_id()?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let conn_rec = load_connection_tx(&tx, &self.workspace_id, input.connection_id)?;
        if conn_rec.lifecycle_status != "active"
            || conn_rec.credential_use_state != "active"
            || conn_rec.validation_status != "valid"
            || !conn_rec.roles.iter().any(|r| r == role_name)
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let epoch_i64 =
            i64::try_from(input.lease_epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let gen_i64 = i64::try_from(conn_rec.credential_generation)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        tx.execute(
            "INSERT INTO provider_role_scans
             (workspace_id, scan_id, connection_id, platform, role, credential_generation,
              connection_incarnation_id, observation_run_id, request_device_id,
              request_lease_epoch, account_scope_digest, scan_status, pending_since)
             VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8,?9,?10,'pending',?11)",
            params![
                self.workspace_id,
                scan_id,
                input.connection_id,
                conn_rec.platform,
                role_name,
                gen_i64,
                conn_rec.connection_incarnation_id,
                input.device_id,
                epoch_i64,
                input.account_scope_digest,
                input.observed_at,
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let mut observed_count: u32 = 0;
        let mut imported_count: u32 = 0;
        let mut skipped_count: u32 = 0;
        let mut ordinal: i64 = 0;
        let mut run_created = false;
        let ensure_run = |run_created: &mut bool| -> Result<(), BusinessDatabaseError> {
            if !*run_created {
                tx.execute(
                    "INSERT INTO provider_observation_runs
                     (workspace_id, observation_run_id, connection_id, observation_capability, started_at, status)
                     VALUES (?1,?2,?3,?4,?5,'running')",
                    params![
                        self.workspace_id,
                        run_id,
                        input.connection_id,
                        role_name,
                        input.observed_at
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                *run_created = true;
            }
            Ok(())
        };

        match &input.payload {
            RoleScanPayload::Registrar(items) => {
                let mut active_domains = BTreeSet::new();
                for item in items {
                    check_asset_domain(&item.domain)?;
                    if item.provider_version_token.is_empty()
                        || item.provider_version_token.len() > 256
                    {
                        return Err(BusinessDatabaseError::InvalidInput);
                    }
                    observed_count += 1;
                    let mut_id = format!("scan-{scan_id}-{ordinal}");
                    match import_discovered_asset(
                        &tx,
                        &self.workspace_id,
                        &mut_id,
                        input.device_id,
                        input.lease_epoch,
                        input.observed_at,
                        &item.domain,
                    )? {
                        None => {
                            skipped_count += 1;
                            continue;
                        }
                        Some(created) => {
                            if created {
                                imported_count += 1;
                            }
                        }
                    }
                    ensure_run(&mut run_created)?;
                    let asset_gen: i64 = tx
                        .query_row(
                            "SELECT entity_generation FROM domain_assets
                             WHERE workspace_id = ?1 AND entity_id = ?2 AND deleted_at IS NULL",
                            params![self.workspace_id, item.domain],
                            |r| r.get(0),
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    tx.execute(
                        "INSERT INTO provider_observation_targets
                         (workspace_id, observation_run_id, entity_id, ordinal, status, requested_at)
                         VALUES (?1,?2,?3,?4,'requested',?5)",
                        params![
                            self.workspace_id,
                            run_id,
                            item.domain,
                            ordinal,
                            input.observed_at
                        ],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let obs_id = random_id()?;
                    let evidence_status = if item.is_active_registration {
                        "confirmed"
                    } else {
                        "unknown"
                    };
                    tx.execute(
                        "INSERT INTO registrar_observations
                         (workspace_id, observation_id, observation_run_id, entity_id,
                          registrar_name, registered_on, expires_on, auto_renew, registrar_lock,
                          observation_availability, evidence_status, observed_at,
                          provider_version_token, observed_asset_generation)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'available',?10,?11,?12,?13)",
                        params![
                            self.workspace_id,
                            obs_id,
                            run_id,
                            item.domain,
                            item.registrar_name.as_deref().unwrap_or(&conn_rec.platform),
                            item.registered_on,
                            item.expires_on,
                            item.auto_renew.map(i64::from),
                            item.registrar_lock.map(i64::from),
                            evidence_status,
                            input.observed_at,
                            item.provider_version_token,
                            asset_gen,
                        ],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    tx.execute(
                        "UPDATE provider_observation_targets
                         SET status = 'succeeded', completed_at = ?1
                         WHERE workspace_id = ?2 AND observation_run_id = ?3 AND entity_id = ?4",
                        params![input.observed_at, self.workspace_id, run_id, item.domain],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;

                    if item.is_active_registration {
                        active_domains.insert(item.domain.clone());
                        let res_digest = canonical_resource_digest(
                            "gooddealer/registrar-binding/v2",
                            &[&conn_rec.platform, input.connection_id, &item.domain],
                        );
                        let obs_digest = canonical_resource_digest(
                            "gooddealer/registrar-obs/v2",
                            &[&obs_id, &item.provider_version_token],
                        );
                        upsert_singleton_binding_tx(
                            &tx,
                            &self.workspace_id,
                            &item.domain,
                            input.connection_id,
                            &conn_rec.platform,
                            "registration",
                            &res_digest,
                            &obs_digest,
                            conn_rec.credential_generation,
                            input.observed_at,
                        )?;
                    }
                    if !item.authoritative_nameservers.is_empty() {
                        let clean_ns = validate_nameservers(&item.authoritative_nameservers)?;
                        let ns_json = serde_json::to_string(&clean_ns)
                            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
                        tx.execute(
                            "INSERT INTO registrar_delegation_observations
                             (workspace_id, delegation_observation_id, entity_id, connection_id,
                              nameservers_json, observed_at)
                             VALUES (?1,?2,?3,?4,?5,?6)",
                            params![
                                self.workspace_id,
                                random_id()?,
                                item.domain,
                                input.connection_id,
                                ns_json,
                                input.observed_at,
                            ],
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                        let ns_set: BTreeSet<String> = clean_ns.into_iter().collect();
                        reconcile_live_zone_binding_with_delegation(
                            &tx,
                            &self.workspace_id,
                            &item.domain,
                            &ns_set,
                            input.observed_at,
                        )?;
                    }
                    ordinal += 1;
                }
                if skipped_count == 0 {
                    detach_absent_registrar_bindings_tx(
                        &tx,
                        &self.workspace_id,
                        input.connection_id,
                        input.observed_at,
                        &active_domains,
                    )?;
                }
            }
            RoleScanPayload::Dns(zones) => {
                for zone in zones {
                    check_asset_domain(&zone.domain)?;
                    let ns = validate_dns_zone_scan_item(zone)?;
                    observed_count += 1;
                    let mut_id = format!("scan-{scan_id}-{ordinal}");
                    match import_discovered_asset(
                        &tx,
                        &self.workspace_id,
                        &mut_id,
                        input.device_id,
                        input.lease_epoch,
                        input.observed_at,
                        &zone.domain,
                    )? {
                        None => {
                            skipped_count += 1;
                            continue;
                        }
                        Some(created) => {
                            if created {
                                imported_count += 1;
                            }
                        }
                    }
                    ensure_run(&mut run_created)?;
                    let (_, zone_digest, obs_digest) = persist_dns_zone_scan_row_tx(
                        &tx,
                        &self.workspace_id,
                        &scan_id,
                        &run_id,
                        input.connection_id,
                        &conn_rec.platform,
                        ordinal,
                        epoch_i64,
                        input.observed_at,
                        zone,
                        &ns,
                    )?;
                    // Refresh live binding metadata if already bound to this zone, or bind unverified if none exists.
                    upsert_or_refresh_zone_scan_binding_tx(
                        &tx,
                        &self.workspace_id,
                        &zone.domain,
                        input.connection_id,
                        &conn_rec.platform,
                        &zone_digest,
                        &obs_digest,
                        conn_rec.credential_generation,
                        input.observed_at,
                    )?;
                    ordinal += 1;
                }
            }
            RoleScanPayload::Marketplace(listings) => {
                let mut seen_domains = BTreeSet::new();
                for item in listings {
                    check_asset_domain(&item.domain)?;
                    if item.provider_version_token.is_empty()
                        || item.provider_version_token.len() > 256
                        || !matches!(
                            item.listing_status.as_str(),
                            "unlisted"
                                | "draft"
                                | "active"
                                | "reserved"
                                | "sold"
                                | "suspended"
                                | "unknown"
                        )
                    {
                        return Err(BusinessDatabaseError::InvalidInput);
                    }
                    seen_domains.insert(item.domain.clone());
                    observed_count += 1;
                    let mut_id = format!("scan-{scan_id}-{ordinal}");
                    match import_discovered_asset(
                        &tx,
                        &self.workspace_id,
                        &mut_id,
                        input.device_id,
                        input.lease_epoch,
                        input.observed_at,
                        &item.domain,
                    )? {
                        None => {
                            skipped_count += 1;
                            continue;
                        }
                        Some(created) => {
                            if created {
                                imported_count += 1;
                            }
                        }
                    }
                    ensure_run(&mut run_created)?;
                    let asset_gen: i64 = tx
                        .query_row(
                            "SELECT entity_generation FROM domain_assets
                             WHERE workspace_id = ?1 AND entity_id = ?2 AND deleted_at IS NULL",
                            params![self.workspace_id, item.domain],
                            |r| r.get(0),
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    tx.execute(
                        "INSERT INTO provider_observation_targets
                         (workspace_id, observation_run_id, entity_id, ordinal, status, requested_at)
                         VALUES (?1,?2,?3,?4,'requested',?5)",
                        params![
                            self.workspace_id,
                            run_id,
                            item.domain,
                            ordinal,
                            input.observed_at
                        ],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let listing_key = item.external_listing_id.as_deref().unwrap_or(&item.domain);
                    let binding_digest = canonical_resource_digest(
                        "gooddealer/listing-binding/v2",
                        &[
                            &conn_rec.platform,
                            input.connection_id,
                            &item.domain,
                            listing_key,
                        ],
                    );
                    let obs_digest = canonical_resource_digest(
                        "gooddealer/listing-obs/v2",
                        &[&item.provider_version_token, &item.listing_status],
                    );
                    let binding_generation = upsert_listing_binding_tx(
                        &tx,
                        &self.workspace_id,
                        &item.domain,
                        input.connection_id,
                        &conn_rec.platform,
                        &binding_digest,
                        &obs_digest,
                        &item.listing_status,
                        input.observed_at,
                    )?;
                    let obs_id = random_id()?;
                    tx.execute(
                        "INSERT INTO marketplace_listing_observations
                         (workspace_id, listing_observation_id, observation_run_id, entity_id,
                          marketplace_kind, listing_status, asking_price_currency,
                          asking_price_amount, observed_at, provider_version_token,
                          observation_availability, evidence_status, binding_connection_id,
                          binding_resource_digest, binding_generation, observed_asset_generation,
                          for_sale, fixed_price, confirmed)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'confirmed',?12,?13,?14,?15,?16,?17,0)",
                        params![
                            self.workspace_id,
                            obs_id,
                            run_id,
                            item.domain,
                            conn_rec.platform,
                            item.listing_status,
                            item.asking_price_currency,
                            item.asking_price_amount,
                            input.observed_at,
                            item.provider_version_token,
                            item.availability,
                            input.connection_id,
                            binding_digest,
                            binding_generation,
                            asset_gen,
                            item.for_sale.map(i64::from),
                            item.fixed_price.map(i64::from),
                        ],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    tx.execute(
                        "UPDATE provider_observation_targets
                         SET status = 'succeeded', completed_at = ?1
                         WHERE workspace_id = ?2 AND observation_run_id = ?3 AND entity_id = ?4",
                        params![input.observed_at, self.workspace_id, run_id, item.domain],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    ordinal += 1;
                }
                if skipped_count == 0 {
                    let mut stmt = tx
                        .prepare(
                            "SELECT b.entity_id, b.resource_binding_digest, b.binding_generation, a.entity_generation
                             FROM domain_asset_provider_bindings b
                             JOIN domain_assets a
                               ON a.workspace_id = b.workspace_id AND a.entity_id = b.entity_id AND a.deleted_at IS NULL
                             WHERE b.workspace_id = ?1
                               AND b.connection_id = ?2
                               AND b.resource_kind = 'listing'
                               AND b.validation_status != 'detached'
                             ORDER BY b.entity_id ASC",
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let absent: Vec<(String, String, i64, i64)> = stmt
                        .query_map(params![self.workspace_id, input.connection_id], |r| {
                            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                        })
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?
                        .into_iter()
                        .filter(|(entity_id, ..)| !seen_domains.contains(entity_id))
                        .collect();
                    drop(stmt);
                    for (entity_id, binding_digest, binding_generation, asset_gen) in absent {
                        ensure_run(&mut run_created)?;
                        tx.execute(
                            "INSERT OR IGNORE INTO provider_observation_targets
                             (workspace_id, observation_run_id, entity_id, ordinal, status, requested_at)
                             VALUES (?1,?2,?3,?4,'requested',?5)",
                            params![self.workspace_id, run_id, entity_id, ordinal, input.observed_at],
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                        let seq = next_local_commit_sequence(&tx, input.observed_at)?;
                        tx.execute(
                            "UPDATE domain_asset_provider_bindings
                             SET validation_status = 'detached',
                                 verified_at = NULL,
                                 local_commit_sequence = ?1,
                                 last_observed_at = ?2,
                                 updated_at = CASE WHEN ?2 >= created_at THEN ?2 ELSE created_at END
                             WHERE workspace_id = ?3 AND entity_id = ?4 AND resource_kind = 'listing'
                               AND connection_id = ?5 AND resource_binding_digest = ?6",
                            params![
                                seq,
                                input.observed_at,
                                self.workspace_id,
                                entity_id,
                                input.connection_id,
                                binding_digest,
                            ],
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                        let obs_id = random_id()?;
                        let token = format!("scan-absent-{scan_id}");
                        tx.execute(
                            "INSERT INTO marketplace_listing_observations
                             (workspace_id, listing_observation_id, observation_run_id, entity_id,
                              marketplace_kind, listing_status, asking_price_currency, asking_price_amount,
                              observed_at, provider_version_token, observation_availability, evidence_status,
                              binding_connection_id, binding_resource_digest, binding_generation,
                              observed_asset_generation, for_sale, fixed_price, confirmed)
                             VALUES (?1,?2,?3,?4,?5,'unlisted',NULL,NULL,?6,?7,'available','confirmed',?8,?9,?10,?11,0,NULL,0)",
                            params![
                                self.workspace_id,
                                obs_id,
                                run_id,
                                entity_id,
                                conn_rec.platform,
                                input.observed_at,
                                token,
                                input.connection_id,
                                binding_digest,
                                binding_generation,
                                asset_gen,
                            ],
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                        tx.execute(
                            "UPDATE provider_observation_targets
                             SET status = 'succeeded', completed_at = ?1
                             WHERE workspace_id = ?2 AND observation_run_id = ?3 AND entity_id = ?4",
                            params![input.observed_at, self.workspace_id, run_id, entity_id],
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                        ordinal += 1;
                    }
                }
            }
        }

        let scan_status = if skipped_count > 0 {
            "partial"
        } else {
            "succeeded"
        };
        if run_created {
            tx.execute(
                "UPDATE provider_observation_runs
                 SET status = ?1, completed_at = ?2
                 WHERE workspace_id = ?3 AND observation_run_id = ?4",
                params![scan_status, input.observed_at, self.workspace_id, run_id],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
        let persisted_run_id = run_created.then_some(run_id);
        tx.execute(
            "UPDATE provider_role_scans
             SET observation_run_id = ?1, observed_count = ?2, imported_count = ?3, skipped_count = ?4,
                 scan_status = ?5, completed_at = ?6
             WHERE workspace_id = ?7 AND scan_id = ?8",
            params![
                persisted_run_id,
                i64::from(observed_count),
                i64::from(imported_count),
                i64::from(skipped_count),
                scan_status,
                input.observed_at,
                self.workspace_id,
                scan_id,
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        tx.execute(
            "UPDATE active_workspace_metadata
             SET last_successful_provider_observation_at = ?1, updated_at = ?1
             WHERE singleton = 1",
            [input.observed_at],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(RoleScanReceipt {
            scan_id,
            observation_run_id: persisted_run_id,
            platform: conn_rec.platform,
            role: role_name.to_owned(),
            observed: observed_count,
            imported: imported_count,
            skipped: skipped_count,
        })
    }

    pub(crate) fn record_registrar_delegation_observation_guarded(
        &mut self,
        input: &DelegationObservationInput<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<Vec<String>, BusinessDatabaseError> {
        check_asset_domain(input.entity_id)?;
        validate_ts(input.observed_at)?;
        let ns = validate_nameservers(input.nameservers)?;
        let ns_json =
            serde_json::to_string(&ns).map_err(|_| BusinessDatabaseError::InvalidInput)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        tx.execute(
            "INSERT INTO registrar_delegation_observations
             (workspace_id, delegation_observation_id, entity_id, connection_id,
              nameservers_json, observed_at)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![
                self.workspace_id,
                random_id()?,
                input.entity_id,
                input.connection_id,
                ns_json,
                input.observed_at,
            ],
        )
        .map_err(|_| BusinessDatabaseError::MutationStale)?;
        let ns_set: BTreeSet<String> = ns.iter().cloned().collect();
        reconcile_live_zone_binding_with_delegation(
            &tx,
            &self.workspace_id,
            input.entity_id,
            &ns_set,
            input.observed_at,
        )?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(ns)
    }

    pub(crate) fn record_single_dns_zone_observation_guarded(
        &mut self,
        connection_id: &str,
        device_id: &str,
        lease_epoch: u64,
        observed_at: &str,
        zone: &DnsZoneScanItem,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<Vec<String>, BusinessDatabaseError> {
        if !is_uuid_v4(connection_id) || device_id.is_empty() {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_ts(observed_at)?;
        check_asset_domain(&zone.domain)?;
        let _ = validate_dns_zone_scan_item(zone)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let conn_rec = load_connection_tx(&tx, &self.workspace_id, connection_id)?;
        if conn_rec.lifecycle_status != "active"
            || conn_rec.credential_use_state != "active"
            || !conn_rec.roles.iter().any(|role| role == "dns")
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let mut_id = format!("single-dns-{}", random_id()?);
        if import_discovered_asset(
            &tx,
            &self.workspace_id,
            &mut_id,
            device_id,
            lease_epoch,
            observed_at,
            &zone.domain,
        )?
        .is_none()
        {
            return Err(BusinessDatabaseError::AssetDeleted);
        }
        let ns = record_single_dns_zone_observation_for_workflow_tx(
            &tx,
            &self.workspace_id,
            &conn_rec,
            device_id,
            lease_epoch,
            observed_at,
            zone,
        )?;
        reconcile_live_zone_binding_with_latest_delegation(
            &tx,
            &self.workspace_id,
            &zone.domain,
            observed_at,
        )?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(ns)
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "single transaction records immediate anchor run, listing observation, and anchor watermark"
)]
pub(crate) fn record_marketplace_immediate_anchor_tx(
    tx: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    input: &ImmediateListingAnchorInput<'_>,
) -> Result<String, BusinessDatabaseError> {
    let run_id = random_id()?;
    let obs_id = random_id()?;
    tx.execute(
        "INSERT INTO provider_observation_runs
         (workspace_id, observation_run_id, connection_id, observation_capability, started_at, status)
         VALUES (?1,?2,?3,'marketplace',?4,'running')",
        params![workspace_id, run_id, input.connection_id, input.observed_at],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "INSERT INTO provider_observation_targets
         (workspace_id, observation_run_id, entity_id, ordinal, status, requested_at)
         VALUES (?1,?2,?3,0,'requested',?4)",
        params![workspace_id, run_id, input.entity_id, input.observed_at],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let asset_gen: i64 = tx
        .query_row(
            "SELECT entity_generation FROM domain_assets
             WHERE workspace_id = ?1 AND entity_id = ?2 AND deleted_at IS NULL",
            params![workspace_id, input.entity_id],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::AssetNotFound)?;
    let listing_key = input.external_listing_id.unwrap_or(input.entity_id);
    let binding_digest = canonical_resource_digest(
        "gooddealer/listing-binding/v2",
        &[
            input.platform,
            input.connection_id,
            input.entity_id,
            listing_key,
        ],
    );
    let obs_digest = canonical_resource_digest(
        "gooddealer/listing-obs/v2",
        &[input.provider_version_token, input.listing_status],
    );
    let binding_generation = upsert_listing_binding_tx(
        tx,
        workspace_id,
        input.entity_id,
        input.connection_id,
        input.platform,
        &binding_digest,
        &obs_digest,
        input.listing_status,
        input.observed_at,
    )?;
    tx.execute(
        "INSERT INTO marketplace_listing_observations
         (workspace_id, listing_observation_id, observation_run_id, entity_id,
          marketplace_kind, listing_status, asking_price_currency, asking_price_amount,
          observed_at, provider_version_token, observation_availability, evidence_status,
          binding_connection_id, binding_resource_digest, binding_generation,
          observed_asset_generation, for_sale, fixed_price, confirmed)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'available','confirmed',?11,?12,?13,?14,?15,?16,0)",
        params![
            workspace_id,
            obs_id,
            run_id,
            input.entity_id,
            input.platform,
            input.listing_status,
            input.currency,
            input.amount,
            input.observed_at,
            input.provider_version_token,
            input.connection_id,
            binding_digest,
            binding_generation,
            asset_gen,
            input.for_sale.map(i64::from),
            input.fixed_price.map(i64::from),
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "UPDATE provider_observation_targets
         SET status = 'succeeded', completed_at = ?1
         WHERE workspace_id = ?2 AND observation_run_id = ?3 AND entity_id = ?4",
        params![input.observed_at, workspace_id, run_id, input.entity_id],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "UPDATE provider_observation_runs
         SET status = 'succeeded', completed_at = ?1
         WHERE workspace_id = ?2 AND observation_run_id = ?3",
        params![input.observed_at, workspace_id, run_id],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let anchor_rowid: i64 = tx
        .query_row(
            "SELECT coalesce((
               SELECT rowid FROM provider_role_scans
               WHERE workspace_id = ?1 AND connection_id = ?2 AND role = 'marketplace'
                 AND scan_status IN ('succeeded', 'partial')
               ORDER BY rowid DESC LIMIT 1
             ), 0)",
            params![workspace_id, input.connection_id],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "INSERT INTO marketplace_immediate_anchors
         (workspace_id, platform, observation_run_id, connection_id, anchor_scan_rowid, created_at)
         VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            workspace_id,
            input.platform,
            run_id,
            input.connection_id,
            anchor_rowid,
            input.observed_at
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(run_id)
}

#[expect(
    clippy::too_many_arguments,
    reason = "commits digest-only TXT verification audit row under explicit connection scope"
)]
pub(crate) fn record_dns_verification_txt_digest_tx(
    tx: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    entity_id: &str,
    platform: &str,
    connection_id: &str,
    record_name_ascii: &str,
    txt_value: &str,
    at: &str,
) -> Result<String, BusinessDatabaseError> {
    let value_sha256 = hex_digest(&Sha256::digest(txt_value.as_bytes()));
    tx.execute(
        "INSERT OR IGNORE INTO dns_verification_txt_digests
         (workspace_id, entity_id, platform, connection_id, record_name_ascii, value_sha256, purpose, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,'marketplace_ownership_verification',?7)",
        params![
            workspace_id,
            entity_id,
            platform,
            connection_id,
            record_name_ascii,
            value_sha256,
            at,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(value_sha256)
}

pub(crate) fn insert_dns_records_tx(
    tx: &Connection,
    workspace_id: &str,
    zone_obs_id: &str,
    records: &[DnsRecordScanItem],
) -> Result<serde_json::Value, BusinessDatabaseError> {
    if records.len() > 1024 {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let mut counts = serde_json::Map::from_iter([
        ("a".to_owned(), serde_json::Value::from(0)),
        ("aaaa".to_owned(), serde_json::Value::from(0)),
        ("cname".to_owned(), serde_json::Value::from(0)),
        ("txt".to_owned(), serde_json::Value::from(0)),
        ("proxied".to_owned(), serde_json::Value::from(0)),
    ]);
    for record in records {
        if record.record_key.is_empty()
            || record.record_key.len() > 512
            || record.record_type.is_empty()
            || record.owner_name_ascii.is_empty()
            || record.canonical_value.len() > 16384
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        tx.execute(
            "INSERT INTO dns_record_observations
             (workspace_id, zone_observation_id, record_key, record_type,
              owner_name_ascii, ttl_seconds, priority, canonical_value, proxied)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                workspace_id,
                zone_obs_id,
                record.record_key,
                record.record_type,
                record.owner_name_ascii,
                record.ttl_seconds,
                record.priority,
                record.canonical_value,
                record.proxied.map(i64::from),
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let key = record.record_type.to_ascii_lowercase();
        if let Some(counter) = counts.get_mut(&key) {
            *counter = serde_json::Value::from(counter.as_u64().unwrap_or(0) + 1);
        }
        if record.proxied == Some(true)
            && matches!(key.as_str(), "a" | "aaaa" | "cname")
            && let Some(proxied) = counts.get_mut("proxied")
        {
            *proxied = serde_json::Value::from(proxied.as_u64().unwrap_or(0) + 1);
        }
    }
    Ok(serde_json::Value::Object(counts))
}

fn detach_absent_registrar_bindings_tx(
    tx: &Connection,
    workspace_id: &str,
    connection_id: &str,
    at: &str,
    active_domains: &BTreeSet<String>,
) -> Result<(), BusinessDatabaseError> {
    let mut stmt = tx
        .prepare(
            "SELECT entity_id, resource_binding_digest
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND connection_id = ?2
               AND resource_kind = 'registration' AND validation_status != 'detached'",
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let stale: Vec<(String, String)> = stmt
        .query_map(params![workspace_id, connection_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| BusinessDatabaseError::StorageRejected)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?
        .into_iter()
        .filter(|(entity_id, _)| !active_domains.contains(entity_id))
        .collect();
    drop(stmt);
    for (entity_id, binding_digest) in stale {
        let seq = next_local_commit_sequence(tx, at)?;
        tx.execute(
            "UPDATE domain_asset_provider_bindings
             SET validation_status = 'detached',
                 verified_at = NULL,
                 binding_generation = binding_generation + 1,
                 local_commit_sequence = ?1,
                 last_observed_at = ?2,
                 updated_at = CASE WHEN ?2 >= created_at THEN ?2 ELSE created_at END
             WHERE workspace_id = ?3 AND entity_id = ?4 AND resource_kind = 'registration'
               AND connection_id = ?5 AND resource_binding_digest = ?6",
            params![
                seq,
                at,
                workspace_id,
                entity_id,
                connection_id,
                binding_digest
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "upserts singleton registrar binding while enforcing conflict detection and detached re-attachment"
)]
fn upsert_singleton_binding_tx(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    connection_id: &str,
    platform: &str,
    resource_kind: &str,
    resource_digest: &str,
    obs_digest: &str,
    binding_generation: u64,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let seq = next_local_commit_sequence(tx, at)?;
    let existing: Option<(String, String, i64)> = tx
        .query_row(
            "SELECT connection_id, resource_binding_digest, binding_generation
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = ?3
               AND validation_status != 'detached'",
            params![workspace_id, entity_id, resource_kind],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let gen_i64 =
        i64::try_from(binding_generation).map_err(|_| BusinessDatabaseError::StorageRejected)?;
    match existing {
        None => reattach_or_insert_singleton_binding_tx(
            tx,
            workspace_id,
            entity_id,
            connection_id,
            platform,
            resource_kind,
            resource_digest,
            obs_digest,
            gen_i64,
            seq,
            at,
        )?,
        Some((old_conn, old_digest, _))
            if old_conn == connection_id && old_digest == resource_digest =>
        {
            tx.execute(
                "UPDATE domain_asset_provider_bindings
                 SET observation_digest = ?1,
                     binding_generation = max(binding_generation, ?2),
                     local_commit_sequence = ?3,
                     validation_status = 'verified',
                     verified_at = coalesce(verified_at, ?4),
                     last_observed_at = ?4,
                     updated_at = CASE WHEN ?4 >= created_at THEN ?4 ELSE created_at END
                 WHERE workspace_id = ?5 AND entity_id = ?6 AND resource_kind = ?7
                   AND connection_id = ?8 AND resource_binding_digest = ?9",
                params![
                    obs_digest,
                    gen_i64,
                    seq,
                    at,
                    workspace_id,
                    entity_id,
                    resource_kind,
                    connection_id,
                    resource_digest,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
        Some((old_conn, old_digest, old_gen)) => {
            tx.execute(
                "UPDATE domain_asset_provider_bindings
                 SET validation_status = 'conflicted', verified_at = NULL,
                     local_commit_sequence = ?1, updated_at = ?2,
                     binding_generation = ?3
                 WHERE workspace_id = ?4 AND entity_id = ?5 AND resource_kind = ?6
                   AND connection_id = ?7 AND resource_binding_digest = ?8",
                params![
                    seq,
                    at,
                    old_gen.max(gen_i64),
                    workspace_id,
                    entity_id,
                    resource_kind,
                    old_conn,
                    old_digest,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "reattaches detached singleton binding or inserts fresh verified binding row"
)]
fn reattach_or_insert_singleton_binding_tx(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    connection_id: &str,
    platform: &str,
    resource_kind: &str,
    resource_digest: &str,
    obs_digest: &str,
    gen_i64: i64,
    seq: i64,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let max_prev_gen: i64 = tx
        .query_row(
            "SELECT coalesce(max(binding_generation), 0)
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = ?3",
            params![workspace_id, entity_id, resource_kind],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let next_gen = gen_i64.max(max_prev_gen + 1);
    let same_detached_exists: bool = tx
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM domain_asset_provider_bindings
               WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = ?3
                 AND connection_id = ?4 AND resource_binding_digest = ?5
             )",
            params![
                workspace_id,
                entity_id,
                resource_kind,
                connection_id,
                resource_digest
            ],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    if same_detached_exists {
        tx.execute(
            "UPDATE domain_asset_provider_bindings
             SET observation_digest = ?1,
                 binding_generation = ?2,
                 local_commit_sequence = ?3,
                 validation_status = 'verified',
                 verified_at = ?4,
                 last_observed_at = ?4,
                 updated_at = CASE WHEN ?4 >= created_at THEN ?4 ELSE created_at END
             WHERE workspace_id = ?5 AND entity_id = ?6 AND resource_kind = ?7
               AND connection_id = ?8 AND resource_binding_digest = ?9",
            params![
                obs_digest,
                next_gen,
                seq,
                at,
                workspace_id,
                entity_id,
                resource_kind,
                connection_id,
                resource_digest,
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    } else {
        tx.execute(
            "INSERT INTO domain_asset_provider_bindings
             (workspace_id, entity_id, connection_id, provider_kind, resource_kind,
              resource_binding_digest, observation_digest, resource_label,
              binding_generation, local_commit_sequence, validation_status, verified_at,
              last_observed_at, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?2,?8,?9,'verified',?10,?10,?10,?10)",
            params![
                workspace_id,
                entity_id,
                connection_id,
                platform,
                resource_kind,
                resource_digest,
                obs_digest,
                next_gen,
                seq,
                at,
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "reuses exact ADR-0033 zone binding invariants for initial DNS scan discovery"
)]
fn upsert_or_refresh_zone_scan_binding_tx(
    tx: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    entity_id: &str,
    connection_id: &str,
    platform: &str,
    zone_digest: &str,
    observation_digest: &str,
    credential_generation: u64,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let live: Option<(String, String, String)> = tx
        .query_row(
            "SELECT connection_id, provider_kind, resource_binding_digest
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'zone'
               AND validation_status != 'detached'",
            params![workspace_id, entity_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let seq = next_local_commit_sequence(tx, at)?;
    let gen_i64 =
        i64::try_from(credential_generation).map_err(|_| BusinessDatabaseError::StorageRejected)?;
    match live {
        Some((conn, prov, dig))
            if conn == connection_id && prov == platform && dig == zone_digest =>
        {
            tx.execute(
                "UPDATE domain_asset_provider_bindings
                 SET observation_digest = ?1,
                     binding_generation = max(binding_generation, ?2),
                     local_commit_sequence = ?3,
                     last_observed_at = ?4,
                     updated_at = CASE WHEN ?4 >= created_at THEN ?4 ELSE created_at END
                 WHERE workspace_id = ?5 AND entity_id = ?6 AND resource_kind = 'zone'
                   AND connection_id = ?7 AND resource_binding_digest = ?8",
                params![
                    observation_digest,
                    gen_i64,
                    seq,
                    at,
                    workspace_id,
                    entity_id,
                    connection_id,
                    zone_digest,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
        None => {
            let any_prior: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_asset_provider_bindings WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone')",
                    params![workspace_id, entity_id],
                    |r| r.get(0),
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if !any_prior {
                tx.execute(
                    "INSERT INTO domain_asset_provider_bindings
                     (workspace_id, entity_id, connection_id, provider_kind, resource_kind,
                      resource_binding_digest, observation_digest, resource_label,
                      binding_generation, local_commit_sequence, validation_status,
                      last_observed_at, created_at, updated_at)
                     VALUES (?1,?2,?3,?4,'zone',?5,?6,?2,?7,?8,'unverified',?9,?9,?9)",
                    params![
                        workspace_id,
                        entity_id,
                        connection_id,
                        platform,
                        zone_digest,
                        observation_digest,
                        gen_i64,
                        seq,
                        at,
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            }
        }
        Some(_) => {}
    }
    reconcile_live_zone_binding_with_latest_delegation(tx, workspace_id, entity_id, at)
}

#[expect(
    clippy::too_many_arguments,
    reason = "atomic listing binding preserves historical detached incarnations on replace"
)]
#[expect(
    clippy::too_many_lines,
    reason = "atomically reconciles live vs superseded listing bindings across 3 explicit branches"
)]
fn upsert_listing_binding_tx(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    connection_id: &str,
    platform: &str,
    resource_digest: &str,
    obs_digest: &str,
    listing_status: &str,
    at: &str,
) -> Result<i64, BusinessDatabaseError> {
    let seq = next_local_commit_sequence(tx, at)?;
    let existing_live: Option<(String, i64)> = tx
        .query_row(
            "SELECT resource_binding_digest, binding_generation
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'listing'
               AND connection_id = ?3 AND validation_status != 'detached'",
            params![workspace_id, entity_id, connection_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let status = if listing_status == "unlisted" {
        "detached"
    } else {
        "verified"
    };
    let verified_at = (status == "verified").then_some(at);
    match existing_live {
        Some((dig, binding_gen)) if dig == resource_digest => {
            tx.execute(
                "UPDATE domain_asset_provider_bindings
                 SET observation_digest = ?1,
                     local_commit_sequence = ?2,
                     validation_status = ?3,
                     verified_at = ?4,
                     last_observed_at = ?5,
                     updated_at = CASE WHEN ?5 >= created_at THEN ?5 ELSE created_at END
                 WHERE workspace_id = ?6 AND entity_id = ?7 AND resource_kind = 'listing'
                   AND connection_id = ?8 AND resource_binding_digest = ?9",
                params![
                    obs_digest,
                    seq,
                    status,
                    verified_at,
                    at,
                    workspace_id,
                    entity_id,
                    connection_id,
                    resource_digest,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            Ok(binding_gen)
        }
        Some((old_dig, old_gen)) => {
            tx.execute(
                "UPDATE domain_asset_provider_bindings
                 SET validation_status = 'detached', verified_at = NULL,
                     local_commit_sequence = ?1, updated_at = ?2
                 WHERE workspace_id = ?3 AND entity_id = ?4 AND resource_kind = 'listing'
                   AND connection_id = ?5 AND resource_binding_digest = ?6",
                params![seq, at, workspace_id, entity_id, connection_id, old_dig],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if status == "detached" {
                return Ok(old_gen);
            }
            let next_gen = old_gen + 1;
            tx.execute(
                "INSERT INTO domain_asset_provider_bindings
                 (workspace_id, entity_id, connection_id, provider_kind, resource_kind,
                  resource_binding_digest, observation_digest, resource_label,
                  binding_generation, local_commit_sequence, validation_status, verified_at,
                  last_observed_at, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,'listing',?5,?6,?2,?7,?8,'verified',?9,?9,?9,?9)",
                params![
                    workspace_id,
                    entity_id,
                    connection_id,
                    platform,
                    resource_digest,
                    obs_digest,
                    next_gen,
                    seq,
                    at,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            Ok(next_gen)
        }
        None => {
            let max_prior_gen: i64 = tx
                .query_row(
                    "SELECT coalesce(max(binding_generation), 0)
                     FROM domain_asset_provider_bindings
                     WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'listing'
                       AND connection_id = ?3",
                    params![workspace_id, entity_id, connection_id],
                    |r| r.get(0),
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            let next_gen = max_prior_gen + 1;
            let same_digest_exists: bool = tx
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1 FROM domain_asset_provider_bindings
                       WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'listing'
                         AND connection_id = ?3 AND resource_binding_digest = ?4
                     )",
                    params![workspace_id, entity_id, connection_id, resource_digest],
                    |r| r.get(0),
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if same_digest_exists {
                tx.execute(
                    "UPDATE domain_asset_provider_bindings
                     SET observation_digest = ?1, binding_generation = ?2,
                         local_commit_sequence = ?3, validation_status = ?4,
                         verified_at = ?5, last_observed_at = ?6,
                         updated_at = CASE WHEN ?6 >= created_at THEN ?6 ELSE created_at END
                     WHERE workspace_id = ?7 AND entity_id = ?8 AND resource_kind = 'listing'
                       AND connection_id = ?9 AND resource_binding_digest = ?10",
                    params![
                        obs_digest,
                        next_gen,
                        seq,
                        status,
                        verified_at,
                        at,
                        workspace_id,
                        entity_id,
                        connection_id,
                        resource_digest,
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            } else {
                tx.execute(
                    "INSERT INTO domain_asset_provider_bindings
                     (workspace_id, entity_id, connection_id, provider_kind, resource_kind,
                      resource_binding_digest, observation_digest, resource_label,
                      binding_generation, local_commit_sequence, validation_status, verified_at,
                      last_observed_at, created_at, updated_at)
                     VALUES (?1,?2,?3,?4,'listing',?5,?6,?2,?7,?8,?9,?10,?11,?11,?11)",
                    params![
                        workspace_id,
                        entity_id,
                        connection_id,
                        platform,
                        resource_digest,
                        obs_digest,
                        next_gen,
                        seq,
                        status,
                        verified_at,
                        at,
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            }
            Ok(next_gen)
        }
    }
}

pub(super) fn validate_dns_zone_scan_item(
    zone: &DnsZoneScanItem,
) -> Result<Vec<String>, BusinessDatabaseError> {
    check_asset_domain(&zone.domain)?;
    if !matches!(zone.zone_status.as_str(), "active" | "pending" | "unknown")
        || !matches!(
            zone.dnssec_status.as_str(),
            "active" | "inactive" | "unknown" | "unsupported"
        )
        || !matches!(zone.availability.as_str(), "available" | "unavailable")
        || zone.provider_version_token.is_empty()
        || zone.provider_version_token.len() > 256
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    validate_nameservers(&zone.authoritative_nameservers)
}

#[expect(
    clippy::too_many_arguments,
    reason = "persists one normalized DNS zone observation across scans and workflow reconciliation"
)]
pub(super) fn persist_dns_zone_scan_row_tx(
    tx: &Connection,
    workspace_id: &str,
    scan_id: &str,
    run_id: &str,
    connection_id: &str,
    platform: &str,
    ordinal: i64,
    epoch_i64: i64,
    observed_at: &str,
    zone: &DnsZoneScanItem,
    ns: &[String],
) -> Result<(String, String, String), BusinessDatabaseError> {
    let ns_json = serde_json::to_string(ns).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    tx.execute(
        "INSERT INTO provider_observation_targets
         (workspace_id, observation_run_id, entity_id, ordinal, status, requested_at)
         VALUES (?1,?2,?3,?4,'requested',?5)",
        params![workspace_id, run_id, zone.domain, ordinal, observed_at],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let zone_obs_id = random_id()?;
    tx.execute(
        "INSERT INTO dns_zone_observations
         (workspace_id, zone_observation_id, observation_run_id, entity_id,
          zone_name_ascii, authoritative_nameservers_json, dnssec_status,
          observation_availability, evidence_status, observed_at,
          provider_version_token, cloudflare_zone_status)
         VALUES (?1,?2,?3,?4,?4,?5,?6,?7,'confirmed',?8,?9,?10)",
        params![
            workspace_id,
            zone_obs_id,
            run_id,
            zone.domain,
            ns_json,
            zone.dnssec_status,
            zone.availability,
            observed_at,
            zone.provider_version_token,
            (platform == "cloudflare").then_some(zone.zone_status.as_str()),
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let counts = insert_dns_records_tx(tx, workspace_id, &zone_obs_id, &zone.records)?;
    tx.execute(
        "UPDATE provider_observation_targets
         SET status = 'succeeded', completed_at = ?1
         WHERE workspace_id = ?2 AND observation_run_id = ?3 AND entity_id = ?4",
        params![observed_at, workspace_id, run_id, zone.domain],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;

    let zone_key = zone.external_zone_id.as_deref().unwrap_or(&zone.domain);
    let zone_digest = canonical_resource_digest(
        "gooddealer/dns-zone-binding/v2",
        &[platform, connection_id, &zone.domain, zone_key],
    );
    let obs_digest = canonical_resource_digest(
        "gooddealer/dns-zone-obs/v2",
        &[&zone_obs_id, &zone.provider_version_token, &ns_json],
    );
    tx.execute(
        "INSERT INTO provider_dns_zones
         (workspace_id, scan_id, connection_id, platform, entity_id,
          zone_observation_id, zone_digest, observation_digest, zone_name_ascii,
          zone_status, authoritative_nameservers_json, observed_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?5,?9,?10,?11)",
        params![
            workspace_id,
            scan_id,
            connection_id,
            platform,
            zone.domain,
            zone_obs_id,
            zone_digest,
            obs_digest,
            zone.zone_status,
            ns_json,
            observed_at,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    if platform == "cloudflare" {
        let counts_val = if zone.availability == "available" {
            counts
        } else {
            serde_json::json!({ "a": null, "aaaa": null, "cname": null, "txt": null, "proxied": null })
        };
        append_cloudflare_dns_projection_outbox_and_head(
            tx,
            &CloudflareDnsProjectionEntry {
                workspace_id,
                entity_id: &zone.domain,
                observation_id: &zone_obs_id,
                epoch: epoch_i64,
                observed_at,
                zone_status: &zone.zone_status,
                counts: &counts_val,
            },
        )?;
    }
    Ok((zone_obs_id, zone_digest, obs_digest))
}

pub(super) fn record_single_dns_zone_observation_for_workflow_tx(
    tx: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    conn_rec: &ProviderConnectionRecord,
    device_id: &str,
    lease_epoch: u64,
    observed_at: &str,
    zone: &DnsZoneScanItem,
) -> Result<Vec<String>, BusinessDatabaseError> {
    let ns = validate_dns_zone_scan_item(zone)?;
    let epoch_i64 = i64::try_from(lease_epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    let gen_i64 = i64::try_from(conn_rec.credential_generation)
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let scan_id = random_id()?;
    let run_id = random_id()?;
    tx.execute(
        "INSERT INTO provider_observation_runs
         (workspace_id, observation_run_id, connection_id, observation_capability, started_at, status)
         VALUES (?1,?2,?3,'dns',?4,'running')",
        params![workspace_id, run_id, conn_rec.connection_id, observed_at],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "INSERT INTO provider_role_scans
         (workspace_id, scan_id, connection_id, platform, role, scan_scope, credential_generation,
          connection_incarnation_id, observation_run_id, request_device_id,
          request_lease_epoch, scan_status, pending_since)
         VALUES (?1,?2,?3,?4,'dns','single_entity',?5,?6,?7,?8,?9,'pending',?10)",
        params![
            workspace_id,
            scan_id,
            conn_rec.connection_id,
            conn_rec.platform,
            gen_i64,
            conn_rec.connection_incarnation_id,
            run_id,
            device_id,
            epoch_i64,
            observed_at,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    persist_dns_zone_scan_row_tx(
        tx,
        workspace_id,
        &scan_id,
        &run_id,
        &conn_rec.connection_id,
        &conn_rec.platform,
        0,
        epoch_i64,
        observed_at,
        zone,
        &ns,
    )?;
    tx.execute(
        "UPDATE provider_observation_runs
         SET status = 'succeeded', completed_at = ?1
         WHERE workspace_id = ?2 AND observation_run_id = ?3",
        params![observed_at, workspace_id, run_id],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "UPDATE provider_role_scans
         SET observed_count = 1, imported_count = 0, skipped_count = 0,
             scan_status = 'succeeded', completed_at = ?1
         WHERE workspace_id = ?2 AND scan_id = ?3",
        params![observed_at, workspace_id, scan_id],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(ns)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::{BusinessDatabase, LocalDatabaseKey};

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies credential generation rotation, foreign-account rejection, and live binding preservation"
    )]
    fn in_place_rotation_increments_generation_preserves_bindings_and_rejects_foreign_account() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x51; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let conn_id = "11111111-1111-4111-8111-111111111111";
        let fp_a = "a".repeat(64);
        let fp_b = "b".repeat(64);

        let explicit_incarnation = "aaaa1111-1111-4111-8111-111111111111";
        let initial = db
            .connect_provider_connection_guarded(
                &ConnectProviderInput {
                    connection_id: conn_id,
                    connection_incarnation_id: Some(explicit_incarnation),
                    platform: "cloudflare",
                    display_label: "CF Main",
                    roles: &["dns".to_owned()],
                    granted_capabilities: &["cloudflare:dns:observe".to_owned()],
                    account_fingerprint: &fp_a,
                    credential_proof: None,
                    validation_status: "valid",
                    at: "2026-12-12T00:00:00Z",
                },
                || Ok(()),
            )
            .unwrap();
        assert_eq!(initial.credential_generation, 1);
        assert_eq!(initial.connection_incarnation_id, explicit_incarnation);
        assert!(matches!(
            db.connect_provider_connection_guarded(
                &ConnectProviderInput {
                    connection_id: "99999999-9999-4999-8999-999999999999",
                    connection_incarnation_id: Some("not-a-uuid"),
                    platform: "cloudflare",
                    display_label: "Bad Incarnation",
                    roles: &["dns".to_owned()],
                    granted_capabilities: &["cloudflare:dns:observe".to_owned()],
                    account_fingerprint: &fp_a,
                    credential_proof: None,
                    validation_status: "valid",
                    at: "2026-12-12T00:00:00Z",
                },
                || Ok(()),
            ),
            Err(BusinessDatabaseError::InvalidInput)
        ));

        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: conn_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: Some(&fp_a),
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "aie.cc".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "ns1.cloudflare.com".to_owned(),
                        "ns2.cloudflare.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "v1".to_owned(),
                    external_zone_id: Some("zone-1".to_owned()),
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        // Cross-account rotation must fail closed in Rust before even reaching SQL trigger.
        let cross = db.rotate_provider_connection_guarded(
            &RotateProviderInput {
                connection_id: conn_id,
                display_label: None,
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "cloudflare:dns:observe".to_owned(),
                    "cloudflare:dns:write".to_owned(),
                ],
                account_fingerprint: &fp_b,
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:02:00Z",
            },
            || Ok(()),
        );
        assert_eq!(cross, Err(BusinessDatabaseError::MutationConflict));

        // Direct SQLite trigger defense-in-depth must also reject changing account_fingerprint.
        let sql_err = db
            .store
            .fixture_connection()
            .execute(
                "UPDATE local_provider_connections SET account_fingerprint = ?1 WHERE connection_id = ?2",
                params![fp_b, conn_id],
            )
            .unwrap_err();
        assert!(sql_err.to_string().contains("different external account"));

        // Same-account rotation upgrades scopes, bumps generation, and preserves connection incarnation continuity.
        let rotated = db
            .rotate_provider_connection_guarded(
                &RotateProviderInput {
                    connection_id: conn_id,
                    display_label: Some("CF Upgraded"),
                    roles: &["dns".to_owned(), "registrar".to_owned()],
                    granted_capabilities: &[
                        "cloudflare:dns:observe".to_owned(),
                        "cloudflare:dns:write".to_owned(),
                        "cloudflare:registrar:observe".to_owned(),
                    ],
                    account_fingerprint: &fp_a,
                    credential_proof: None,
                    validation_status: "valid",
                    at: "2026-12-12T00:03:00Z",
                },
                || Ok(()),
            )
            .unwrap();
        assert_eq!(rotated.credential_generation, 2);
        assert_eq!(
            rotated.connection_incarnation_id,
            initial.connection_incarnation_id
        );
        assert_eq!(
            rotated.granted_capabilities,
            vec![
                "cloudflare:dns:observe",
                "cloudflare:dns:write",
                "cloudflare:registrar:observe",
            ]
        );
        // Existing domain binding stayed attached to the same connection_id across rotation.
        let bound_conn: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT connection_id FROM domain_asset_provider_bindings WHERE entity_id='aie.cc' AND resource_kind='zone'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(bound_conn, conn_id);
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies full account scan preservation alongside single_entity workflow DNS observation"
    )]
    fn single_entity_workflow_dns_observation_preserves_prior_account_zones_in_latest_bindable_zone()
     {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x52; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let cf_id = "22222222-2222-4222-8222-222222222222";
        let fp = "c".repeat(64);
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: cf_id,
                connection_incarnation_id: None,
                platform: "cloudflare",
                display_label: "CF",
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "cloudflare:dns:observe".to_owned(),
                    "cloudflare:dns:write".to_owned(),
                ],
                account_fingerprint: &fp,
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();

        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: cf_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: Some(&fp),
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "aie.cc".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "ns1.cloudflare.com".to_owned(),
                        "ns2.cloudflare.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "cf-aie-1".to_owned(),
                    external_zone_id: Some("zone-aie".to_owned()),
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let conn_rec = db.load_provider_connection(cf_id).unwrap();
        let ws_id = db.workspace_id().to_owned();
        {
            let raw = db.store.fixture_connection();
            let tx = raw.unchecked_transaction().unwrap();
            crate::active_workspace::business::assets::import_discovered_asset(
                &tx,
                &ws_id,
                "mut-biteyou",
                "device-1",
                1,
                "2026-12-12T00:02:00Z",
                "biteyou.com",
            )
            .unwrap();
            record_single_dns_zone_observation_for_workflow_tx(
                &tx,
                &ws_id,
                &conn_rec,
                "device-1",
                1,
                "2026-12-12T00:02:00Z",
                &DnsZoneScanItem {
                    domain: "biteyou.com".to_owned(),
                    zone_status: "pending".to_owned(),
                    authoritative_nameservers: vec![
                        "ns1.cloudflare.com".to_owned(),
                        "ns2.cloudflare.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "cf-bite-1".to_owned(),
                    external_zone_id: Some("zone-bite".to_owned()),
                },
            )
            .unwrap();
            tx.commit().unwrap();
        }

        let aie_zone = crate::active_workspace::business::latest_bindable_provider_zone(
            db.store.raw_connection(),
            db.workspace_id(),
            "aie.cc",
            Some("cloudflare"),
            Some(cf_id),
        )
        .unwrap();
        let bite_zone = crate::active_workspace::business::latest_bindable_provider_zone(
            db.store.raw_connection(),
            db.workspace_id(),
            "biteyou.com",
            Some("cloudflare"),
            Some(cf_id),
        )
        .unwrap();
        assert!(
            aie_zone.is_some(),
            "account scan zone aie.cc must remain bindable"
        );
        assert!(
            bite_zone.is_some(),
            "single_entity workflow zone biteyou.com must be bindable"
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies inactive registrar isolation and clean detachment on transfer out"
    )]
    fn inactive_registrar_rows_never_conflict_and_absent_registrar_detaches_cleanly() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x53; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let ss_id = "33333333-3333-4333-8333-333333333333";
        let pb_id = "44444444-4444-4444-8444-444444444444";
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: ss_id,
                connection_incarnation_id: None,
                platform: "spaceship",
                display_label: "Spaceship",
                roles: &["registrar".to_owned()],
                granted_capabilities: &["spaceship:registrar:observe".to_owned()],
                account_fingerprint: &"d".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: pb_id,
                connection_incarnation_id: None,
                platform: "porkbun",
                display_label: "Porkbun",
                roles: &["registrar".to_owned()],
                granted_capabilities: &["porkbun:registrar:observe".to_owned()],
                account_fingerprint: &"e".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:01Z",
            },
            || Ok(()),
        )
        .unwrap();

        // Spaceship owns biteyou.com actively; Porkbun also lists it with `is_active_registration: false` (`notLocal: 1`).
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: ss_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "biteyou.com".to_owned(),
                    registrar_name: Some("spaceship".to_owned()),
                    registered_on: Some("2022-01-01".to_owned()),
                    expires_on: Some("2028-01-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(false),
                    authoritative_nameservers: vec![],
                    provider_version_token: "ss-1".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: pb_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:30Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "biteyou.com".to_owned(),
                    registrar_name: Some("porkbun".to_owned()),
                    registered_on: Some("2022-01-01".to_owned()),
                    expires_on: Some("2028-01-01".to_owned()),
                    auto_renew: Some(false),
                    registrar_lock: Some(true),
                    authoritative_nameservers: vec![],
                    provider_version_token: "pb-notlocal".to_owned(),
                    is_active_registration: false,
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let status_after_inactive: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT validation_status FROM domain_asset_provider_bindings
                 WHERE entity_id='biteyou.com' AND resource_kind='registration' AND connection_id=?1",
                params![ss_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(status_after_inactive, "verified");

        // Domain transfers out from Spaceship -> Spaceship full scan omits it -> detached; Porkbun active scan succeeds!
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: ss_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:02:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![]),
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: pb_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:03:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "biteyou.com".to_owned(),
                    registrar_name: Some("porkbun".to_owned()),
                    registered_on: Some("2022-01-01".to_owned()),
                    expires_on: Some("2028-01-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(true),
                    authoritative_nameservers: vec![],
                    provider_version_token: "pb-active".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let (ss_status, pb_status): (String, String) = (
            db.store
                .raw_connection()
                .query_row(
                    "SELECT validation_status FROM domain_asset_provider_bindings
                     WHERE entity_id='biteyou.com' AND resource_kind='registration' AND connection_id=?1",
                    params![ss_id],
                    |r| r.get(0),
                )
                .unwrap(),
            db.store
                .raw_connection()
                .query_row(
                    "SELECT validation_status FROM domain_asset_provider_bindings
                     WHERE entity_id='biteyou.com' AND resource_kind='registration' AND connection_id=?1",
                    params![pb_id],
                    |r| r.get(0),
                )
                .unwrap(),
        );
        assert_eq!(ss_status, "detached");
        assert_eq!(pb_status, "verified");

        assert!(db.list_connection_bound_domains(ss_id).unwrap().is_empty());
        assert_eq!(
            db.list_connection_bound_domains(pb_id).unwrap(),
            vec!["biteyou.com".to_owned()]
        );
        assert!(matches!(
            db.list_connection_bound_domains("not-a-uuid"),
            Err(BusinessDatabaseError::InvalidInput)
        ));
    }

    #[test]
    fn single_entity_dns_observation_guarded_preserves_other_account_zones() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x54; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let cf_id = "55555555-5555-4555-8555-555555555555";
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: cf_id,
                connection_incarnation_id: None,
                platform: "cloudflare",
                display_label: "CF DNS",
                roles: &["dns".to_owned()],
                granted_capabilities: &["cloudflare:dns:observe".to_owned()],
                account_fingerprint: &"f".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();

        let make_zone = |domain: &str, token: &str, zid: &str| DnsZoneScanItem {
            domain: domain.to_owned(),
            zone_status: "active".to_owned(),
            authoritative_nameservers: vec![
                "ns1.cloudflare.com".to_owned(),
                "ns2.cloudflare.com".to_owned(),
            ],
            dnssec_status: "inactive".to_owned(),
            availability: "available".to_owned(),
            records: vec![],
            provider_version_token: token.to_owned(),
            external_zone_id: Some(zid.to_owned()),
        };

        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: cf_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Dns(vec![
                    make_zone("a.example", "tok-a1", "zone-a"),
                    make_zone("b.example", "tok-b1", "zone-b"),
                ]),
            },
            || Ok(()),
        )
        .unwrap();

        db.record_single_dns_zone_observation_guarded(
            cf_id,
            "device-1",
            1,
            "2026-12-12T00:02:00Z",
            &make_zone("a.example", "tok-a2", "zone-a"),
            || Ok(()),
        )
        .unwrap();

        let scope: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT scan_scope FROM provider_role_scans WHERE connection_id = ?1 ORDER BY rowid DESC LIMIT 1",
                params![cf_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(scope, "single_entity");

        let zone_a = crate::active_workspace::business::latest_bindable_provider_zone(
            db.store.raw_connection(),
            db.workspace_id(),
            "a.example",
            Some("cloudflare"),
            Some(cf_id),
        )
        .unwrap();
        let zone_b = crate::active_workspace::business::latest_bindable_provider_zone(
            db.store.raw_connection(),
            db.workspace_id(),
            "b.example",
            Some("cloudflare"),
            Some(cf_id),
        )
        .unwrap();
        assert!(zone_a.is_some());
        assert!(
            zone_b.is_some(),
            "single-entity DNS observe must not detach b.example"
        );
    }
}
