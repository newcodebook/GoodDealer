//! Durable supplemental approval for the TXT records of one `SellerHub` ownership challenge.
use super::execution_evidence::{
    ApprovalTarget, EvidenceSigner,
    marketplace_approval::{self, ApprovalPurpose, ReconciliationOutcome},
};
use super::{
    BusinessDatabase, Connection, OptionalExtension, Result, TransactionBehavior, bounded_index,
    current_asset_generation, current_scan, execution_evidence, hex_digest, is_uuid_v4,
    next_sequence, params, random_id, read_plan, request_digest as listing_request_digest, storage,
    validate_domain_asset_id, validate_timestamp,
};
use crate::BusinessDatabaseError::{InvalidInput, MutationStale, StorageRejected};
use serde::{Deserialize, Serialize};

pub(crate) const DNS_WRITE: &str = "cloudflare:dns:write";
const KIND: &str = "sellerhub_dns_verification";
const FIELD: &str = "dns.txt.ownership";
const PURPOSE: ApprovalPurpose = ApprovalPurpose::SellerHubDnsVerification;
type Context = execution_evidence::ExecutionEvidenceContext;

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SellerHubDnsRecord {
    pub owner: String,
    pub digest: String,
}

impl SellerHubDnsRecord {
    fn validate(&self, domain: &str) -> Result<()> {
        let owner = self.owner.as_str();
        let relative = owner != domain;
        if owner.len() > 253
            || (relative
                && !owner
                    .strip_suffix(domain)
                    .is_some_and(|prefix| prefix.ends_with('.') && prefix.len() > 1))
            || !owner.split('.').all(|label| {
                (1..=63).contains(&label.len())
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_')
                    })
            })
        {
            return Err(InvalidInput);
        }
        super::super::validate_sha256_hex(&self.digest).map_err(|_| InvalidInput)
    }
}

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SellerHubDnsTarget {
    pub(crate) parent_plan: String,
    parent_operation: String,
    parent_item: String,
    parent_request: String,
    pub(crate) domain: String,
    asset_generation: i64,
    pub(crate) sellerhub_connection: String,
    pub(crate) sellerhub_incarnation: String,
    pub(crate) dns_connection: String,
    pub(crate) dns_incarnation: String,
    dns_connection_label: String,
    pub(crate) zone_digest: String,
    pub(crate) credential_generation: i64,
    pub(crate) scope_digest: String,
    pub(crate) public_proof: String,
}

#[derive(Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApprovalAuthority {
    device: String,
    installation: String,
    lease: u64,
    credential_epoch: u64,
    signing_key: String,
    signing_version: u64,
}

