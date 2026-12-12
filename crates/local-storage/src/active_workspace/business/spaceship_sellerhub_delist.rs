//! Freeze positive Standard evidence from the current Atom account before any removal.
use super::{
    BusinessDatabase, BusinessDatabaseError,
    afternic::random_id,
    execution_evidence::{
        self, ApprovalTarget, EvidenceSigner, ExecutionEvidenceContext,
        marketplace_approval::{self, ApprovalPurpose},
        require_no_barrier,
    },
    hex_digest, is_uuid_v4,
    spaceship_sellerhub::listing_observation_digest,
    validate_domain_asset_id, validate_sha256_hex, validate_timestamp,
};
use crate::DesktopSellerHubListingState;
use crate::active_workspace::capability_qualification::SPACESHIP_MARKETPLACE_WRITE;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[path = "spaceship_sellerhub_delist_execution.rs"]
mod execution;
pub(crate) use execution::SellerHubDelistWorkSeed;
#[path = "spaceship_sellerhub_delist_read.rs"]
mod read;
pub use read::{DesktopSellerHubDelistStatus, DesktopSellerHubDelistStatusRequest};

const KIND: &str = "sellerhub_delist_listing";
const ACTION: &str = "remove_listing";
const MAX_TARGETS: usize = 500;
type Result<T> = std::result::Result<T, BusinessDatabaseError>;

/// Native-only account observation from the exact domain-details response.
#[derive(Clone)]
pub struct DesktopSellerHubListingObservation {
    pub domain: String,
    pub resource_digest: String,
    pub state: DesktopSellerHubListingState,
}

/// Native keeps an account-wide absence proof separate from an unreadable
/// exact response. Only the former may settle a claimed removal as complete.
pub(crate) enum DesktopSellerHubListingRead {
    Present(DesktopSellerHubListingObservation),
    Absent { domain: String },
    Failed,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSellerHubDelistPreviewRequest {
    pub schema_version: u8,
    pub connection_id: String,
    pub domains: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSellerHubDelistPreview {
    pub schema_version: u8,
    pub connection_id: String,
    pub plan_id: String,
    pub plan_hash: String,
    pub expires_at: String,
    pub domains: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSellerHubDelistApproveRequest {
    pub schema_version: u8,
    pub plan_id: String,
    pub plan_hash: String,
}

#[derive(PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrozenListing {
    item_id: String,
    domain: String,
    connection_id: String,
    connection_incarnation_id: String,
    scan_id: String,
    observation_id: String,
    observation_digest: String,
    resource_binding_digest: String,
    asset_generation: u64,
    binding_generation: u64,
}

impl FrozenListing {
    fn validate(&self) -> Result<()> {
        let rejected = BusinessDatabaseError::StorageRejected;
        validate_domain_asset_id(&self.domain).map_err(|_| rejected)?;
        for id in [
            &self.item_id,
            &self.connection_id,
            &self.connection_incarnation_id,
            &self.scan_id,
            &self.observation_id,
        ] {
            if !is_uuid_v4(id) {
                return Err(rejected);
            }
        }
        for digest in [&self.observation_digest, &self.resource_binding_digest] {
            validate_sha256_hex(digest).map_err(|_| rejected)?;
        }
        if [self.asset_generation, self.binding_generation]
            .into_iter()
            .any(|generation| !(1..=9_007_199_254_740_991).contains(&generation))
        {
            return Err(rejected);
        }
        Ok(())
    }
}

fn hash_plan(
    workspace: &str,
    id: &str,
    at: &str,
    expires: &str,
    targets: &[FrozenListing],
) -> Result<String> {
    let bytes = serde_json::to_vec(&(KIND, 1, workspace, id, at, expires, targets))
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&bytes))
}

struct StoredPlan {
    hash: String,
    expires_at: String,
    phase: String,
    targets: Vec<FrozenListing>,
}

