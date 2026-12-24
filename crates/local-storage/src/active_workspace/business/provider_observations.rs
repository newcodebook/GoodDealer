//! Provider binding and observation transactions.
//! Transactions remain owned by the single `BusinessDatabase`; splitting capabilities adds no writer.

use rusqlite::Connection;
use std::collections::BTreeSet;

#[cfg(test)]
use super::*;
#[cfg(not(test))]
use super::{
    BindableZone, BusinessDatabase, BusinessDatabaseError, ClaimedCloudflareDnsProjection,
    CloudflareConnectionObservationAdmission, CloudflareDnsObservationWrite,
    CloudflareDnsProjectionAcknowledgement, DomainProviderBindingReceipt, OptionalExtension,
    PendingCloudflareDnsProjection, TransactionBehavior, hex_digest, is_uuid_v4,
    latest_bindable_provider_zone, params, validate_domain_asset_id, validate_identifier,
    validate_local_text, validate_sha256_hex, validate_timestamp,
};

#[derive(Clone)]
struct ExistingZoneRow {
    connection_id: String,
    provider_kind: String,
    resource_binding_digest: String,
    observation_digest: String,
    binding_generation: u64,
    resource_label: String,
    validation_status: String,
    verified_at: Option<String>,
    last_observed_at: Option<String>,
    local_commit_sequence: u64,
}

fn host_label_valid(value: &str) -> bool {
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
}

fn parse_authoritative_nameservers_set(
    nameservers_json: &str,
) -> Result<Option<BTreeSet<String>>, BusinessDatabaseError> {
    let nameservers: Vec<String> = serde_json::from_str(nameservers_json)
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    if nameservers.len() > 16
        || nameservers
            .iter()
            .any(|v| v.is_empty() || v.len() > 253 || v.chars().any(char::is_control))
    {
        return Err(BusinessDatabaseError::StorageRejected);
    }
    if nameservers.is_empty() {
        return Ok(None);
    }
    Ok(Some(nameservers.into_iter().collect()))
}