impl From<&Context> for ApprovalAuthority {
    fn from(context: &Context) -> Self {
        Self {
            device: context.source_device_id.clone(),
            installation: context.source_installation_digest.clone(),
            lease: context.active_lease_epoch,
            credential_epoch: context.credential_epoch,
            signing_key: context.signing_key_id.clone(),
            signing_version: context.signing_key_version,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SellerHubDnsPreview {
    pub schema_version: u8,
    pub parent_plan_id: String,
    pub plan_id: String,
    pub plan_hash: String,
    pub domain: String,
    pub dns_connection_label: String,
    pub expires_at: String,
    pub owners: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SellerHubDnsApproveRequest {
    pub schema_version: u8,
    pub plan_id: String,
    pub plan_hash: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SellerHubDnsRequest {
    pub schema_version: u8,
    pub parent_plan_id: String,
    pub domain: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SellerHubDnsProgress {
    pub plan: SellerHubDnsPreview,
    pub phase: String,
    pub records: Vec<SellerHubDnsRecordProgress>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SellerHubDnsRecordProgress {
    pub owner: String,
    pub state: String,
    pub reason: Option<String>,
}

struct PreviousExecution {
    plan: String,
    operation: String,
    authority: ApprovalAuthority,
    has_pending_claim: bool,
}

impl PreviousExecution {
    fn superseded_by(&self, current: &Context) -> bool {
        !self.has_pending_claim
            && (self.authority.lease < current.active_lease_epoch
                || (self.authority.lease == current.active_lease_epoch
                    && self.authority.device == current.source_device_id
                    && (self.authority.credential_epoch < current.credential_epoch
                        || self.authority.signing_version < current.signing_key_version)))
    }
}

fn previous_execution(
    db: &Connection,
    workspace: &str,
    target: &SellerHubDnsTarget,
) -> Result<Option<PreviousExecution>> {
    let previous = db
        .query_row(
            "SELECT t.plan_id,o.operation_id,t.approval_authority_json,
                EXISTS(SELECT 1 FROM operation_attempts a WHERE a.workspace_id=o.workspace_id
                    AND a.operation_id=o.operation_id AND a.status IN ('running','waiting_remote'))
           FROM sellerhub_dns_verification_targets t
           JOIN operation_plans p USING(workspace_id,plan_id)
           JOIN operations o USING(workspace_id,plan_id)
          WHERE t.workspace_id=?1 AND t.parent_operation_id=?2 AND t.parent_item_id=?3
            AND p.phase='executing' AND o.phase='running'",
            params![workspace, target.parent_operation, target.parent_item],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            },
        )
        .optional()
        .map_err(storage)?;
    previous
        .map(|(plan, operation, wire, has_pending_claim)| {
            Ok(PreviousExecution {
                plan,
                operation,
                has_pending_claim,
                authority: serde_json::from_str(&wire).map_err(|_| StorageRejected)?,
            })
        })
        .transpose()
}

fn supersede_unclaimed(
    tx: &Connection,
    workspace: &str,
    prior: &PreviousExecution,
    sequence: i64,
    at: &str,
) -> Result<()> {
    tx.execute(
        "UPDATE operation_attempts SET status='cancelled',started_at=?3,completed_at=?3,retry_after=NULL,error_code='approval_superseded'
            WHERE workspace_id=?1 AND operation_id=?2 AND status='queued'",
        params![workspace,prior.operation,at],
    ).map_err(storage)?;
    tx.execute(
        "UPDATE operations SET phase='cancelled',completed_at=max(started_at,?3),local_commit_sequence=?4
            WHERE workspace_id=?1 AND operation_id=?2",
        params![workspace,prior.operation,at,sequence],
    ).map_err(storage)?;
    tx.execute(
        "UPDATE operation_plans SET phase='completed',local_commit_sequence=?3 WHERE workspace_id=?1 AND plan_id=?2",
        params![workspace,prior.plan,sequence],
    ).map_err(storage)?;
    Ok(())
}

struct StoredPlan {
    target: SellerHubDnsTarget,
    records: Vec<(String, SellerHubDnsRecord)>,
    hash: String,
    expires: String,
    phase: String,
    authority: Option<ApprovalAuthority>,
}

pub(crate) struct SellerHubDnsWork {
    pub(crate) target: SellerHubDnsTarget,
    pub(crate) record: SellerHubDnsRecord,
    pub(crate) approved_records: Vec<SellerHubDnsRecord>,
    plan: String,
    operation: String,
    item: String,
    request: String,
    status: String,
    retry_after: Option<String>,
}

impl SellerHubDnsWork {
    pub(crate) fn is_reconciliation(&self) -> bool {
        self.status != "queued"
    }
}

/// This receipt is intentionally absent from durable state. A reopened attempt can only read.
pub(crate) struct SellerHubDnsClaim(SellerHubDnsWork);

impl SellerHubDnsClaim {
    pub(crate) fn work(&self) -> &SellerHubDnsWork {
        &self.0
    }
}

#[derive(Clone, Copy)]
pub enum SellerHubDnsObservation {
    Present,
    Missing,
    Unavailable,
    DelegationMismatch,
    OptionsChanged,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ParentRequirement {
    AwaitingVerification,
    CurrentScope,
    OriginalClaim,
}

fn current_target(
    db: &Connection,
    workspace: &str,
    plan_id: &str,
    domain: &str,
    parent_requirement: ParentRequirement,
) -> Result<SellerHubDnsTarget> {
    if !is_uuid_v4(plan_id) {
        return Err(InvalidInput);
    }
    validate_domain_asset_id(domain).map_err(|_| InvalidInput)?;
    let plan = read_plan(db, workspace, plan_id)?;
    let item = plan
        .frozen
        .iter()
        .find(|item| item.terms.domain == domain)
        .ok_or(MutationStale)?;
    if parent_requirement != ParentRequirement::OriginalClaim
        && (current_asset_generation(db, workspace, domain)? != item.asset_generation
            || current_scan(db, workspace, &plan.connection_id)?.incarnation
                != item.connection_incarnation_id)
    {
        return Err(MutationStale);
    }
    let parent_request = listing_request_digest(&plan.connection_id, item)?;
    let parent_operation = db.query_row(
        "SELECT a.operation_id FROM operation_attempts a
         WHERE a.workspace_id=?1 AND a.plan_id=?2 AND a.item_id=?3 AND a.attempt_number=1
           AND a.request_digest=?4 AND (
             (?5 AND (
               a.status='queued'
               OR (a.status='waiting_remote' AND a.error_code='ownership_verifying'
                 AND EXISTS(SELECT 1 FROM device_execution_fact_outbox f
                  WHERE f.workspace_id=a.workspace_id AND f.operation_id=a.operation_id AND f.item_id=a.item_id
                    AND f.attempt_number=1 AND json_extract(f.envelope_json,'$.eventType')='sellerhub_create_listing_dispatch_claimed')
               )
             ))
             OR (NOT ?5 AND EXISTS(SELECT 1 FROM device_execution_fact_outbox f
               WHERE f.workspace_id=a.workspace_id AND f.operation_id=a.operation_id AND f.item_id=a.item_id
                 AND f.attempt_number=1 AND json_extract(f.envelope_json,'$.eventType')='sellerhub_create_listing_dispatch_claimed'))
           )",
        params![workspace, plan_id, item.item_id, parent_request,
            parent_requirement == ParentRequirement::AwaitingVerification],
        |row| row.get::<_, String>(0),
    ).optional().map_err(storage)?.ok_or(MutationStale)?;

    let (
        dns_connection,
        dns_incarnation,
        zone_digest,
        credential_generation,
        scope_digest,
        public_proof,
        dns_connection_label,
    ) = query_cloudflare_dns_target(db, workspace, domain)?;
    let target = SellerHubDnsTarget {
        parent_plan: plan_id.to_owned(),
        parent_operation,
        parent_item: item.item_id.clone(),
        parent_request,
        domain: domain.to_owned(),
        asset_generation: item.asset_generation,
        sellerhub_connection: plan.connection_id,
        sellerhub_incarnation: item.connection_incarnation_id.clone(),
        dns_connection,
        dns_incarnation,
        zone_digest,
        credential_generation,
        scope_digest,
        public_proof,
        dns_connection_label,
    };
    if !crate::portfolio_projection::valid_connection_label(&target.dns_connection_label) {
        return Err(StorageRejected);
    }
    Ok(target)
}

type CloudflareDnsTargetRow = (String, String, String, i64, String, String, String);

fn read_cloudflare_target_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CloudflareDnsTargetRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn query_cloudflare_dns_target(
    db: &Connection,
    workspace: &str,
    domain: &str,
) -> Result<CloudflareDnsTargetRow> {
    let unified = db.query_row(
        "SELECT c.connection_id,c.connection_incarnation_id,b.resource_binding_digest,
                b.binding_generation,scan.account_scope_digest,s.credential_proof,c.display_label
           FROM domain_asset_provider_bindings b JOIN local_provider_connections c USING(workspace_id,connection_id)
           JOIN cloudflare_registrar_account_slots s ON s.workspace_id=c.workspace_id
               AND s.connection_id=c.connection_id AND s.incarnation_id=c.connection_incarnation_id
           JOIN cloudflare_account_dns_slots d ON d.workspace_id=c.workspace_id
               AND d.connection_id=c.connection_id AND d.incarnation_id=c.connection_incarnation_id
           JOIN cloudflare_account_dns_zones z ON z.workspace_id=b.workspace_id
               AND z.connection_id=b.connection_id AND z.entity_id=b.entity_id
               AND z.zone_name_ascii=b.resource_label AND z.zone_digest=b.resource_binding_digest
               AND z.observation_digest=b.observation_digest
           JOIN cloudflare_account_dns_scans scan ON scan.workspace_id=z.workspace_id
               AND scan.scan_id=z.scan_id AND scan.connection_id=z.connection_id
           JOIN dns_zone_observations o ON o.workspace_id=z.workspace_id
               AND o.zone_observation_id=z.zone_observation_id
          WHERE b.workspace_id=?1 AND b.entity_id=?2 AND b.resource_kind='zone'
            AND b.provider_kind='cloudflare' AND b.resource_label=b.entity_id AND b.validation_status='verified'
            AND c.lifecycle_status='active' AND c.validation_status='valid' AND c.credential_use_state='active'
            AND c.revoked_at IS NULL AND c.deleted_at IS NULL AND c.provider_kind='cloudflare'
            AND c.active_credential_generation IS NULL
            AND json(c.capabilities_json) IN ('[\"dns\"]','[\"dns\",\"registrar\"]')
            AND s.state='active' AND s.purged_at IS NULL
            AND d.state='active' AND d.purged_at IS NULL
            AND o.observation_availability='available' AND o.evidence_status='confirmed'
            AND z.cloudflare_zone_status='active'
            AND scan.scan_id=(SELECT latest.scan_id FROM cloudflare_account_dns_scans latest
                WHERE latest.workspace_id=z.workspace_id AND latest.connection_id=z.connection_id
                ORDER BY latest.rowid DESC LIMIT 1)
            AND NOT EXISTS(SELECT 1 FROM storage_repair_receipts x WHERE x.workspace_id=z.workspace_id
                AND x.repair_kind='dns_zone_observation' AND x.row_key=z.zone_observation_id)
          ORDER BY z.observed_at DESC, z.scan_id DESC LIMIT 1",
        params![workspace, domain],
        read_cloudflare_target_row,
    ).optional().map_err(storage)?;
    if let Some(row) = unified {
        return Ok(row);
    }
    db.query_row(
        "SELECT c.connection_id,c.connection_incarnation_id,b.resource_binding_digest,
                b.binding_generation,c.active_credential_scope_digest,c.active_credential_public_proof,
                c.display_label
           FROM domain_asset_provider_bindings b JOIN local_provider_connections c USING(workspace_id,connection_id)
           JOIN cloudflare_credential_roots r ON r.workspace_id=c.workspace_id AND r.logical_connection_id=c.connection_id
               AND r.connection_incarnation_id=c.connection_incarnation_id
          WHERE b.workspace_id=?1 AND b.entity_id=?2 AND b.resource_kind='zone'
            AND b.provider_kind='cloudflare' AND b.resource_label=b.entity_id AND b.validation_status='verified'
            AND c.lifecycle_status='active' AND c.validation_status='valid' AND c.credential_use_state='active'
            AND c.revoked_at IS NULL AND c.deleted_at IS NULL AND c.provider_kind='cloudflare'
            AND c.active_credential_generation=b.binding_generation AND c.active_credential_zone_digest=b.resource_binding_digest
            AND r.retirement_requested_at IS NULL AND r.retired_at IS NULL AND r.known_envelope_kind='active'
            AND r.known_envelope_generation=c.active_credential_generation AND r.known_scope_digest=c.active_credential_scope_digest
            AND r.known_zone_digest=c.active_credential_zone_digest AND r.known_public_proof=c.active_credential_public_proof
            AND EXISTS (SELECT 1 FROM cloudflare_dns_staged_batches stage WHERE stage.workspace_id=b.workspace_id
                 AND stage.connection_incarnation_id=r.connection_incarnation_id AND stage.entity_id=b.entity_id
                 AND stage.zone_name_ascii=b.resource_label AND stage.zone_digest=b.resource_binding_digest
                 AND stage.observation_digest=b.observation_digest AND stage.scope_digest=c.active_credential_scope_digest
                 AND stage.visibility='committed' AND stage.observation_availability='available' AND stage.cloudflare_zone_status='active')",
        params![workspace, domain],
        read_cloudflare_target_row,
    ).optional().map_err(storage)?.ok_or(MutationStale)
}

fn json(value: &impl Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(|_| StorageRejected)
}

fn digest(value: &impl Serialize) -> Result<String> {
    Ok(hex_digest(json(value)?.as_bytes()))
}

fn item_request(
    workspace: &str,
    plan: &str,
    item: &str,
    record: &SellerHubDnsRecord,
) -> Result<String> {
    digest(&(KIND, "request/v1", workspace, plan, item, record))
}

fn expiry(db: &Connection, at: &str, timestamp_offset: &str) -> Result<String> {
    let result = db
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,?2)",
            params![at, timestamp_offset],
            |row| row.get(0),
        )
        .map_err(storage)?;
    validate_timestamp(Some(String::clone(&result))).map_err(|_| InvalidInput)?;
    Ok(result)
}

fn load_plan(db: &Connection, workspace: &str, plan: &str) -> Result<StoredPlan> {
    let (target, authority, hash, expires, phase, count): (String, Option<String>, String, String, String, i64) =
        db.query_row(
            "SELECT d.target_json,d.approval_authority_json,p.plan_hash,p.expires_at,p.phase,p.item_count
             FROM sellerhub_dns_verification_targets d JOIN operation_plans p USING(workspace_id,plan_id)
             WHERE d.workspace_id=?1 AND d.plan_id=?2 AND p.operation_kind=?3",
            params![workspace,plan,KIND], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))
        ).optional().map_err(storage)?.ok_or(MutationStale)?;
    let target: SellerHubDnsTarget = serde_json::from_str(&target).map_err(|_| StorageRejected)?;
    if !(1..=10).contains(&count) {
        return Err(StorageRejected);
    }
    let rows = db.prepare(
        "SELECT item_id, new_value_json FROM operation_plan_items
         WHERE workspace_id=?1 AND plan_id=?2 AND entity_id=?3 AND connection_id=?4 AND capability=?5 AND field_path=?6
         ORDER BY ordinal LIMIT 11",
    ).map_err(storage)?.query_map(params![workspace,plan,target.domain,target.dns_connection,DNS_WRITE,FIELD], |r| {
        Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?))
    }).map_err(storage)?.collect::<std::result::Result<Vec<_>,_>>().map_err(storage)?;
    let records = rows
        .into_iter()
        .map(|(id, data)| {
            let record: SellerHubDnsRecord =
                serde_json::from_str(&data).map_err(|_| StorageRejected)?;
            record.validate(&target.domain)?;
            Ok((id, record))
        })
        .collect::<Result<Vec<_>>>()?;
    if i64::try_from(records.len()).ok() != Some(count)
        || digest(&(
            KIND, "plan/v1", workspace, plan, &target, &expires, &records,
        ))? != hash
    {
        return Err(StorageRejected);
    }
    let authority = authority
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| StorageRejected)?;
    Ok(StoredPlan {
        target,
        records,
        hash,
        expires,
        phase,
        authority,
    })
}

impl BusinessDatabase {
    pub(crate) fn cloudflare_dns_verification_digests(
        &self,
        domain: &str,
    ) -> Result<std::collections::BTreeSet<String>> {
        validate_domain_asset_id(domain).map_err(|_| InvalidInput)?;
        let db = self.store.raw_connection();
        let mut query=db.prepare(
            "SELECT DISTINCT json_extract(i.new_value_json,'$.digest')
              FROM sellerhub_dns_verification_targets t JOIN operation_plan_items i USING(workspace_id,plan_id)
             WHERE t.workspace_id=?1 AND i.entity_id=?2",
        ).map_err(storage)?;
        let digests = query
            .query_map(params![self.workspace_id, domain], |r| {
                r.get::<_, String>(0)
            })
            .map_err(storage)?
            .collect::<std::result::Result<std::collections::BTreeSet<_>, _>>()
            .map_err(storage)?;
        for digest in &digests {
            super::super::validate_sha256_hex(digest).map_err(|_| StorageRejected)?;
        }
        Ok(digests)
    }