fn read_plan(db: &Connection, workspace: &str, id: &str) -> Result<StoredPlan> {
    let bad = BusinessDatabaseError::StorageRejected;
    if !is_uuid_v4(id) {
        return Err(bad);
    }
    let (hash, at, expires, count, phase): (String, String, String, i64, String) = db
        .query_row(
            "SELECT plan_hash,created_at,expires_at,item_count,phase FROM operation_plans
         WHERE workspace_id=?1 AND plan_id=?2 AND operation_kind=?3 AND risk_level='standard'",
            params![workspace, id, KIND],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(storage)?
        .ok_or(BusinessDatabaseError::MutationStale)?;
    let count = usize::try_from(count).map_err(|_| bad)?;
    if !(1..=MAX_TARGETS).contains(&count) {
        return Err(bad);
    }
    validate_timestamp(Some(at.clone())).map_err(|_| bad)?;
    validate_timestamp(Some(expires.clone())).map_err(|_| bad)?;
    let mut stmt=db.prepare(
        "SELECT item_id,entity_id,connection_id,ordinal,precondition_json,
           capability=?3 AND field_path='listing' AND risk_level='standard'
           AND execution_mode='automatic' AND inclusion_status='included'
           AND old_value_json=json_object('listingState','onSale') AND new_value_json=json_object('action',?5)
         FROM operation_plan_items WHERE workspace_id=?1 AND plan_id=?2 ORDER BY ordinal LIMIT ?4"
    ).map_err(storage)?;
    let limit = i64::try_from(MAX_TARGETS + 1).map_err(|_| bad)?;
    let mut rows = stmt
        .query(params![
            workspace,
            id,
            SPACESHIP_MARKETPLACE_WRITE,
            limit,
            ACTION
        ])
        .map_err(storage)?;
    let mut targets: Vec<FrozenListing> = Vec::with_capacity(count);
    while let Some(row) = rows.next().map_err(storage)? {
        let wire: String = row.get(4).map_err(storage)?;
        if wire.len() > 4096 || !row.get::<_, bool>(5).map_err(storage)? {
            return Err(bad);
        }
        let target: FrozenListing = serde_json::from_str(&wire).map_err(|_| bad)?;
        target.validate()?;
        if row.get::<_, String>(0).map_err(storage)? != target.item_id
            || row.get::<_, String>(1).map_err(storage)? != target.domain
            || row.get::<_, String>(2).map_err(storage)? != target.connection_id
            || row.get::<_, i64>(3).map_err(storage)?
                != i64::try_from(targets.len()).map_err(|_| bad)?
            || targets.last().is_some_and(|prior| {
                prior.domain >= target.domain || prior.connection_id != target.connection_id
            })
        {
            return Err(bad);
        }
        targets.push(target);
    }
    if targets.len() != count || hash_plan(workspace, id, &at, &expires, &targets)? != hash {
        return Err(bad);
    }
    Ok(StoredPlan {
        hash,
        phase,
        expires_at: expires,
        targets,
    })
}

fn read_preview(
    db: &Connection,
    workspace: &str,
    id: &str,
) -> Result<DesktopSellerHubDelistPreview> {
    let plan = read_plan(db, workspace, id)?;
    if plan.phase != "awaiting_approval" {
        return Err(BusinessDatabaseError::MutationStale);
    }
    Ok(DesktopSellerHubDelistPreview {
        schema_version: 1,
        connection_id: plan.targets[0].connection_id.clone(),
        plan_id: id.to_owned(),
        plan_hash: plan.hash,
        expires_at: plan.expires_at,
        domains: plan
            .targets
            .into_iter()
            .map(|target| target.domain)
            .collect(),
    })
}

fn storage(_: rusqlite::Error) -> BusinessDatabaseError {
    BusinessDatabaseError::StorageRejected
}

fn freeze_listing(
    db: &Connection,
    workspace: &str,
    connection: &str,
    domain: &str,
    at: &str,
    item_id: String,
) -> Result<FrozenListing> {
    let (incarnation, scan, observation, digest, resource, asset_generation, binding_generation) = db.query_row(
        "SELECT c.incarnation_id,s.scan_id,m.listing_observation_id,m.provider_version_token,
         m.binding_resource_digest,m.sellerhub_asset_generation,m.binding_generation
         FROM spaceship_sellerhub_connections c JOIN spaceship_sellerhub_scans s USING(workspace_id,connection_id)
         JOIN marketplace_listing_observations_read_facts m ON m.workspace_id=c.workspace_id AND m.binding_connection_id=c.connection_id
           AND m.marketplace_kind='spaceship' AND m.connection_rank=1 AND m.binding_fresh=1 AND m.binding_valid=1
         JOIN domain_assets a ON a.workspace_id=m.workspace_id AND a.entity_id=m.entity_id AND a.entity_generation=m.sellerhub_asset_generation
         JOIN domain_asset_provider_bindings b ON b.workspace_id=m.workspace_id AND b.entity_id=m.entity_id
           AND b.connection_id=s.connection_id AND b.resource_kind='listing' AND b.provider_kind='spaceship'
           AND b.resource_binding_digest=m.binding_resource_digest AND b.binding_generation=m.binding_generation
           AND b.observation_digest=m.provider_version_token
         WHERE c.workspace_id=?1 AND c.connection_id=?2 AND m.entity_id=?3
          AND c.state='active' AND c.purged_at IS NULL
          AND s.scan_id=(SELECT scan_id FROM spaceship_sellerhub_scans latest
            WHERE latest.workspace_id=c.workspace_id AND latest.connection_id=c.connection_id ORDER BY latest.rowid DESC LIMIT 1)
          AND s.observed_count>0 AND s.completed_at<=?4
          AND m.marketplace_kind='spaceship' AND m.confirmed=1 AND m.observation_availability='available'
          AND m.evidence_status='confirmed' AND m.observed_at<=?4
          AND a.lifecycle_status='active' AND a.deleted_at IS NULL AND b.validation_status IN ('verified','unverified')
          AND NOT EXISTS(SELECT 1 FROM sync_domain_asset_provisional_re_adds r
            WHERE r.workspace_id=a.workspace_id AND r.entity_id=a.entity_id)
          AND NOT EXISTS(SELECT 1 FROM storage_repair_receipts x WHERE x.workspace_id=m.workspace_id
             AND x.repair_kind='listing_observation' AND x.row_key=m.listing_observation_id)",
        params![workspace,connection,domain,at], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,
          r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,i64>(5)?,r.get::<_,i64>(6)?)),
    ).optional().map_err(storage)?.ok_or(BusinessDatabaseError::MutationStale)?;

    let rejected = BusinessDatabaseError::StorageRejected;
    if [&incarnation, &scan, &observation]
        .into_iter()
        .any(|id| !is_uuid_v4(id))
        || [asset_generation, binding_generation]
            .into_iter()
            .any(|generation| !(1..=9_007_199_254_740_991).contains(&generation))
    {
        return Err(rejected);
    }
    validate_sha256_hex(&digest).map_err(|_| rejected)?;
    validate_sha256_hex(&resource).map_err(|_| rejected)?;
    if digest
        != listing_observation_digest(&resource, domain, DesktopSellerHubListingState::OnSale)?
    {
        return Err(BusinessDatabaseError::MutationStale);
    }
    Ok(FrozenListing {
        item_id,
        domain: domain.to_owned(),
        connection_id: connection.to_owned(),
        connection_incarnation_id: incarnation,
        scan_id: scan,
        observation_id: observation,
        observation_digest: digest,
        resource_binding_digest: resource,
        asset_generation: u64::try_from(asset_generation).map_err(|_| rejected)?,
        binding_generation: u64::try_from(binding_generation).map_err(|_| rejected)?,
    })
}

