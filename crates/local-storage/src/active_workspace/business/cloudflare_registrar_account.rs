//! Direct Cloudflare account connection (Registrar + multi-zone DNS) and atomic inventory/DNS commits.
use super::{
    BusinessDatabase, BusinessDatabaseError, CloudflareDnsRecordWrite,
    afternic::random_id,
    assets::import_discovered_asset,
    hex_digest, is_uuid_v4,
    provider_observations::{
        CloudflareDnsProjectionEntry, append_cloudflare_dns_projection_outbox_and_head,
        upsert_initial_or_refresh_cloudflare_zone_binding,
    },
    registrar_inventory::{
        DesktopRegistrarScanReceipt, DesktopRegistrationFact, RegistrarInventoryBatch,
        RegistrarInventorySource,
    },
    validate_domain_asset_id, validate_local_text, validate_sha256_hex, validate_timestamp,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::collections::BTreeSet;

type Result<T> = std::result::Result<T, BusinessDatabaseError>;

const MAX_DNS_ZONES: usize = 250;
const MAX_DNS_RECORDS_PER_ZONE: usize = 1_024;
const MAX_DNS_RECORD_CONTENT_BYTES: usize = 4_096;
const CLOUDFLARE_DNS_CONNECTOR_VERSION: &str = "cloudflare-dns-v4";

/// Roles proved for one direct Cloudflare account connection (`Account ID` + API Token).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CloudflareAccountRoles {
    pub registrar: bool,
    pub dns: bool,
}

impl CloudflareAccountRoles {
    /// Canonical sorted role JSON stored in `local_provider_connections.capabilities_json`.
    pub(crate) const fn capabilities_json(self) -> Option<&'static str> {
        match (self.dns, self.registrar) {
            (true, true) => Some(r#"["dns","registrar"]"#),
            (true, false) => Some(r#"["dns"]"#),
            (false, true) => Some(r#"["registrar"]"#),
            (false, false) => None,
        }
    }

    fn from_capabilities_json(raw: &str) -> Result<Self> {
        let roles: Vec<String> =
            serde_json::from_str(raw).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        match roles
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>()
            .as_slice()
        {
            ["registrar"] => Ok(Self {
                registrar: true,
                dns: false,
            }),
            ["dns"] => Ok(Self {
                registrar: false,
                dns: true,
            }),
            ["dns", "registrar"] | ["registrar", "dns"] => Ok(Self {
                registrar: true,
                dns: true,
            }),
            _ => Err(BusinessDatabaseError::StorageRejected),
        }
    }
}

/// Complete validated Zone observation ready to land in local DNS storage.
pub struct DesktopCloudflareAccountZone {
    pub zone_digest: String,
    pub zone_name: String,
    pub zone_status: String,
    pub authoritative_nameservers: Vec<String>,
    pub records: Vec<CloudflareDnsRecordWrite>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DesktopCloudflareRegistrarAccountState {
    Prepared,
    Active,
    Revoked,
}

use DesktopCloudflareRegistrarAccountState::{Active, Prepared, Revoked};

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct RegistrarAccountRequest {
    pub id: String,
    pub device_id: String,
    lease_epoch: i64,
}

impl RegistrarAccountRequest {
    pub(crate) fn matches(&self, device_id: &str, epoch: u64) -> bool {
        self.device_id == device_id && i64::try_from(epoch) == Ok(self.lease_epoch)
    }

    fn new(device_id: &str, lease_epoch: u64) -> Result<Self> {
        Ok(Self {
            id: random_id()?,
            device_id: device_id.to_owned(),
            lease_epoch: i64::try_from(lease_epoch)
                .map_err(|_| BusinessDatabaseError::InvalidInput)?,
        })
    }
}

#[derive(PartialEq, Eq)]
pub(crate) struct RegistrarAccountSeed {
    pub connection_id: String,
    pub incarnation_id: String,
    pub credential_proof: String,
    pub roles: CloudflareAccountRoles,
    pub state: DesktopCloudflareRegistrarAccountState,
    pub request: Option<RegistrarAccountRequest>,
    pub dns_state: Option<DesktopCloudflareRegistrarAccountState>,
    pub dns_request: Option<RegistrarAccountRequest>,
    pub account_scope_digest: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "explicit per-role capability and pending scan flags match IPC summary contract"
)]
pub struct DesktopCloudflareRegistrarAccountSummary {
    pub connection_id: String,
    pub display_label: String,
    pub state: DesktopCloudflareRegistrarAccountState,
    pub has_registrar: bool,
    pub has_dns: bool,
    pub scan_pending: bool,
    pub last_scan: Option<DesktopRegistrarScanReceipt>,
    pub dns_scan_pending: bool,
    pub last_dns_scan: Option<DesktopRegistrarScanReceipt>,
}

pub(crate) struct RegistrarAccountCommit<'a> {
    pub seed: &'a RegistrarAccountSeed,
    pub registrations: &'a [DesktopRegistrationFact],
    pub scope_digest: &'a str,
    pub device_id: &'a str,
    pub lease_epoch: u64,
    pub at: &'a str,
}

pub(crate) struct CloudflareAccountDnsCommit<'a> {
    pub seed: &'a RegistrarAccountSeed,
    pub zones: &'a [DesktopCloudflareAccountZone],
    pub scope_digest: &'a str,
    pub device_id: &'a str,
    pub lease_epoch: u64,
    pub at: &'a str,
}

fn storage(_: rusqlite::Error) -> BusinessDatabaseError {
    BusinessDatabaseError::StorageRejected
}

