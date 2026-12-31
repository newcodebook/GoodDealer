//! Host-owned business operations for the Desktop local workspace.
//!
//! This module deliberately contains no database path, key, workspace selector, or
//! authorization callback.  `DesktopLocalHost` constructs it from the already-open
//! `BusinessDatabase` and supplies a private mutation context derived from its own
//! verified authority state.

use std::fmt;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    AssetLibraryReadSnapshot, BusinessDatabase, BusinessDatabaseError, DatabaseRecoveryProof,
    DomainAssetMutationReceipt, DomainAssetWrite, DomainDetailReadSnapshot, DurableSyncSnapshot,
    Money, SyncConflictCandidate, SyncResolutionReceipt,
};

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Longest text a conflict value carries to the Renderer, in Unicode scalar values.
const MAX_CONFLICT_TEXT: usize = 512;

/// Redacted authority values needed to commit a local business mutation.
///
/// Fields are private so a Renderer or another crate cannot select identity or lease values.
/// The Host composition creates this only after holding its authority read guard.
pub(crate) struct BusinessMutationContext {
    device_id: String,
    active_lease_epoch: u64,
    committed_at: String,
}

impl BusinessMutationContext {
    pub(crate) fn new(
        device_id: String,
        active_lease_epoch: u64,
        committed_at: String,
    ) -> Result<Self, BusinessDatabaseError> {
        if device_id.is_empty()
            || device_id.len() > 128
            || !device_id.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        if active_lease_epoch == 0
            || active_lease_epoch > MAX_SAFE_INTEGER
            || committed_at.is_empty()
            || committed_at.len() > 64
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        Ok(Self {
            device_id,
            active_lease_epoch,
            committed_at,
        })
    }
}

impl fmt::Debug for BusinessMutationContext {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("BusinessMutationContext([REDACTED])")
    }
}

/// Inputs for one edit mutation.  The expected versions are CAS values from a prior local read.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDomainAssetEditRequest {
    pub(crate) mutation_id: String,
    pub(crate) expected_read_generation: u64,
    pub(crate) expected_asset_version: u64,
    pub(crate) asset: DesktopDomainAssetWrite,
}

/// Inputs for adding one domain. The read generation is the CAS value from a prior local read.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDomainAssetCreateRequest {
    pub(crate) mutation_id: String,
    pub(crate) expected_read_generation: u64,
    pub(crate) asset: DesktopDomainAssetWrite,
}

/// Inputs for one delete mutation.  The expected versions are CAS values from a prior local read.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDomainAssetDeleteRequest {
    pub(crate) mutation_id: String,
    pub(crate) expected_read_generation: u64,
    pub(crate) expected_asset_version: u64,
    pub(crate) entity_id: String,
}

/// Binds one existing asset to a Host-verified DNS Zone observation or executes ADR-0033 Zone
/// succession / confirmation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDomainAssetProviderBindingRequest {
    pub(crate) schema_version: u8,
    pub(crate) expected_read_generation: u64,
    pub(crate) entity_id: String,
    #[serde(default)]
    pub(crate) target_provider: Option<String>,
    #[serde(default)]
    pub(crate) user_confirmed: bool,
}

/// Repairs one category of stored rows that reads reject (ADR-0019). The category is the settings
/// integrity count it clears; the Renderer sends no row identity or value.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopStorageRepairRequest {
    pub(crate) schema_version: u8,
    pub(crate) expected_read_generation: u64,
    pub(crate) repair_kind: String,
}

/// Inputs for one conflict resolution CAS operation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopConflictResolveRequest {
    pub(crate) schema_version: u8,
    pub(crate) expected_read_generation: u64,
    pub(crate) candidate_set_version: u64,
    pub(crate) candidate_id: String,
    pub(crate) expected_candidate_version: u64,
    pub(crate) expected_revision: u64,
    pub(crate) expected_current_value_hash: String,
    pub(crate) choice: String,
}

impl DesktopConflictResolveRequest {
    /// Derives the stable local idempotency identity from Host-owned installation/account/
    /// workspace/device bindings and exact CAS. A rotating lease is intentionally not an input:
    /// lease renewal must not change the identity of an already-submitted resolution. The lease
    /// remains a pre-commit freshness fence instead.
    pub(crate) fn resolution_id(
        &self,
        installation_binding: &[u8; 32],
        account_id: &str,
        workspace_id: &str,
        device_id: &str,
    ) -> String {
        let mut digest = Sha256::new();
        digest.update(b"GOODDEALER/DESKTOP-CONFLICT-RESOLUTION-V1\0");
        digest.update((installation_binding.len() as u64).to_be_bytes());
        digest.update(installation_binding);
        let candidate_set_version = self.candidate_set_version.to_string();
        let read_generation = self.expected_read_generation.to_string();
        let candidate_version = self.expected_candidate_version.to_string();
        let revision = self.expected_revision.to_string();
        for value in [
            account_id,
            workspace_id,
            device_id,
            &read_generation,
            &candidate_set_version,
            &self.candidate_id,
            &candidate_version,
            &revision,
            &self.expected_current_value_hash,
            &self.choice,
        ] {
            digest.update((value.len() as u64).to_be_bytes());
            digest.update(value.as_bytes());
        }
        let mut identifier = String::from("resolution-");
        for byte in digest.finalize() {
            use std::fmt::Write;
            write!(&mut identifier, "{byte:02x}").expect("writing to a String cannot fail");
        }
        identifier
    }
}