fn request_digest(target: &FrozenListing) -> Result<String> {
    let bytes = serde_json::to_vec(&("GOODDEALER-SPACESHIP-STANDARD-DELIST-REQUEST-V1", target))
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&bytes))
}

fn next_sequence(tx: &Connection, at: &str) -> Result<i64> {
    tx.query_row(
        "UPDATE active_workspace_metadata SET local_commit_sequence=local_commit_sequence+1,updated_at=?1
         WHERE singleton=1 RETURNING local_commit_sequence",
        [at],
        |row| row.get(0),
    ).map_err(storage)
}

fn has_open_attempt(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    target: &FrozenListing,
) -> Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM operation_attempts a
         JOIN operation_plan_items i USING(workspace_id,plan_id,item_id)
         JOIN operation_plans p USING(workspace_id,plan_id)
         LEFT JOIN afternic_listing_approvals b USING(workspace_id,operation_id,plan_id)
         WHERE i.workspace_id=?1 AND i.connection_id=?2 AND i.entity_id=?3 AND p.operation_kind=?4
          AND (a.status IN ('running','outcome_unknown','waiting_remote','manual_action_required','failed_retryable')
           OR (a.status='queued' AND (b.action IS NOT ?5 OR (
              b.source_device_id=?6 AND b.active_lease_epoch=?7 AND b.source_installation_digest=?8
              AND b.credential_epoch=?9 AND b.signing_key_id=?10 AND b.signing_key_version=?11)))))",
        params![context.workspace_id,target.connection_id,target.domain,KIND,ACTION,context.source_device_id,
          execution_evidence::sql(context.active_lease_epoch)?,context.source_installation_digest,
          execution_evidence::sql(context.credential_epoch)?,context.signing_key_id,execution_evidence::sql(context.signing_key_version)?],
        |row| row.get(0),
    ).map_err(storage)
}