fn parse_state_str(value: &str) -> rusqlite::Result<DesktopCloudflareRegistrarAccountState> {
    match value {
        "prepared" => Ok(Prepared),
        "active" => Ok(Active),
        "revoked" => Ok(Revoked),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

fn state(
    row: &rusqlite::Row<'_>,
    column: usize,
) -> rusqlite::Result<DesktopCloudflareRegistrarAccountState> {
    parse_state_str(row.get_ref(column)?.as_str()?)
}

fn optional_state(
    row: &rusqlite::Row<'_>,
    column: usize,
) -> rusqlite::Result<Option<DesktopCloudflareRegistrarAccountState>> {
    match row.get::<_, Option<String>>(column)? {
        Some(value) => parse_state_str(&value).map(Some),
        None => Ok(None),
    }
}

fn read_request(
    row: &rusqlite::Row<'_>,
    id_col: usize,
    device_col: usize,
    epoch_col: usize,
) -> rusqlite::Result<Option<RegistrarAccountRequest>> {
    if let Some(id) = row.get(id_col)? {
        Ok(Some(RegistrarAccountRequest {
            id,
            device_id: row.get(device_col)?,
            lease_epoch: row.get(epoch_col)?,
        }))
    } else {
        Ok(None)
    }
}

const SLOT_VIEW: &str = "FROM cloudflare_registrar_account_slots s
     JOIN local_provider_connections c USING(workspace_id,connection_id)
     LEFT JOIN cloudflare_account_dns_slots d
       ON d.workspace_id=s.workspace_id AND d.connection_id=s.connection_id
      AND d.incarnation_id=s.incarnation_id AND d.purged_at IS NULL
     LEFT JOIN cloudflare_registrar_account_scans r ON r.workspace_id=s.workspace_id
        AND r.scan_id=(SELECT latest.scan_id FROM cloudflare_registrar_account_scans latest
          WHERE latest.workspace_id=s.workspace_id AND latest.connection_id=s.connection_id
          ORDER BY latest.rowid DESC LIMIT 1)
     LEFT JOIN cloudflare_account_dns_scans dr ON dr.workspace_id=s.workspace_id
        AND dr.scan_id=(SELECT latest.scan_id FROM cloudflare_account_dns_scans latest
          WHERE latest.workspace_id=s.workspace_id AND latest.connection_id=s.connection_id
          ORDER BY latest.rowid DESC LIMIT 1)
     WHERE s.workspace_id=?1 AND c.provider_kind='cloudflare'
       AND c.connection_incarnation_id=s.incarnation_id
       AND json(c.capabilities_json) IN ('[\"dns\"]','[\"registrar\"]','[\"dns\",\"registrar\"]')
       AND s.purged_at IS NULL AND c.deleted_at IS NULL
       AND (
         json(c.capabilities_json)='[\"registrar\"]'
         OR (
           d.connection_id IS NOT NULL AND (
             (s.state='prepared' AND d.state='prepared')
             OR (s.state='active' AND d.state IN ('prepared','active'))
             OR (s.state='revoked' AND d.state='revoked')
           )
         )
       )
       AND (
         (s.state='prepared' AND c.credential_use_state='inactive' AND c.lifecycle_status='invalid' AND c.revoked_at IS NULL)
         OR (s.state='active' AND c.credential_use_state='active' AND c.lifecycle_status='active' AND c.validation_status='valid' AND c.revoked_at IS NULL)
         OR (s.state='revoked' AND c.credential_use_state='revoked' AND c.lifecycle_status='revoked' AND c.revoked_at IS NOT NULL)
       )";

type RawSeedRow = (
    String,
    String,
    String,
    String,
    DesktopCloudflareRegistrarAccountState,
    Option<RegistrarAccountRequest>,
    Option<DesktopCloudflareRegistrarAccountState>,
    Option<RegistrarAccountRequest>,
    Option<String>,
    Option<String>,
);

fn seed(connection: &Connection, workspace: &str, id: &str) -> Result<RegistrarAccountSeed> {
    if !is_uuid_v4(id) {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let raw: RawSeedRow = connection
        .query_row(
            &format!(
                "SELECT s.connection_id,s.incarnation_id,s.credential_proof,c.capabilities_json,s.state,
               s.request_id,s.request_device_id,s.request_lease_epoch,
               d.state,d.request_id,d.request_device_id,d.request_lease_epoch,
               r.account_scope_digest,dr.account_scope_digest
           {SLOT_VIEW} AND s.connection_id=?2"
            ),
            params![workspace, id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    state(row, 4)?,
                    read_request(row, 5, 6, 7)?,
                    optional_state(row, 8)?,
                    read_request(row, 9, 10, 11)?,
                    row.get(12)?,
                    row.get(13)?,
                ))
            },
        )
        .optional()
        .map_err(storage)?
        .ok_or(BusinessDatabaseError::MutationStale)?;
    let (
        connection_id,
        incarnation_id,
        credential_proof,
        capabilities_json,
        slot_state,
        request,
        dns_state,
        dns_request,
        reg_scope,
        dns_scope,
    ) = raw;
    let roles = CloudflareAccountRoles::from_capabilities_json(&capabilities_json)?;
    if let (Some(reg_s), Some(dns_s)) = (&reg_scope, &dns_scope)
        && reg_s != dns_s
    {
        return Err(BusinessDatabaseError::StorageRejected);
    }
    let account_scope_digest = reg_scope.or(dns_scope);
    validate_sha256_hex(&credential_proof)?;
    if let Some(scope) = &account_scope_digest {
        validate_sha256_hex(scope)?;
    }
    if !is_uuid_v4(&incarnation_id)
        || request.as_ref().is_some_and(|req| !is_uuid_v4(&req.id))
        || dns_request.as_ref().is_some_and(|req| !is_uuid_v4(&req.id))
        || roles.dns != dns_state.is_some()
        || (!roles.dns && dns_request.is_some())
        || (slot_state == Active && account_scope_digest.is_none())
    {
        return Err(BusinessDatabaseError::StorageRejected);
    }
    Ok(RegistrarAccountSeed {
        connection_id,
        incarnation_id,
        credential_proof,
        roles,
        state: slot_state,
        request,
        dns_state,
        dns_request,
        account_scope_digest,
    })
}

struct ValidatedDnsZone<'a> {
    source: &'a DesktopCloudflareAccountZone,
    observation_digest: String,
    nameservers_json: String,
    counts: serde_json::Value,
}