/// Safe conflict center projection.  Raw storage and workspace identifiers never cross this DTO.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopConflictCenterView {
    pub(crate) schema_version: u8,
    pub(crate) kind: &'static str,
    pub(crate) read_generation: u64,
    pub(crate) candidate_set_version: u64,
    pub(crate) freshness: DesktopConflictFreshness,
    pub(crate) conflicts: Vec<DesktopConflict>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSyncSnapshotView {
    pub(crate) schema_version: u8,
    pub(crate) source: &'static str,
    pub(crate) read_generation: u64,
    pub(crate) transport: &'static str,
    pub(crate) blocked_reason: Option<&'static str>,
    pub(crate) activity: &'static str,
    pub(crate) pending_mutation_count: u64,
    pub(crate) open_conflict_count: u64,
    pub(crate) rejected_mutation_count: u64,
    pub(crate) recovery_required: bool,
    pub(crate) applied_through_server_revision: u64,
    pub(crate) last_replication_activity_at: Option<String>,
    pub(crate) transport_observed_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopSyncTransportState {
    Checking,
    Reachable,
    Offline,
    AuthorizationBlocked,
    SecurityBlocked,
}

impl DesktopSyncSnapshotView {
    /// Applies what the sync lane last observed. A frozen Standby keeps its role as the reason: no
    /// lane updates its replica, so an observation from another stage, or from before a demotion,
    /// says nothing about it. A refused session or a security stop still shows.
    pub fn apply_transport(
        &mut self,
        state: DesktopSyncTransportState,
        syncing: bool,
        observed_at_unix_seconds: Option<u64>,
    ) {
        if self.recovery_required || self.source == "local_continuation" {
            return;
        }
        let (transport, blocked_reason) = match state {
            DesktopSyncTransportState::AuthorizationBlocked => ("blocked", Some("authorization")),
            DesktopSyncTransportState::SecurityBlocked => ("blocked", Some("security")),
            _ if self.blocked_reason == Some("standby") => return,
            DesktopSyncTransportState::Checking => ("checking", None),
            DesktopSyncTransportState::Reachable => ("reachable", None),
            DesktopSyncTransportState::Offline => ("offline", None),
        };
        self.transport = transport;
        self.blocked_reason = blocked_reason;
        self.activity = if syncing && transport != "blocked" {
            "syncing"
        } else {
            "idle"
        };
        self.transport_observed_at = if transport == "checking" {
            None
        } else {
            observed_at_unix_seconds
                .and_then(|value| i64::try_from(value).ok())
                .map(format_timestamp_seconds)
        };
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopConflictResolutionReceipt {
    pub(crate) schema_version: u8,
    pub(crate) read_generation: u64,
    pub(crate) enqueued_for_sync: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConflictFreshness {
    pub(crate) source: &'static str,
    pub(crate) server_revision: u64,
    pub(crate) observed_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopConflict {
    pub(crate) candidate_id: String,
    pub(crate) candidate_kind: &'static str,
    pub(crate) entity_display: String,
    #[serde(flatten)]
    pub(crate) field: DesktopConflictField,
    pub(crate) current_value_hash: String,
    pub(crate) comparison_server_revision: u64,
    pub(crate) status: String,
    pub(crate) group: &'static str,
    pub(crate) risk: &'static str,
    pub(crate) resolution_admission: serde_json::Value,
}

/// The conflicting field with both of its decoded values. The Renderer owns every label, language
/// and format, so this carries neither display copy nor stored JSON. No base value is sent because
/// a conflict candidate does not record one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "fieldPath",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum DesktopConflictField {
    Note {
        local_value: Option<String>,
        remote_value: Option<String>,
    },
    PortfolioId {
        local_value: Option<String>,
        remote_value: Option<String>,
    },
    Tags {
        local_value: Vec<String>,
        remote_value: Vec<String>,
    },
    TargetPrice {
        local_value: Option<Money>,
        remote_value: Option<Money>,
    },
    /// The remote side deleted the asset while this device still held unsynced edits to it.
    LifecycleStatus {
        local_value: String,
        remote_value: DesktopConflictDeletion,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DesktopConflictDeletion {
    pub(crate) deleted_at: Option<String>,
}

impl DesktopConflictField {
    /// Decodes both stored values as the type their field records. An unknown field or a value of
    /// another shape is a corrupt row and is rejected, never forwarded as text.
    fn decode(
        field_path: &str,
        local_json: &str,
        remote_json: &str,
    ) -> Result<Self, BusinessDatabaseError> {
        fn value<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, BusinessDatabaseError> {
            serde_json::from_str(json).map_err(|_| BusinessDatabaseError::StorageRejected)
        }
        let text = |json: &str| {
            value::<Option<String>>(json).map(|text| text.as_deref().map(conflict_text))
        };
        let tags = |json: &str| {
            value::<Vec<String>>(json)
                .map(|tags| tags.iter().map(|tag| conflict_text(tag)).collect())
        };
        Ok(match field_path {
            "note" => Self::Note {
                local_value: text(local_json)?,
                remote_value: text(remote_json)?,
            },
            "portfolioId" => Self::PortfolioId {
                local_value: text(local_json)?,
                remote_value: text(remote_json)?,
            },
            "tags" => Self::Tags {
                local_value: tags(local_json)?,
                remote_value: tags(remote_json)?,
            },
            "targetPrice" => Self::TargetPrice {
                local_value: value(local_json)?,
                remote_value: value(remote_json)?,
            },
            "lifecycleStatus" => Self::LifecycleStatus {
                local_value: value(local_json)?,
                remote_value: value(remote_json)?,
            },
            _ => return Err(BusinessDatabaseError::StorageRejected),
        })
    }
}

/// Non-backup business aggregate owned by the local Host.
pub(crate) struct DesktopBusinessRuntime {
    database: BusinessDatabase,
    read_generation: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopAssetLibraryReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
    pub(crate) query: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDnsHealthReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
    pub(crate) query: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopBatchOperationsReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopManualTasksReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopHistoryReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
    /// The Renderer's local day as canonical UTC instants; the Host validates both.
    pub(crate) today_from: String,
    pub(crate) today_until: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopRenewalsReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSalesReadRequest {
    pub(crate) start_index: u32,
    pub(crate) size: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDomainDetailReadRequest {
    pub(crate) entity_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopCloudflareObservationReadRequest {
    pub schema_version: u8,
    pub entity_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopCloudflareConnectionRead {
    pub schema_version: u8,
    pub connection_ref: Option<String>,
    pub display_label: Option<String>,
    /// Whether Cloudflare DNS observation has passed its ADR-0027 qualification; until it has,
    /// connecting, activating and observing are refused and surfaces show why.
    pub qualified: bool,
    pub read_generation: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopCloudflareObservationRead {
    pub schema_version: u8,
    pub read_generation: u64,
    pub entity_id: String,
    pub observed_at: Option<String>,
    pub version: u64,
    pub availability: String,
    pub uncertainty: String,
    pub zone_label: Option<String>,
    pub zone_status: String,
    pub records: Vec<DesktopCloudflareObservationRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopCloudflareObservationRecord {
    pub record_id: String,
    pub fqdn: String,
    pub r#type: String,
    pub display_value: String,
    pub ttl: Option<u32>,
    pub proxied: bool,
    pub provider_version_token: u64,
    pub classification: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStorageRepairReceipt {
    pub schema_version: u8,
    pub repair_kind: String,
    pub repaired_rows: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopDomainAssetProviderBindingReceipt {
    pub schema_version: u8,
    pub disposition: &'static str,
    pub entity_id: String,
    pub provider_kind: String,
    pub resource_kind: String,
    pub resource_binding_digest: String,
    pub resource_label: String,
    pub binding_generation: u64,
    pub validation_status: String,
    pub verified_at: String,
    pub last_observed_at: String,
    pub local_commit_sequence: u64,
    pub read_generation: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopDomainAssetWrite {
    entity_id: String,
    note: Option<String>,
    portfolio_id: Option<String>,
    tags: Vec<String>,
    target_price: Option<crate::Money>,
}

#[cfg(test)]
impl DesktopDomainAssetWrite {
    /// A domain with no portfolio fields, as added when a Provider resource is imported.
    pub(crate) fn bare(entity_id: &str) -> Self {
        Self {
            entity_id: entity_id.to_owned(),
            note: None,
            portfolio_id: None,
            tags: Vec::new(),
            target_price: None,
        }
    }
}

impl From<DesktopDomainAssetWrite> for DomainAssetWrite {
    fn from(value: DesktopDomainAssetWrite) -> Self {
        Self {
            entity_id: value.entity_id,
            note: value.note,
            portfolio_id: value.portfolio_id,
            tags: value.tags,
            target_price: value.target_price,
        }
    }
}

impl fmt::Debug for DesktopBusinessRuntime {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("DesktopBusinessRuntime([REDACTED])")
    }
}

impl DesktopBusinessRuntime {
    pub(crate) fn new(database: BusinessDatabase) -> Self {
        Self {
            database,
            read_generation: 0,
        }
    }

    pub(crate) fn read_generation(&self) -> u64 {
        self.read_generation
    }

    pub(crate) fn has_read_generation_capacity(&self) -> bool {
        self.read_generation < MAX_SAFE_INTEGER
    }

    /// Advances the sole Host read fence after a sync projection transaction committed.
    /// The caller retains the aggregate runtime lock and preflights capacity in that
    /// transaction's final commit fence.
    pub(crate) fn advance_read_generation_after_sync_commit(&mut self) {
        self.bump_read_generation_after_preflight();
    }

    /// Borrows the single database owner after the Host acquires operation, authority and writer
    /// locks. Used by bounded local projections and backup composition; never exposed through IPC.
    pub(crate) fn database_for_backup(&self) -> &BusinessDatabase {
        &self.database
    }

    /// Mutable counterpart of [`Self::database_for_backup`]. Callers must already hold the
    /// aggregate lock suffix; this accessor does not acquire or release any lock itself.
    pub(crate) fn database(&self) -> &BusinessDatabase {
        &self.database
    }

    pub(crate) fn database_for_backup_mut(&mut self) -> &mut BusinessDatabase {
        &mut self.database
    }

    /// Transfers the sole writer to custody after the Host has removed this runtime from its
    /// aggregate slot. Rebootstrap uses ownership, rather than a borrowed connection, so both the
    /// old and candidate `SQLite` connections can be publication-safe and closed before EXCHANGE.
    #[cfg(all(test, unix))]
    pub(crate) fn into_database(self) -> BusinessDatabase {
        self.database
    }

    pub(crate) fn recovery_proof(&self) -> Result<DatabaseRecoveryProof, BusinessDatabaseError> {
        self.database.recovery_proof()
    }

    pub(crate) fn read_asset_library(
        &self,
        start_index: u32,
        size: u16,
        query: &str,
    ) -> Result<AssetLibraryReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_asset_library(start_index, size, query)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_batch_operations(
        &self,
        start_index: u32,
        size: u16,
    ) -> Result<crate::BatchOperationsReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_batch_operations(start_index, size)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_manual_tasks(
        &self,
        start_index: u32,
        size: u16,
    ) -> Result<crate::ManualTasksReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_manual_tasks(start_index, size)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_history(
        &self,
        start_index: u32,
        size: u16,
        today: (&str, &str),
    ) -> Result<crate::HistoryReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_history(start_index, size, today)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_renewals(
        &self,
        start_index: u32,
        size: u16,
    ) -> Result<crate::RenewalsReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_renewals(start_index, size)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_sales(
        &self,
        start_index: u32,
        size: u16,
    ) -> Result<crate::SalesReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_sales(start_index, size)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_settings(
        &self,
    ) -> Result<crate::SettingsReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_settings()?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_dns_health(
        &self,
        start_index: u32,
        size: u16,
        query: &str,
    ) -> Result<crate::DnsHealthReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_dns_health(start_index, size, query)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_domain_detail(
        &self,
        entity_id: &str,
    ) -> Result<DomainDetailReadSnapshot, BusinessDatabaseError> {
        let mut snapshot = self.database.read_domain_detail(entity_id)?;
        snapshot.read_generation = self.read_generation;
        Ok(snapshot)
    }

    pub(crate) fn read_cloudflare_connection(
        &self,
    ) -> Result<DesktopCloudflareConnectionRead, BusinessDatabaseError> {
        let (connection_ref, display_label) = self.database.read_cloudflare_connection()?;
        Ok(DesktopCloudflareConnectionRead {
            schema_version: 1,
            connection_ref,
            display_label,
            qualified: crate::active_workspace::capability_qualification::capability_qualified(
                crate::active_workspace::capability_qualification::CLOUDFLARE_DNS_OBSERVE,
            ),
            read_generation: self.read_generation,
        })
    }

    pub(crate) fn read_cloudflare_observation(
        &self,
        entity_id: &str,
    ) -> Result<DesktopCloudflareObservationRead, BusinessDatabaseError> {
        let mut value = self.database.read_cloudflare_observation(entity_id)?;
        value.read_generation = self.read_generation;
        Ok(value)
    }

    pub(crate) fn repair_stored_rows_guarded(
        &mut self,
        request: DesktopStorageRepairRequest,
        context: &BusinessMutationContext,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DesktopStorageRepairReceipt, BusinessDatabaseError> {
        if request.schema_version != 1 || request.expected_read_generation > MAX_SAFE_INTEGER {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let kind = match request.repair_kind.as_str() {
            "malformedExpiries" => crate::StorageRepairKind::MalformedExpiries,
            "invalidRegistrarObservations" => {
                crate::StorageRepairKind::InvalidRegistrarObservations
            }
            "rejectedDnsRows" => crate::StorageRepairKind::RejectedDnsRows,
            "rejectedListings" => crate::StorageRepairKind::RejectedListings,
            "malformedOutboxRows" => crate::StorageRepairKind::MalformedOutboxRows,
            _ => return Err(BusinessDatabaseError::InvalidInput),
        };
        // The user confirmed a count read at this generation; any later change re-reads first.
        if request.expected_read_generation != self.read_generation {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if !self.has_read_generation_capacity() {
            return Err(BusinessDatabaseError::SequenceExhausted);
        }
        let repaired_rows =
            self.database
                .repair_stored_rows_guarded(kind, &context.committed_at, commit_fence)?;
        if repaired_rows != 0 {
            self.bump_read_generation_after_preflight();
        }
        Ok(DesktopStorageRepairReceipt {
            schema_version: 1,
            repair_kind: request.repair_kind,
            repaired_rows,
        })
    }

    #[expect(
        clippy::needless_pass_by_value,
        reason = "the runtime forwards the owned IPC request into the transaction boundary"
    )]
    pub(crate) fn bind_domain_asset_provider_guarded(
        &mut self,
        request: DesktopDomainAssetProviderBindingRequest,
        context: &BusinessMutationContext,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DesktopDomainAssetProviderBindingReceipt, BusinessDatabaseError> {
        if request.schema_version != 1 || request.expected_read_generation > MAX_SAFE_INTEGER {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let target_platform = request.target_provider.as_deref().unwrap_or("cloudflare");
        if !crate::dns_provider_capability_descriptors()
            .iter()
            .any(|descriptor| descriptor.platform == target_platform)
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let same_generation = request.expected_read_generation == self.read_generation;
        if same_generation && !self.has_read_generation_capacity() {
            return Err(BusinessDatabaseError::SequenceExhausted);
        }
        let allow_new = same_generation;
        let receipt = self.database.bind_or_succeed_zone(
            &request.entity_id,
            target_platform,
            request.user_confirmed,
            allow_new,
            self.has_read_generation_capacity(),
            &context.committed_at,
            commit_fence,
        )?;
        if receipt.disposition == "committed" {
            self.bump_read_generation_after_preflight();
        }
        Ok(DesktopDomainAssetProviderBindingReceipt {
            schema_version: 1,
            disposition: receipt.disposition,
            entity_id: receipt.entity_id,
            provider_kind: receipt.provider_kind,
            resource_kind: receipt.resource_kind,
            resource_binding_digest: receipt.resource_binding_digest,
            resource_label: receipt.resource_label,
            binding_generation: receipt.binding_generation,
            validation_status: receipt.validation_status,
            verified_at: receipt.verified_at,
            last_observed_at: receipt.last_observed_at,
            local_commit_sequence: receipt.local_commit_sequence,
            read_generation: self.read_generation,
        })
    }

    pub(crate) fn edit_domain_asset_guarded(
        &mut self,
        request: DesktopDomainAssetEditRequest,
        context: &BusinessMutationContext,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DomainAssetMutationReceipt, BusinessDatabaseError> {
        if request.expected_read_generation > MAX_SAFE_INTEGER
            || request.expected_asset_version > MAX_SAFE_INTEGER
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let has_generation_capacity = self.read_generation < MAX_SAFE_INTEGER;
        let allow_new = request.expected_read_generation == self.read_generation;
        let asset: DomainAssetWrite = request.asset.into();
        let receipt = self.database.edit_domain_asset_guarded(
            &request.mutation_id,
            request.expected_asset_version,
            &context.device_id,
            context.active_lease_epoch,
            &context.committed_at,
            &asset,
            allow_new,
            |replay| {
                if !replay && !has_generation_capacity {
                    return Err(BusinessDatabaseError::SequenceExhausted);
                }
                commit_fence()?;
                Ok(())
            },
            |(), _| Ok(()),
        )?;
        if receipt.disposition == "committed" {
            self.bump_read_generation_after_preflight();
        }
        Ok(receipt)
    }

    pub(crate) fn create_domain_asset_guarded(
        &mut self,
        request: DesktopDomainAssetCreateRequest,
        context: &BusinessMutationContext,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DomainAssetMutationReceipt, BusinessDatabaseError> {
        if request.expected_read_generation > MAX_SAFE_INTEGER {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let has_generation_capacity = self.read_generation < MAX_SAFE_INTEGER;
        let allow_new = request.expected_read_generation == self.read_generation;
        let asset: DomainAssetWrite = request.asset.into();
        let receipt = self.database.create_domain_asset_guarded(
            &request.mutation_id,
            &context.device_id,
            context.active_lease_epoch,
            &context.committed_at,
            &asset,
            allow_new,
            |replay| {
                if !replay && !has_generation_capacity {
                    return Err(BusinessDatabaseError::SequenceExhausted);
                }
                commit_fence()?;
                Ok(())
            },
            |(), _| Ok(()),
        )?;
        if receipt.disposition == "committed" {
            self.bump_read_generation_after_preflight();
        }
        Ok(receipt)
    }

    pub(crate) fn delete_domain_asset_guarded(
        &mut self,
        request: DesktopDomainAssetDeleteRequest,
        context: &BusinessMutationContext,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DomainAssetMutationReceipt, BusinessDatabaseError> {
        let DesktopDomainAssetDeleteRequest {
            mutation_id,
            expected_read_generation,
            expected_asset_version,
            entity_id,
        } = request;
        if expected_read_generation > MAX_SAFE_INTEGER || expected_asset_version > MAX_SAFE_INTEGER
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let has_generation_capacity = self.read_generation < MAX_SAFE_INTEGER;
        let allow_new = expected_read_generation == self.read_generation;
        let receipt = self.database.delete_domain_asset_guarded(
            &mutation_id,
            expected_asset_version,
            &context.device_id,
            context.active_lease_epoch,
            &context.committed_at,
            &entity_id,
            allow_new,
            |replay| {
                if !replay && !has_generation_capacity {
                    return Err(BusinessDatabaseError::SequenceExhausted);
                }
                commit_fence()?;
                Ok(())
            },
            |(), _| Ok(()),
        )?;
        if receipt.disposition == "committed" {
            self.bump_read_generation_after_preflight();
        }
        Ok(receipt)
    }

    pub(crate) fn read_conflict_center(
        &self,
    ) -> Result<DesktopConflictCenterView, BusinessDatabaseError> {
        let candidates = self.database.read_sync_conflicts(1_000)?;
        let server_revision = self.database.current_server_revision()?;
        let conflicts = candidates
            .into_iter()
            .map(|candidate| conflict_projection(candidate, server_revision))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(DesktopConflictCenterView {
            schema_version: 2,
            candidate_set_version: server_revision,
            kind: "conflict_center",
            read_generation: self.read_generation,
            freshness: DesktopConflictFreshness {
                source: "active_local",
                server_revision,
                observed_at: now_timestamp(),
            },
            conflicts,
        })
    }

    pub(crate) fn read_sync_snapshot(
        &self,
        source: &'static str,
        blocked_reason: Option<&'static str>,
    ) -> Result<DesktopSyncSnapshotView, BusinessDatabaseError> {
        let DurableSyncSnapshot {
            pending_mutation_count,
            open_conflict_count,
            rejected_mutation_count,
            recovery_required,
            applied_through_server_revision,
            last_replication_activity_at,
        } = self.database.durable_sync_snapshot()?;
        let blocked_reason = if recovery_required {
            Some("recovery_required")
        } else {
            blocked_reason
        };
        Ok(DesktopSyncSnapshotView {
            schema_version: 1,
            source,
            read_generation: self.read_generation,
            transport: if blocked_reason.is_some() {
                "blocked"
            } else {
                "checking"
            },
            blocked_reason,
            activity: "idle",
            pending_mutation_count,
            open_conflict_count,
            rejected_mutation_count,
            recovery_required,
            applied_through_server_revision,
            last_replication_activity_at,
            transport_observed_at: None,
        })
    }

    pub(crate) fn resolve_conflict_guarded(
        &mut self,
        request: &DesktopConflictResolveRequest,
        resolution_id: &str,
        context: &BusinessMutationContext,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<SyncResolutionReceipt, BusinessDatabaseError> {
        if request.schema_version != 1
            || request.expected_read_generation >= MAX_SAFE_INTEGER
            || request.candidate_set_version == 0
            || request.candidate_set_version > MAX_SAFE_INTEGER
            || request.candidate_id.is_empty()
            || request.candidate_id.len() > 160
            || !request
                .candidate_id
                .bytes()
                .all(|byte| (0x21..=0x7e).contains(&byte))
            || request.expected_candidate_version == 0
            || request.expected_candidate_version > MAX_SAFE_INTEGER
            || request.expected_revision == 0
            || request.expected_revision > MAX_SAFE_INTEGER
            || request.expected_current_value_hash.len() != 64
            || !request
                .expected_current_value_hash
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || !matches!(request.choice.as_str(), "accept_remote" | "keep_local")
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let was_open = self
            .database
            .read_sync_conflicts(1_000)?
            .into_iter()
            .any(|candidate| {
                candidate.conflict_id == request.candidate_id && candidate.status == "open"
            });
        let has_generation_capacity = self.read_generation < MAX_SAFE_INTEGER;
        if was_open {
            if self.read_generation != request.expected_read_generation {
                return Err(BusinessDatabaseError::MutationStale);
            }
        } else if self.read_generation != request.expected_read_generation + 1 {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let receipt = self.database.resolve_sync_conflict_guarded(
            resolution_id,
            &request.candidate_id,
            request.candidate_set_version,
            request.expected_candidate_version,
            request.expected_revision,
            &request.expected_current_value_hash,
            &request.choice,
            &context.device_id,
            context.active_lease_epoch,
            &context.committed_at,
            || {
                if was_open && !has_generation_capacity {
                    return Err(BusinessDatabaseError::SequenceExhausted);
                }
                commit_fence()
            },
        )?;
        if was_open {
            self.bump_read_generation_after_preflight();
        }
        Ok(receipt)
    }

    pub(crate) fn resolution_view(
        &self,
        receipt: &SyncResolutionReceipt,
    ) -> DesktopConflictResolutionReceipt {
        DesktopConflictResolutionReceipt {
            schema_version: 1,
            read_generation: self.read_generation,
            enqueued_for_sync: receipt.outbox_mutation_id.is_some(),
        }
    }

    fn bump_read_generation_after_preflight(&mut self) {
        debug_assert!(self.read_generation < MAX_SAFE_INTEGER);
        self.read_generation += 1;
    }
}

fn conflict_projection(
    candidate: SyncConflictCandidate,
    current_revision: u64,
) -> Result<DesktopConflict, BusinessDatabaseError> {
    let SyncConflictCandidate {
        conflict_id,
        entity_id,
        field_path,
        local_value_json,
        remote_value_json,
        local_value_hash,
        remote_value_hash: _,
        remote_server_revision,
        candidate_version,
        status: candidate_status,
    } = candidate;
    let field = DesktopConflictField::decode(&field_path, &local_value_json, &remote_value_json)?;
    let candidate_kind = if matches!(field, DesktopConflictField::LifecycleStatus { .. }) {
        "delete_conflict"
    } else {
        "field_conflict"
    };
    let review_stale = candidate_status == "open" && remote_server_revision < current_revision;
    let status = if review_stale {
        "review_stale".to_owned()
    } else if candidate_status == "open" {
        "pending".to_owned()
    } else {
        safe_text(&candidate_status)
    };
    let choices = if candidate_status == "open" && !review_stale {
        if candidate_kind == "delete_conflict" {
            vec!["accept_remote"]
        } else {
            vec!["keep_local", "accept_remote"]
        }
    } else {
        Vec::new()
    };
    let resolution_admission = if choices.is_empty() {
        serde_json::json!({"state":"unavailable"})
    } else {
        serde_json::json!({
            "state":"available",
            "candidateId": conflict_id,
            "expectedRevision": remote_server_revision,
            "expectedCandidateVersion": candidate_version,
            "expectedCurrentValueHash": local_value_hash,
            "choices": choices,
        })
    };
    Ok(DesktopConflict {
        candidate_id: safe_text(&conflict_id),
        candidate_kind,
        entity_display: safe_text(&entity_id),
        current_value_hash: safe_text(&local_value_hash),
        comparison_server_revision: remote_server_revision,
        status,
        group: if matches!(field, DesktopConflictField::TargetPrice { .. }) {
            "price"
        } else {
            "sales_status"
        },
        risk: if candidate_kind == "delete_conflict" {
            "high"
        } else {
            "normal"
        },
        field,
        resolution_admission,
    })
}

fn now_timestamp() -> String {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|duration| i64::try_from(duration.as_secs()).ok())
        .unwrap_or(0);
    format_timestamp_seconds(seconds)
}

fn format_timestamp_seconds(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let day_seconds = seconds.rem_euclid(86_400);
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + i64::from(m <= 2);
    format!(
        "{year:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        day_seconds / 3_600,
        (day_seconds % 3_600) / 60,
        day_seconds % 60
    )
}

/// Whether text may reach the Renderer with this character: no control and no bidirectional override.
fn is_displayable(character: char) -> bool {
    !character.is_control()
        && !matches!(
            character,
            '\u{061c}'
                | '\u{200e}'
                | '\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2066}'..='\u{2069}'
        )
}

/// A stored value's text for review: line breaks and tabs read as spaces, and a value cut to
/// `MAX_CONFLICT_TEXT` ends in an ellipsis so it is never mistaken for the whole value.
fn conflict_text(value: &str) -> String {
    let mut readable = value
        .chars()
        .map(|character| match character {
            '\n' | '\t' => ' ',
            other => other,
        })
        .filter(|character| is_displayable(*character));
    let mut text: String = readable.by_ref().take(MAX_CONFLICT_TEXT).collect();
    if readable.next().is_some() {
        text.pop();
        text.push('…');
    }
    text
}

fn safe_text(value: &str) -> String {
    let filtered = value
        .chars()
        .filter(|character| is_displayable(*character))
        .take(512)
        .collect::<String>();
    if filtered.is_empty() {
        "(empty)".to_owned()
    } else {
        filtered
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LocalDatabaseKey, Money};

    fn asset(note: &str) -> DomainAssetWrite {
        DomainAssetWrite {
            entity_id: "example.com".to_owned(),
            note: Some(note.to_owned()),
            portfolio_id: None,
            tags: vec!["core".to_owned()],
            target_price: Some(Money {
                currency: "USD".to_owned(),
                amount: "1000".to_owned(),
            }),
        }
    }

    fn runtime() -> (tempfile::TempDir, DesktopBusinessRuntime) {
        let directory = crate::test_tempdir::tempdir().expect("temp directory");
        let key = LocalDatabaseKey::from_bytes([23; 32]);
        let mut database =
            BusinessDatabase::open(&directory.path().join("business.db"), &key, "workspace-one")
                .expect("database");
        database
            .upsert_domain_asset("seed-mutation", "2026-01-01T00:00:00Z", &asset("before"))
            .expect("seed");
        (directory, DesktopBusinessRuntime::new(database))
    }

    #[test]
    fn mutation_context_rejects_empty_or_zero_authority_values() {
        assert!(
            BusinessMutationContext::new(String::new(), 1, "2026-01-01T00:00:00Z".into()).is_err()
        );
        assert!(
            BusinessMutationContext::new("device".into(), 0, "2026-01-01T00:00:00Z".into())
                .is_err()
        );
        assert!(BusinessMutationContext::new("device".into(), 1, String::new()).is_err());
    }

    #[test]
    fn local_commit_survives_a_later_cloud_failure() {
        let (directory, mut runtime) = runtime();
        let version = runtime
            .read_domain_detail("example.com")
            .expect("detail")
            .asset
            .asset_version;
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-01-01T00:01:00Z".into())
                .expect("context");
        runtime
            .edit_domain_asset_guarded(
                DesktopDomainAssetEditRequest {
                    mutation_id: "edit-mutation".into(),
                    expected_read_generation: 0,
                    expected_asset_version: version,
                    asset: DesktopDomainAssetWrite {
                        entity_id: "example.com".into(),
                        note: Some("after".into()),
                        portfolio_id: None,
                        tags: vec!["core".into()],
                        target_price: Some(Money {
                            currency: "USD".into(),
                            amount: "1000".into(),
                        }),
                    },
                },
                &context,
                || Ok(()),
            )
            .expect("local commit");
        let cloud_result: Result<(), &'static str> = Err("transport unavailable");
        assert!(cloud_result.is_err());
        drop(runtime);

        let key = LocalDatabaseKey::from_bytes([23; 32]);
        let reopened =
            BusinessDatabase::open(&directory.path().join("business.db"), &key, "workspace-one")
                .expect("reopen");
        assert_eq!(
            reopened
                .read_domain_detail("example.com")
                .expect("persisted detail")
                .asset
                .note
                .as_deref(),
            Some("after")
        );
    }

    #[test]
    fn workspace_binding_and_stale_generation_fail_closed() {
        let (directory, mut runtime) = runtime();
        let original = runtime.read_domain_detail("example.com").expect("detail");
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-01-01T00:01:00Z".into())
                .expect("context");
        let request = DesktopDomainAssetEditRequest {
            mutation_id: "edit-mutation".into(),
            expected_read_generation: 0,
            expected_asset_version: original.asset.asset_version,
            asset: DesktopDomainAssetWrite {
                entity_id: "example.com".into(),
                note: Some("first".into()),
                portfolio_id: None,
                tags: vec!["core".into()],
                target_price: None,
            },
        };
        let committed = runtime
            .edit_domain_asset_guarded(request, &context, || Ok(()))
            .expect("commit");
        assert_eq!(runtime.read_generation(), 1);

        let stale = runtime.edit_domain_asset_guarded(
            DesktopDomainAssetEditRequest {
                mutation_id: "different-mutation".into(),
                expected_read_generation: 0,
                expected_asset_version: committed.local_commit_sequence,
                asset: DesktopDomainAssetWrite {
                    entity_id: "example.com".into(),
                    note: Some("stale".into()),
                    portfolio_id: None,
                    tags: vec!["core".into()],
                    target_price: None,
                },
            },
            &context,
            || Ok(()),
        );
        assert_eq!(stale, Err(BusinessDatabaseError::MutationStale));
        let replay = runtime
            .edit_domain_asset_guarded(
                DesktopDomainAssetEditRequest {
                    mutation_id: "edit-mutation".into(),
                    expected_read_generation: 0,
                    expected_asset_version: original.asset.asset_version,
                    asset: DesktopDomainAssetWrite {
                        entity_id: "example.com".into(),
                        note: Some("first".into()),
                        portfolio_id: None,
                        tags: vec!["core".into()],
                        target_price: None,
                    },
                },
                &context,
                || Ok(()),
            )
            .expect("exact replay");
        assert_eq!(replay.disposition, "replayed");
        assert_eq!(runtime.read_generation(), 1);
        drop(runtime);

        let key = LocalDatabaseKey::from_bytes([23; 32]);
        assert_eq!(
            BusinessDatabase::open(&directory.path().join("business.db"), &key, "workspace-two")
                .err(),
            Some(BusinessDatabaseError::WorkspaceRejected)
        );
    }

    #[test]
    fn conflict_projection_redacts_controls_and_stale_choices() {
        let candidate = SyncConflictCandidate {
            conflict_id: "id\u{202e}".into(),
            entity_id: "entity".into(),
            field_path: "note".into(),
            local_value_json: serde_json::json!("<script>\u{0000}\u{202e}\nnext").to_string(),
            remote_value_json: serde_json::json!(" ").to_string(),
            local_value_hash: "hash".into(),
            remote_value_hash: "remote-hash".into(),
            remote_server_revision: 1,
            candidate_version: 1,
            status: "open".into(),
        };
        let projection = conflict_projection(candidate, 2).expect("projection");
        assert_eq!(projection.candidate_id, "id");
        assert_eq!(
            projection.field,
            DesktopConflictField::Note {
                local_value: Some("<script> next".into()),
                remote_value: Some(" ".into()),
            }
        );
        assert_eq!(
            projection.resolution_admission,
            serde_json::json!({"state":"unavailable"})
        );
        assert_eq!(projection.status, "review_stale");
    }

    fn field_candidate(field_path: &str, local: &str, remote: &str) -> SyncConflictCandidate {
        SyncConflictCandidate {
            conflict_id: "candidate".into(),
            entity_id: "example.com".into(),
            field_path: field_path.into(),
            local_value_json: local.into(),
            remote_value_json: remote.into(),
            local_value_hash: "a".repeat(64),
            remote_value_hash: "b".repeat(64),
            remote_server_revision: 1,
            candidate_version: 1,
            status: "open".into(),
        }
    }

    #[test]
    fn conflict_projection_sends_typed_field_values_without_display_copy() {
        for (field_path, local, remote, kind, group) in [
            (
                "note",
                r#""mine""#,
                "null",
                "field_conflict",
                "sales_status",
            ),
            (
                "portfolioId",
                "null",
                r#""core""#,
                "field_conflict",
                "sales_status",
            ),
            (
                "tags",
                r#"["brandable","short"]"#,
                "[]",
                "field_conflict",
                "sales_status",
            ),
            (
                "targetPrice",
                r#"{"currency":"USD","amount":"4500"}"#,
                "null",
                "field_conflict",
                "price",
            ),
            (
                "lifecycleStatus",
                r#""active""#,
                r#"{"deletedAt":"2026-12-01T08:00:00Z"}"#,
                "delete_conflict",
                "sales_status",
            ),
        ] {
            let projection = conflict_projection(field_candidate(field_path, local, remote), 1)
                .expect("projection");
            let wire = serde_json::to_value(&projection).expect("serialize");
            assert_eq!(wire["fieldPath"], field_path);
            assert_eq!(
                wire["localValue"],
                serde_json::from_str::<serde_json::Value>(local).unwrap()
            );
            assert_eq!(
                wire["remoteValue"],
                serde_json::from_str::<serde_json::Value>(remote).unwrap()
            );
            assert_eq!(wire["candidateKind"], kind);
            assert_eq!(wire["group"], group);
            let mut keys: Vec<_> = wire
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect();
            keys.sort_unstable();
            assert_eq!(
                keys,
                [
                    "candidateId",
                    "candidateKind",
                    "comparisonServerRevision",
                    "currentValueHash",
                    "entityDisplay",
                    "fieldPath",
                    "group",
                    "localValue",
                    "remoteValue",
                    "resolutionAdmission",
                    "risk",
                    "status",
                ]
            );
        }
    }

    #[test]
    fn conflict_projection_rejects_unknown_fields_and_mismatched_values() {
        for (field_path, local, remote) in [
            ("workspaceSecret", r#""a""#, r#""b""#),
            ("note", "[]", "null"),
            ("note", "not json", "null"),
            ("tags", "null", "[]"),
            ("targetPrice", r#"{"currency":"USD"}"#, "null"),
            (
                "targetPrice",
                "null",
                r#"{"currency":"USD","amount":"1","token":"canary"}"#,
            ),
            ("lifecycleStatus", r#""active""#, r#""deleted""#),
        ] {
            assert_eq!(
                conflict_projection(field_candidate(field_path, local, remote), 1),
                Err(BusinessDatabaseError::StorageRejected),
                "{field_path}: {local} / {remote}"
            );
        }
    }

    #[test]
    fn dto_and_error_diagnostics_are_bounded_and_redacted() {
        let candidate = SyncConflictCandidate {
            conflict_id: "candidate".into(),
            entity_id: "entity".into(),
            field_path: "note".into(),
            local_value_json: serde_json::json!("😀".repeat(2_048)).to_string(),
            remote_value_json: serde_json::json!("x".repeat(512)).to_string(),
            local_value_hash: "a".repeat(64),
            remote_value_hash: "b".repeat(64),
            remote_server_revision: 1,
            candidate_version: 1,
            status: "open".into(),
        };
        let projection = conflict_projection(candidate, 1).expect("projection");
        let json = serde_json::to_string(&projection).expect("serialize");
        assert_eq!(
            projection.field,
            DesktopConflictField::Note {
                local_value: Some(format!("{}…", "😀".repeat(511))),
                remote_value: Some("x".repeat(512)),
            }
        );
        assert!(!json.contains("workspaceId"));
        assert!(!json.contains("deviceId"));
        assert!(!json.contains("leaseEpoch"));
        assert_eq!(
            BusinessDatabaseError::StorageRejected.to_string(),
            "LOCAL_STORAGE_REJECTED"
        );
        let context =
            BusinessMutationContext::new("device-secret".into(), 7, "2026-01-01T00:00:00Z".into())
                .expect("context");
        assert_eq!(
            format!("{context:?}"),
            "BusinessMutationContext([REDACTED])"
        );
    }

    #[test]
    fn generation_exhaustion_rejects_before_any_database_write() {
        let (_directory, mut runtime) = runtime();
        let before = runtime
            .read_domain_detail("example.com")
            .expect("detail")
            .asset
            .note;
        runtime.read_generation = MAX_SAFE_INTEGER;
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-01-01T00:01:00Z".into())
                .expect("context");
        let result = runtime.edit_domain_asset_guarded(
            DesktopDomainAssetEditRequest {
                mutation_id: "exhaustion".into(),
                expected_read_generation: MAX_SAFE_INTEGER,
                expected_asset_version: 1,
                asset: DesktopDomainAssetWrite {
                    entity_id: "example.com".into(),
                    note: Some("must-not-commit".into()),
                    portfolio_id: None,
                    tags: vec!["core".into()],
                    target_price: None,
                },
            },
            &context,
            || Ok(()),
        );
        assert_eq!(result, Err(BusinessDatabaseError::SequenceExhausted));
        assert_eq!(
            runtime
                .read_domain_detail("example.com")
                .unwrap()
                .asset
                .note,
            before
        );
    }

    #[test]
    fn generation_exhaustion_allows_exact_replay_without_increment() {
        let (_directory, mut runtime) = runtime();
        let detail = runtime.read_domain_detail("example.com").expect("detail");
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-01-01T00:01:00Z".into())
                .expect("context");
        let request = DesktopDomainAssetEditRequest {
            mutation_id: "replay-at-exhaustion".into(),
            expected_read_generation: 0,
            expected_asset_version: detail.asset.asset_version,
            asset: DesktopDomainAssetWrite {
                entity_id: "example.com".into(),
                note: Some("replay-safe".into()),
                portfolio_id: None,
                tags: vec!["core".into()],
                target_price: None,
            },
        };
        runtime
            .edit_domain_asset_guarded(request, &context, || Ok(()))
            .expect("initial commit");
        runtime.read_generation = MAX_SAFE_INTEGER;

        let replay = runtime
            .edit_domain_asset_guarded(
                DesktopDomainAssetEditRequest {
                    mutation_id: "replay-at-exhaustion".into(),
                    expected_read_generation: 0,
                    expected_asset_version: detail.asset.asset_version,
                    asset: DesktopDomainAssetWrite {
                        entity_id: "example.com".into(),
                        note: Some("replay-safe".into()),
                        portfolio_id: None,
                        tags: vec!["core".into()],
                        target_price: None,
                    },
                },
                &context,
                || Ok(()),
            )
            .expect("exact replay");
        assert_eq!(replay.disposition, "replayed");
        assert_eq!(runtime.read_generation(), MAX_SAFE_INTEGER);
    }

    #[test]
    fn conflict_resolve_wire_is_exact_and_rejects_unknown_or_legacy_fields() {
        let valid = r#"{
            "schemaVersion":1,
            "expectedReadGeneration":0,
            "candidateSetVersion":1,
            "candidateId":"candidate-id",
            "expectedRevision":1,
            "expectedCandidateVersion":1,
            "expectedCurrentValueHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "choice":"keep_local"
        }"#;
        let request: DesktopConflictResolveRequest = serde_json::from_str(valid).expect("wire");
        assert_eq!(request.schema_version, 1);
        assert_eq!(request.candidate_id, "candidate-id");

        for field in ["workspaceId", "resolutionId", "conflictId", "unknown"] {
            let injected = valid.replace(
                "\"choice\":\"keep_local\"",
                &format!("\"choice\":\"keep_local\",\"{field}\":\"x\""),
            );
            assert!(serde_json::from_str::<DesktopConflictResolveRequest>(&injected).is_err());
        }
        let missing_schema = valid.replace("\"schemaVersion\":1,", "");
        assert!(serde_json::from_str::<DesktopConflictResolveRequest>(&missing_schema).is_err());
    }

    #[test]
    fn provider_binding_host_generation_receipt_and_rollback() {
        let (_directory, mut runtime) = runtime();
        runtime
            .database
            .seed_verified_cloudflare_binding_for_test("example.com");
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-09-16T12:01:00Z".into())
                .unwrap();
        let request = |generation| DesktopDomainAssetProviderBindingRequest {
            schema_version: 1,
            expected_read_generation: generation,
            entity_id: "example.com".into(),
            target_provider: None,
            user_confirmed: false,
        };
        let before = runtime.database.provider_binding_snapshot_for_test();
        assert_eq!(
            runtime
                .bind_domain_asset_provider_guarded(request(1), &context, || Ok(()))
                .unwrap_err(),
            BusinessDatabaseError::MutationStale
        );
        assert_eq!(
            runtime
                .bind_domain_asset_provider_guarded(request(0), &context, || Err(
                    BusinessDatabaseError::MutationStale
                ))
                .unwrap_err(),
            BusinessDatabaseError::MutationStale
        );
        assert_eq!(
            runtime.database.provider_binding_snapshot_for_test(),
            before
        );
        assert_eq!(runtime.read_generation(), 0);
        let receipt = runtime
            .bind_domain_asset_provider_guarded(request(0), &context, || Ok(()))
            .unwrap();
        assert_eq!(receipt.disposition, "committed");
        assert_eq!(receipt.read_generation, 1);
        let wire = serde_json::to_value(&receipt).unwrap();
        assert_eq!(wire.as_object().unwrap().len(), 13);
        for secret in [
            "connectionId",
            "observationDigest",
            "credentialRef",
            "workspaceId",
            "token",
        ] {
            assert!(wire.get(secret).is_none());
        }
        let after = runtime.database.provider_binding_snapshot_for_test();
        let replay = runtime
            .bind_domain_asset_provider_guarded(request(0), &context, || Ok(()))
            .unwrap();
        assert_eq!(replay.disposition, "replayed");
        assert_eq!(replay.read_generation, 1);
        assert_eq!(runtime.database.provider_binding_snapshot_for_test(), after);
        // Unrelated intervening local publications do not freeze the replay receipt generation.
        runtime.read_generation = 7;
        assert_eq!(
            runtime
                .bind_domain_asset_provider_guarded(request(0), &context, || Ok(()))
                .unwrap()
                .read_generation,
            7
        );
        assert_eq!(runtime.database.provider_binding_snapshot_for_test(), after);
        runtime.read_generation = MAX_SAFE_INTEGER;
        assert_eq!(
            runtime
                .bind_domain_asset_provider_guarded(request(MAX_SAFE_INTEGER), &context, || Ok(()))
                .unwrap_err(),
            BusinessDatabaseError::SequenceExhausted
        );
        assert_eq!(runtime.database.provider_binding_snapshot_for_test(), after);
    }

    #[test]
    fn provider_binding_invalid_schema_and_generation_fail_without_writes() {
        let (_directory, mut runtime) = runtime();
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-09-16T12:01:00Z".into())
                .unwrap();
        let before = runtime.database.provider_binding_snapshot_for_test();
        for (schema_version, expected_read_generation) in
            [(0, 0), (2, 0), (1, MAX_SAFE_INTEGER + 1)]
        {
            let request = DesktopDomainAssetProviderBindingRequest {
                schema_version,
                expected_read_generation,
                entity_id: "example.com".into(),
                target_provider: None,
                user_confirmed: false,
            };
            assert_eq!(
                runtime
                    .bind_domain_asset_provider_guarded(request, &context, || panic!(
                        "invalid request reached fence"
                    ))
                    .unwrap_err(),
                BusinessDatabaseError::MutationStale
            );
            assert_eq!(
                runtime.database.provider_binding_snapshot_for_test(),
                before
            );
            assert_eq!(runtime.read_generation(), 0);
        }
    }

    #[test]
    fn provider_binding_wire_is_exact_and_rejects_unknown_or_legacy_fields() {
        let valid = r#"{
            "schemaVersion":1,
            "expectedReadGeneration":0,
            "entityId":"example.com"
        }"#;
        let request: DesktopDomainAssetProviderBindingRequest =
            serde_json::from_str(valid).expect("wire");
        assert_eq!(request.schema_version, 1);
        assert_eq!(request.entity_id, "example.com");

        for field in [
            "accountId",
            "workspaceId",
            "connectionId",
            "credentialRef",
            "token",
            "resourceId",
            "unknown",
        ] {
            let injected = valid.replace(
                "\"entityId\":\"example.com\"",
                &format!("\"entityId\":\"example.com\",\"{field}\":\"x\""),
            );
            assert!(
                serde_json::from_str::<DesktopDomainAssetProviderBindingRequest>(&injected)
                    .is_err()
            );
        }
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-09-16T12:01:00Z".into())
                .unwrap();
        let invalid = valid.replace(
            "\"entityId\":\"example.com\"",
            "\"entityId\":\"example.com\",\"targetProvider\":\"afternic\"",
        );
        let parsed: DesktopDomainAssetProviderBindingRequest =
            serde_json::from_str(&invalid).expect("wire");
        let (_dir, mut rt) = runtime();
        assert_eq!(
            rt.bind_domain_asset_provider_guarded(parsed, &context, || Ok(()))
                .unwrap_err(),
            BusinessDatabaseError::InvalidInput
        );
        let spaceship_target = valid.replace(
            "\"entityId\":\"example.com\"",
            "\"entityId\":\"example.com\",\"targetProvider\":\"spaceship\"",
        );
        let parsed_spaceship: DesktopDomainAssetProviderBindingRequest =
            serde_json::from_str(&spaceship_target).expect("wire");
        assert_eq!(
            rt.bind_domain_asset_provider_guarded(parsed_spaceship, &context, || Ok(()))
                .unwrap_err(),
            BusinessDatabaseError::ProviderBindingUnavailable
        );
        let missing_schema = valid.replace("\"schemaVersion\":1,", "");
        assert!(
            serde_json::from_str::<DesktopDomainAssetProviderBindingRequest>(&missing_schema)
                .is_err()
        );
        for generation in ["-1", "1.5", "18446744073709551616", "null"] {
            let invalid = valid.replace(
                "\"expectedReadGeneration\":0",
                &format!("\"expectedReadGeneration\":{generation}"),
            );
            assert!(
                serde_json::from_str::<DesktopDomainAssetProviderBindingRequest>(&invalid).is_err()
            );
        }
        assert!(
            serde_json::from_str::<DesktopDomainAssetProviderBindingRequest>(
                r#"{"schemaVersion":1,"expectedReadGeneration":0,"entityId":"example.com","userConfirmed":null}"#,
            )
            .is_err()
        );
        let porkbun_request: DesktopDomainAssetProviderBindingRequest = serde_json::from_str(
            r#"{"schemaVersion":1,"expectedReadGeneration":0,"entityId":"example.com","targetProvider":"porkbun","userConfirmed":true}"#,
        )
        .expect("porkbun wire");
        assert_eq!(porkbun_request.target_provider.as_deref(), Some("porkbun"));
        assert!(porkbun_request.user_confirmed);
    }

    #[test]
    fn conflict_resolution_id_is_stable_across_lease_renewal() {
        let request: DesktopConflictResolveRequest = serde_json::from_str(
            r#"{
                "schemaVersion":1,
                "expectedReadGeneration":0,
                "candidateSetVersion":1,
                "candidateId":"candidate-id",
                "expectedRevision":1,
                "expectedCandidateVersion":1,
                "expectedCurrentValueHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "choice":"keep_local"
            }"#,
        )
        .expect("wire");
        let installation = [7_u8; 32];
        let stable =
            request.resolution_id(&installation, "account-one", "workspace-one", "device-one");
        assert_eq!(
            stable,
            request.resolution_id(&installation, "account-one", "workspace-one", "device-one",)
        );
        assert_ne!(
            stable,
            request.resolution_id(&installation, "account-one", "workspace-one", "device-two",)
        );
        assert_ne!(
            stable,
            DesktopConflictResolveRequest {
                choice: "accept_remote".into(),
                ..request
            }
            .resolution_id(&installation, "account-one", "workspace-one", "device-one",)
        );
    }

    #[test]
    fn conflict_resolve_rejects_unsupported_schema_before_database_access() {
        let (_directory, mut runtime) = runtime();
        let request = DesktopConflictResolveRequest {
            schema_version: 2,
            expected_read_generation: 0,
            candidate_set_version: 1,
            candidate_id: "candidate-id".into(),
            expected_candidate_version: 1,
            expected_revision: 1,
            expected_current_value_hash: "a".repeat(64),
            choice: "keep_local".into(),
        };
        let context =
            BusinessMutationContext::new("device-one".into(), 1, "2026-01-01T00:01:00Z".into())
                .expect("context");
        let result =
            runtime.resolve_conflict_guarded(&request, "resolution-test", &context, || {
                panic!("unsupported schema must not reach commit fence")
            });
        assert_eq!(result, Err(BusinessDatabaseError::InvalidInput));
    }
}