impl BusinessDatabase {
    pub(crate) fn preview_sellerhub_delist_listing<G>(
        &mut self,
        request: &DesktopSellerHubDelistPreviewRequest,
        at: &str,
        trusted_at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<DesktopSellerHubDelistPreview> {
        let bad = BusinessDatabaseError::InvalidInput;
        if request.schema_version != 1
            || !is_uuid_v4(&request.connection_id)
            || !(1..=MAX_TARGETS).contains(&request.domains.len())
        {
            return Err(bad);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| bad)?;
        validate_timestamp(Some(trusted_at.to_owned())).map_err(|_| bad)?;
        let mut domains = BTreeSet::new();
        for domain in &request.domains {
            validate_domain_asset_id(domain).map_err(|_| bad)?;
            if !domains.insert(domain.as_str()) {
                return Err(bad);
            }
        }
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        require_no_barrier(&tx, workspace)?;
        let listings = domains
            .into_iter()
            .map(|domain| {
                freeze_listing(
                    &tx,
                    workspace,
                    &request.connection_id,
                    domain,
                    at,
                    random_id()?,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let expires_at: String = tx
            .query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'+900 seconds')",
                [trusted_at],
                |r| r.get(0),
            )
            .map_err(storage)?;
        validate_timestamp(Some(expires_at.clone()))
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let plan_id = random_id()?;
        let plan_hash = hash_plan(workspace, &plan_id, at, &expires_at, &listings)?;
        let sequence = next_sequence(&tx, at)?;
        let count = i64::try_from(listings.len()).map_err(|_| bad)?;
        tx.execute(
            "INSERT INTO operation_plans(workspace_id,plan_id,operation_kind,plan_hash,title,phase,risk_level,item_count,
              created_at,expires_at,local_commit_sequence)
             VALUES(?1,?2,?3,?4,'SellerHub delisting','awaiting_approval','standard',?5,?6,?7,?8)",
            params![workspace,plan_id,KIND,plan_hash,count,at,expires_at,sequence],
        ).map_err(storage)?;
        for (ordinal, target) in listings.iter().enumerate() {
            let frozen = serde_json::to_string(target)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            tx.execute(
                "INSERT INTO operation_plan_items(workspace_id,plan_id,item_id,ordinal,entity_id,connection_id,
                 capability,field_path,old_value_json,new_value_json,precondition_json,risk_level,execution_mode,inclusion_status)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,'listing',
                 json_object('listingState','onSale'),json_object('action',?8),?9,'standard','automatic','included')",
                params![workspace,plan_id,target.item_id,i64::try_from(ordinal).map_err(|_| bad)?,
                  target.domain,target.connection_id,SPACESHIP_MARKETPLACE_WRITE,ACTION,frozen],
            ).map_err(storage)?;
        }
        let plan = read_preview(&tx, workspace, &plan_id)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(plan)
    }

    pub(crate) fn approve_sellerhub_delist_listing<G>(
        &mut self,
        request: &DesktopSellerHubDelistApproveRequest,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce(Option<&str>) -> Result<G>,
    ) -> Result<String> {
        let bad = BusinessDatabaseError::InvalidInput;
        let stale = BusinessDatabaseError::MutationStale;
        if request.schema_version != 1 || !is_uuid_v4(&request.plan_id) {
            return Err(bad);
        }
        validate_sha256_hex(&request.plan_hash).map_err(|_| bad)?;
        validate_timestamp(Some(at.to_owned())).map_err(|_| bad)?;
        let workspace = &self.workspace_id;
        if context.workspace_id != *workspace {
            return Err(stale);
        }
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        require_no_barrier(&tx, workspace)?;
        let id = &request.plan_id;
        let plan = read_plan(&tx, workspace, id)?;
        if plan.hash != request.plan_hash {
            return Err(stale);
        }
        let (operation, deadline) =
            match plan.phase.as_str() {
                "awaiting_approval" => {
                    if plan.expires_at.as_str() <= at || plan.expires_at <= context.occurred_at {
                        return Err(stale);
                    }
                    for target in &plan.targets {
                        let current = freeze_listing(
                            &tx,
                            workspace,
                            &target.connection_id,
                            &target.domain,
                            at,
                            target.item_id.clone(),
                        )?;
                        if current != *target || has_open_attempt(&tx, context, target)? {
                            return Err(stale);
                        }
                    }
                    let operation = persist_approval(&tx, context, at, id, &plan, signer)?;
                    (operation, Some(plan.expires_at.as_str()))
                }
                "executing" | "completed" => {
                    let operation = tx.query_row(
                    "SELECT o.operation_id FROM operations o JOIN afternic_listing_approvals a
                     USING(workspace_id,operation_id,plan_id)
                     WHERE o.workspace_id=?1 AND o.plan_id=?2 AND o.idempotency_key=o.plan_id
                      AND a.action=?3 AND a.plan_hash=?4",
                    params![workspace,id,ACTION,execution_evidence::hex_to_digest(&plan.hash)?],
                    |row| row.get::<_, String>(0),
                ).map_err(storage)?;
                    if !is_uuid_v4(&operation) {
                        return Err(BusinessDatabaseError::StorageRejected);
                    }
                    (operation, None)
                }
                _ => return Err(stale),
            };
        let _guard = guard(deadline)?;
        tx.commit().map_err(storage)?;
        Ok(operation)
    }
}