fn validate_dns_zones<'a>(
    zones: &'a [DesktopCloudflareAccountZone],
    at: &str,
) -> Result<Vec<ValidatedDnsZone<'a>>> {
    if zones.len() > MAX_DNS_ZONES {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    let mut zone_names = BTreeSet::new();
    let mut zone_digests = BTreeSet::new();
    let mut validated = Vec::with_capacity(zones.len());
    for zone in zones {
        validate_sha256_hex(&zone.zone_digest)?;
        validate_domain_asset_id(&zone.zone_name)
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if !zone_names.insert(&zone.zone_name)
            || !zone_digests.insert(&zone.zone_digest)
            || !matches!(zone.zone_status.as_str(), "active" | "pending")
            || zone.authoritative_nameservers.len() > 16
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let mut nameserver_set = BTreeSet::new();
        for nameserver in &zone.authoritative_nameservers {
            validate_domain_asset_id(nameserver)
                .map_err(|_| BusinessDatabaseError::InvalidInput)?;
            if !nameserver_set.insert(nameserver.as_str()) {
                return Err(BusinessDatabaseError::InvalidInput);
            }
        }
        if zone.records.len() > MAX_DNS_RECORDS_PER_ZONE {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let mut counts = serde_json::Map::from_iter([
            ("a".to_owned(), serde_json::Value::from(0)),
            ("aaaa".to_owned(), serde_json::Value::from(0)),
            ("cname".to_owned(), serde_json::Value::from(0)),
            ("txt".to_owned(), serde_json::Value::from(0)),
            ("proxied".to_owned(), serde_json::Value::from(0)),
        ]);
        let mut record_keys = BTreeSet::new();
        let mut canonical_records = Vec::with_capacity(zone.records.len());
        for record in &zone.records {
            validate_local_text(&record.record_key)?;
            if !record_keys.insert(record.record_key.as_str()) {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            validate_local_text(&record.record_type)?;
            validate_local_text(&record.owner_name_ascii)?;
            if record.canonical_value.is_empty()
                || record.canonical_value.len() > MAX_DNS_RECORD_CONTENT_BYTES
                || record.canonical_value.chars().any(char::is_control)
                || record
                    .ttl_seconds
                    .is_some_and(|ttl| !(1..=2_147_483_647).contains(&ttl))
            {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            let key = record.record_type.to_ascii_lowercase();
            let value = counts
                .get_mut(&key)
                .ok_or(BusinessDatabaseError::InvalidInput)?;
            *value = serde_json::Value::from(value.as_u64().unwrap_or(0) + 1);
            if record.proxied == Some(true) {
                if !matches!(key.as_str(), "a" | "aaaa" | "cname") {
                    return Err(BusinessDatabaseError::InvalidInput);
                }
                let proxied = counts
                    .get_mut("proxied")
                    .ok_or(BusinessDatabaseError::StorageRejected)?;
                *proxied = serde_json::Value::from(proxied.as_u64().unwrap_or(0) + 1);
            }
            canonical_records.push((
                record.record_key.as_str(),
                record.record_type.as_str(),
                record.owner_name_ascii.as_str(),
                record.ttl_seconds,
                record.priority,
                record.canonical_value.as_str(),
                record.proxied,
            ));
        }
        canonical_records.sort_unstable();
        let nameservers_json = serde_json::to_string(&zone.authoritative_nameservers)
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let digest_payload = serde_json::to_vec(&(
            "gooddealer:cloudflare:account-dns:v1",
            &zone.zone_digest,
            &zone.zone_name,
            &zone.zone_status,
            &zone.authoritative_nameservers,
            &canonical_records,
        ))
        .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        validated.push(ValidatedDnsZone {
            source: zone,
            observation_digest: hex_digest(&digest_payload),
            nameservers_json,
            counts: serde_json::Value::Object(counts),
        });
    }
    Ok(validated)
}

fn activate_dns_slots(
    tx: &rusqlite::Transaction<'_>,
    workspace: &str,
    slot: &RegistrarAccountSeed,
    at: &str,
) -> Result<()> {
    if slot.state == Prepared {
        if slot.roles.registrar {
            tx.execute(
                "UPDATE cloudflare_registrar_account_slots SET state='active' WHERE workspace_id=?1 AND connection_id=?2",
                params![workspace, slot.connection_id],
            )
            .map_err(storage)?;
        } else {
            tx.execute(
                "UPDATE cloudflare_registrar_account_slots
                    SET state='active',request_id=NULL,request_device_id=NULL,request_lease_epoch=NULL
                  WHERE workspace_id=?1 AND connection_id=?2",
                params![workspace, slot.connection_id],
            )
            .map_err(storage)?;
        }
    }
    if slot.dns_state == Some(Prepared) {
        tx.execute(
            "UPDATE cloudflare_account_dns_slots SET state='active' WHERE workspace_id=?1 AND connection_id=?2",
            params![workspace, slot.connection_id],
        )
        .map_err(storage)?;
    }
    tx.execute(
        "UPDATE local_provider_connections SET lifecycle_status='active',credential_use_state='active',
            validation_status='valid',last_validated_at=?1 WHERE workspace_id=?2 AND connection_id=?3",
        params![at, workspace, slot.connection_id],
    )
    .map_err(storage)?;
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "single transaction writes DNS run target, zone observation, records, projection, and Zone binding"
)]
fn write_dns_zone_evidence(
    tx: &rusqlite::Transaction<'_>,
    workspace: &str,
    connection_id: &str,
    run_id: &str,
    ordinal: u32,
    epoch: i64,
    at: &str,
    zone: &ValidatedDnsZone<'_>,
) -> Result<String> {
    tx.execute(
        "INSERT INTO provider_observation_targets (workspace_id,observation_run_id,entity_id,ordinal,status,requested_at)
         VALUES (?1,?2,?3,?4,'requested',?5)",
        params![workspace, run_id, zone.source.zone_name, ordinal, at],
    )
    .map_err(storage)?;
    let zone_observation_id = random_id()?;
    tx.execute(
        "INSERT INTO dns_zone_observations
         (workspace_id,zone_observation_id,observation_run_id,entity_id,zone_name_ascii,
          authoritative_nameservers_json,dnssec_status,observation_availability,evidence_status,
          observed_at,provider_version_token,normalized_evidence_sha256,cloudflare_zone_status)
         VALUES (?1,?2,?3,?4,?4,?5,'unknown','available','confirmed',?6,?7,?7,?8)",
        params![
            workspace,
            zone_observation_id,
            run_id,
            zone.source.zone_name,
            zone.nameservers_json,
            at,
            zone.observation_digest,
            zone.source.zone_status,
        ],
    )
    .map_err(storage)?;
    for record in &zone.source.records {
        tx.execute(
            "INSERT INTO dns_record_observations
             (workspace_id,zone_observation_id,record_key,record_type,owner_name_ascii,
              ttl_seconds,priority,canonical_value,proxied)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                workspace,
                zone_observation_id,
                record.record_key,
                record.record_type,
                record.owner_name_ascii,
                record.ttl_seconds.map(i64::from),
                record.priority.map(i64::from),
                record.canonical_value,
                record.proxied.map(i64::from),
            ],
        )
        .map_err(storage)?;
    }
    append_cloudflare_dns_projection_outbox_and_head(
        tx,
        &CloudflareDnsProjectionEntry {
            workspace_id: workspace,
            entity_id: &zone.source.zone_name,
            observation_id: &zone_observation_id,
            epoch,
            observed_at: at,
            zone_status: &zone.source.zone_status,
            counts: &zone.counts,
        },
    )?;
    upsert_initial_or_refresh_cloudflare_zone_binding(
        tx,
        workspace,
        &zone.source.zone_name,
        connection_id,
        &zone.source.zone_digest,
        &zone.observation_digest,
        at,
    )?;
    Ok(zone_observation_id)
}

#[expect(
    clippy::too_many_arguments,
    reason = "marks run succeeded, inserts append-only DNS receipt/zones, and clears exact DNS request"
)]
fn finalize_dns_scan(
    tx: &rusqlite::Transaction<'_>,
    workspace: &str,
    slot: &RegistrarAccountSeed,
    request: &RegistrarAccountRequest,
    observation_run: Option<&str>,
    receipt: &DesktopRegistrarScanReceipt,
    committed_zones: Vec<(&DesktopCloudflareAccountZone, String, String, String)>,
    input: &CloudflareAccountDnsCommit<'_>,
) -> Result<()> {
    if let Some(run_id) = observation_run {
        tx.execute(
            "UPDATE provider_observation_targets SET status='succeeded',completed_at=?1
             WHERE workspace_id=?2 AND observation_run_id=?3 AND status='requested'",
            params![input.at, workspace, run_id],
        )
        .map_err(storage)?;
        tx.execute(
            "UPDATE provider_observation_runs SET status='succeeded',completed_at=?1
             WHERE workspace_id=?2 AND observation_run_id=?3 AND status='running'",
            params![input.at, workspace, run_id],
        )
        .map_err(storage)?;
    }
    tx.execute(
        "INSERT INTO cloudflare_account_dns_scans
         (workspace_id,scan_id,connection_id,observation_run_id,account_scope_digest,
          observed_count,imported_count,skipped_count,completed_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            workspace,
            request.id,
            slot.connection_id,
            observation_run,
            input.scope_digest,
            receipt.observed,
            receipt.imported,
            receipt.skipped,
            input.at,
        ],
    )
    .map_err(storage)?;
    for (source, zone_observation_id, observation_digest, nameservers_json) in committed_zones {
        tx.execute(
            "INSERT INTO cloudflare_account_dns_zones
             (workspace_id,scan_id,connection_id,entity_id,zone_observation_id,zone_digest,
              observation_digest,zone_name_ascii,cloudflare_zone_status,authoritative_nameservers_json,observed_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?4,?8,?9,?10)",
            params![
                workspace,
                request.id,
                slot.connection_id,
                source.zone_name,
                zone_observation_id,
                source.zone_digest,
                observation_digest,
                source.zone_status,
                nameservers_json,
                input.at,
            ],
        )
        .map_err(storage)?;
    }
    tx.execute(
        "UPDATE cloudflare_account_dns_slots SET request_id=NULL,request_device_id=NULL,request_lease_epoch=NULL
           WHERE workspace_id=?1 AND connection_id=?2",
        params![workspace, slot.connection_id],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE active_workspace_metadata SET last_successful_provider_observation_at=?1,updated_at=?1 WHERE singleton=1",
        [input.at],
    )
    .map_err(storage)?;
    Ok(())
}