pub(crate) fn latest_delegation_nameservers(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<Option<BTreeSet<String>>, BusinessDatabaseError> {
    let raw: Option<String> = tx
        .query_row(
            "SELECT nameservers_json FROM registrar_delegation_observations
              WHERE workspace_id=?1 AND entity_id=?2
              ORDER BY observed_at DESC,rowid DESC LIMIT 1",
            params![workspace_id, entity_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let Some(raw) = raw else {
        return Ok(None);
    };
    let nameservers: Vec<String> =
        serde_json::from_str(&raw).map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let set: BTreeSet<String> = nameservers.iter().cloned().collect();
    if nameservers.len() > 16
        || set.len() != nameservers.len()
        || !set.iter().all(|host| host_label_valid(host))
    {
        return Err(BusinessDatabaseError::StorageRejected);
    }
    Ok(Some(set))
}

pub(crate) fn cloudflare_projection_authoritative_nameservers(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<Option<BTreeSet<String>>, BusinessDatabaseError> {
    let row: Option<(String, String)> = tx
        .query_row(
            "SELECT z.observation_availability,z.authoritative_nameservers_json
               FROM cloudflare_dns_projection_heads h
               JOIN dns_zone_observations z
                 ON z.workspace_id=h.workspace_id AND z.zone_observation_id=h.observation_id
              WHERE h.workspace_id=?1 AND h.entity_id=?2
                AND NOT EXISTS (
                  SELECT 1 FROM storage_repair_receipts x
                   WHERE x.workspace_id=?1 AND x.repair_kind='dns_zone_observation'
                     AND x.row_key=z.zone_observation_id
                )",
            params![workspace_id, entity_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let Some((availability, nameservers_json)) = row else {
        return Ok(None);
    };
    if availability != "available" {
        return Ok(None);
    }
    parse_authoritative_nameservers_set(&nameservers_json)
}

pub(crate) fn live_zone_authoritative_nameservers(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    provider_kind: &str,
    connection_id: &str,
) -> Result<Option<BTreeSet<String>>, BusinessDatabaseError> {
    if provider_kind == "cloudflare" {
        return cloudflare_projection_authoritative_nameservers(tx, workspace_id, entity_id);
    }
    let row: Option<(String, String)> = tx
        .query_row(
            "SELECT bz.observation_availability,bz.authoritative_nameservers_json
               FROM dns_zone_observations bz
               JOIN provider_observation_runs br
                 ON br.workspace_id=bz.workspace_id AND br.observation_run_id=bz.observation_run_id
              WHERE bz.workspace_id=?1 AND bz.entity_id=?2
                AND br.connection_id=?3 AND br.observation_capability='dns'
                AND NOT EXISTS (
                  SELECT 1 FROM storage_repair_receipts x
                   WHERE x.workspace_id=?1 AND x.repair_kind='dns_zone_observation'
                     AND x.row_key=bz.zone_observation_id
                )
              ORDER BY bz.observed_at DESC,bz.rowid DESC LIMIT 1",
            params![workspace_id, entity_id, connection_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let Some((availability, nameservers_json)) = row else {
        return Ok(None);
    };
    if availability != "available" {
        return Ok(None);
    }
    parse_authoritative_nameservers_set(&nameservers_json)
}

pub(crate) fn reconcile_live_zone_binding_with_delegation(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    delegated: &BTreeSet<String>,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let live: Option<(String, String, String, String, String)> = tx
        .query_row(
            "SELECT connection_id,provider_kind,resource_binding_digest,validation_status,created_at
               FROM domain_asset_provider_bindings
              WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone'
                AND validation_status!='detached'
                AND NOT EXISTS (
                  SELECT 1 FROM storage_repair_receipts x
                   WHERE x.workspace_id=?1 AND x.repair_kind='dns_binding'
                     AND x.row_key=?2
                )",
            params![workspace_id, entity_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let Some((connection_id, provider_kind, digest, validation_status, created_at)) = live else {
        return Ok(());
    };
    let Some(zone_ns) = live_zone_authoritative_nameservers(
        tx,
        workspace_id,
        entity_id,
        &provider_kind,
        &connection_id,
    )?
    else {
        return Ok(());
    };
    let target_status = if !delegated.is_empty() && *delegated == zone_ns {
        "verified"
    } else {
        "conflicted"
    };
    if validation_status == target_status {
        return Ok(());
    }
    let effective_at = if at >= created_at.as_str() {
        at
    } else {
        created_at.as_str()
    };
    let sequence = next_local_commit_sequence(tx, effective_at)?;
    tx.execute(
        "UPDATE domain_asset_provider_bindings
            SET validation_status=?1,
                verified_at=CASE WHEN ?1='verified' THEN ?2 ELSE NULL END,
                local_commit_sequence=?3,
                updated_at=?2
          WHERE workspace_id=?4 AND entity_id=?5 AND resource_kind='zone'
            AND connection_id=?6 AND resource_binding_digest=?7",
        params![
            target_status,
            effective_at,
            sequence,
            workspace_id,
            entity_id,
            connection_id,
            digest
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

pub(crate) fn reconcile_live_zone_binding_with_latest_delegation(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let Some(delegated) = latest_delegation_nameservers(tx, workspace_id, entity_id)? else {
        return Ok(());
    };
    reconcile_live_zone_binding_with_delegation(tx, workspace_id, entity_id, &delegated, at)
}

fn next_local_commit_sequence(tx: &Connection, at: &str) -> Result<i64, BusinessDatabaseError> {
    tx.query_row(
        "UPDATE active_workspace_metadata
            SET local_commit_sequence=local_commit_sequence+1,updated_at=?1
          WHERE singleton=1
        RETURNING local_commit_sequence",
        [at],
        |row| row.get(0),
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)
}

fn map_existing_zone_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ExistingZoneRow> {
    let generation: i64 = row.get(4)?;
    let sequence: i64 = row.get(9)?;
    Ok(ExistingZoneRow {
        connection_id: row.get(0)?,
        provider_kind: row.get(1)?,
        resource_binding_digest: row.get(2)?,
        observation_digest: row.get(3)?,
        binding_generation: u64::try_from(generation).map_err(|_| rusqlite::Error::InvalidQuery)?,
        resource_label: row.get(5)?,
        validation_status: row.get(6)?,
        verified_at: row.get(7)?,
        last_observed_at: row.get(8)?,
        local_commit_sequence: u64::try_from(sequence)
            .map_err(|_| rusqlite::Error::InvalidQuery)?,
    })
}

fn load_live_zone_binding(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<Option<ExistingZoneRow>, BusinessDatabaseError> {
    tx.query_row(
        "SELECT connection_id,provider_kind,resource_binding_digest,observation_digest,
                binding_generation,resource_label,validation_status,verified_at,
                last_observed_at,local_commit_sequence
           FROM domain_asset_provider_bindings
          WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone'
            AND validation_status!='detached'",
        params![workspace_id, entity_id],
        map_existing_zone_row,
    )
    .optional()
    .map_err(|_| BusinessDatabaseError::StorageRejected)
}

fn load_exact_zone_binding(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    connection_id: &str,
    resource_binding_digest: &str,
) -> Result<Option<ExistingZoneRow>, BusinessDatabaseError> {
    tx.query_row(
        "SELECT connection_id,provider_kind,resource_binding_digest,observation_digest,
                binding_generation,resource_label,validation_status,verified_at,
                last_observed_at,local_commit_sequence
           FROM domain_asset_provider_bindings
          WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone'
            AND connection_id=?3 AND resource_binding_digest=?4",
        params![
            workspace_id,
            entity_id,
            connection_id,
            resource_binding_digest
        ],
        map_existing_zone_row,
    )
    .optional()
    .map_err(|_| BusinessDatabaseError::StorageRejected)
}

fn has_other_zone_binding(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    connection_id: &str,
    resource_binding_digest: &str,
) -> Result<bool, BusinessDatabaseError> {
    tx.query_row(
        "SELECT EXISTS (
           SELECT 1 FROM domain_asset_provider_bindings
            WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone'
              AND NOT (connection_id=?3 AND resource_binding_digest=?4)
         )",
        params![
            workspace_id,
            entity_id,
            connection_id,
            resource_binding_digest
        ],
        |row| row.get(0),
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)
}

fn detach_live_zone_binding(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
    live: &ExistingZoneRow,
    sequence: i64,
    committed_at: &str,
) -> Result<(), BusinessDatabaseError> {
    tx.execute(
        "UPDATE domain_asset_provider_bindings
            SET validation_status='detached',verified_at=NULL,
                local_commit_sequence=?1,updated_at=?2
          WHERE workspace_id=?3 AND entity_id=?4 AND resource_kind='zone'
            AND connection_id=?5 AND resource_binding_digest=?6
            AND validation_status!='detached'",
        params![
            sequence,
            committed_at,
            workspace_id,
            entity_id,
            live.connection_id,
            live.resource_binding_digest
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

struct ZoneUpsertParams<'a> {
    workspace_id: &'a str,
    entity_id: &'a str,
    connection_id: &'a str,
    provider_kind: &'a str,
    resource_binding_digest: &'a str,
    observation_digest: &'a str,
    resource_label: &'a str,
    binding_generation: u64,
    local_commit_sequence: i64,
    committed_at: &'a str,
    observed_at: &'a str,
}

fn upsert_zone_binding(
    tx: &Connection,
    input: &ZoneUpsertParams<'_>,
) -> Result<(), BusinessDatabaseError> {
    tx.execute(
        "INSERT INTO domain_asset_provider_bindings
         (workspace_id,entity_id,connection_id,provider_kind,resource_kind,
          resource_binding_digest,observation_digest,resource_label,binding_generation,
          local_commit_sequence,validation_status,verified_at,last_observed_at,created_at,updated_at)
         VALUES (?1,?2,?3,?4,'zone',?5,?6,?7,?8,?9,'verified',?10,?11,?10,?10)
         ON CONFLICT(workspace_id,entity_id,resource_kind,connection_id,resource_binding_digest)
         WHERE resource_kind='zone'
         DO UPDATE SET
           observation_digest=excluded.observation_digest,
           resource_label=excluded.resource_label,
           binding_generation=excluded.binding_generation,
           local_commit_sequence=excluded.local_commit_sequence,
           validation_status='verified',
           verified_at=excluded.verified_at,
           last_observed_at=excluded.last_observed_at,
           updated_at=excluded.updated_at",
        params![
            input.workspace_id,
            input.entity_id,
            input.connection_id,
            input.provider_kind,
            input.resource_binding_digest,
            input.observation_digest,
            input.resource_label,
            i64::try_from(input.binding_generation)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?,
            input.local_commit_sequence,
            input.committed_at,
            input.observed_at,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

pub(super) struct CloudflareDnsProjectionEntry<'a> {
    pub workspace_id: &'a str,
    pub entity_id: &'a str,
    pub observation_id: &'a str,
    pub epoch: i64,
    pub observed_at: &'a str,
    pub zone_status: &'a str,
    pub counts: &'a serde_json::Value,
}

pub(super) fn append_cloudflare_dns_projection_outbox_and_head(
    tx: &rusqlite::Connection,
    entry: &CloudflareDnsProjectionEntry<'_>,
) -> Result<(), BusinessDatabaseError> {
    let prior: Option<(i64, i64)> = tx
        .query_row(
            "SELECT lease_epoch, source_sequence FROM cloudflare_dns_source_heads WHERE workspace_id=?1 AND entity_id=?2",
            params![entry.workspace_id, entry.entity_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let source = prior.map_or(1, |(prior_epoch, prior_source)| {
        match entry.epoch.cmp(&prior_epoch) {
            std::cmp::Ordering::Greater => 1,
            std::cmp::Ordering::Equal => prior_source.saturating_add(1),
            std::cmp::Ordering::Less => 0,
        }
    });
    if !(1..=9_007_199_254_740_991).contains(&source) {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let projection = serde_json::json!({
        "schemaVersion": 1,
        "providerKind": "cloudflare",
        "observationCapability": "dns",
        "observationId": entry.observation_id,
        "entityId": entry.entity_id,
        "leaseEpoch": u64::try_from(entry.epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?,
        "sourceSequence": source,
        "observedAt": entry.observed_at,
        "availability": "available",
        "zoneStatus": entry.zone_status,
        "counts": entry.counts,
    });
    let projection_json =
        serde_json::to_string(&projection).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    if projection_json.len() > 65_536 {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    tx.execute(
        "INSERT INTO cloudflare_dns_source_heads (workspace_id,entity_id,lease_epoch,source_sequence,updated_at)
         VALUES (?1,?2,?3,?4,?5)
         ON CONFLICT(workspace_id,entity_id) DO UPDATE SET
           lease_epoch=excluded.lease_epoch,source_sequence=excluded.source_sequence,updated_at=excluded.updated_at",
        params![entry.workspace_id, entry.entity_id, entry.epoch, source, entry.observed_at],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let digest = canonical_cloudflare_projection_digest(&projection)?;
    tx.execute(
        "INSERT INTO cloudflare_dns_projection_outbox
         (workspace_id,observation_id,entity_id,lease_epoch,source_sequence,observed_at,
          projection_json,canonical_request_digest,state)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'pending')",
        params![
            entry.workspace_id,
            entry.observation_id,
            entry.entity_id,
            entry.epoch,
            source,
            entry.observed_at,
            projection_json,
            digest,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "INSERT INTO cloudflare_dns_projection_heads
         (workspace_id,entity_id,lease_epoch,source_sequence,observation_id,observed_at,projection_digest,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?6)
         ON CONFLICT(workspace_id,entity_id) DO UPDATE SET
           lease_epoch=excluded.lease_epoch,source_sequence=excluded.source_sequence,
           observation_id=excluded.observation_id,observed_at=excluded.observed_at,
           projection_digest=excluded.projection_digest,updated_at=excluded.updated_at",
        params![entry.workspace_id, entry.entity_id, entry.epoch, source, entry.observation_id, entry.observed_at, digest],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

struct ZoneCommitTarget<'a> {
    workspace_id: &'a str,
    entity_id: &'a str,
    connection_id: String,
    provider_kind: &'a str,
    resource_binding_digest: String,
    observation_digest: String,
    resource_label: String,
    binding_generation: u64,
    observed_at: String,
    live: Option<&'a ExistingZoneRow>,
    same_live: bool,
    allow_new: bool,
    sequence_available: bool,
    committed_at: &'a str,
}

fn replayed_zone_receipt(
    entity_id: &str,
    provider_kind: &str,
    row: &ExistingZoneRow,
) -> Result<DomainProviderBindingReceipt, BusinessDatabaseError> {
    Ok(DomainProviderBindingReceipt {
        disposition: "replayed",
        entity_id: entity_id.to_owned(),
        connection_id: row.connection_id.clone(),
        provider_kind: provider_kind.to_owned(),
        resource_kind: "zone".to_owned(),
        resource_binding_digest: row.resource_binding_digest.clone(),
        observation_digest: row.observation_digest.clone(),
        resource_label: row.resource_label.clone(),
        binding_generation: row.binding_generation,
        validation_status: "verified".to_owned(),
        verified_at: row
            .verified_at
            .clone()
            .ok_or(BusinessDatabaseError::StorageRejected)?,
        last_observed_at: row
            .last_observed_at
            .clone()
            .ok_or(BusinessDatabaseError::StorageRejected)?,
        local_commit_sequence: row.local_commit_sequence,
    })
}

fn commit_zone_binding_succession(
    transaction: &rusqlite::Transaction<'_>,
    target: ZoneCommitTarget<'_>,
) -> Result<DomainProviderBindingReceipt, BusinessDatabaseError> {
    if !target.allow_new {
        return Err(BusinessDatabaseError::MutationStale);
    }
    if !target.sequence_available {
        return Err(BusinessDatabaseError::SequenceExhausted);
    }
    let sequence = next_local_commit_sequence(transaction, target.committed_at)?;
    if let Some(old_live) = target.live
        && !target.same_live
    {
        detach_live_zone_binding(
            transaction,
            target.workspace_id,
            target.entity_id,
            old_live,
            sequence,
            target.committed_at,
        )?;
    }
    upsert_zone_binding(
        transaction,
        &ZoneUpsertParams {
            workspace_id: target.workspace_id,
            entity_id: target.entity_id,
            connection_id: &target.connection_id,
            provider_kind: target.provider_kind,
            resource_binding_digest: &target.resource_binding_digest,
            observation_digest: &target.observation_digest,
            resource_label: &target.resource_label,
            binding_generation: target.binding_generation,
            local_commit_sequence: sequence,
            committed_at: target.committed_at,
            observed_at: &target.observed_at,
        },
    )?;
    Ok(DomainProviderBindingReceipt {
        disposition: "committed",
        entity_id: target.entity_id.to_owned(),
        connection_id: target.connection_id,
        provider_kind: target.provider_kind.to_owned(),
        resource_kind: "zone".to_owned(),
        resource_binding_digest: target.resource_binding_digest,
        observation_digest: target.observation_digest,
        resource_label: target.resource_label,
        binding_generation: target.binding_generation,
        validation_status: "verified".to_owned(),
        verified_at: target.committed_at.to_owned(),
        last_observed_at: target.observed_at,
        local_commit_sequence: u64::try_from(sequence)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?,
    })
}

fn max_prior_zone_binding_generation(
    tx: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<u64, BusinessDatabaseError> {
    let raw: i64 = tx
        .query_row(
            "SELECT coalesce(max(binding_generation), 0)
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'zone'",
            params![workspace_id, entity_id],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    u64::try_from(raw).map_err(|_| BusinessDatabaseError::StorageRejected)
}

pub(crate) fn succeed_zone_binding_tx(
    transaction: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    entity_id: &str,
    platform: &str,
    connection_id: &str,
    committed_at: &str,
) -> Result<DomainProviderBindingReceipt, BusinessDatabaseError> {
    let Some(zone) = latest_bindable_provider_zone(
        transaction,
        workspace_id,
        entity_id,
        Some(platform),
        Some(connection_id),
    )?
    else {
        return Err(BusinessDatabaseError::ProviderBindingUnavailable);
    };
    if zone.resource_label != entity_id {
        return Err(BusinessDatabaseError::MutationConflict);
    }
    let live = load_live_zone_binding(transaction, workspace_id, entity_id)?;
    let same_row = load_exact_zone_binding(
        transaction,
        workspace_id,
        entity_id,
        &zone.connection_id,
        &zone.resource_binding_digest,
    )?;
    let same_live = live.as_ref().is_some_and(|row| {
        zone.admits_existing(
            &row.connection_id,
            &row.provider_kind,
            &row.resource_binding_digest,
            &row.resource_label,
            row.binding_generation,
        )
    });
    if let Some(ref existing) = same_row
        && (existing.provider_kind != zone.platform
            || existing.resource_label != zone.resource_label
            || existing.binding_generation > zone.generation)
    {
        return Err(BusinessDatabaseError::MutationConflict);
    }
    if same_live
        && let Some(row) = &live
        && row.observation_digest == zone.observation_digest
        && row.binding_generation >= zone.generation
        && row.validation_status == "verified"
    {
        return replayed_zone_receipt(entity_id, &zone.platform, row);
    }
    let prior_max = max_prior_zone_binding_generation(transaction, workspace_id, entity_id)?;
    let next_generation = if live.is_some() && !same_live {
        (prior_max + 1).max(zone.generation)
    } else if let Some(ref existing) = same_row {
        existing.binding_generation.max(zone.generation)
    } else if prior_max > 0 {
        (prior_max + 1).max(zone.generation)
    } else {
        zone.generation
    };
    commit_zone_binding_succession(
        transaction,
        ZoneCommitTarget {
            workspace_id,
            entity_id,
            connection_id: zone.connection_id,
            provider_kind: &zone.platform,
            resource_binding_digest: zone.resource_binding_digest,
            observation_digest: zone.observation_digest,
            resource_label: zone.resource_label,
            binding_generation: next_generation,
            observed_at: zone.observed_at,
            live: live.as_ref(),
            same_live,
            allow_new: true,
            sequence_available: true,
            committed_at,
        },
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "zone succession checks live delegation, explicit confirmation, and monotonic sequence atomically"
)]
fn bind_or_succeed_provider_zone(
    transaction: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    entity_id: &str,
    platform: &str,
    user_confirmed: bool,
    allow_new: bool,
    sequence_available: bool,
    committed_at: &str,
) -> Result<DomainProviderBindingReceipt, BusinessDatabaseError> {
    let Some(zone) =
        latest_bindable_provider_zone(transaction, workspace_id, entity_id, Some(platform), None)?
    else {
        return Err(BusinessDatabaseError::ProviderBindingUnavailable);
    };
    if zone.resource_label != entity_id {
        return Err(BusinessDatabaseError::MutationConflict);
    }
    let delegated = latest_delegation_nameservers(transaction, workspace_id, entity_id)?;
    let zone_ns: BTreeSet<String> = zone.authoritative_nameservers.iter().cloned().collect();
    let delegation_matches = delegated
        .as_ref()
        .is_some_and(|d| !d.is_empty() && !zone_ns.is_empty() && *d == zone_ns);

    let live = load_live_zone_binding(transaction, workspace_id, entity_id)?;
    let same_row = load_exact_zone_binding(
        transaction,
        workspace_id,
        entity_id,
        &zone.connection_id,
        &zone.resource_binding_digest,
    )?;
    let same_live = live.as_ref().is_some_and(|row| {
        zone.admits_existing(
            &row.connection_id,
            &row.provider_kind,
            &row.resource_binding_digest,
            &row.resource_label,
            row.binding_generation,
        )
    });
    if let Some(ref existing) = same_row
        && (existing.provider_kind != platform
            || existing.resource_label != zone.resource_label
            || existing.binding_generation > zone.generation)
    {
        return Err(BusinessDatabaseError::MutationConflict);
    }

    validate_zone_succession_preconditions(
        transaction,
        workspace_id,
        entity_id,
        platform,
        &zone,
        delegated.as_ref(),
        delegation_matches,
        live.as_ref(),
        same_live,
        user_confirmed,
    )?;

    if same_live
        && let Some(row) = &live
        && row.observation_digest == zone.observation_digest
        && row.validation_status == "verified"
        && (platform != "cloudflare" || row.binding_generation == zone.generation)
    {
        return replayed_zone_receipt(entity_id, platform, row);
    }
    let binding_generation = if platform == "cloudflare" {
        zone.generation
    } else {
        same_row.as_ref().map_or(1, |row| row.binding_generation)
    };
    commit_zone_binding_succession(
        transaction,
        ZoneCommitTarget {
            workspace_id,
            entity_id,
            connection_id: zone.connection_id,
            provider_kind: &zone.platform,
            resource_binding_digest: zone.resource_binding_digest,
            observation_digest: zone.observation_digest,
            resource_label: zone.resource_label,
            binding_generation,
            observed_at: zone.observed_at,
            live: live.as_ref(),
            same_live,
            allow_new,
            sequence_available,
            committed_at,
        },
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "verifies Cloudflare vs non-Cloudflare zone succession conflict rules"
)]
fn validate_zone_succession_preconditions(
    transaction: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    entity_id: &str,
    platform: &str,
    zone: &BindableZone,
    delegated: Option<&BTreeSet<String>>,
    delegation_matches: bool,
    live: Option<&ExistingZoneRow>,
    same_live: bool,
    user_confirmed: bool,
) -> Result<(), BusinessDatabaseError> {
    if platform == "cloudflare" {
        if delegated.is_some() && !delegation_matches {
            return Err(BusinessDatabaseError::MutationConflict);
        }
        let needs_succession = (live.is_some() && !same_live)
            || (live.is_none()
                && has_other_zone_binding(
                    transaction,
                    workspace_id,
                    entity_id,
                    &zone.connection_id,
                    &zone.resource_binding_digest,
                )?);
        if needs_succession && !(delegation_matches || user_confirmed) {
            return Err(BusinessDatabaseError::MutationConflict);
        }
        return Ok(());
    }
    if !user_confirmed {
        return Err(BusinessDatabaseError::MutationConflict);
    }
    if let Some(d) = delegated
        && !d.is_empty()
    {
        let matches_live_other = if let Some(old_live) = live
            && !same_live
        {
            live_zone_authoritative_nameservers(
                transaction,
                workspace_id,
                entity_id,
                &old_live.provider_kind,
                &old_live.connection_id,
            )?
            .is_some_and(|ns| *d == ns)
        } else {
            false
        };
        let matches_unbound_cloudflare =
            cloudflare_projection_authoritative_nameservers(transaction, workspace_id, entity_id)?
                .is_some_and(|ns| *d == ns);
        if matches_live_other || matches_unbound_cloudflare {
            return Err(BusinessDatabaseError::MutationConflict);
        }
    }
    Ok(())
}

impl BusinessDatabase {
    #[cfg(test)]
    pub(crate) fn provider_binding_snapshot_for_test(&self) -> Vec<Vec<Vec<String>>> {
        [
            "domain_asset_provider_bindings",
            "active_workspace_metadata",
            "sync_outbox",
            "sync_outbox_fields",
            "cloudflare_dns_projection_outbox",
        ]
        .iter()
        .map(|table| {
            let mut statement = self
                .store
                .raw_connection()
                .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
                .unwrap();
            let columns = statement.column_count();
            statement
                .query_map([], |row| {
                    (0..columns)
                        .map(|column| {
                            row.get::<_, rusqlite::types::Value>(column)
                                .map(|value| format!("{value:?}"))
                        })
                        .collect::<Result<Vec<_>, _>>()
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        })
        .collect()
    }

    /// Binds or succeeds a local asset's DNS Zone binding (ADR-0033).
    ///
    /// Delegation mismatch refuses Cloudflare verification; non-authoritative platforms like
    /// Porkbun require explicit `user_confirmed`; succession atomically detaches any prior live
    /// binding while preserving its immutable history.
    #[expect(
        clippy::too_many_arguments,
        reason = "the binding/succession transaction preserves the single commit-fence entrypoint"
    )]
    pub(crate) fn bind_or_succeed_zone(
        &mut self,
        entity_id: &str,
        platform: &str,
        user_confirmed: bool,
        allow_new: bool,
        sequence_available: bool,
        committed_at: &str,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DomainProviderBindingReceipt, BusinessDatabaseError> {
        validate_domain_asset_id(entity_id).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if super::capability_resolver::dns_descriptor_for(platform).is_none() {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_timestamp(Some(committed_at.to_owned()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let transaction = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let receipt = bind_or_succeed_provider_zone(
            &transaction,
            &self.workspace_id,
            entity_id,
            platform,
            user_confirmed,
            allow_new,
            sequence_available,
            committed_at,
        )?;
        commit_fence()?;
        transaction
            .commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(receipt)
    }

    /// Binds an existing local asset to the latest Host-verified Cloudflare Zone observation.
    #[cfg(test)]
    pub(crate) fn bind_latest_cloudflare_zone(
        &mut self,
        entity_id: &str,
        allow_new: bool,
        sequence_available: bool,
        committed_at: &str,
        commit_fence: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<DomainProviderBindingReceipt, BusinessDatabaseError> {
        self.bind_or_succeed_zone(
            entity_id,
            "cloudflare",
            false,
            allow_new,
            sequence_available,
            committed_at,
            commit_fence,
        )
    }

    /// Reads the non-secret committed credential identity required for Provider observation.
    ///
    /// # Errors
    ///
    /// Rejects inactive, unvalidated, incomplete, or malformed connection state.
    pub fn cloudflare_connection_observation_admission(
        &self,
        connection_id: &str,
    ) -> Result<CloudflareConnectionObservationAdmission, BusinessDatabaseError> {
        validate_local_text(connection_id)?;
        let (generation_i64, caps_json, fingerprint, proof): (i64, String, Option<String>, Option<String>) = self
            .store
            .raw_connection()
            .query_row(
                "SELECT credential_generation, granted_capabilities_json, account_fingerprint, credential_proof
                   FROM local_provider_connections
                  WHERE workspace_id=?1 AND connection_id=?2 AND provider_kind='cloudflare'
                    AND lifecycle_status='active' AND validation_status='valid'
                    AND credential_use_state='active'
                    AND deleted_at IS NULL AND revoked_at IS NULL
                    AND EXISTS (SELECT 1 FROM json_each(capabilities_json) WHERE value = 'dns')",
                params![self.workspace_id, connection_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let generation =
            u64::try_from(generation_i64).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if !(1..=9_007_199_254_740_991).contains(&generation) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let scope_digest = hex_digest(caps_json.as_bytes());
        let zone_digest = fingerprint.unwrap_or_else(|| "0".repeat(64));
        let public_proof = match proof.as_deref() {
            Some(p) if p.len() == 64 && p.bytes().all(|b| b.is_ascii_hexdigit()) => p.to_owned(),
            Some(p) => hex_digest(p.as_bytes()),
            None => "0".repeat(64),
        };
        validate_sha256_hex(&scope_digest)?;
        validate_sha256_hex(&zone_digest)?;
        validate_sha256_hex(&public_proof)?;
        Ok(CloudflareConnectionObservationAdmission {
            generation,
            scope_digest,
            zone_digest,
            public_proof,
        })
    }

    /// Commits full local DNS evidence and its count-only Cloud projection in one transaction.
    /// Raw record values never enter the projection outbox.
    ///
    /// # Errors
    ///
    /// Rejects invalid evidence, stale lease epochs, exhausted sequences, or an atomic storage failure.
    #[allow(
        clippy::too_many_lines,
        reason = "the atomic observation/evidence/projection transaction keeps its fences contiguous"
    )]
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "the unguarded observation port remains private; production uses the Host-fenced operation"
        )
    )]
    pub fn commit_cloudflare_dns_observation(
        &mut self,
        input: &CloudflareDnsObservationWrite,
    ) -> Result<PendingCloudflareDnsProjection, BusinessDatabaseError> {
        self.commit_cloudflare_dns_observation_guarded(input, || Ok(()))
    }

    /// # Errors
    ///
    /// Returns the same validation, authority, or storage errors as the unguarded operation.
    #[allow(clippy::too_many_lines)]
    pub fn commit_cloudflare_dns_observation_guarded(
        &mut self,
        input: &CloudflareDnsObservationWrite,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<PendingCloudflareDnsProjection, BusinessDatabaseError> {
        for value in [
            &input.observation_id,
            &input.observation_run_id,
            &input.entity_id,
            &input.connection_id,
            &input.zone_name_ascii,
            &input.provider_version_token,
        ] {
            validate_local_text(value)?;
        }
        validate_domain_asset_id(&input.entity_id)
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if !is_uuid_v4(&input.observation_id) || !is_uuid_v4(&input.observation_run_id) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_timestamp(Some(input.observed_at.clone()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        validate_sha256_hex(&input.credential_scope_digest)?;
        validate_sha256_hex(&input.credential_zone_digest)?;
        validate_sha256_hex(&input.credential_public_proof)?;
        let epoch =
            i64::try_from(input.lease_epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if epoch < 1
            || input.records.len() > 1_024
            || !(1..=9_007_199_254_740_991).contains(&input.credential_generation)
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        if input.authoritative_nameservers.len() > 32
            || input
                .authoritative_nameservers
                .iter()
                .any(|v| v.is_empty() || v.len() > 253)
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let mut counts = serde_json::Map::from_iter([
            ("a".to_owned(), serde_json::Value::from(0)),
            ("aaaa".to_owned(), serde_json::Value::from(0)),
            ("cname".to_owned(), serde_json::Value::from(0)),
            ("txt".to_owned(), serde_json::Value::from(0)),
            ("proxied".to_owned(), serde_json::Value::from(0)),
        ]);
        for record in &input.records {
            validate_local_text(&record.record_key)?;
            validate_local_text(&record.record_type)?;
            validate_local_text(&record.owner_name_ascii)?;
            validate_local_text(&record.canonical_value)?;
            let key = record.record_type.to_ascii_lowercase();
            let value = counts
                .get_mut(&key)
                .ok_or(BusinessDatabaseError::InvalidInput)?;
            *value = serde_json::Value::from(value.as_u64().unwrap_or(0) + 1);
            if record.proxied == Some(true) {
                if !matches!(key.as_str(), "a" | "aaaa" | "cname") {
                    return Err(BusinessDatabaseError::InvalidInput);
                }
                let value = counts
                    .get_mut("proxied")
                    .ok_or(BusinessDatabaseError::StorageRejected)?;
                *value = serde_json::Value::from(value.as_u64().unwrap_or(0) + 1);
            }
        }
        let counts = if input.availability == "unavailable" {
            if input.zone_status != "unknown" || !input.records.is_empty() {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            serde_json::json!({ "a": null, "aaaa": null, "cname": null, "txt": null, "proxied": null })
        } else if input.availability == "available"
            && matches!(input.zone_status.as_str(), "active" | "pending")
        {
            serde_json::Value::Object(counts)
        } else {
            return Err(BusinessDatabaseError::InvalidInput);
        };
        let admission = self.cloudflare_connection_observation_admission(&input.connection_id)?;
        if admission.generation != input.credential_generation
            || admission.scope_digest != input.credential_scope_digest
            || admission.zone_digest != input.credential_zone_digest
            || admission.public_proof != input.credential_public_proof
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let transaction = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        transaction.execute("INSERT INTO provider_observation_runs (workspace_id,observation_run_id,connection_id,observation_capability,started_at,status) VALUES (?1,?2,?3,'dns',?4,'running')", params![self.workspace_id,input.observation_run_id,input.connection_id,input.observed_at]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        transaction.execute("INSERT INTO provider_observation_targets (workspace_id,observation_run_id,entity_id,ordinal,status,requested_at) VALUES (?1,?2,?3,0,'requested',?4)", params![self.workspace_id,input.observation_run_id,input.entity_id,input.observed_at]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let prior: Option<(i64, i64)> = transaction.query_row("SELECT lease_epoch, source_sequence FROM cloudflare_dns_source_heads WHERE workspace_id=?1 AND entity_id=?2", params![self.workspace_id, input.entity_id], |row| Ok((row.get(0)?, row.get(1)?))).optional().map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let source = prior.map_or(1, |(prior_epoch, prior_source)| {
            match epoch.cmp(&prior_epoch) {
                std::cmp::Ordering::Greater => 1,
                std::cmp::Ordering::Equal => prior_source.saturating_add(1),
                std::cmp::Ordering::Less => 0,
            }
        });
        if !(1..=9_007_199_254_740_991).contains(&source) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let projection = serde_json::json!({
            "schemaVersion": 1,
            "providerKind": "cloudflare",
            "observationCapability": "dns",
            "observationId": input.observation_id,
            "entityId": input.entity_id,
            "leaseEpoch": input.lease_epoch,
            "sourceSequence": source,
            "observedAt": input.observed_at,
            "availability": input.availability,
            "zoneStatus": input.zone_status,
            "counts": counts,
        });
        let projection_json =
            serde_json::to_string(&projection).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if projection_json.len() > 65_536 {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        transaction.execute(
            "INSERT INTO dns_zone_observations (workspace_id,zone_observation_id,observation_run_id,entity_id,zone_name_ascii,authoritative_nameservers_json,dnssec_status,observation_availability,evidence_status,observed_at,provider_version_token,normalized_evidence_sha256,cloudflare_zone_status) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'confirmed',?9,?10,NULL,?11)",
            params![self.workspace_id,input.observation_id,input.observation_run_id,input.entity_id,input.zone_name_ascii,serde_json::to_string(&input.authoritative_nameservers).map_err(|_| BusinessDatabaseError::InvalidInput)?,input.dnssec_status,input.availability,input.observed_at,input.provider_version_token,input.zone_status],
        ).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        for record in &input.records {
            transaction.execute("INSERT INTO dns_record_observations (workspace_id,zone_observation_id,record_key,record_type,owner_name_ascii,ttl_seconds,priority,canonical_value,proxied) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![self.workspace_id,input.observation_id,record.record_key,record.record_type,record.owner_name_ascii,record.ttl_seconds.map(i64::from),record.priority.map(i64::from),record.canonical_value,record.proxied.map(i64::from)]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
        transaction.execute("UPDATE provider_observation_targets SET status='succeeded', completed_at=?1 WHERE workspace_id=?2 AND observation_run_id=?3 AND entity_id=?4 AND status='requested'", params![input.observed_at,self.workspace_id,input.observation_run_id,input.entity_id]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        transaction.execute("UPDATE provider_observation_runs SET status='succeeded',completed_at=?1 WHERE workspace_id=?2 AND observation_run_id=?3 AND status='running'", params![input.observed_at,self.workspace_id,input.observation_run_id]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        transaction.execute("INSERT INTO cloudflare_dns_source_heads (workspace_id,entity_id,lease_epoch,source_sequence,updated_at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(workspace_id,entity_id) DO UPDATE SET lease_epoch=excluded.lease_epoch,source_sequence=excluded.source_sequence,updated_at=excluded.updated_at", params![self.workspace_id,input.entity_id,epoch,source,input.observed_at]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let digest = canonical_cloudflare_projection_digest(&projection)?;
        transaction.execute("INSERT INTO cloudflare_dns_projection_outbox (workspace_id,observation_id,entity_id,lease_epoch,source_sequence,observed_at,projection_json,canonical_request_digest,state) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'pending')", params![self.workspace_id,input.observation_id,input.entity_id,epoch,source,input.observed_at,projection_json,digest]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        transaction.execute("INSERT INTO cloudflare_dns_projection_heads (workspace_id,entity_id,lease_epoch,source_sequence,observation_id,observed_at,projection_digest,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?6) ON CONFLICT(workspace_id,entity_id) DO UPDATE SET lease_epoch=excluded.lease_epoch,source_sequence=excluded.source_sequence,observation_id=excluded.observation_id,observed_at=excluded.observed_at,projection_digest=excluded.projection_digest,updated_at=excluded.updated_at", params![self.workspace_id,input.entity_id,epoch,source,input.observation_id,input.observed_at,digest]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        reconcile_live_zone_binding_with_latest_delegation(
            &transaction,
            &self.workspace_id,
            &input.entity_id,
            &input.observed_at,
        )?;
        pre_commit_guard()?;
        transaction
            .commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(PendingCloudflareDnsProjection {
            observation_id: input.observation_id.clone(),
            entity_id: input.entity_id.clone(),
            lease_epoch: input.lease_epoch,
            source_sequence: u64::try_from(source)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?,
            observed_at: input.observed_at.clone(),
            projection_json,
            canonical_request_digest: digest,
        })
    }

    /// Reads a bounded pending projection page without changing delivery ownership.
    ///
    /// # Errors
    ///
    /// Rejects an invalid limit or unreadable/tampered storage.
    pub fn pending_cloudflare_dns_projections(
        &self,
        limit: usize,
    ) -> Result<Vec<PendingCloudflareDnsProjection>, BusinessDatabaseError> {
        if !(1..=256).contains(&limit) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let mut statement = self.store.raw_connection().prepare("SELECT observation_id,entity_id,lease_epoch,source_sequence,observed_at,projection_json,canonical_request_digest FROM cloudflare_dns_projection_outbox WHERE workspace_id=?1 AND state='pending' ORDER BY observed_at,observation_id LIMIT ?2").map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let rows = statement
            .query_map(
                params![
                    self.workspace_id,
                    i64::try_from(limit).map_err(|_| BusinessDatabaseError::InvalidInput)?
                ],
                |row| {
                    Ok(PendingCloudflareDnsProjection {
                        observation_id: row.get(0)?,
                        entity_id: row.get(1)?,
                        lease_epoch: u64::try_from(row.get::<_, i64>(2)?)
                            .map_err(|_| rusqlite::Error::InvalidQuery)?,
                        source_sequence: u64::try_from(row.get::<_, i64>(3)?)
                            .map_err(|_| rusqlite::Error::InvalidQuery)?,
                        observed_at: row.get(4)?,
                        projection_json: row.get(5)?,
                        canonical_request_digest: row.get(6)?,
                    })
                },
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    pub(crate) fn next_cloudflare_projection_attempt_unix_seconds(
        &self,
        now_unix_seconds: i64,
    ) -> Result<Option<i64>, BusinessDatabaseError> {
        self.store
            .raw_connection()
            .query_row(
                "SELECT CASE
                    WHEN state='pending' THEN COALESCE(unixepoch(next_attempt_at), ?2)
                    WHEN state='sending' THEN unixepoch(delivery_lease_expires_at)
                    ELSE NULL
                 END
                 FROM cloudflare_dns_projection_outbox
                 WHERE workspace_id=?1 AND state IN ('pending','sending')
                 ORDER BY lease_epoch,source_sequence
                 LIMIT 1",
                params![self.workspace_id, now_unix_seconds],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
            .and_then(|deadline| {
                deadline
                    .flatten()
                    .map_or(Ok(None), |deadline| Ok(Some(deadline)))
            })
    }

    /// Claims count-only projections using a durable lease and monotonically increasing fence.
    ///
    /// # Errors
    ///
    /// Rejects invalid lease inputs, digest corruption, sequence exhaustion, or a failed claim CAS.
    pub fn claim_cloudflare_dns_projections_guarded(
        &mut self,
        delivery_owner: &str,
        now: &str,
        lease_expires_at: &str,
        limit: usize,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<Vec<ClaimedCloudflareDnsProjection>, BusinessDatabaseError> {
        validate_identifier(delivery_owner).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        validate_timestamp(Some(now.to_owned()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        validate_timestamp(Some(lease_expires_at.to_owned()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if now >= lease_expires_at || !(1..=256).contains(&limit) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let transaction = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let candidates = {
            let mut statement = transaction.prepare("SELECT observation_id,entity_id,lease_epoch,source_sequence,observed_at,projection_json,canonical_request_digest,delivery_attempt_fence,state,next_attempt_at,delivery_lease_expires_at FROM cloudflare_dns_projection_outbox WHERE workspace_id=?1 AND state IN ('pending','sending') ORDER BY lease_epoch,source_sequence LIMIT ?4").map_err(|_| BusinessDatabaseError::StorageRejected)?;
            statement
                .query_map(
                    params![
                        self.workspace_id,
                        now,
                        delivery_owner,
                        i64::try_from(limit).map_err(|_| BusinessDatabaseError::InvalidInput)?
                    ],
                    |row| {
                        Ok((
                            PendingCloudflareDnsProjection {
                                observation_id: row.get(0)?,
                                entity_id: row.get(1)?,
                                lease_epoch: u64::try_from(row.get::<_, i64>(2)?)
                                    .map_err(|_| rusqlite::Error::InvalidQuery)?,
                                source_sequence: u64::try_from(row.get::<_, i64>(3)?)
                                    .map_err(|_| rusqlite::Error::InvalidQuery)?,
                                observed_at: row.get(4)?,
                                projection_json: row.get(5)?,
                                canonical_request_digest: row.get(6)?,
                            },
                            row.get::<_, i64>(7)?,
                            row.get::<_, String>(8)?,
                            row.get::<_, Option<String>>(9)?,
                            row.get::<_, Option<String>>(10)?,
                        ))
                    },
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?
        };
        let mut claimed = Vec::with_capacity(candidates.len());
        for (projection, prior_fence, state, next_attempt_at, delivery_lease_expires_at) in
            candidates
        {
            let due = match state.as_str() {
                "pending" => next_attempt_at
                    .as_deref()
                    .is_none_or(|deadline| deadline <= now),
                "sending" => delivery_lease_expires_at
                    .as_deref()
                    .is_some_and(|deadline| deadline <= now),
                _ => false,
            };
            if !due {
                break;
            }
            let parsed: serde_json::Value = serde_json::from_str(&projection.projection_json)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if canonical_cloudflare_projection_digest(&parsed)?
                != projection.canonical_request_digest
            {
                return Err(BusinessDatabaseError::StorageRejected);
            }
            let fence = prior_fence
                .checked_add(1)
                .filter(|v| *v <= 9_007_199_254_740_991)
                .ok_or(BusinessDatabaseError::SequenceExhausted)?;
            let changed = transaction.execute("UPDATE cloudflare_dns_projection_outbox SET state='sending',delivery_owner=?1,delivery_lease_expires_at=?2,delivery_attempt_fence=?3,next_attempt_at=NULL,last_error_code=NULL WHERE workspace_id=?4 AND observation_id=?5 AND (state='pending' OR (state='sending' AND delivery_lease_expires_at<=?6))", params![delivery_owner,lease_expires_at,fence,self.workspace_id,projection.observation_id,now]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if changed != 1 {
                return Err(BusinessDatabaseError::StorageRejected);
            }
            claimed.push(ClaimedCloudflareDnsProjection {
                projection,
                delivery_attempt_fence: u64::try_from(fence)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
            });
        }
        pre_commit_guard()?;
        transaction
            .commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(claimed)
    }

    /// Returns one exact claimed projection to pending and reports its durable retry deadline.
    pub(crate) fn defer_cloudflare_dns_projection_guarded(
        &mut self,
        delivery_owner: &str,
        projection: &ClaimedCloudflareDnsProjection,
        now: &str,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<i64, BusinessDatabaseError> {
        validate_identifier(delivery_owner).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        validate_timestamp(Some(now.to_owned()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let fence = i64::try_from(projection.delivery_attempt_fence)
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let delay_seconds = 1_i64
            .checked_shl(
                u32::try_from(fence.clamp(0, 9))
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
            )
            .unwrap_or(256)
            .min(300);
        let transaction = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let changed = transaction
            .execute(
                "UPDATE cloudflare_dns_projection_outbox
             SET state='pending',delivery_owner=NULL,delivery_lease_expires_at=NULL,
                 next_attempt_at=strftime('%Y-%m-%dT%H:%M:%SZ',datetime(?1,?2)),
                 last_error_code='transport_retryable'
             WHERE workspace_id=?3 AND observation_id=?4 AND state='sending'
               AND delivery_owner=?5 AND delivery_attempt_fence=?6
               AND lease_epoch=?7 AND source_sequence=?8 AND canonical_request_digest=?9",
                params![
                    now,
                    format!("+{delay_seconds} seconds"),
                    self.workspace_id,
                    projection.projection.observation_id,
                    delivery_owner,
                    fence,
                    i64::try_from(projection.projection.lease_epoch)
                        .map_err(|_| BusinessDatabaseError::InvalidInput)?,
                    i64::try_from(projection.projection.source_sequence)
                        .map_err(|_| BusinessDatabaseError::InvalidInput)?,
                    projection.projection.canonical_request_digest,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        if changed != 1 {
            return Err(BusinessDatabaseError::MutationConflict);
        }
        let deadline = transaction
            .query_row(
                "SELECT unixepoch(next_attempt_at) FROM cloudflare_dns_projection_outbox
             WHERE workspace_id=?1 AND observation_id=?2",
                params![self.workspace_id, projection.projection.observation_id],
                |row| row.get(0),
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        pre_commit_guard()?;
        transaction
            .commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(deadline)
    }

    /// Applies one exact projection ACK. Exact replay is idempotent; every mismatch fails closed.
    ///
    /// # Errors
    ///
    /// Rejects malformed or mismatched ACK identity, stale ownership, or storage failure.
    pub fn acknowledge_cloudflare_dns_projection_guarded(
        &mut self,
        delivery_owner: &str,
        acknowledgement: &CloudflareDnsProjectionAcknowledgement,
        acknowledged_at: &str,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<(), BusinessDatabaseError> {
        validate_identifier(delivery_owner).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        validate_local_text(&acknowledgement.observation_id)?;
        validate_sha256_hex(&acknowledgement.canonical_request_digest)?;
        validate_timestamp(Some(acknowledged_at.to_owned()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        if !matches!(acknowledgement.disposition.as_str(), "current" | "stale") {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let values = [
            acknowledgement.lease_epoch,
            acknowledgement.source_sequence,
            acknowledgement.delivery_attempt_fence,
            acknowledgement.observation_sequence,
        ];
        if values
            .iter()
            .any(|value| !(1..=9_007_199_254_740_991).contains(value))
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let transaction = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let changed = transaction.execute("UPDATE cloudflare_dns_projection_outbox SET state='acknowledged',observation_sequence=?1,disposition=?2,acknowledged_at=?3,delivery_owner=NULL,delivery_lease_expires_at=NULL,next_attempt_at=NULL,last_error_code=NULL WHERE workspace_id=?4 AND observation_id=?5 AND state='sending' AND delivery_owner=?6 AND delivery_attempt_fence=?7 AND lease_epoch=?8 AND source_sequence=?9 AND canonical_request_digest=?10", params![i64::try_from(acknowledgement.observation_sequence).map_err(|_| BusinessDatabaseError::InvalidInput)?,acknowledgement.disposition,acknowledged_at,self.workspace_id,acknowledgement.observation_id,delivery_owner,i64::try_from(acknowledgement.delivery_attempt_fence).map_err(|_| BusinessDatabaseError::InvalidInput)?,i64::try_from(acknowledgement.lease_epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?,i64::try_from(acknowledgement.source_sequence).map_err(|_| BusinessDatabaseError::InvalidInput)?,acknowledgement.canonical_request_digest]).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        if changed != 1 {
            let exact: i64 = transaction.query_row("SELECT count(*) FROM cloudflare_dns_projection_outbox WHERE workspace_id=?1 AND observation_id=?2 AND state='acknowledged' AND lease_epoch=?3 AND source_sequence=?4 AND delivery_attempt_fence=?5 AND canonical_request_digest=?6 AND observation_sequence=?7 AND disposition=?8", params![self.workspace_id,acknowledgement.observation_id,i64::try_from(acknowledgement.lease_epoch).map_err(|_| BusinessDatabaseError::InvalidInput)?,i64::try_from(acknowledgement.source_sequence).map_err(|_| BusinessDatabaseError::InvalidInput)?,i64::try_from(acknowledgement.delivery_attempt_fence).map_err(|_| BusinessDatabaseError::InvalidInput)?,acknowledgement.canonical_request_digest,i64::try_from(acknowledgement.observation_sequence).map_err(|_| BusinessDatabaseError::InvalidInput)?,acknowledgement.disposition], |row| row.get(0)).map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if exact != 1 {
                return Err(BusinessDatabaseError::InvalidInput);
            }
        }
        pre_commit_guard()?;
        transaction
            .commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    #[cfg(test)]
    pub(crate) fn seed_verified_cloudflare_binding_for_test(&mut self, entity_id: &str) {
        let conn_id = "10101010-1010-4101-8101-101010101010";
        if self.load_provider_connection(conn_id).is_err() {
            self.connect_provider_connection_guarded(
                &super::provider_connections::ConnectProviderInput {
                    connection_id: conn_id,
                    connection_incarnation_id: None,
                    platform: "cloudflare",
                    display_label: "Cloudflare Test",
                    roles: &["dns".to_owned()],
                    granted_capabilities: &["cloudflare:dns:observe".to_owned()],
                    account_fingerprint: &"a".repeat(64),
                    credential_proof: Some(&"b".repeat(64)),
                    validation_status: "valid",
                    at: "2026-08-28T00:00:00Z",
                },
                || Ok(()),
            )
            .unwrap();
        }
        self.record_provider_role_scan_guarded(
            &super::provider_connections::RoleScanCommitInput {
                connection_id: conn_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-08-28T00:00:00Z",
                account_scope_digest: None,
                payload: super::provider_connections::RoleScanPayload::Dns(vec![
                    super::provider_connections::DnsZoneScanItem {
                        domain: entity_id.to_owned(),
                        zone_status: "active".to_owned(),
                        authoritative_nameservers: vec!["ns1.example.test".to_owned()],
                        dnssec_status: "inactive".to_owned(),
                        availability: "available".to_owned(),
                        records: vec![],
                        provider_version_token: "cf-v1".to_owned(),
                        external_zone_id: Some("cf-zone-1".to_owned()),
                    },
                ]),
            },
            || Ok(()),
        )
        .unwrap();
    }

    #[cfg(test)]
    pub(crate) fn seed_cloudflare_projection_for_test(
        &mut self,
    ) -> Result<PendingCloudflareDnsProjection, BusinessDatabaseError> {
        let observed_at = "2026-09-15T00:00:00Z";
        {
            let connection = self.store.fixture_connection();
            connection
                .execute(
                    "INSERT INTO domain_assets
                     (workspace_id,entity_id,lifecycle_status,created_at,updated_at,local_commit_sequence)
                     VALUES (?1,'projection.test','active',?2,?2,1)",
                    params![self.workspace_id, observed_at],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            let caps = "[\"cloudflare:dns:observe\"]";
            connection
                .execute(
                    "INSERT INTO local_provider_connections
                     (workspace_id,connection_id,connection_incarnation_id,provider_kind,display_label,
                      active_credential_changed_at,capabilities_json,granted_capabilities_json,
                      credential_use_state,credential_generation,account_fingerprint,
                      credential_proof,validation_status)
                     VALUES (?1,'cf-projection','inc-cf-proj','cloudflare','Cloudflare',?2,'[\"dns\"]',
                             ?3,'active',1,?4,?5,'valid')",
                    params![
                        self.workspace_id,
                        observed_at,
                        caps,
                        "c".repeat(64),
                        "b".repeat(64)
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }
        let scope_digest = hex_digest("[\"cloudflare:dns:observe\"]".as_bytes());
        let public_proof = "b".repeat(64);
        self.commit_cloudflare_dns_observation(&CloudflareDnsObservationWrite {
            observation_id: "00000000-0000-4000-8000-000000000011".into(),
            observation_run_id: "00000000-0000-4000-8000-000000000012".into(),
            entity_id: "projection.test".into(),
            connection_id: "cf-projection".into(),
            lease_epoch: 1,
            observed_at: observed_at.into(),
            zone_name_ascii: "projection.test".into(),
            authoritative_nameservers: vec![],
            dnssec_status: "unknown".into(),
            availability: "available".into(),
            zone_status: "active".into(),
            records: vec![],
            provider_version_token: "v1".into(),
            credential_generation: 1,
            credential_scope_digest: scope_digest,
            credential_zone_digest: "c".repeat(64),
            credential_public_proof: public_proof,
        })
    }
}

pub(super) fn canonical_cloudflare_projection_digest(
    value: &serde_json::Value,
) -> Result<String, BusinessDatabaseError> {
    fn frame(tag: u8, payload: &[u8]) -> Vec<u8> {
        let mut output = Vec::with_capacity(payload.len() + 24);
        output.push(tag);
        output.extend_from_slice(payload.len().to_string().as_bytes());
        output.push(b':');
        output.extend_from_slice(payload);
        output
    }
    fn encode(value: &serde_json::Value) -> Result<Vec<u8>, BusinessDatabaseError> {
        match value {
            serde_json::Value::Null => Ok(b"z0:".to_vec()),
            serde_json::Value::Bool(value) => Ok(if *value { b"b1:1" } else { b"b1:0" }.to_vec()),
            serde_json::Value::Number(value) => value
                .as_i64()
                .map(|value| frame(b'n', value.to_string().as_bytes()))
                .ok_or(BusinessDatabaseError::InvalidInput),
            serde_json::Value::String(value) => Ok(frame(b's', value.as_bytes())),
            serde_json::Value::Array(values) => {
                let mut payload = Vec::new();
                for value in values {
                    payload.extend(frame(b'e', &encode(value)?));
                }
                Ok(frame(b'a', &payload))
            }
            serde_json::Value::Object(values) => {
                let mut payload = Vec::new();
                let mut entries: Vec<_> = values.iter().collect();
                entries.sort_by(|(left, _), (right, _)| left.as_bytes().cmp(right.as_bytes()));
                for (key, value) in entries {
                    let mut entry = frame(b'k', key.as_bytes());
                    entry.extend(frame(b'v', &encode(value)?));
                    payload.extend(frame(b'e', &entry));
                }
                Ok(frame(b'o', &payload))
            }
        }
    }
    let domain = frame(b'd', b"GOODDEALER-CLOUDFLARE-DNS-PROJECTION-V1");
    let mut input = domain;
    input.extend(frame(b'v', &encode(value)?));
    Ok(hex_digest(&input))
}