fn persist_approval(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    at: &str,
    id: &str,
    plan: &StoredPlan,
    signer: &mut EvidenceSigner<'_>,
) -> Result<String> {
    let workspace = &context.workspace_id;
    let operation = random_id()?;
    let sequence = next_sequence(tx, at)?;
    tx.execute(
        "UPDATE operation_plans SET phase='approved',approved_at=?3,local_commit_sequence=?4
         WHERE workspace_id=?1 AND plan_id=?2",
        params![workspace, id, at, sequence],
    )
    .map_err(storage)?;
    tx.execute(
        "INSERT INTO operations(workspace_id,operation_id,plan_id,idempotency_key,phase,requested_at,local_commit_sequence)
         VALUES(?1,?2,?3,?3,'queued',?4,?5)",
        params![workspace,operation,id,at,sequence],
    ).map_err(storage)?;
    let targets = plan
        .targets
        .iter()
        .map(|target| {
            Ok(ApprovalTarget {
                item_id: target.item_id.clone(),
                request_digest: request_digest(target)?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    for target in &targets {
        tx.execute(
            "INSERT INTO operation_attempts(workspace_id,operation_id,plan_id,item_id,attempt_number,status,request_digest)
             VALUES(?1,?2,?3,?4,1,'queued',?5)",
            params![workspace,operation,id,target.item_id,target.request_digest],
        ).map_err(storage)?;
    }
    marketplace_approval::record_approval(
        ApprovalPurpose::SellerHubDelist,
        tx,
        context,
        id,
        &operation,
        &plan.hash,
        &targets,
        signer,
    )?;
    tx.execute(
        "UPDATE operation_plans SET phase='executing' WHERE workspace_id=?1 AND plan_id=?2",
        params![workspace, id],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE operations SET phase='running',started_at=?3 WHERE workspace_id=?1 AND operation_id=?2",
        params![workspace,operation,at],
    ).map_err(storage)?;
    Ok(operation)
}