impl BusinessDatabase {
    #[expect(
        clippy::too_many_arguments,
        reason = "account probe IDs, role subset, execution authority, and guard are explicit"
    )]
    pub(crate) fn prepare_cloudflare_account_with_ids<G>(
        &mut self,
        connection_id: &str,
        incarnation_id: &str,
        label: &str,
        roles: CloudflareAccountRoles,
        device_id: &str,
        lease_epoch: u64,
        at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<RegistrarAccountSeed> {
        let capabilities = roles
            .capabilities_json()
            .ok_or(BusinessDatabaseError::InvalidInput)?;
        if !is_uuid_v4(connection_id)
            || !is_uuid_v4(incarnation_id)
            || !crate::portfolio_projection::valid_connection_label(label)
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let proof = hex_digest(random_id()?.as_bytes());
        let reg_request = RegistrarAccountRequest::new(device_id, lease_epoch)?;
        let dns_request = roles
            .dns
            .then(|| RegistrarAccountRequest::new(device_id, lease_epoch))
            .transpose()?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let existing: i64 = tx.query_row(
            "SELECT count(*) FROM local_provider_connections WHERE workspace_id=?1 AND deleted_at IS NULL
               AND lifecycle_status<>'deleted' AND credential_use_state<>'retired'",
            [workspace], |row| row.get(0),
        ).map_err(storage)?;
        if existing >= i64::from(super::super::settings::MAX_CONNECTIONS) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        tx.execute(
            "INSERT INTO local_provider_connections
             (workspace_id,connection_id,provider_kind,display_label,active_credential_changed_at,lifecycle_status,
              capabilities_json,created_at,validation_status,connection_incarnation_id,credential_use_state)
             VALUES (?1,?2,'cloudflare',?3,?4,'invalid',?5,?4,'unknown',?6,'inactive')",
            params![workspace,connection_id,label,at,capabilities,incarnation_id],
        ).map_err(storage)?;
        tx.execute(
            "INSERT INTO cloudflare_registrar_account_slots
               (workspace_id,connection_id,incarnation_id,credential_proof,state,request_id,request_device_id,request_lease_epoch,created_at)
             VALUES (?1,?2,?3,?4,'prepared',?5,?6,?7,?8)",
            params![workspace,connection_id,incarnation_id,proof,reg_request.id,reg_request.device_id,reg_request.lease_epoch,at],
        ).map_err(storage)?;
        if let Some(dns_req) = &dns_request {
            tx.execute(
                "INSERT INTO cloudflare_account_dns_slots
                   (workspace_id,connection_id,incarnation_id,state,request_id,request_device_id,request_lease_epoch,created_at)
                 VALUES (?1,?2,?3,'prepared',?4,?5,?6,?7)",
                params![workspace,connection_id,incarnation_id,dns_req.id,dns_req.device_id,dns_req.lease_epoch,at],
            ).map_err(storage)?;
        }
        let seed = seed(&tx, workspace, connection_id)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(seed)
    }

    pub(crate) fn prepare_cloudflare_registrar_account<G>(
        &mut self,
        label: &str,
        device_id: &str,
        lease_epoch: u64,
        at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<RegistrarAccountSeed> {
        let id = random_id()?;
        let incarnation = random_id()?;
        self.prepare_cloudflare_account_with_ids(
            &id,
            &incarnation,
            label,
            CloudflareAccountRoles {
                registrar: true,
                dns: false,
            },
            device_id,
            lease_epoch,
            at,
            guard,
        )
    }

    pub(crate) fn cloudflare_registrar_account(&self, id: &str) -> Result<RegistrarAccountSeed> {
        seed(self.store.raw_connection(), &self.workspace_id, id)
    }

    pub(crate) fn has_cloudflare_registrar_account_slot(&self, id: &str) -> Result<bool> {
        self.store
            .raw_connection()
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM cloudflare_registrar_account_slots
                    WHERE workspace_id=?1 AND connection_id=?2
                 )",
                params![self.workspace_id, id],
                |row| row.get(0),
            )
            .map_err(storage)
    }

    pub(crate) fn cloudflare_registrar_account_summaries(
        &self,
        execution: Option<(&str, u64)>,
    ) -> Result<Vec<DesktopCloudflareRegistrarAccountSummary>> {
        let mut query = self.store.raw_connection().prepare(&format!(
            "SELECT s.connection_id,c.display_label,c.capabilities_json,s.state,
               r.observed_count,r.imported_count,r.skipped_count,r.completed_at,
               coalesce(s.request_device_id=?2 AND s.request_lease_epoch=?3,0),
               dr.observed_count,dr.imported_count,dr.skipped_count,dr.completed_at,
               coalesce(d.request_device_id=?2 AND d.request_lease_epoch=?3,0)
             {SLOT_VIEW} ORDER BY s.created_at DESC,s.connection_id"
        )).map_err(storage)?;
        let (device_id, epoch) = if let Some((device_id, epoch)) = execution {
            (
                Some(device_id),
                Some(i64::try_from(epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?),
            )
        } else {
            (None, None)
        };
        let summaries = query
            .query_map(params![self.workspace_id, device_id, epoch], |row| {
                let capabilities_json: String = row.get(2)?;
                let roles = CloudflareAccountRoles::from_capabilities_json(&capabilities_json)
                    .map_err(|_| rusqlite::Error::InvalidQuery)?;
                let last_scan = if let Some(completed_at) = row.get(7)? {
                    Some(DesktopRegistrarScanReceipt {
                        observed: row.get(4)?,
                        imported: row.get(5)?,
                        skipped: row.get(6)?,
                        completed_at,
                    })
                } else {
                    None
                };
                let last_dns_scan = if let Some(completed_at) = row.get(12)? {
                    Some(DesktopRegistrarScanReceipt {
                        observed: row.get(9)?,
                        imported: row.get(10)?,
                        skipped: row.get(11)?,
                        completed_at,
                    })
                } else {
                    None
                };
                Ok(DesktopCloudflareRegistrarAccountSummary {
                    connection_id: row.get(0)?,
                    display_label: row.get(1)?,
                    state: state(row, 3)?,
                    has_registrar: roles.registrar,
                    has_dns: roles.dns,
                    scan_pending: roles.registrar && row.get::<_, bool>(8)?,
                    last_scan,
                    dns_scan_pending: roles.dns && row.get::<_, bool>(13)?,
                    last_dns_scan,
                })
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        if summaries.len() > usize::from(super::super::settings::MAX_CONNECTIONS)
            || summaries.iter().any(|summary| {
                !is_uuid_v4(&summary.connection_id)
                    || !crate::portfolio_projection::valid_connection_label(&summary.display_label)
                    || (!summary.has_registrar && !summary.has_dns)
                    || (!summary.has_registrar
                        && (summary.scan_pending || summary.last_scan.is_some()))
                    || (!summary.has_dns
                        && (summary.dns_scan_pending || summary.last_dns_scan.is_some()))
                    || (summary.state == Active
                        && summary.last_scan.is_none()
                        && summary.last_dns_scan.is_none())
            })
        {
            return Err(BusinessDatabaseError::StorageRejected);
        }
        Ok(summaries)
    }

    pub(crate) fn queue_cloudflare_registrar_account_scan<G>(
        &mut self,
        id: &str,
        device_id: &str,
        epoch: u64,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let current = seed(&tx, workspace, id)?;
        let handoff: bool = tx
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM device_handoff_barriers WHERE workspace_id=?1)",
                [workspace],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if !current.roles.registrar || current.state != Active || handoff {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if current
            .request
            .as_ref()
            .is_none_or(|work| !work.matches(device_id, epoch))
        {
            let request = RegistrarAccountRequest::new(device_id, epoch)?;
            let changed = tx.execute(
                "UPDATE cloudflare_registrar_account_slots SET request_id=?3,request_device_id=?4,request_lease_epoch=?5
                 WHERE workspace_id=?1 AND connection_id=?2",
                params![workspace,id,request.id,request.device_id,request.lease_epoch],
            ).map_err(storage)?;
            if changed != 1 {
                return Err(BusinessDatabaseError::MutationStale);
            }
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }

    pub(crate) fn queue_cloudflare_account_dns_scan<G>(
        &mut self,
        id: &str,
        device_id: &str,
        epoch: u64,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let current = seed(&tx, workspace, id)?;
        let handoff: bool = tx
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM device_handoff_barriers WHERE workspace_id=?1)",
                [workspace],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if !current.roles.dns
            || current.state == Revoked
            || current.dns_state != Some(Active)
            || handoff
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if current
            .dns_request
            .as_ref()
            .is_none_or(|work| !work.matches(device_id, epoch))
        {
            let request = RegistrarAccountRequest::new(device_id, epoch)?;
            let changed = tx.execute(
                "UPDATE cloudflare_account_dns_slots SET request_id=?3,request_device_id=?4,request_lease_epoch=?5
                 WHERE workspace_id=?1 AND connection_id=?2",
                params![workspace,id,request.id,request.device_id,request.lease_epoch],
            ).map_err(storage)?;
            if changed != 1 {
                return Err(BusinessDatabaseError::MutationStale);
            }
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }

    pub(crate) fn import_cloudflare_registrar_account<G>(
        &mut self,
        input: &RegistrarAccountCommit<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<DesktopRegistrarScanReceipt> {
        validate_sha256_hex(input.scope_digest)?;
        let workspace = &self.workspace_id;
        let slot = input.seed;
        if !slot.roles.registrar || slot.state == Revoked {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let request = slot
            .request
            .as_ref()
            .filter(|request| request.matches(input.device_id, input.lease_epoch))
            .ok_or(BusinessDatabaseError::MutationStale)?;
        if slot
            .account_scope_digest
            .as_deref()
            .is_some_and(|expected| expected != input.scope_digest)
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let inventory = RegistrarInventoryBatch {
            workspace,
            connection_id: &slot.connection_id,
            registrations: input.registrations,
            device_id: input.device_id,
            lease_epoch: input.lease_epoch,
            at: input.at,
            source: RegistrarInventorySource::Cloudflare,
        };
        inventory.validate()?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        if seed(&tx, workspace, &slot.connection_id)? != *slot {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if slot.state == Prepared {
            tx.execute(
                "UPDATE cloudflare_registrar_account_slots SET state='active' WHERE workspace_id=?1 AND connection_id=?2",
                params![workspace,slot.connection_id],
            ).map_err(storage)?;
        }
        tx.execute(
            "UPDATE local_provider_connections SET lifecycle_status='active',credential_use_state='active',
                validation_status='valid',last_validated_at=?1 WHERE workspace_id=?2 AND connection_id=?3",
            params![input.at,workspace,slot.connection_id],
        ).map_err(storage)?;
        let (observation_run, receipt) = inventory.write(&tx, &request.id)?;
        tx.execute(
            "INSERT INTO cloudflare_registrar_account_scans (workspace_id,scan_id,connection_id,observation_run_id,
               account_scope_digest,observed_count,imported_count,skipped_count,completed_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![workspace,request.id,slot.connection_id,observation_run,input.scope_digest,
                receipt.observed,receipt.imported,receipt.skipped,input.at],
        ).map_err(storage)?;
        tx.execute(
            "UPDATE cloudflare_registrar_account_slots SET request_id=NULL,request_device_id=NULL,request_lease_epoch=NULL
               WHERE workspace_id=?1 AND connection_id=?2",
            params![workspace,slot.connection_id],
        ).map_err(storage)?;
        tx.execute(
            "UPDATE active_workspace_metadata SET last_successful_provider_observation_at=?1,updated_at=?1 WHERE singleton=1",
            [input.at],
        ).map_err(storage)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(receipt)
    }

    pub(crate) fn import_cloudflare_account_dns<G>(
        &mut self,
        input: &CloudflareAccountDnsCommit<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<DesktopRegistrarScanReceipt> {
        validate_sha256_hex(input.scope_digest)?;
        let workspace = &self.workspace_id;
        let slot = input.seed;
        if !slot.roles.dns || slot.state == Revoked || slot.dns_state == Some(Revoked) {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let request = slot
            .dns_request
            .as_ref()
            .filter(|req| req.matches(input.device_id, input.lease_epoch))
            .ok_or(BusinessDatabaseError::MutationStale)?;
        if slot
            .account_scope_digest
            .as_deref()
            .is_some_and(|expected| expected != input.scope_digest)
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let epoch = i64::try_from(input.lease_epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if epoch < 1 {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let validated_zones = validate_dns_zones(input.zones, input.at)?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        if seed(&tx, workspace, &slot.connection_id)? != *slot {
            return Err(BusinessDatabaseError::MutationStale);
        }
        activate_dns_slots(&tx, workspace, slot, input.at)?;
        let mut receipt = DesktopRegistrarScanReceipt {
            observed: u32::try_from(validated_zones.len())
                .map_err(|_| BusinessDatabaseError::InvalidInput)?,
            imported: 0,
            skipped: 0,
            completed_at: input.at.to_owned(),
        };
        let mut observation_run: Option<String> = None;
        let mut committed_zones = Vec::with_capacity(validated_zones.len());
        for (ordinal, zone) in validated_zones.into_iter().enumerate() {
            let Some(created) = import_discovered_asset(
                &tx,
                workspace,
                &random_id()?,
                input.device_id,
                input.lease_epoch,
                input.at,
                &zone.source.zone_name,
            )?
            else {
                receipt.skipped += 1;
                continue;
            };
            receipt.imported += u32::from(created);
            let run_id = if let Some(ref existing) = observation_run {
                existing.clone()
            } else {
                let id = random_id()?;
                tx.execute(
                    "INSERT INTO provider_observation_runs (workspace_id,observation_run_id,connection_id,observation_capability,started_at,status,connector_version)
                     VALUES (?1,?2,?3,'dns',?4,'running',?5)",
                    params![workspace, id, slot.connection_id, input.at, CLOUDFLARE_DNS_CONNECTOR_VERSION],
                ).map_err(storage)?;
                observation_run = Some(id.clone());
                id
            };
            let ordinal = u32::try_from(ordinal).map_err(|_| BusinessDatabaseError::InvalidInput)?;
            let zone_observation_id = write_dns_zone_evidence(
                &tx,
                workspace,
                &slot.connection_id,
                &run_id,
                ordinal,
                epoch,
                input.at,
                &zone,
            )?;
            committed_zones.push((
                zone.source,
                zone_observation_id,
                zone.observation_digest,
                zone.nameservers_json,
            ));
        }
        finalize_dns_scan(
            &tx,
            workspace,
            slot,
            request,
            observation_run.as_deref(),
            &receipt,
            committed_zones,
            input,
        )?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(receipt)
    }

    pub(crate) fn revoke_cloudflare_registrar_account<G>(
        &mut self,
        slot: &RegistrarAccountSeed,
        at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<RegistrarAccountSeed> {
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let id = &slot.connection_id;
        if seed(&tx, workspace, id)? != *slot {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if slot.state != Revoked {
            tx.execute(
                "UPDATE cloudflare_registrar_account_slots
                 SET state='revoked',request_id=NULL,request_device_id=NULL,request_lease_epoch=NULL
                 WHERE workspace_id=?1 AND connection_id=?2",
                params![workspace, id],
            )
            .map_err(storage)?;
            if slot.roles.dns {
                tx.execute(
                    "UPDATE cloudflare_account_dns_slots
                     SET state='revoked',request_id=NULL,request_device_id=NULL,request_lease_epoch=NULL
                     WHERE workspace_id=?1 AND connection_id=?2",
                    params![workspace, id],
                )
                .map_err(storage)?;
            }
            tx.execute(
                "UPDATE local_provider_connections SET lifecycle_status='revoked',validation_status='unknown',
                    revoked_at=coalesce(revoked_at,?1),active_credential_changed_at=?1 WHERE workspace_id=?2 AND connection_id=?3",
                params![at,workspace,id],
            ).map_err(storage)?;
        }
        let revoked = seed(&tx, workspace, id)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(revoked)
    }

    pub(crate) fn confirm_cloudflare_registrar_account_purge<G>(
        &mut self,
        slot: &RegistrarAccountSeed,
        at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let id = &slot.connection_id;
        if slot.state != Revoked || seed(&tx, workspace, id)? != *slot {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if slot.roles.dns {
            tx.execute(
                "UPDATE cloudflare_account_dns_slots SET purged_at=?1 WHERE workspace_id=?2 AND connection_id=?3",
                params![at,workspace,id],
            ).map_err(storage)?;
        }
        tx.execute(
            "UPDATE cloudflare_registrar_account_slots SET purged_at=?1 WHERE workspace_id=?2 AND connection_id=?3",
            params![at,workspace,id],
        ).map_err(storage)?;
        tx.execute(
            "UPDATE local_provider_connections SET lifecycle_status='deleted',deleted_at=?1 WHERE workspace_id=?2 AND connection_id=?3",
            params![at,workspace,id],
        ).map_err(storage)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::{
        registrar_inventory::DesktopRegistrationStanding, tests::TestDatabase,
    };

    const AT: &str = "2026-11-20T00:00:00Z";
    const DEVICE: &str = "desktop-a";
    const SCOPE: &str = "1111111111111111111111111111111111111111111111111111111111111111";
    const OTHER_SCOPE: &str = "2222222222222222222222222222222222222222222222222222222222222222";

    fn receipt(
        db: &mut BusinessDatabase,
        seed: &RegistrarAccountSeed,
        scope_digest: &str,
        lease_epoch: u64,
        registrations: &[DesktopRegistrationFact],
    ) -> Result<DesktopRegistrarScanReceipt> {
        db.import_cloudflare_registrar_account(
            &RegistrarAccountCommit {
                seed,
                scope_digest,
                device_id: DEVICE,
                lease_epoch,
                registrations,
                at: AT,
            },
            || Ok(()),
        )
    }

    #[test]
    fn account_only_import_is_atomic_and_kept_out_of_zone_admission() {
        let mut db = TestDatabase::open([0x71; 32]);
        assert!(matches!(
            db.prepare_cloudflare_registrar_account("", DEVICE, 1, AT, || Ok(())),
            Err(BusinessDatabaseError::InvalidInput)
        ));
        assert!(matches!(
            db.prepare_cloudflare_registrar_account("Bad\nName", DEVICE, 1, AT, || Ok(())),
            Err(BusinessDatabaseError::InvalidInput)
        ));
        assert!(matches!(
            db.prepare_cloudflare_registrar_account(&"a".repeat(121), DEVICE, 1, AT, || Ok(())),
            Err(BusinessDatabaseError::InvalidInput)
        ));
        let slot = db
            .prepare_cloudflare_registrar_account("Main CF Registrar", DEVICE, 1, AT, || Ok(()))
            .unwrap();
        assert_eq!(
            db.cloudflare_registrar_account_summaries(Some((DEVICE, 1)))
                .unwrap()[0]
                .display_label,
            "Main CF Registrar"
        );
        assert!(db.cloudflare_provision_seed(&slot.connection_id).is_err());
        let expiry: String = db
            .store
            .raw_connection()
            .query_row("SELECT date('now','+12 days')", [], |row| row.get(0))
            .unwrap();
        let row = DesktopRegistrationFact {
            domain: "registered.test".to_owned(),
            registered_on: "2025-01-01".to_owned(),
            expires_on: Some(expiry.clone()),
            auto_renew: Some(true),
            locked: Some(true),
            standing: DesktopRegistrationStanding::Active,
        };
        let input = RegistrarAccountCommit {
            seed: &slot,
            scope_digest: SCOPE,
            device_id: DEVICE,
            lease_epoch: 1,
            registrations: std::slice::from_ref(&row),
            at: AT,
        };
        assert_eq!(
            db.import_cloudflare_registrar_account(&input, || Err::<(), _>(
                BusinessDatabaseError::MutationStale
            )),
            Err(BusinessDatabaseError::MutationStale)
        );
        assert_eq!(db.read_asset_library(0, 10, "").unwrap().total_rows, 0);
        assert_eq!(
            db.cloudflare_registrar_account(&slot.connection_id)
                .unwrap()
                .state,
            Prepared
        );
        assert_eq!(
            db.import_cloudflare_registrar_account(&input, || Ok(()))
                .unwrap()
                .imported,
            1
        );
        assert!(
            db.import_cloudflare_registrar_account(&input, || Ok(()))
                .is_err()
        );
        assert_eq!(db.read_cloudflare_connection().unwrap(), (None, None));
        let detail = db.read_domain_detail(&row.domain).unwrap().asset;
        assert_eq!(detail.expires_on.as_deref(), Some(expiry.as_str()));
        assert_eq!(detail.registrar.as_deref(), Some("Cloudflare"));
        assert_eq!(detail.auto_renew, Some(true));
        assert_eq!(
            db.read_renewals(0, 20).unwrap().window.rows[0].entity_id,
            row.domain
        );

        let zone = db
            .create_cloudflare_connection_guarded(
                "11111111-1111-4111-a111-111111111111",
                "22222222-2222-4222-a222-222222222222",
                "Cloudflare DNS",
                AT,
                || Ok(()),
            )
            .unwrap();
        assert_ne!(zone.connection_id, slot.connection_id);
    }

    #[test]
    fn refresh_recovery_keeps_the_exact_lease_account_and_connection() {
        let mut db = TestDatabase::open([0x79; 32]);
        let slot = db
            .prepare_cloudflare_registrar_account("Cloudflare Registrar", DEVICE, 1, AT, || Ok(()))
            .unwrap();
        let id = slot.connection_id.clone();
        let other = db
            .prepare_cloudflare_registrar_account("Cloudflare Registrar", DEVICE, 1, AT, || Ok(()))
            .unwrap();
        let swapped = RegistrarAccountSeed {
            connection_id: other.connection_id,
            ..slot
        };
        assert_eq!(
            receipt(&mut db, &swapped, SCOPE, 1, &[]),
            Err(BusinessDatabaseError::MutationStale)
        );
        let slot = db.cloudflare_registrar_account(&id).unwrap();
        receipt(&mut db, &slot, SCOPE, 1, &[]).unwrap();
        db.queue_cloudflare_registrar_account_scan(&id, DEVICE, 1, || Ok(()))
            .unwrap();
        let old = db.cloudflare_registrar_account(&id).unwrap();
        db.queue_cloudflare_registrar_account_scan(&id, DEVICE, 1, || Ok(()))
            .unwrap();
        assert!(db.cloudflare_registrar_account(&id).unwrap() == old);
        let other_lease = db
            .cloudflare_registrar_account_summaries(Some((DEVICE, 2)))
            .unwrap();
        assert!(other_lease.iter().all(|row| !row.scan_pending));
        db.queue_cloudflare_registrar_account_scan(&id, DEVICE, 2, || Ok(()))
            .unwrap();
        let new = db.cloudflare_registrar_account(&id).unwrap();
        assert_eq!(
            receipt(&mut db, &old, SCOPE, 1, &[]),
            Err(BusinessDatabaseError::MutationStale)
        );
        assert_eq!(
            receipt(&mut db, &new, OTHER_SCOPE, 2, &[]),
            Err(BusinessDatabaseError::MutationStale)
        );
        let revoked = db
            .revoke_cloudflare_registrar_account(&new, AT, || Ok(()))
            .unwrap();
        assert_eq!(
            receipt(&mut db, &new, SCOPE, 2, &[]),
            Err(BusinessDatabaseError::MutationStale)
        );
        db.confirm_cloudflare_registrar_account_purge(&revoked, AT, || Ok(()))
            .unwrap();
        assert!(db.cloudflare_registrar_account(&id).is_err());
    }

    #[test]
    fn pending_scan_survives_reopen_and_handoff_refuses_both_queue_and_late_result() {
        let folder = crate::test_tempdir::tempdir().unwrap();
        let path = folder.path().join("workspace.db");
        let key = crate::LocalDatabaseKey::from_bytes([0x72; 32]);
        let open = || BusinessDatabase::open(&path, &key, "workspace-local").unwrap();
        let mut db = open();
        let slot = db
            .prepare_cloudflare_registrar_account("Cloudflare Registrar", DEVICE, 1, AT, || Ok(()))
            .unwrap();
        let id = &slot.connection_id;
        receipt(&mut db, &slot, SCOPE, 1, &[]).unwrap();
        db.queue_cloudflare_registrar_account_scan(id, DEVICE, 1, || Ok(()))
            .unwrap();
        let pending = db.cloudflare_registrar_account(id).unwrap();
        drop(db);

        let mut db = open();
        assert!(db.cloudflare_registrar_account(id).unwrap() == pending);
        db.store.fixture_connection().execute(
            "INSERT INTO device_handoff_barriers(workspace_id,device_switch_request_id,began_at)
             VALUES ('workspace-local','test-switch',?1)", [AT],
        ).unwrap();
        assert_eq!(
            db.queue_cloudflare_registrar_account_scan(id, DEVICE, 1, || Ok(())),
            Err(BusinessDatabaseError::MutationStale)
        );
        assert!(receipt(&mut db, &pending, SCOPE, 1, &[]).is_err());
        assert!(db.cloudflare_registrar_account(id).unwrap() == pending);
        db.store
            .fixture_connection()
            .execute("DELETE FROM device_handoff_barriers", [])
            .unwrap();
        assert_eq!(
            receipt(&mut db, &pending, SCOPE, 1, &[]).unwrap().observed,
            0
        );
        assert!(
            db.cloudflare_registrar_account(id)
                .unwrap()
                .request
                .is_none()
        );
    }

    fn sample_zone(name: &str, digest_hex: &str) -> DesktopCloudflareAccountZone {
        DesktopCloudflareAccountZone {
            zone_digest: digest_hex.repeat(64),
            zone_name: name.to_owned(),
            zone_status: "active".to_owned(),
            authoritative_nameservers: vec![
                "ns1.cloudflare.com".to_owned(),
                "ns2.cloudflare.com".to_owned(),
            ],
            records: vec![
                CloudflareDnsRecordWrite {
                    record_key: "r1".to_owned(),
                    record_type: "A".to_owned(),
                    owner_name_ascii: name.to_owned(),
                    ttl_seconds: Some(1),
                    priority: None,
                    canonical_value: "192.0.2.10".to_owned(),
                    proxied: Some(true),
                },
                CloudflareDnsRecordWrite {
                    record_key: "r2".to_owned(),
                    record_type: "TXT".to_owned(),
                    owner_name_ascii: format!("_dmarc.{name}"),
                    ttl_seconds: Some(300),
                    priority: None,
                    canonical_value: "v=DMARC1; p=none".to_owned(),
                    proxied: Some(false),
                },
            ],
        }
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies dual-role connect, multi-zone DNS observation, Domain Detail, DNS Health, projection, refresh, and revoke/purge lifecycle"
    )]
    fn unified_dual_role_account_lands_registrar_and_multi_zone_dns_cleanly() {
        let mut db = TestDatabase::open([0x7a; 32]);
        let conn_id = random_id().unwrap();
        let inc_id = random_id().unwrap();
        let roles = CloudflareAccountRoles {
            registrar: true,
            dns: true,
        };
        let prepared = db
            .prepare_cloudflare_account_with_ids(
                &conn_id, &inc_id, "Cloudflare Main", roles, DEVICE, 1, AT, || Ok(()),
            )
            .unwrap();
        assert_eq!(prepared.roles, roles);
        assert_eq!(prepared.state, Prepared);
        assert_eq!(prepared.dns_state, Some(Prepared));

        let reg = DesktopRegistrationFact {
            domain: "alpha.test".to_owned(),
            registered_on: "2024-01-01".to_owned(),
            expires_on: Some("2028-01-01".to_owned()),
            auto_renew: Some(true),
            locked: Some(true),
            standing: DesktopRegistrationStanding::Active,
        };
        receipt(&mut db, &prepared, SCOPE, 1, std::slice::from_ref(&reg)).unwrap();

        let after_reg = db.cloudflare_registrar_account(&conn_id).unwrap();
        assert_eq!(after_reg.state, Active);
        assert_eq!(after_reg.dns_state, Some(Prepared));
        assert!(after_reg.request.is_none());
        assert!(after_reg.dns_request.is_some());

        let zones = vec![sample_zone("alpha.test", "a"), sample_zone("beta.test", "b")];
        let dns_receipt = db
            .import_cloudflare_account_dns(
                &CloudflareAccountDnsCommit {
                    seed: &after_reg,
                    zones: &zones,
                    scope_digest: SCOPE,
                    device_id: DEVICE,
                    lease_epoch: 1,
                    at: AT,
                },
                || Ok(()),
            )
            .unwrap();
        assert_eq!(dns_receipt.observed, 2);
        assert_eq!(dns_receipt.imported, 1); // alpha.test existed from registrar commit, beta.test newly imported
        assert_eq!(dns_receipt.skipped, 0);

        let summary = db
            .cloudflare_registrar_account_summaries(Some((DEVICE, 1)))
            .unwrap();
        assert_eq!(summary.len(), 1);
        assert!(summary[0].has_registrar);
        assert!(summary[0].has_dns);
        assert!(!summary[0].scan_pending);
        assert!(!summary[0].dns_scan_pending);
        assert_eq!(summary[0].last_scan.as_ref().unwrap().observed, 1);
        assert_eq!(summary[0].last_dns_scan.as_ref().unwrap().observed, 2);

        // Kept strictly isolated from legacy single-zone queries and retirement list.
        assert_eq!(db.read_cloudflare_connection().unwrap(), (None, None));
        assert!(db.cloudflare_retirement_candidates().unwrap().is_empty());

        // Populates Domain Detail, DNS observation, DNS Health, latest_bindable_zone, and projection outbox.
        let alpha_obs = db.read_cloudflare_observation("alpha.test").unwrap();
        assert_eq!(alpha_obs.records.len(), 2);
        assert_eq!(alpha_obs.zone_status, "active");
        let beta_health = db.read_dns_health(0, 10, "beta.test").unwrap();
        assert_eq!(beta_health.window.rows.len(), 1);
        assert_eq!(
            beta_health.window.rows[0]
                .zone_binding
                .as_ref()
                .unwrap()
                .provider_kind,
            "cloudflare"
        );
        assert_eq!(
            beta_health.window.rows[0]
                .zone_binding
                .as_ref()
                .unwrap()
                .validation_status,
            "unverified"
        );
        assert!(
            crate::active_workspace::business::latest_bindable_zone(
                db.store.raw_connection(),
                "workspace-local",
                "beta.test"
            )
            .unwrap()
            .is_some()
        );
        assert_eq!(db.pending_cloudflare_dns_projections(10).unwrap().len(), 2);

        // DNS refresh increments source_sequence cleanly and preserves scope checks.
        db.queue_cloudflare_account_dns_scan(&conn_id, DEVICE, 1, || Ok(()))
            .unwrap();
        let queued = db.cloudflare_registrar_account(&conn_id).unwrap();
        assert_eq!(
            db.import_cloudflare_account_dns(
                &CloudflareAccountDnsCommit {
                    seed: &queued,
                    zones: &zones,
                    scope_digest: OTHER_SCOPE,
                    device_id: DEVICE,
                    lease_epoch: 1,
                    at: "2026-11-20T01:00:00Z",
                },
                || Ok(()),
            ),
            Err(BusinessDatabaseError::MutationStale)
        );
        db.import_cloudflare_account_dns(
            &CloudflareAccountDnsCommit {
                seed: &queued,
                zones: &zones,
                scope_digest: SCOPE,
                device_id: DEVICE,
                lease_epoch: 1,
                at: "2026-11-20T01:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        assert_eq!(db.pending_cloudflare_dns_projections(10).unwrap().len(), 4);

        let live = db.cloudflare_registrar_account(&conn_id).unwrap();
        let revoked = db
            .revoke_cloudflare_registrar_account(&live, "2026-11-20T02:00:00Z", || Ok(()))
            .unwrap();
        assert_eq!(revoked.state, Revoked);
        assert_eq!(revoked.dns_state, Some(Revoked));
        // Idempotent revoke
        let revoked_again = db
            .revoke_cloudflare_registrar_account(&revoked, "2026-11-20T02:00:00Z", || Ok(()))
            .unwrap();
        assert!(revoked_again == revoked);
        db.confirm_cloudflare_registrar_account_purge(
            &revoked_again,
            "2026-11-20T02:00:01Z",
            || Ok(()),
        )
        .unwrap();
        assert!(db.cloudflare_registrar_account(&conn_id).is_err());
    }

    #[test]
    fn dns_only_account_isolates_registrar_role_and_respects_handoff_barrier() {
        let mut db = TestDatabase::open([0x7b; 32]);
        let conn_id = random_id().unwrap();
        let inc_id = random_id().unwrap();
        let dns_only = CloudflareAccountRoles {
            registrar: false,
            dns: true,
        };
        let slot = db
            .prepare_cloudflare_account_with_ids(
                &conn_id, &inc_id, "CF DNS Only", dns_only, DEVICE, 1, AT, || Ok(()),
            )
            .unwrap();
        // Registrar commit refused on DNS-only connection.
        assert_eq!(
            receipt(&mut db, &slot, SCOPE, 1, &[]),
            Err(BusinessDatabaseError::MutationStale)
        );
        let zones = vec![sample_zone("onlydns.test", "c")];
        db.import_cloudflare_account_dns(
            &CloudflareAccountDnsCommit {
                seed: &slot,
                zones: &zones,
                scope_digest: SCOPE,
                device_id: DEVICE,
                lease_epoch: 1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();

        let summary = db
            .cloudflare_registrar_account_summaries(Some((DEVICE, 1)))
            .unwrap();
        assert_eq!(summary.len(), 1);
        assert!(!summary[0].has_registrar);
        assert!(summary[0].has_dns);
        assert!(!summary[0].scan_pending);
        assert!(summary[0].last_scan.is_none());
        assert_eq!(summary[0].last_dns_scan.as_ref().unwrap().observed, 1);

        // Registrar queue refused on DNS-only connection.
        assert_eq!(
            db.queue_cloudflare_registrar_account_scan(&conn_id, DEVICE, 1, || Ok(())),
            Err(BusinessDatabaseError::MutationStale)
        );

        // Handoff barrier blocks DNS queue & commit.
        db.queue_cloudflare_account_dns_scan(&conn_id, DEVICE, 1, || Ok(()))
            .unwrap();
        let pending = db.cloudflare_registrar_account(&conn_id).unwrap();
        db.store.fixture_connection().execute(
            "INSERT INTO device_handoff_barriers(workspace_id,device_switch_request_id,began_at)
             VALUES ('workspace-local','switch-dns',?1)",
            [AT],
        ).unwrap();
        assert_eq!(
            db.queue_cloudflare_account_dns_scan(&conn_id, DEVICE, 1, || Ok(())),
            Err(BusinessDatabaseError::MutationStale)
        );
        assert!(
            db.import_cloudflare_account_dns(
                &CloudflareAccountDnsCommit {
                    seed: &pending,
                    zones: &zones,
                    scope_digest: SCOPE,
                    device_id: DEVICE,
                    lease_epoch: 1,
                    at: AT,
                },
                || Ok(()),
            )
            .is_err()
        );
    }
}