    pub(crate) fn can_prepare_sellerhub_dns(
        &self,
        request: &SellerHubDnsRequest,
        context: &Context,
    ) -> Result<bool> {
        let target = self.sellerhub_dns_target(&request.parent_plan_id, &request.domain)?;
        let previous =
            previous_execution(self.store.raw_connection(), &self.workspace_id, &target)?;
        Ok(previous.is_none_or(|entry| entry.superseded_by(context)))
    }

    pub(crate) fn read_sellerhub_dns_progress(
        &self,
        request: &SellerHubDnsRequest,
        now: &str,
    ) -> Result<Option<SellerHubDnsProgress>> {
        if request.schema_version != 1 || !is_uuid_v4(&request.parent_plan_id) {
            return Err(InvalidInput);
        }
        validate_domain_asset_id(&request.domain).map_err(|_| InvalidInput)?;
        let db = self.store.raw_connection();
        let workspace = &self.workspace_id;
        let Some(id)=db.query_row(
            "SELECT p.plan_id FROM sellerhub_dns_verification_targets d JOIN operation_plans p USING(workspace_id,plan_id)
              WHERE d.workspace_id=?1 AND d.parent_plan_id=?2 AND json_extract(d.target_json,'$.domain')=?3
              ORDER BY p.created_at DESC,p.rowid DESC LIMIT 1",
            params![workspace,request.parent_plan_id,request.domain],
            |row| row.get::<_, String>(0),
        ).optional().map_err(storage)? else { return Ok(None); };
        let stored = load_plan(db, workspace, &id)?;
        let mut records = Vec::with_capacity(stored.records.len());
        for (item, record) in stored.records {
            let (state, reason) = db
                .query_row(
                    "SELECT status,error_code FROM operation_attempts
                  WHERE workspace_id=?1 AND plan_id=?2 AND item_id=?3 AND attempt_number=1",
                    params![workspace, id, item],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(storage)?
                .unwrap_or_else(|| ("preview".to_owned(), None));
            if !matches!(
                state.as_str(),
                "preview"
                    | "queued"
                    | "running"
                    | "waiting_remote"
                    | "succeeded"
                    | "failed_final"
                    | "cancelled"
            ) || !matches!(
                reason.as_deref(),
                None | Some(
                    "matching_dns_configuration"
                        | "delegation_mismatch"
                        | "dns_preflight_unavailable"
                        | "dispatch_outcome_unknown"
                        | "verification_option_changed"
                        | "approval_superseded"
                        | "listing_verified"
                        | "scope_changed"
                )
            ) {
                return Err(StorageRejected);
            }
            records.push(SellerHubDnsRecordProgress {
                owner: record.owner,
                state,
                reason,
            });
        }
        let phase = match stored.phase.as_str() {
            "awaiting_approval" if stored.expires.as_str() <= now => "expired".to_owned(),
            "executing"
                if records
                    .iter()
                    .any(|r| matches!(r.state.as_str(), "running" | "waiting_remote"))
                    && !original_dns_scope_available(db, workspace, &stored.target)? =>
            {
                "paused".to_owned()
            }
            "awaiting_approval" | "executing" | "completed" => stored.phase,
            _ => return Err(StorageRejected),
        };
        Ok(Some(SellerHubDnsProgress {
            plan: SellerHubDnsPreview {
                schema_version: 1,
                parent_plan_id: request.parent_plan_id.clone(),
                plan_id: id,
                plan_hash: stored.hash,
                domain: request.domain.clone(),
                dns_connection_label: stored.target.dns_connection_label,
                expires_at: stored.expires,
                owners: records.iter().map(|r| r.owner.clone()).collect(),
            },
            phase,
            records,
        }))
    }

    pub(crate) fn sellerhub_dns_target(
        &self,
        parent: &str,
        domain: &str,
    ) -> Result<SellerHubDnsTarget> {
        let db = self.store.raw_connection();
        execution_evidence::require_no_barrier(db, &self.workspace_id)?;
        current_target(
            db,
            &self.workspace_id,
            parent,
            domain,
            ParentRequirement::AwaitingVerification,
        )
    }

    pub(crate) fn preview_sellerhub_dns<G>(
        &mut self,
        target: &SellerHubDnsTarget,
        records: &[SellerHubDnsRecord],
        context: &Context,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<SellerHubDnsPreview> {
        if !(1..=10).contains(&records.len()) || context.workspace_id != self.workspace_id {
            return Err(InvalidInput);
        }
        let mut entries = records.to_vec();
        for record in &entries {
            record.validate(&target.domain)?;
        }
        entries.sort_unstable_by(|a, b| (&a.owner, &a.digest).cmp(&(&b.owner, &b.digest)));
        if entries.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err(InvalidInput);
        }
        let entries = entries
            .into_iter()
            .map(|record| Ok((random_id()?, record)))
            .collect::<Result<Vec<_>>>()?;
        let workspace = &self.workspace_id;
        let at = &context.occurred_at;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        if &current_target(
            &tx,
            workspace,
            &target.parent_plan,
            &target.domain,
            ParentRequirement::AwaitingVerification,
        )? != target
        {
            return Err(MutationStale);
        }
        let plan = random_id()?;
        let expires = expiry(&tx, at, "+15 minutes")?;
        let plan_hash = digest(&(
            KIND, "plan/v1", workspace, &plan, target, &expires, &entries,
        ))?;
        let sequence = next_sequence(&tx, at)?;
        tx.execute(
            "INSERT INTO operation_plans(workspace_id,plan_id,operation_kind,plan_hash,title,phase,risk_level,item_count,created_at,expires_at,local_commit_sequence)
             VALUES(?1,?2,?3,?4,'Publish SellerHub verification TXT','awaiting_approval','standard',?5,?6,?7,?8)",
            params![workspace,plan,KIND,plan_hash,bounded_index(entries.len())?,at,expires,sequence],
        ).map_err(storage)?;
        tx.execute(
            "INSERT INTO sellerhub_dns_verification_targets(workspace_id,plan_id,parent_plan_id,parent_operation_id,parent_item_id,target_json)
             VALUES(?1,?2,?3,?4,?5,?6)", params![workspace,plan,target.parent_plan,target.parent_operation,target.parent_item,json(target)?],
        ).map_err(storage)?;
        let mut owners = Vec::with_capacity(entries.len());
        for (ordinal, (id, record)) in entries.into_iter().enumerate() {
            tx.execute(
                "INSERT INTO operation_plan_items(workspace_id,plan_id,item_id,ordinal,entity_id,connection_id,capability,field_path,
                 new_value_json,precondition_json,risk_level,execution_mode,inclusion_status)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'{}','standard','automatic','included')",
                params![workspace,plan,id,bounded_index(ordinal)?,target.domain,target.dns_connection,DNS_WRITE,FIELD,json(&record)?],
            ).map_err(storage)?;
            owners.push(record.owner);
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(SellerHubDnsPreview {
            schema_version: 1,
            parent_plan_id: target.parent_plan.clone(),
            plan_id: plan,
            plan_hash,
            domain: target.domain.clone(),
            dns_connection_label: target.dns_connection_label.clone(),
            expires_at: expires,
            owners,
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "one transaction owns DNS approval, claims and the final publication fence"
    )]
    pub(crate) fn approve_sellerhub_dns<G>(
        &mut self,
        request: &SellerHubDnsApproveRequest,
        context: &Context,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce(&str) -> Result<G>,
    ) -> Result<String> {
        if request.schema_version != 1
            || context.workspace_id != self.workspace_id
            || !is_uuid_v4(&request.plan_id)
        {
            return Err(InvalidInput);
        }
        let workspace = &self.workspace_id;
        let at = &context.occurred_at;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let plan = load_plan(&tx, workspace, &request.plan_id)?;
        let parent_gate_expired: bool = tx
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM sellerhub_create_dns_scope_gates gate
                   JOIN operation_plans parent
                     ON parent.workspace_id=gate.workspace_id AND parent.plan_id=gate.parent_plan_id
                   JOIN sellerhub_dns_verification_targets target
                     ON target.workspace_id=gate.workspace_id AND target.parent_plan_id=gate.parent_plan_id
                   WHERE gate.workspace_id=?1 AND target.plan_id=?2 AND parent.expires_at<=?3
                 )",
                params![workspace, request.plan_id, at],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if plan.hash != request.plan_hash
            || plan.expires <= *at
            || plan.phase != "awaiting_approval"
            || parent_gate_expired
            || current_target(
                &tx,
                workspace,
                &plan.target.parent_plan,
                &plan.target.domain,
                ParentRequirement::AwaitingVerification,
            )? != plan.target
        {
            return Err(MutationStale);
        }
        let previous = previous_execution(&tx, workspace, &plan.target)?;
        if previous
            .as_ref()
            .is_some_and(|prior| !prior.superseded_by(context))
        {
            return Err(MutationStale);
        }
        let operation = random_id()?;
        let sequence = next_sequence(&tx, at)?;
        if let Some(prior) = previous {
            supersede_unclaimed(&tx, workspace, &prior, sequence, at)?;
        }
        let id = &request.plan_id;
        tx.execute("UPDATE sellerhub_dns_verification_targets SET approval_authority_json=?3 WHERE workspace_id=?1 AND plan_id=?2",
            params![workspace,id,json(&ApprovalAuthority::from(context))?]).map_err(storage)?;
        tx.execute("UPDATE operation_plans SET phase='approved',approved_at=?3,local_commit_sequence=?4 WHERE workspace_id=?1 AND plan_id=?2",
            params![workspace,id,at,sequence]).map_err(storage)?;
        tx.execute("INSERT INTO operations(workspace_id,operation_id,plan_id,idempotency_key,phase,requested_at,started_at,local_commit_sequence)
             VALUES(?1,?2,?3,?3,'running',?4,?4,?5)",params![workspace,operation,id,at,sequence]).map_err(storage)?;
        let mut targets = Vec::with_capacity(plan.records.len());
        for (item, record) in plan.records {
            let request_digest = item_request(workspace, id, &item, &record)?;
            tx.execute("INSERT INTO operation_attempts(workspace_id,operation_id,plan_id,item_id,attempt_number,status,request_digest)
                VALUES(?1,?2,?3,?4,1,'queued',?5)", params![workspace,operation,id,item,request_digest]).map_err(storage)?;
            targets.push(ApprovalTarget {
                item_id: item,
                request_digest,
            });
        }
        marketplace_approval::record_approval(
            PURPOSE, &tx, context, id, &operation, &plan.hash, &targets, signer,
        )?;
        tx.execute(
            "UPDATE operation_plans SET phase='executing' WHERE workspace_id=?1 AND plan_id=?2",
            params![workspace, id],
        )
        .map_err(storage)?;
        // A SellerHub creation that was held for an all-domain DNS scope becomes executable
        // only after every required domain has an approved DNS child plan.
        let released = tx
            .execute(
            "UPDATE operation_plans SET phase='executing'
             WHERE workspace_id=?1 AND plan_id=(SELECT parent_plan_id FROM sellerhub_dns_verification_targets WHERE workspace_id=?1 AND plan_id=?2)
               AND phase='approved'
               AND EXISTS(SELECT 1 FROM sellerhub_create_dns_scope_gates gate
                    WHERE gate.workspace_id=operation_plans.workspace_id
                      AND gate.parent_plan_id=operation_plans.plan_id)
               AND (SELECT count(*) FROM operation_plan_items i
                    WHERE i.workspace_id=operation_plans.workspace_id AND i.plan_id=operation_plans.plan_id)
                 = (SELECT count(*) FROM sellerhub_dns_verification_targets t JOIN operation_plans child
                      ON child.workspace_id=t.workspace_id AND child.plan_id=t.plan_id
                     WHERE t.workspace_id=operation_plans.workspace_id
                       AND t.parent_plan_id=operation_plans.plan_id AND child.phase='executing')",
            params![workspace, id],
        )
        .map_err(storage)?;
        if released == 1 {
            tx.execute(
                "DELETE FROM sellerhub_create_dns_scope_gates
                 WHERE workspace_id=?1 AND parent_plan_id=(SELECT parent_plan_id
                   FROM sellerhub_dns_verification_targets WHERE workspace_id=?1 AND plan_id=?2)",
                params![workspace, id],
            )
            .map_err(storage)?;
            tx.execute(
                "UPDATE operations SET phase='running',started_at=COALESCE(started_at,?2)
                 WHERE workspace_id=?1 AND plan_id=(SELECT parent_plan_id FROM sellerhub_dns_verification_targets WHERE workspace_id=?1 AND plan_id=?3)
                   AND phase='queued'",
                params![workspace, at, id],
            )
            .map_err(storage)?;
        }
        let _guard = guard(&plan.expires)?;
        tx.commit().map_err(storage)?;
        Ok(operation)
    }
}

impl BusinessDatabase {
    pub(crate) fn close_stale_sellerhub_dns_scope<G>(
        &mut self,
        context: &Context,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<bool> {
        let workspace = &self.workspace_id;
        if context.workspace_id != *workspace {
            return Err(MutationStale);
        }
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let target = {
            let mut query = tx.prepare(
                "SELECT p.plan_id,o.operation_id,d.target_json
                  FROM sellerhub_dns_verification_targets d JOIN operation_plans p USING(workspace_id,plan_id)
                  JOIN operations o USING(workspace_id,plan_id)
                 WHERE d.workspace_id=?1 AND p.phase='executing' AND o.phase='running'
                   AND EXISTS(SELECT 1 FROM operation_attempts a WHERE a.workspace_id=o.workspace_id
                       AND a.operation_id=o.operation_id AND a.status='queued')
                 ORDER BY o.requested_at,o.operation_id",
            ).map_err(storage)?;
            let mut rows = query.query(params![workspace]).map_err(storage)?;
            let mut stale = None;
            while let Some(row) = rows.next().map_err(storage)? {
                let wire: String = row.get(2).map_err(storage)?;
                let target: SellerHubDnsTarget =
                    serde_json::from_str(&wire).map_err(|_| StorageRejected)?;
                // Intermediate seller read failures don't change the original listing identity.
                match current_target(
                    &tx,
                    workspace,
                    &target.parent_plan,
                    &target.domain,
                    ParentRequirement::CurrentScope,
                ) {
                    Ok(current) if current == target => {}
                    Ok(_) | Err(MutationStale) => {
                        stale = Some((
                            row.get::<_, String>(0).map_err(storage)?,
                            row.get::<_, String>(1).map_err(storage)?,
                        ));
                        break;
                    }
                    Err(error) => return Err(error),
                }
            }
            stale
        };
        let Some((plan, operation)) = target else {
            return Ok(false);
        };
        let at = &context.occurred_at;
        let sequence = next_sequence(&tx, at)?;
        cancel_queued_dns(&tx, workspace, &operation, "scope_changed", at)?;
        close_completed_plan(&tx, workspace, &plan, &operation, sequence, at)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(true)
    }

    pub(crate) fn next_sellerhub_dns_work(
        &self,
        context: &Context,
        may_write: bool,
    ) -> Result<Option<SellerHubDnsWork>> {
        if context.workspace_id != self.workspace_id {
            return Err(MutationStale);
        }
        let db = self.store.raw_connection();
        let workspace = &self.workspace_id;
        execution_evidence::require_no_barrier(db, workspace)?;
        let authority = json(&ApprovalAuthority::from(context))?;
        let mut statement = db.prepare(
            "SELECT a.plan_id,a.operation_id,a.item_id,a.request_digest,a.status,a.retry_after
               FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
               JOIN sellerhub_dns_verification_targets d USING(workspace_id,plan_id)
               JOIN operation_plans p USING(workspace_id,plan_id)
               JOIN operation_plan_items i USING(workspace_id,plan_id,item_id)
              WHERE a.workspace_id=?1 AND a.attempt_number=1 AND o.phase='running' AND p.phase='executing'
                AND ((a.status IN ('running','waiting_remote')) OR
                     (a.status='queued' AND ?2 AND d.approval_authority_json=?3))
                AND (a.retry_after IS NULL OR a.retry_after<=?4)
              ORDER BY a.status='queued',o.requested_at,o.operation_id,i.ordinal",
        ).map_err(storage)?;
        let mut rows = statement
            .query(params![
                workspace,
                may_write,
                authority,
                context.occurred_at
            ])
            .map_err(storage)?;
        while let Some(row) = rows.next().map_err(storage)? {
            let plan = row.get::<_, String>(0).map_err(storage)?;
            let item = row.get::<_, String>(2).map_err(storage)?;
            let frozen = load_plan(db, workspace, &plan)?;
            let record = frozen
                .records
                .iter()
                .find(|(id, _)| id == &item)
                .ok_or(StorageRejected)?
                .1
                .clone();
            let work = SellerHubDnsWork {
                target: frozen.target,
                record,
                approved_records: frozen.records.into_iter().map(|(_, entry)| entry).collect(),
                plan,
                operation: row.get(1).map_err(storage)?,
                item,
                request: row.get(3).map_err(storage)?,
                status: row.get(4).map_err(storage)?,
                retry_after: row.get(5).map_err(storage)?,
            };
            match check_work(db, workspace, &work, context, false) {
                Ok(()) => return Ok(Some(work)),
                // Retain the original attempt while its listing or credential is inaccessible.
                // A stale row never prevents another independent listing from progressing.
                Err(MutationStale) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    }

    pub(crate) fn check_sellerhub_dns_work(
        &self,
        work: &SellerHubDnsWork,
        context: &Context,
    ) -> Result<()> {
        check_work(
            self.store.raw_connection(),
            &self.workspace_id,
            work,
            context,
            false,
        )
    }

    pub(crate) fn check_sellerhub_dns_dispatch(
        &self,
        claim: &SellerHubDnsClaim,
        context: &Context,
    ) -> Result<()> {
        check_work(
            self.store.raw_connection(),
            &self.workspace_id,
            claim.work(),
            context,
            true,
        )
    }

    pub(crate) fn claim_sellerhub_dns<G>(
        &mut self,
        mut work: SellerHubDnsWork,
        context: &Context,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<SellerHubDnsClaim> {
        if work.is_reconciliation() {
            return Err(MutationStale);
        }
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        check_work(&tx, workspace, &work, context, false)?;
        marketplace_approval::record_claim(
            PURPOSE,
            &tx,
            context,
            &work.operation,
            &work.plan,
            &work.item,
            &work.request,
            signer,
        )?;
        let count = tx.execute(
            "UPDATE operation_attempts SET status='running',started_at=?5,retry_after=NULL,error_code=NULL
             WHERE workspace_id=?1 AND operation_id=?2 AND plan_id=?3 AND item_id=?4 AND attempt_number=1 AND status='queued'",
            params![workspace,work.operation,work.plan,work.item,context.occurred_at],
        ).map_err(storage)?;
        if count != 1 {
            return Err(MutationStale);
        }
        next_sequence(&tx, &context.occurred_at)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        "running".clone_into(&mut work.status);
        work.retry_after = None;
        Ok(SellerHubDnsClaim(work))
    }

    #[expect(
        clippy::too_many_lines,
        reason = "signed observation, attempt transition and result commit share one transaction"
    )]
    pub(crate) fn settle_sellerhub_dns<G>(
        &mut self,
        work: &SellerHubDnsWork,
        observation: SellerHubDnsObservation,
        context: &Context,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let workspace = &self.workspace_id;
        let at = &context.occurred_at;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        check_work(&tx, workspace, work, context, false)?;
        let (status, outcome, reason, retry) = match (work.is_reconciliation(), observation) {
            (_, SellerHubDnsObservation::Present) => (
                "succeeded",
                "succeeded",
                "matching_dns_configuration",
                false,
            ),
            (false, SellerHubDnsObservation::DelegationMismatch) => {
                ("failed_final", "failed_final", "delegation_mismatch", false)
            }
            (false, SellerHubDnsObservation::Unavailable) => (
                "queued",
                "waiting_remote",
                "dns_preflight_unavailable",
                true,
            ),
            (false, SellerHubDnsObservation::OptionsChanged) => (
                "failed_final",
                "failed_final",
                "verification_option_changed",
                false,
            ),
            (false, SellerHubDnsObservation::Missing) => return Err(MutationStale),
            (true, SellerHubDnsObservation::DelegationMismatch) => (
                "waiting_remote",
                "waiting_remote",
                "delegation_mismatch",
                true,
            ),
            (
                true,
                SellerHubDnsObservation::Missing
                | SellerHubDnsObservation::Unavailable
                | SellerHubDnsObservation::OptionsChanged,
            ) => (
                "waiting_remote",
                "waiting_remote",
                "dispatch_outcome_unknown",
                true,
            ),
        };
        let audit = match (work.is_reconciliation(), observation) {
            (true, observation) => {
                let outcome = match observation {
                    SellerHubDnsObservation::Present => ReconciliationOutcome::Matched,
                    SellerHubDnsObservation::Missing => ReconciliationOutcome::Different,
                    SellerHubDnsObservation::Unavailable
                    | SellerHubDnsObservation::DelegationMismatch
                    | SellerHubDnsObservation::OptionsChanged => ReconciliationOutcome::ReadFailed,
                };
                Some(marketplace_approval::record_reconciliation(
                    PURPOSE,
                    &tx,
                    context,
                    &work.operation,
                    &work.item,
                    &work.request,
                    outcome,
                    signer,
                )?)
            }
            (
                false,
                SellerHubDnsObservation::Present
                | SellerHubDnsObservation::DelegationMismatch
                | SellerHubDnsObservation::OptionsChanged,
            ) => {
                let refusal = match observation {
                    SellerHubDnsObservation::Present => "already_present",
                    SellerHubDnsObservation::OptionsChanged => "precondition_changed",
                    _ => "delegation_mismatch",
                };
                Some(marketplace_approval::record_preflight_refusal(
                    PURPOSE,
                    &tx,
                    context,
                    &work.operation,
                    &work.plan,
                    &work.item,
                    &work.request,
                    refusal,
                    signer,
                )?)
            }
            (false, _) => None,
        };
        let retry_after = retry.then(|| expiry(&tx, at, "+60 seconds")).transpose()?;
        let finished = if retry { None } else { Some(at) };
        tx.execute(
            "UPDATE operation_attempts SET status=?5,
                started_at=CASE WHEN ?5='queued' THEN NULL ELSE coalesce(started_at,?6) END,
                completed_at=CASE WHEN ?7 IS NULL THEN NULL ELSE max(coalesce(started_at,?6),?7) END,
                retry_after=?8,error_code=?9
             WHERE workspace_id=?1 AND operation_id=?2 AND plan_id=?3 AND item_id=?4 AND attempt_number=1",
            params![workspace,work.operation,work.plan,work.item,status,at,finished,retry_after,reason],
        ).map_err(storage)?;
        if let Some((audit_id, evidence)) = audit {
            tx.execute(
                "INSERT INTO operation_results(workspace_id,operation_id,plan_id,item_id,attempt_number,result_version,
                    outcome,result_json,evidence_digest,observed_at)
                 SELECT ?1,?2,?3,?4,1,coalesce(max(result_version),0)+1,?5,
                    json_object('schemaVersion',1,'reason',?6,'auditEventId',?7),?8,?9
                   FROM operation_results WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?4",
                params![workspace,work.operation,work.plan,work.item,outcome,reason,audit_id,evidence,at],
            ).map_err(storage)?;
        }
        let sequence = next_sequence(&tx, at)?;
        close_completed_plan(&tx, workspace, &work.plan, &work.operation, sequence, at)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }
}

fn original_dns_scope_available(
    tx: &Connection,
    workspace: &str,
    target: &SellerHubDnsTarget,
) -> Result<bool> {
    match current_target(
        tx,
        workspace,
        &target.parent_plan,
        &target.domain,
        ParentRequirement::OriginalClaim,
    ) {
        Ok(mut current) => {
            // A local rename doesn't change the provider resource or its credential.
            current
                .dns_connection_label
                .clone_from(&target.dns_connection_label);
            Ok(current == *target)
        }
        Err(MutationStale) => Ok(false),
        Err(error) => Err(error),
    }
}

fn check_work(
    tx: &Connection,
    workspace: &str,
    work: &SellerHubDnsWork,
    context: &Context,
    dispatch: bool,
) -> Result<()> {
    if context.workspace_id != workspace {
        return Err(MutationStale);
    }
    execution_evidence::require_no_barrier(tx, workspace)?;
    let needs_write = dispatch || !work.is_reconciliation();
    let plan = load_plan(tx, workspace, &work.plan)?;
    let scope_current = if needs_write {
        current_target(
            tx,
            workspace,
            &work.target.parent_plan,
            &work.target.domain,
            ParentRequirement::AwaitingVerification,
        )? == work.target
    } else {
        original_dns_scope_available(tx, workspace, &work.target)?
    };
    if plan.phase != "executing"
        || work.target != plan.target
        || !plan
            .records
            .iter()
            .any(|(id, record)| id == &work.item && record == &work.record)
        || item_request(workspace, &work.plan, &work.item, &work.record)? != work.request
        || (needs_write && plan.authority != Some(ApprovalAuthority::from(context)))
        || !scope_current
    {
        return Err(MutationStale);
    }
    let present:bool=tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
            WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
              AND a.attempt_number=1 AND a.status=?5 AND a.request_digest=?6 AND a.retry_after IS ?7 AND o.phase='running')",
        params![workspace,work.operation,work.plan,work.item,work.status,work.request,work.retry_after], |r| r.get(0),
    ).map_err(storage)?;
    if !present {
        return Err(MutationStale);
    }
    Ok(())
}

fn close_completed_plan(
    tx: &Connection,
    workspace: &str,
    plan: &str,
    operation: &str,
    sequence: i64,
    at: &str,
) -> Result<()> {
    let plan_result:Option<String>=tx.query_row(
        "SELECT CASE WHEN count(*)=0 OR sum(status NOT IN ('succeeded','failed_final','cancelled'))>0 THEN NULL
                     WHEN sum(status='cancelled')=count(*) THEN 'cancelled'
                     WHEN sum(status!='succeeded')>0 THEN 'partially_failed' ELSE 'completed' END
           FROM operation_attempts WHERE workspace_id=?1 AND operation_id=?2",
        params![workspace,operation], |r| r.get(0),
    ).map_err(storage)?;
    if let Some(phase) = plan_result {
        tx.execute("UPDATE operations SET phase=?3,completed_at=max(started_at,?4),local_commit_sequence=?5
                     WHERE workspace_id=?1 AND operation_id=?2",
            params![workspace,operation,phase,at,sequence]).map_err(storage)?;
        tx.execute("UPDATE operation_plans SET phase='completed',local_commit_sequence=?3 WHERE workspace_id=?1 AND plan_id=?2",
            params![workspace,plan,sequence]).map_err(storage)?;
    }
    Ok(())
}

fn cancel_queued_dns(
    tx: &Connection,
    workspace: &str,
    operation: &str,
    reason: &str,
    at: &str,
) -> Result<()> {
    tx.execute(
        "UPDATE operation_attempts SET status='cancelled',started_at=?4,completed_at=?4,
            retry_after=NULL,error_code=?3
         WHERE workspace_id=?1 AND operation_id=?2 AND status='queued'",
        params![workspace, operation, reason, at],
    )
    .map_err(storage)?;
    Ok(())
}

/// Publishing can be confirmed independently of DNS. A real claim still needs readback.
pub(super) fn cancel_after_listing_verified(
    tx: &Connection,
    workspace: &str,
    parent_operation: &str,
    parent_item: &str,
    sequence: i64,
    at: &str,
) -> Result<()> {
    let target = tx.query_row(
        "SELECT p.plan_id,o.operation_id
         FROM sellerhub_dns_verification_targets d JOIN operation_plans p USING(workspace_id,plan_id)
         JOIN operations o USING(workspace_id,plan_id)
         WHERE d.workspace_id=?1 AND d.parent_operation_id=?2 AND d.parent_item_id=?3
           AND p.phase='executing' AND o.phase='running'",
        params![workspace,parent_operation,parent_item],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    ).optional().map_err(storage)?;
    let Some((plan, operation)) = target else {
        return Ok(());
    };
    cancel_queued_dns(tx, workspace, &operation, "listing_verified", at)?;
    close_completed_plan(tx, workspace, &plan, &operation, sequence, at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        DesktopSellerHubCreateApproveRequest, DesktopSellerHubCreateStatusRequest,
        LocalDatabaseKey, SellerHubCreateReadback,
        active_workspace::business::spaceship_sellerhub::{
            DesktopSellerHubListingFact, DesktopSellerHubListingState, SellerHubInventoryCommit,
        },
    };
    use serde_json::json;

    const AT: &str = "2026-11-20T00:00:00Z";
    const DOMAIN: &str = "example.test";
    const WORKSPACE: &str = "workspace-local";

    fn pending_listing(db: &mut BusinessDatabase, context: &Context) -> String {
        let admission = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let connection = db
            .prepare_sellerhub_connection("SellerHub", AT, admission, || Ok(()))
            .unwrap();
        let fact = DesktopSellerHubListingFact {
            domain: DOMAIN.to_owned(),
            state: DesktopSellerHubListingState::Verifying,
            enabled_bin_price_usd: None,
        };
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &connection,
                listings: &[fact],
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let refresh = db
            .queue_sellerhub_scan(&connection.connection_id, admission, || Ok(()))
            .unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &refresh,
                listings: &[],
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let input = serde_json::from_value(json!({
            "schemaVersion":1, "connectionId":connection.connection_id,
            "items":[{"domain":DOMAIN,"priceCents":25000}],
        }))
        .unwrap();
        let plan = db
            .preview_sellerhub_create(&input, AT, AT, || Ok(()))
            .unwrap();
        let approval = DesktopSellerHubCreateApproveRequest {
            schema_version: 1,
            plan_id: plan.plan_id,
            plan_hash: plan.plan_hash,
        };
        let (_, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        db.approve_sellerhub_create(&approval, AT, context, &mut signer, |_| Ok(()))
            .unwrap();
        let work = db
            .next_sellerhub_create_work(true, context)
            .unwrap()
            .unwrap();
        db.claim_sellerhub_create(&work, &[], AT, context, &mut signer, || Ok(()))
            .unwrap();
        let read = db
            .next_sellerhub_create_work(false, context)
            .unwrap()
            .unwrap();
        db.settle_sellerhub_create_observation(
            &read,
            SellerHubCreateReadback::OwnershipPending,
            None,
            AT,
            context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        approval.plan_id
    }

    fn queued_listing(db: &mut BusinessDatabase, context: &Context) -> String {
        let admission = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let connection = db
            .prepare_sellerhub_connection("SellerHub", AT, admission, || Ok(()))
            .unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &connection,
                listings: &[DesktopSellerHubListingFact {
                    domain: DOMAIN.to_owned(),
                    state: DesktopSellerHubListingState::Verifying,
                    enabled_bin_price_usd: None,
                }],
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let refresh = db
            .queue_sellerhub_scan(&connection.connection_id, admission, || Ok(()))
            .unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &refresh,
                listings: &[],
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        db.seed_verified_cloudflare_binding_for_test(DOMAIN);
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();
        let input = serde_json::from_value(json!({
            "schemaVersion":1, "connectionId":connection.connection_id,
            "items":[{"domain":DOMAIN,"priceCents":25000}],
        }))
        .unwrap();
        let plan = db
            .preview_sellerhub_create(&input, AT, AT, || Ok(()))
            .unwrap();
        let approval = DesktopSellerHubCreateApproveRequest {
            schema_version: 1,
            plan_id: plan.plan_id,
            plan_hash: plan.plan_hash,
        };
        let (_, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        db.approve_sellerhub_create(&approval, AT, context, &mut signer, |_| Ok(()))
            .unwrap();
        approval.plan_id
    }

    #[test]
    fn dns_scope_can_be_previewed_while_the_parent_create_is_still_queued() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("queued-dns.db");
        let key = LocalDatabaseKey::from_bytes([0x71; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (context, _) = execution_evidence::test_context(WORKSPACE, AT);
        let parent = queued_listing(&mut db, &context);
        let (_, detail) = db
            .read_sellerhub_create_status(
                &DesktopSellerHubCreateStatusRequest {
                    schema_version: 1,
                    plan_id: Some(parent.clone()),
                },
                AT,
            )
            .unwrap();
        assert_eq!(detail.unwrap().phase, "awaiting_dns_scope");
        let gate: bool = db
            .store
            .raw_connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sellerhub_create_dns_scope_gates WHERE parent_plan_id=?1)",
                [&parent],
                |row| row.get(0),
            )
            .unwrap();
        assert!(gate);
        assert!(db.sellerhub_dns_target(&parent, DOMAIN).is_ok());
    }

    #[test]
    fn approving_the_dns_scope_releases_the_parent_creation_once() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("queued-dns-release.db");
        let key = LocalDatabaseKey::from_bytes([0x72; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let parent = queued_listing(&mut db, &context);
        let target = db.sellerhub_dns_target(&parent, DOMAIN).unwrap();
        let dns = db
            .preview_sellerhub_dns(
                &target,
                &[SellerHubDnsRecord {
                    owner: "_ownership.example.test".to_owned(),
                    digest: "a".repeat(64),
                }],
                &context,
                || Ok(()),
            )
            .unwrap();
        db.approve_sellerhub_dns(
            &SellerHubDnsApproveRequest {
                schema_version: 1,
                plan_id: dns.plan_id,
                plan_hash: dns.plan_hash,
            },
            &context,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let phase: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT phase FROM operation_plans WHERE plan_id=?1",
                [&parent],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(phase, "executing");
        let gate: bool = db
            .store
            .raw_connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sellerhub_create_dns_scope_gates WHERE parent_plan_id=?1)",
                [&parent],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!gate);
        let parent_work = db
            .next_sellerhub_create_work(true, &context)
            .unwrap()
            .unwrap();
        assert_eq!(parent_work.domain(), DOMAIN);
    }

    #[test]
    fn an_expired_parent_dns_gate_cannot_be_approved_or_released() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("expired-dns-gate.db");
        let key = LocalDatabaseKey::from_bytes([0x73; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (mut context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let parent = queued_listing(&mut db, &context);
        let (_, detail) = db
            .read_sellerhub_create_status(
                &DesktopSellerHubCreateStatusRequest {
                    schema_version: 1,
                    plan_id: Some(parent.clone()),
                },
                "2026-11-20T00:16:00Z",
            )
            .unwrap();
        assert_eq!(detail.unwrap().phase, "expired");
        context.occurred_at = "2026-11-20T00:16:00Z".to_owned();
        let target = db.sellerhub_dns_target(&parent, DOMAIN).unwrap();
        let dns = db
            .preview_sellerhub_dns(
                &target,
                &[SellerHubDnsRecord {
                    owner: "_expired.example.test".to_owned(),
                    digest: "a".repeat(64),
                }],
                &context,
                || Ok(()),
            )
            .unwrap();
        assert!(matches!(
            db.approve_sellerhub_dns(
                &SellerHubDnsApproveRequest {
                    schema_version: 1,
                    plan_id: dns.plan_id,
                    plan_hash: dns.plan_hash,
                },
                &context,
                &mut signer,
                |_| Ok(()),
            ),
            Err(MutationStale)
        ));
        assert!(
            db.next_sellerhub_create_work(true, &context)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "exercises the exact SQLCipher reopen boundary and the original listing"
    )]
    fn delegation_refusal_and_unknown_dispatch_remain_distinct_after_reopen() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("verification.db");
        let key = LocalDatabaseKey::from_bytes([0x6f; 32]);
        let open = || BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let mut db = open();
        let (context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let parent = pending_listing(&mut db, &context);
        assert!(matches!(
            db.sellerhub_dns_target(&parent, DOMAIN),
            Err(MutationStale)
        ));
        db.seed_verified_cloudflare_binding_for_test(DOMAIN);
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();
        let target = db.sellerhub_dns_target(&parent, DOMAIN).unwrap();
        let records = [
            SellerHubDnsRecord {
                owner: "_first.example.test".to_owned(),
                digest: "a".repeat(64),
            },
            SellerHubDnsRecord {
                owner: "_second.example.test".to_owned(),
                digest: "b".repeat(64),
            },
        ];
        assert!(matches!(
            db.preview_sellerhub_dns(&target, &records, &context, || Err::<(), _>(MutationStale)),
            Err(MutationStale)
        ));
        let plan = db
            .preview_sellerhub_dns(&target, &records, &context, || Ok(()))
            .unwrap();
        assert_eq!(
            db.cloudflare_dns_verification_digests(DOMAIN)
                .unwrap()
                .len(),
            2
        );
        assert!(
            db.cloudflare_dns_verification_digests("other.test")
                .unwrap()
                .is_empty()
        );
        assert!(
            db.next_sellerhub_dns_work(&context, true)
                .unwrap()
                .is_none()
        );
        let approval = SellerHubDnsApproveRequest {
            schema_version: 1,
            plan_id: plan.plan_id,
            plan_hash: plan.plan_hash,
        };
        assert!(matches!(
            db.approve_sellerhub_dns(&approval, &context, &mut signer, |_| Err::<(), _>(
                MutationStale
            )),
            Err(MutationStale)
        ));
        let operation = db
            .approve_sellerhub_dns(&approval, &context, &mut signer, |_| Ok(()))
            .unwrap();
        assert!(
            db.next_sellerhub_dns_work(&context, false)
                .unwrap()
                .is_none()
        );
        let first = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        db.check_sellerhub_dns_work(&first, &context).unwrap();
        assert_eq!(first.record.owner, "_first.example.test");
        db.settle_sellerhub_dns(
            &first,
            SellerHubDnsObservation::DelegationMismatch,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        assert!(matches!(
            db.claim_sellerhub_dns(first, &context, &mut signer, || Ok(())),
            Err(MutationStale)
        ));

        let second = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        assert_eq!(second.record.owner, "_second.example.test");
        let claim = db
            .claim_sellerhub_dns(second, &context, &mut signer, || Ok(()))
            .unwrap();
        db.check_sellerhub_dns_dispatch(&claim, &context).unwrap();
        assert!(db.store.fixture_connection().execute(
            "DELETE FROM sellerhub_dns_verification_targets WHERE workspace_id=?1 AND plan_id=?2",
            params![WORKSPACE,approval.plan_id],
        ).is_err());
        assert!(
            db.store
                .fixture_connection()
                .execute(
                    "UPDATE operation_attempts SET status='queued',started_at=NULL
             WHERE workspace_id=?1 AND operation_id=?2 AND status='running'",
                    params![WORKSPACE, operation],
                )
                .is_err()
        );
        drop(db);

        let mut db = open();
        let mut observer = context.clone();
        observer.active_lease_epoch += 1;
        let read = db
            .next_sellerhub_dns_work(&observer, false)
            .unwrap()
            .unwrap();
        assert!(read.is_reconciliation());
        assert!(matches!(
            db.check_sellerhub_dns_dispatch(&claim, &observer),
            Err(MutationStale)
        ));
        assert!(matches!(
            db.claim_sellerhub_dns(read, &observer, &mut signer, || Ok(())),
            Err(MutationStale)
        ));
        let read = db
            .next_sellerhub_dns_work(&observer, false)
            .unwrap()
            .unwrap();
        db.settle_sellerhub_dns(
            &read,
            SellerHubDnsObservation::Missing,
            &observer,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        drop(db);

        let mut db = open();
        assert!(
            db.next_sellerhub_dns_work(&observer, true)
                .unwrap()
                .is_none()
        );
        observer.occurred_at = "2026-11-20T00:01:00Z".to_owned();
        let retry = db
            .next_sellerhub_dns_work(&observer, false)
            .unwrap()
            .unwrap();
        assert!(retry.is_reconciliation());
        db.settle_sellerhub_dns(
            &retry,
            SellerHubDnsObservation::Unavailable,
            &observer,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        observer.occurred_at = "2026-11-20T00:02:00Z".to_owned();
        let retry = db
            .next_sellerhub_dns_work(&observer, false)
            .unwrap()
            .unwrap();
        db.settle_sellerhub_dns(
            &retry,
            SellerHubDnsObservation::Present,
            &observer,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        assert!(
            db.next_sellerhub_dns_work(&context, true)
                .unwrap()
                .is_none()
        );
        let status: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT phase FROM operations WHERE workspace_id=?1 AND operation_id=?2",
                params![WORKSPACE, operation],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(status, "partially_failed");
        assert!(db.sellerhub_dns_target(&parent, DOMAIN).is_ok());
    }

    #[test]
    fn stale_first_sellerhub_connection_does_not_block_an_independent_approval() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("verification.db");
        let key = LocalDatabaseKey::from_bytes([0x6e; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (mut context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let first = pending_listing(&mut db, &context);
        let second = pending_listing(&mut db, &context);
        db.seed_verified_cloudflare_binding_for_test(DOMAIN);
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();
        let mut save = |db: &mut BusinessDatabase, parent: &str, context: &Context| {
            let target = db.sellerhub_dns_target(parent, DOMAIN).unwrap();
            let record = SellerHubDnsRecord {
                owner: DOMAIN.to_owned(),
                digest: "a".repeat(64),
            };
            let preview = db
                .preview_sellerhub_dns(&target, &[record], context, || Ok(()))
                .unwrap();
            let approval = SellerHubDnsApproveRequest {
                schema_version: 1,
                plan_id: preview.plan_id,
                plan_hash: preview.plan_hash,
            };
            db.approve_sellerhub_dns(&approval, context, &mut signer, |_| Ok(()))
                .unwrap();
            target
        };
        let target = save(&mut db, &first, &context);
        context.occurred_at = "2026-11-20T00:00:01Z".to_owned();
        save(&mut db, &second, &context);
        let selected = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        assert_eq!(selected.target.parent_plan, first);
        let connection = db
            .sellerhub_connection(&target.sellerhub_connection)
            .unwrap();
        db.revoke_sellerhub_connection(&connection, &context.occurred_at, || Ok(()))
            .unwrap();
        assert!(matches!(
            db.claim_sellerhub_dns(selected, &context, &mut signer, || Ok(())),
            Err(MutationStale)
        ));
        let first_status = SellerHubDnsRequest {
            schema_version: 1,
            parent_plan_id: first.clone(),
            domain: DOMAIN.to_owned(),
        };
        assert!(matches!(
            db.close_stale_sellerhub_dns_scope(&context, || Err::<(), _>(MutationStale)),
            Err(MutationStale)
        ));
        let before = db
            .read_sellerhub_dns_progress(&first_status, AT)
            .unwrap()
            .unwrap();
        assert_eq!(before.records[0].state, "queued");
        assert!(
            db.close_stale_sellerhub_dns_scope(&context, || Ok(()))
                .unwrap()
        );
        let after = db
            .read_sellerhub_dns_progress(&first_status, AT)
            .unwrap()
            .unwrap();
        assert_eq!(after.phase, "completed");
        assert_eq!(after.records[0].reason.as_deref(), Some("scope_changed"));
        let selected = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        assert_eq!(selected.target.parent_plan, second);
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "covers claimed and unsent siblings across listing confirmation and credential loss"
    )]
    fn listing_verification_cancels_only_unsent_dns_and_keeps_claim_available_for_readback() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("verification.db");
        let key = LocalDatabaseKey::from_bytes([0x70; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (mut context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let parent = pending_listing(&mut db, &context);
        db.seed_verified_cloudflare_binding_for_test(DOMAIN);
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();
        let target = db.sellerhub_dns_target(&parent, DOMAIN).unwrap();
        let records =
            ["_first.example.test", "_second.example.test"].map(|owner| SellerHubDnsRecord {
                owner: owner.to_owned(),
                digest: "a".repeat(64),
            });
        let plan = db
            .preview_sellerhub_dns(&target, &records, &context, || Ok(()))
            .unwrap();
        db.approve_sellerhub_dns(
            &SellerHubDnsApproveRequest {
                schema_version: 1,
                plan_id: plan.plan_id,
                plan_hash: plan.plan_hash,
            },
            &context,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let dispatch = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        db.claim_sellerhub_dns(dispatch, &context, &mut signer, || Ok(()))
            .unwrap();
        context.occurred_at = "2026-11-20T00:01:00Z".to_owned();
        let read = db
            .next_sellerhub_create_work(false, &context)
            .unwrap()
            .unwrap();
        db.settle_sellerhub_create_observation(
            &read,
            SellerHubCreateReadback::Published,
            None,
            &context.occurred_at,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let connection = db
            .sellerhub_connection(&target.sellerhub_connection)
            .unwrap();
        db.revoke_sellerhub_connection(&connection, &context.occurred_at, || Ok(()))
            .unwrap();
        let request = SellerHubDnsRequest {
            schema_version: 1,
            parent_plan_id: parent,
            domain: DOMAIN.to_owned(),
        };
        let after = db
            .read_sellerhub_dns_progress(&request, &context.occurred_at)
            .unwrap()
            .unwrap();
        assert_eq!(after.phase, "executing");
        assert_eq!(after.records[0].state, "running");
        assert_eq!(after.records[1].reason.as_deref(), Some("listing_verified"));

        db.store
            .fixture_connection()
            .execute_batch("SAVEPOINT detach_dns")
            .unwrap();
        db.store.fixture_connection().execute(
            "UPDATE domain_asset_provider_bindings SET validation_status='detached',verified_at=NULL
             WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone'",
            params![WORKSPACE, DOMAIN],
        ).unwrap();
        let paused = db
            .read_sellerhub_dns_progress(&request, &context.occurred_at)
            .unwrap()
            .unwrap();
        assert_eq!(paused.phase, "paused");
        assert!(
            db.next_sellerhub_dns_work(&context, false)
                .unwrap()
                .is_none()
        );
        db.store
            .fixture_connection()
            .execute_batch("ROLLBACK TO detach_dns; RELEASE detach_dns")
            .unwrap();

        let claimed = db
            .next_sellerhub_dns_work(&context, false)
            .unwrap()
            .unwrap();
        assert!(claimed.is_reconciliation());
        db.settle_sellerhub_dns(
            &claimed,
            SellerHubDnsObservation::Present,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let final_result = db
            .read_sellerhub_dns_progress(&request, &context.occurred_at)
            .unwrap()
            .unwrap();
        assert_eq!(final_result.phase, "completed");
        assert_eq!(final_result.records[0].state, "succeeded");
        assert!(
            db.next_sellerhub_dns_work(&context, true)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn changed_option_and_superseded_lease_require_fresh_consent_without_dispatch() {
        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("verification.db");
        let key = LocalDatabaseKey::from_bytes([0x6d; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (mut context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let parent_plan_id = pending_listing(&mut db, &context);
        db.seed_verified_cloudflare_binding_for_test(DOMAIN);
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();
        let target = db.sellerhub_dns_target(&parent_plan_id, DOMAIN).unwrap();
        let request = SellerHubDnsRequest {
            schema_version: 1,
            parent_plan_id,
            domain: DOMAIN.to_owned(),
        };
        let make = |db: &mut BusinessDatabase, context: &Context, digest: &str| {
            let record = SellerHubDnsRecord {
                owner: DOMAIN.to_owned(),
                digest: digest.repeat(64),
            };
            let plan = db
                .preview_sellerhub_dns(&target, &[record], context, || Ok(()))
                .unwrap();
            SellerHubDnsApproveRequest {
                schema_version: 1,
                plan_id: plan.plan_id,
                plan_hash: plan.plan_hash,
            }
        };
        let first = make(&mut db, &context, "a");
        db.approve_sellerhub_dns(&first, &context, &mut signer, |_| Ok(()))
            .unwrap();
        assert!(!db.can_prepare_sellerhub_dns(&request, &context).unwrap());
        let work = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        db.settle_sellerhub_dns(
            &work,
            SellerHubDnsObservation::OptionsChanged,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        assert!(db.can_prepare_sellerhub_dns(&request, &context).unwrap());
        let replacement = make(&mut db, &context, "b");
        let old_operation = db
            .approve_sellerhub_dns(&replacement, &context, &mut signer, |_| Ok(()))
            .unwrap();
        let old_work = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();

        context.active_lease_epoch += 1;
        context.occurred_at = "2026-11-20T00:00:01Z".to_owned();
        assert!(
            db.next_sellerhub_dns_work(&context, true)
                .unwrap()
                .is_none()
        );
        assert!(db.can_prepare_sellerhub_dns(&request, &context).unwrap());
        let next = make(&mut db, &context, "b");
        db.approve_sellerhub_dns(&next, &context, &mut signer, |_| Ok(()))
            .unwrap();
        assert!(matches!(
            db.claim_sellerhub_dns(old_work, &context, &mut signer, || Ok(())),
            Err(MutationStale)
        ));
        let current = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        assert_eq!(current.plan, next.plan_id);
        let db = db.store.raw_connection();
        let old_state: String = db
            .query_row(
                "SELECT status FROM operation_attempts WHERE operation_id=?1",
                [&old_operation],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(old_state, "cancelled");
        let claims:i64=db.query_row("SELECT count(*) FROM device_execution_fact_outbox WHERE
            json_extract(envelope_json,'$.eventType')='sellerhub_dns_verification_dispatch_claimed'",[],|row|row.get(0)).unwrap();
        assert_eq!(claims, 0);
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "exercises unified Cloudflare account SellerHub create gate, TXT verification lifecycle, and revocation"
    )]
    fn unified_cloudflare_account_gates_sellerhub_create_and_completes_dns_verification() {
        use crate::active_workspace::business::{
            CloudflareAccountRoles, DesktopCloudflareAccountZone,
            cloudflare_registrar_account::CloudflareAccountDnsCommit, random_id,
        };

        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("unified-cf-sellerhub.db");
        let key = LocalDatabaseKey::from_bytes([0x79; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let admission = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let scope_digest = "d".repeat(64);
        let zone_digest = "e".repeat(64);
        let cf_conn_id = random_id().unwrap();
        let cf_inc_id = random_id().unwrap();
        let cf_slot = db
            .prepare_cloudflare_account_with_ids(
                &cf_conn_id,
                &cf_inc_id,
                "Unified Cloudflare",
                CloudflareAccountRoles {
                    registrar: false,
                    dns: true,
                },
                admission.0,
                admission.1,
                AT,
                || Ok(()),
            )
            .unwrap();
        let zone_write = |status: &str| {
            vec![DesktopCloudflareAccountZone {
                zone_digest: zone_digest.clone(),
                zone_name: DOMAIN.to_owned(),
                zone_status: status.to_owned(),
                authoritative_nameservers: vec![
                    "ada.ns.cloudflare.com".to_owned(),
                    "bob.ns.cloudflare.com".to_owned(),
                ],
                records: vec![],
            }]
        };
        db.import_cloudflare_account_dns(
            &CloudflareAccountDnsCommit {
                seed: &cf_slot,
                zones: &zone_write("active"),
                scope_digest: &scope_digest,
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();

        // While the zone binding is still unverified, SellerHub create does NOT open a DNS gate.
        let unverified_binding = db
            .store
            .raw_connection()
            .query_row(
                "SELECT validation_status FROM domain_asset_provider_bindings
                  WHERE workspace_id=?1 AND entity_id=?2 AND resource_kind='zone'",
                params![WORKSPACE, DOMAIN],
                |row| row.get::<_, String>(0),
            )
            .unwrap();
        assert_eq!(unverified_binding, "unverified");
        assert!(
            !crate::active_workspace::business::spaceship_sellerhub_create::verified_cloudflare_zone_exists_for_test(
                db.store.raw_connection(),
                WORKSPACE,
                DOMAIN,
            )
        );

        // Explicitly verifying the unified Cloudflare zone binding enables both create DNS gating and target lookup.
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();
        assert!(
            crate::active_workspace::business::spaceship_sellerhub_create::verified_cloudflare_zone_exists_for_test(
                db.store.raw_connection(),
                WORKSPACE,
                DOMAIN,
            )
        );

        let sh_conn = db
            .prepare_sellerhub_connection("SellerHub", AT, admission, || Ok(()))
            .unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &sh_conn,
                listings: &[DesktopSellerHubListingFact {
                    domain: DOMAIN.to_owned(),
                    state: DesktopSellerHubListingState::Verifying,
                    enabled_bin_price_usd: None,
                }],
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let sh_refresh = db
            .queue_sellerhub_scan(&sh_conn.connection_id, admission, || Ok(()))
            .unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &sh_refresh,
                listings: &[],
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let create_input = serde_json::from_value(json!({
            "schemaVersion":1, "connectionId":sh_conn.connection_id,
            "items":[{"domain":DOMAIN,"priceCents":25000}],
        }))
        .unwrap();
        let create_plan = db
            .preview_sellerhub_create(&create_input, AT, AT, || Ok(()))
            .unwrap();
        db.approve_sellerhub_create(
            &DesktopSellerHubCreateApproveRequest {
                schema_version: 1,
                plan_id: create_plan.plan_id.clone(),
                plan_hash: create_plan.plan_hash,
            },
            AT,
            &context,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let (_, create_detail) = db
            .read_sellerhub_create_status(
                &DesktopSellerHubCreateStatusRequest {
                    schema_version: 1,
                    plan_id: Some(create_plan.plan_id.clone()),
                },
                AT,
            )
            .unwrap();
        assert_eq!(create_detail.unwrap().phase, "awaiting_dns_scope");

        let target = db
            .sellerhub_dns_target(&create_plan.plan_id, DOMAIN)
            .unwrap();
        assert_eq!(target.dns_connection, cf_conn_id);
        assert_eq!(target.dns_incarnation, cf_inc_id);
        assert_eq!(target.scope_digest, scope_digest);
        assert_eq!(target.zone_digest, zone_digest);
        assert_eq!(target.dns_connection_label, "Unified Cloudflare");

        let digest = "f".repeat(64);
        let preview = db
            .preview_sellerhub_dns(
                &target,
                &[SellerHubDnsRecord {
                    owner: format!("_proof.{DOMAIN}"),
                    digest: digest.clone(),
                }],
                &context,
                || Ok(()),
            )
            .unwrap();
        assert_eq!(
            db.cloudflare_dns_verification_digests(DOMAIN).unwrap(),
            std::collections::BTreeSet::from([digest])
        );
        db.approve_sellerhub_dns(
            &SellerHubDnsApproveRequest {
                schema_version: 1,
                plan_id: preview.plan_id,
                plan_hash: preview.plan_hash,
            },
            &context,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        // Approving the DNS child plan released the parent create plan; send parent and record
        // OwnershipPending before claiming and reconciling the TXT dispatch.
        let parent_work = db.next_sellerhub_create_work(true, &context).unwrap().unwrap();
        db.claim_sellerhub_create(&parent_work, &[], AT, &context, &mut signer, || Ok(()))
            .unwrap();
        let parent_readback = db.next_sellerhub_create_work(false, &context).unwrap().unwrap();
        db.settle_sellerhub_create_observation(
            &parent_readback,
            SellerHubCreateReadback::OwnershipPending,
            None,
            AT,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let work = db.next_sellerhub_dns_work(&context, true).unwrap().unwrap();
        let claim = db
            .claim_sellerhub_dns(work, &context, &mut signer, || Ok(()))
            .unwrap();
        db.check_sellerhub_dns_dispatch(&claim, &context).unwrap();

        // A pending zone on the latest DNS scan removes active zone eligibility immediately.
        db.queue_cloudflare_account_dns_scan(&cf_conn_id, admission.0, admission.1, || Ok(()))
            .unwrap();
        let queued_dns = db.cloudflare_registrar_account(&cf_conn_id).unwrap();
        db.import_cloudflare_account_dns(
            &CloudflareAccountDnsCommit {
                seed: &queued_dns,
                zones: &zone_write("pending"),
                scope_digest: &scope_digest,
                device_id: admission.0,
                lease_epoch: admission.1,
                at: "2026-11-20T00:01:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        assert!(matches!(
            db.check_sellerhub_dns_dispatch(&claim, &context),
            Err(MutationStale)
        ));

        // Restoring an active zone on the latest scan allows clean readback and settlement.
        db.queue_cloudflare_account_dns_scan(&cf_conn_id, admission.0, admission.1, || Ok(()))
            .unwrap();
        let queued_dns = db.cloudflare_registrar_account(&cf_conn_id).unwrap();
        db.import_cloudflare_account_dns(
            &CloudflareAccountDnsCommit {
                seed: &queued_dns,
                zones: &zone_write("active"),
                scope_digest: &scope_digest,
                device_id: admission.0,
                lease_epoch: admission.1,
                at: "2026-11-20T00:02:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.check_sellerhub_dns_dispatch(&claim, &context).unwrap();
        let readback = db.next_sellerhub_dns_work(&context, false).unwrap().unwrap();
        assert!(readback.is_reconciliation());
        db.settle_sellerhub_dns(
            &readback,
            SellerHubDnsObservation::Present,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();

        // Revoking the unified Cloudflare account removes verified_cloudflare_zone_exists cleanly.
        let active_cf = db.cloudflare_registrar_account(&cf_conn_id).unwrap();
        db.revoke_cloudflare_registrar_account(&active_cf, "2026-11-20T00:03:00Z", || Ok(()))
            .unwrap();
        assert!(
            !crate::active_workspace::business::spaceship_sellerhub_create::verified_cloudflare_zone_exists_for_test(
                db.store.raw_connection(),
                WORKSPACE,
                DOMAIN,
            )
        );
    }

    #[test]
    fn revoking_unified_cloudflare_account_closes_queued_sellerhub_dns_scope() {
        use crate::active_workspace::business::{
            CloudflareAccountRoles, DesktopCloudflareAccountZone,
            cloudflare_registrar_account::CloudflareAccountDnsCommit, random_id,
        };

        let directory = crate::test_tempdir::tempdir().unwrap();
        let path = directory.path().join("unified-cf-revoke-close.db");
        let key = LocalDatabaseKey::from_bytes([0x7a; 32]);
        let mut db = BusinessDatabase::open(&path, &key, WORKSPACE).unwrap();
        let (context, mut signer) = execution_evidence::test_context(WORKSPACE, AT);
        let admission = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let parent = pending_listing(&mut db, &context);
        let cf_conn_id = random_id().unwrap();
        let cf_inc_id = random_id().unwrap();
        let cf_slot = db
            .prepare_cloudflare_account_with_ids(
                &cf_conn_id,
                &cf_inc_id,
                "Unified Cloudflare",
                CloudflareAccountRoles {
                    registrar: false,
                    dns: true,
                },
                admission.0,
                admission.1,
                AT,
                || Ok(()),
            )
            .unwrap();
        db.import_cloudflare_account_dns(
            &CloudflareAccountDnsCommit {
                seed: &cf_slot,
                zones: &[DesktopCloudflareAccountZone {
                    zone_digest: "e".repeat(64),
                    zone_name: DOMAIN.to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec!["ada.ns.cloudflare.com".to_owned()],
                    records: vec![],
                }],
                scope_digest: &"d".repeat(64),
                device_id: admission.0,
                lease_epoch: admission.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        db.bind_latest_cloudflare_zone(DOMAIN, true, true, AT, || Ok(()))
            .unwrap();

        let target = db.sellerhub_dns_target(&parent, DOMAIN).unwrap();
        let preview = db
            .preview_sellerhub_dns(
                &target,
                &[SellerHubDnsRecord {
                    owner: format!("_proof.{DOMAIN}"),
                    digest: "f".repeat(64),
                }],
                &context,
                || Ok(()),
            )
            .unwrap();
        db.approve_sellerhub_dns(
            &SellerHubDnsApproveRequest {
                schema_version: 1,
                plan_id: preview.plan_id,
                plan_hash: preview.plan_hash,
            },
            &context,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();

        let active_cf = db.cloudflare_registrar_account(&cf_conn_id).unwrap();
        db.revoke_cloudflare_registrar_account(&active_cf, AT, || Ok(()))
            .unwrap();
        assert!(
            db.close_stale_sellerhub_dns_scope(&context, || Ok(()))
                .unwrap()
        );
        assert!(
            db.next_sellerhub_dns_work(&context, true)
                .unwrap()
                .is_none()
        );
    }
}
