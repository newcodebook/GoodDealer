//! Persistent Standard fixed-price listing scope for the active Atom seller account.
use super::execution_evidence::{
    self, ApprovalTarget, EvidenceSigner, ExecutionEvidenceContext,
    marketplace_approval::{self, ApprovalPurpose},
    require_no_barrier,
};
use super::{
    BusinessDatabase, BusinessDatabaseError, afternic::random_id, hex_digest, is_uuid_v4,
    validate_domain_asset_id, validate_sha256_hex, validate_timestamp,
};
use crate::active_workspace::capability_qualification::ATOM_MARKETPLACE_WRITE;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[path = "atom_standard_listing_execution.rs"]
mod execution;
pub use execution::AtomStandardListingReadback;
pub(crate) use execution::AtomStandardListingWorkSeed;
#[path = "atom_standard_listing_read.rs"]
mod read;
pub use read::{DesktopAtomStandardListingStatus, DesktopAtomStandardListingStatusRequest};

const KIND: &str = "atom_standard_listing";
const ACTION: &str = "add_standard";
const PURPOSE: ApprovalPurpose = ApprovalPurpose::AtomStandardListing;
const MAX_TARGETS: usize = 500;
const MAX_WHOLE_USD: u64 = 49_999_999;
type Result<T> = std::result::Result<T, BusinessDatabaseError>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopAtomStandardListingPreviewRequest {
    pub schema_version: u8,
    pub connection_id: String,
    pub items: Vec<ListingItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListingItem {
    pub domain: String,
    pub price_whole_usd: u64,
}

#[derive(Deserialize, Eq, PartialEq, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopAtomStandardListingTerms {
    pub domain: String,
    pub action: String,
    pub listing_type: String,
    pub currency: Currency,
    pub price_whole_usd: u64,
}

#[derive(Deserialize, Eq, PartialEq, Serialize, Clone, Copy)]
pub enum Currency {
    #[serde(rename = "USD")]
    Usd,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAtomStandardListingPreview {
    pub schema_version: u8,
    pub connection_id: String,
    pub plan_id: String,
    pub plan_hash: String,
    pub expires_at: String,
    pub items: Vec<DesktopAtomStandardListingTerms>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopAtomStandardListingApproveRequest {
    pub schema_version: u8,
    pub plan_id: String,
    pub plan_hash: String,
}

#[derive(PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrozenItem {
    item_id: String,
    connection_id: String,
    connection_incarnation_id: String,
    scan_id: String,
    asset_generation: i64,
    terms: DesktopAtomStandardListingTerms,
}

struct StoredPlan {
    connection_id: String,
    hash: String,
    expires_at: String,
    phase: String,
    targets: Vec<FrozenItem>,
}

impl StoredPlan {
    fn into_preview(self, id: &str) -> DesktopAtomStandardListingPreview {
        DesktopAtomStandardListingPreview {
            schema_version: 1,
            connection_id: self.connection_id,
            plan_id: id.to_owned(),
            plan_hash: self.hash,
            expires_at: self.expires_at,
            items: self.targets.into_iter().map(|item| item.terms).collect(),
        }
    }
}

struct ScanScope {
    incarnation: String,
    scan: String,
    observation_run: Option<String>,
}

fn storage(_: rusqlite::Error) -> BusinessDatabaseError {
    BusinessDatabaseError::StorageRejected
}

fn bounded_index(value: usize) -> Result<i64> {
    i64::try_from(value).map_err(|_| BusinessDatabaseError::InvalidInput)
}

fn validate_items(input: &DesktopAtomStandardListingPreviewRequest) -> Result<BTreeMap<&str, u64>> {
    let invalid = BusinessDatabaseError::InvalidInput;
    if input.schema_version != 1
        || !is_uuid_v4(&input.connection_id)
        || !(1..=MAX_TARGETS).contains(&input.items.len())
    {
        return Err(invalid);
    }
    let mut items = BTreeMap::new();
    for item in &input.items {
        validate_domain_asset_id(&item.domain).map_err(|_| invalid)?;
        if !(1..=MAX_WHOLE_USD).contains(&item.price_whole_usd)
            || items
                .insert(item.domain.as_str(), item.price_whole_usd)
                .is_some()
        {
            return Err(invalid);
        }
    }
    Ok(items)
}

impl FrozenItem {
    fn validate(&self) -> Result<()> {
        let bad = BusinessDatabaseError::StorageRejected;
        validate_domain_asset_id(&self.terms.domain).map_err(|_| bad)?;
        for id in [
            &self.item_id,
            &self.connection_id,
            &self.connection_incarnation_id,
            &self.scan_id,
        ] {
            if !is_uuid_v4(id) {
                return Err(bad);
            }
        }
        if self.terms.action != ACTION
            || self.terms.listing_type != "standard"
            || !(1..=9_007_199_254_740_991).contains(&self.asset_generation)
            || !(1..=MAX_WHOLE_USD).contains(&self.terms.price_whole_usd)
        {
            return Err(bad);
        }
        Ok(())
    }
}

fn hash_plan(
    workspace: &str,
    id: &str,
    at: &str,
    expires: &str,
    targets: &[FrozenItem],
) -> Result<String> {
    let bytes = serde_json::to_vec(&(KIND, 1, workspace, id, at, expires, targets))
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&bytes))
}

fn request_digest(connection: &str, target: &FrozenItem) -> Result<String> {
    let bytes = serde_json::to_vec(&(
        "GOODDEALER-ATOM-STANDARD-LISTING-REQUEST-V1",
        connection,
        target,
    ))
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&bytes))
}

fn current_scan(db: &Connection, workspace: &str, connection: &str) -> Result<ScanScope> {
    db.query_row(
        "SELECT s.incarnation_id,r.scan_id,r.observation_run_id
         FROM atom_marketplace_scans r
         JOIN atom_marketplace_connections s USING(workspace_id,connection_id)
         JOIN local_provider_connections c USING(workspace_id,connection_id)
         WHERE r.workspace_id=?1 AND r.connection_id=?2
           AND s.state='active' AND s.purged_at IS NULL AND c.deleted_at IS NULL
           AND c.revoked_at IS NULL AND c.lifecycle_status='active' AND c.validation_status='valid'
           AND c.credential_use_state='active'
           AND c.connection_incarnation_id=s.incarnation_id AND c.provider_kind='atom'
           AND json(c.capabilities_json)='[\"marketplace\"]'
         ORDER BY r.rowid DESC LIMIT 1",
        params![workspace, connection],
        |row| {
            Ok(ScanScope {
                incarnation: row.get(0)?,
                scan: row.get(1)?,
                observation_run: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(storage)?
    .ok_or(BusinessDatabaseError::MutationStale)
}

fn current_asset_generation(db: &Connection, workspace: &str, domain: &str) -> Result<i64> {
    db.query_row(
        "SELECT a.entity_generation FROM domain_assets a
         WHERE a.workspace_id=?1 AND a.entity_id=?2 AND a.lifecycle_status='active'
           AND a.deleted_at IS NULL AND NOT EXISTS (
             SELECT 1 FROM sync_domain_asset_provisional_re_adds r
             WHERE r.workspace_id=a.workspace_id AND r.entity_id=a.entity_id
           )",
        params![workspace, domain],
        |row| row.get(0),
    )
    .optional()
    .map_err(storage)?
    .ok_or(BusinessDatabaseError::MutationStale)
}

fn available_asset_generation(
    db: &Connection,
    workspace: &str,
    connection: &str,
    scan: &ScanScope,
    domain: &str,
) -> Result<i64> {
    db.query_row(
        "SELECT a.entity_generation FROM domain_assets a WHERE a.workspace_id=?1 AND a.entity_id=?2
           AND a.lifecycle_status='active' AND a.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM sync_domain_asset_provisional_re_adds p
             WHERE p.workspace_id=a.workspace_id AND p.entity_id=a.entity_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM marketplace_listing_observations m
             WHERE m.workspace_id=a.workspace_id AND m.entity_id=a.entity_id
               AND m.observation_run_id=?3 AND m.binding_connection_id=?4
               AND m.marketplace_kind='atom' AND m.confirmed=1
           )
           AND NOT EXISTS (
             SELECT 1 FROM operation_attempts op
             JOIN operation_plan_items i USING(workspace_id,plan_id,item_id)
             JOIN operation_plans p USING(workspace_id,plan_id)
             WHERE i.workspace_id=a.workspace_id AND i.entity_id=a.entity_id AND i.connection_id=?4
               AND p.operation_kind IN ('atom_standard_listing','atom_standard_delist')
               AND op.status IN ('queued','running','outcome_unknown','waiting_remote',
                                 'manual_action_required','failed_retryable')
           )",
        params![workspace, domain, scan.observation_run, connection],
        |row| row.get(0),
    )
    .optional()
    .map_err(storage)?
    .ok_or(BusinessDatabaseError::MutationStale)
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
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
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
    let mut stmt = db
        .prepare(
            "SELECT item_id,entity_id,connection_id,ordinal,precondition_json,new_value_json,
               capability=?3 AND field_path='listing' AND risk_level='standard'
               AND execution_mode='automatic' AND inclusion_status='included'
               AND old_value_json IS NULL
             FROM operation_plan_items WHERE workspace_id=?1 AND plan_id=?2 ORDER BY ordinal LIMIT ?4",
        )
        .map_err(storage)?;
    let limit = bounded_index(MAX_TARGETS + 1)?;
    let mut rows = stmt
        .query(params![workspace, id, ATOM_MARKETPLACE_WRITE, limit])
        .map_err(storage)?;
    let mut targets: Vec<FrozenItem> = Vec::with_capacity(count);
    while let Some(row) = rows.next().map_err(storage)? {
        let precondition: String = row.get(4).map_err(storage)?;
        let new_value: String = row.get(5).map_err(storage)?;
        if precondition.len() > 4096 || new_value.len() > 1024 || !row.get::<_, bool>(6).map_err(storage)? {
            return Err(bad);
        }
        let target: FrozenItem = serde_json::from_str(&precondition).map_err(|_| bad)?;
        let terms: DesktopAtomStandardListingTerms =
            serde_json::from_str(&new_value).map_err(|_| bad)?;
        target.validate()?;
        if target.terms != terms
            || row.get::<_, String>(0).map_err(storage)? != target.item_id
            || row.get::<_, String>(1).map_err(storage)? != target.terms.domain
            || row.get::<_, String>(2).map_err(storage)? != target.connection_id
            || row.get::<_, i64>(3).map_err(storage)? != bounded_index(targets.len())?
            || targets.last().is_some_and(|prior| {
                prior.terms.domain >= target.terms.domain
                    || prior.connection_id != target.connection_id
                    || prior.scan_id != target.scan_id
                    || prior.connection_incarnation_id != target.connection_incarnation_id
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
        connection_id: targets[0].connection_id.clone(),
        hash,
        expires_at: expires,
        phase,
        targets,
    })
}

fn next_sequence(tx: &Connection, at: &str) -> Result<i64> {
    tx.query_row(
        "UPDATE active_workspace_metadata SET local_commit_sequence=local_commit_sequence+1,updated_at=?1
         WHERE singleton=1 RETURNING local_commit_sequence",
        [at],
        |row| row.get(0),
    )
    .map_err(|_| BusinessDatabaseError::SequenceExhausted)
}

impl BusinessDatabase {
    pub(crate) fn preview_atom_standard_listing<G>(
        &mut self,
        request: &DesktopAtomStandardListingPreviewRequest,
        at: &str,
        trusted_at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<DesktopAtomStandardListingPreview> {
        let bad = BusinessDatabaseError::InvalidInput;
        let items = validate_items(request)?;
        validate_timestamp(Some(at.to_owned())).map_err(|_| bad)?;
        validate_timestamp(Some(trusted_at.to_owned())).map_err(|_| bad)?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        require_no_barrier(&tx, workspace)?;
        let scan = current_scan(&tx, workspace, &request.connection_id)?;
        let mut frozen = Vec::with_capacity(items.len());
        for (domain, price_whole_usd) in items {
            let asset_generation = available_asset_generation(
                &tx,
                workspace,
                &request.connection_id,
                &scan,
                domain,
            )?;
            frozen.push(FrozenItem {
                item_id: random_id()?,
                connection_id: request.connection_id.clone(),
                connection_incarnation_id: scan.incarnation.clone(),
                scan_id: scan.scan.clone(),
                asset_generation,
                terms: DesktopAtomStandardListingTerms {
                    domain: domain.to_owned(),
                    action: ACTION.to_owned(),
                    listing_type: "standard".to_owned(),
                    currency: Currency::Usd,
                    price_whole_usd,
                },
            });
        }
        let expires_at: String = tx
            .query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'+900 seconds')",
                [trusted_at],
                |row| row.get(0),
            )
            .map_err(storage)?;
        validate_timestamp(Some(expires_at.clone()))
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let plan_id = random_id()?;
        let plan_hash = hash_plan(workspace, &plan_id, at, &expires_at, &frozen)?;
        let sequence = next_sequence(&tx, at)?;
        tx.execute(
            "INSERT INTO operation_plans(workspace_id,plan_id,operation_kind,plan_hash,title,phase,
              risk_level,item_count,created_at,expires_at,local_commit_sequence)
             VALUES(?1,?2,?3,?4,'Atom Standard listing','awaiting_approval','standard',?5,?6,?7,?8)",
            params![
                workspace,
                plan_id,
                KIND,
                plan_hash,
                bounded_index(frozen.len())?,
                at,
                expires_at,
                sequence
            ],
        )
        .map_err(storage)?;
        for (ordinal, item) in frozen.iter().enumerate() {
            let precondition_json =
                serde_json::to_string(item).map_err(|_| BusinessDatabaseError::StorageRejected)?;
            let terms_json = serde_json::to_string(&item.terms)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            tx.execute(
                "INSERT INTO operation_plan_items(workspace_id,plan_id,item_id,ordinal,entity_id,
                  connection_id,capability,field_path,new_value_json,precondition_json,risk_level,
                  execution_mode,inclusion_status)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,'listing',?8,?9,'standard','automatic','included')",
                params![
                    workspace,
                    plan_id,
                    item.item_id,
                    bounded_index(ordinal)?,
                    item.terms.domain,
                    request.connection_id,
                    ATOM_MARKETPLACE_WRITE,
                    terms_json,
                    precondition_json
                ],
            )
            .map_err(storage)?;
        }
        let preview = read_plan(&tx, workspace, &plan_id)?;
        if preview.phase != "awaiting_approval" {
            return Err(BusinessDatabaseError::StorageRejected);
        }
        let response = preview.into_preview(&plan_id);
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(response)
    }

    pub(crate) fn approve_atom_standard_listing<G>(
        &mut self,
        request: &DesktopAtomStandardListingApproveRequest,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce(Option<&str>) -> Result<G>,
    ) -> Result<(String, bool)> {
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
        let (operation_id, deadline) = match plan.phase.as_str() {
            "awaiting_approval" => {
                if plan.expires_at.as_str() <= at || plan.expires_at <= context.occurred_at {
                    return Err(stale);
                }
                let scan = current_scan(&tx, workspace, &plan.connection_id)?;
                for target in &plan.targets {
                    let generation = available_asset_generation(
                        &tx,
                        workspace,
                        &plan.connection_id,
                        &scan,
                        &target.terms.domain,
                    )?;
                    if generation != target.asset_generation
                        || scan.scan != target.scan_id
                        || scan.incarnation != target.connection_incarnation_id
                    {
                        return Err(stale);
                    }
                }
                let operation_id = persist_approval(&tx, context, at, id, &plan, signer)?;
                (operation_id, Some(plan.expires_at.as_str()))
            }
            "executing" | "completed" => {
                let operation_id = tx
                    .query_row(
                        "SELECT o.operation_id FROM operations o JOIN afternic_listing_approvals a
                         USING(workspace_id,operation_id,plan_id)
                         WHERE o.workspace_id=?1 AND o.plan_id=?2 AND o.idempotency_key=o.plan_id
                           AND a.action=?3 AND a.plan_hash=?4",
                        params![
                            workspace,
                            id,
                            ACTION,
                            execution_evidence::hex_to_digest(&plan.hash)?
                        ],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(storage)?
                    .ok_or(stale)?;
                if !is_uuid_v4(&operation_id) {
                    return Err(BusinessDatabaseError::StorageRejected);
                }
                (operation_id, None)
            }
            _ => return Err(stale),
        };
        let inserted = deadline.is_some();
        let _guard = guard(deadline)?;
        tx.commit().map_err(storage)?;
        Ok((operation_id, inserted))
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
        params![workspace, operation, id, at, sequence],
    )
    .map_err(storage)?;
    let targets = plan
        .targets
        .iter()
        .map(|target| {
            Ok(ApprovalTarget {
                item_id: target.item_id.clone(),
                request_digest: request_digest(&plan.connection_id, target)?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    for target in &targets {
        tx.execute(
            "INSERT INTO operation_attempts(workspace_id,operation_id,plan_id,item_id,attempt_number,status,request_digest)
             VALUES(?1,?2,?3,?4,1,'queued',?5)",
            params![workspace, operation, id, target.item_id, target.request_digest],
        )
        .map_err(storage)?;
    }
    marketplace_approval::record_approval(
        PURPOSE,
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
        params![workspace, operation, at],
    )
    .map_err(storage)?;
    Ok(operation)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::{AtomInventoryCommit, LocalDatabaseKey};
    use crate::{DesktopAtomListingFact, DesktopAtomListingState};

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies preview, approval, single claim, all readback outcomes, refusal, and barrier guards"
    )]
    fn atom_standard_listing_vertical_lifecycle_and_negative_guards() {
        const AT: &str = "2026-11-25T00:00:00Z";
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x66; 32]);
        let mut db = BusinessDatabase::open(&dir.path().join("workspace.db"), &key, "workspace-local")
            .unwrap();
        let (context, mut signer) = execution_evidence::test_context("workspace-local", AT);
        let source = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let connection = db
            .prepare_atom_connection("Atom", AT, source, || Ok(()))
            .unwrap();
        // Empty initial scan works (0 existing listings) as well as non-empty scans.
        db.import_atom_inventory(
            &AtomInventoryCommit {
                seed: &connection,
                listings: &[],
                standard_scan_checked: true,
                device_id: source.0,
                lease_epoch: source.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        for domain in ["verify.test", "listed.test", "blocked.test", "already.test"] {
            db.store
                .fixture_connection()
                .execute(
                    "INSERT INTO domain_assets (workspace_id,entity_id,lifecycle_status,created_at,updated_at,local_commit_sequence)
                     VALUES ('workspace-local',?1,'active',?2,?2,1)",
                    params![domain, AT],
                )
                .unwrap();
        }
        // Reject invalid price 0 and out-of-range price 50_000_000.
        for bad_price in [0, 50_000_000] {
            assert_eq!(
                db.preview_atom_standard_listing(
                    &DesktopAtomStandardListingPreviewRequest {
                        schema_version: 1,
                        connection_id: connection.connection_id.clone(),
                        items: vec![ListingItem {
                            domain: "listed.test".into(),
                            price_whole_usd: bad_price,
                        }],
                    },
                    AT,
                    AT,
                    || Ok(()),
                )
                .err(),
                Some(BusinessDatabaseError::InvalidInput)
            );
        }

        let plan = db
            .preview_atom_standard_listing(
                &DesktopAtomStandardListingPreviewRequest {
                    schema_version: 1,
                    connection_id: connection.connection_id.clone(),
                    items: vec![
                        ListingItem {
                            domain: "verify.test".into(),
                            price_whole_usd: 1500,
                        },
                        ListingItem {
                            domain: "listed.test".into(),
                            price_whole_usd: 2500,
                        },
                        ListingItem {
                            domain: "blocked.test".into(),
                            price_whole_usd: 3500,
                        },
                    ],
                },
                AT,
                AT,
                || Ok(()),
            )
            .unwrap();
        assert_eq!(
            plan.items.iter().map(|i| i.domain.as_str()).collect::<Vec<_>>(),
            vec!["blocked.test", "listed.test", "verify.test"]
        );

        let wrong_hash = DesktopAtomStandardListingApproveRequest {
            schema_version: 1,
            plan_id: plan.plan_id.clone(),
            plan_hash: "a".repeat(64),
        };
        assert_eq!(
            db.approve_atom_standard_listing(&wrong_hash, AT, &context, &mut signer, |_| Ok(()))
                .err(),
            Some(BusinessDatabaseError::MutationStale)
        );
        let approve = DesktopAtomStandardListingApproveRequest {
            schema_version: 1,
            plan_id: plan.plan_id.clone(),
            plan_hash: plan.plan_hash.clone(),
        };
        let (operation_id, inserted) = db
            .approve_atom_standard_listing(&approve, AT, &context, &mut signer, |_| Ok(()))
            .unwrap();
        assert!(inserted);
        assert_eq!(
            db.approve_atom_standard_listing(&approve, AT, &context, &mut signer, |_| Ok(()))
                .unwrap(),
            (operation_id.clone(), false)
        );

        // SQLite triggers forbid direct transition to succeeded or running without signed claim/reconcile.
        assert!(
            db.store
                .fixture_connection()
                .execute(
                    "UPDATE operation_attempts SET status='succeeded' WHERE operation_id=?1",
                    [&operation_id],
                )
                .is_err()
        );
        assert!(
            db.store
                .fixture_connection()
                .execute(
                    "UPDATE operation_attempts SET status='failed_final',error_code='precondition_changed' WHERE operation_id=?1",
                    [&operation_id],
                )
                .is_err()
        );

        // Item 1 (blocked.test): present in remote inventory -> preflight_refused.
        let first = db
            .next_atom_standard_listing_work(&context, true)
            .unwrap()
            .unwrap();
        assert_eq!(first.domain(), "blocked.test");
        assert!(!first.reconciliation_only());
        assert_eq!(
            db.claim_atom_standard_listing(
                &first,
                &["blocked.test".to_owned()],
                AT,
                &context,
                &mut signer,
                || Ok(())
            )
            .err(),
            Some(BusinessDatabaseError::MutationStale)
        );
        db.defer_or_refuse_atom_standard_listing(&first, true, AT, &context, &mut signer, || {
            Ok(())
        })
        .unwrap();

        // Item 2 (listed.test): absent in remote -> single claim -> Listed readback -> queues follow-up scan.
        let second = db
            .next_atom_standard_listing_work(&context, true)
            .unwrap()
            .unwrap();
        assert_eq!(second.domain(), "listed.test");
        db.claim_atom_standard_listing(&second, &[], AT, &context, &mut signer, || Ok(()))
            .unwrap();
        assert_eq!(
            db.claim_atom_standard_listing(&second, &[], AT, &context, &mut signer, || Ok(()))
                .err(),
            Some(BusinessDatabaseError::MutationStale)
        );
        let second_reconcile = db
            .next_atom_standard_listing_work(&context, true)
            .unwrap()
            .unwrap();
        assert!(second_reconcile.reconciliation_only());
        assert_eq!(second_reconcile.domain(), "listed.test");
        db.settle_atom_standard_listing_observation(
            &second_reconcile,
            AtomStandardListingReadback::Listed,
            None,
            AT,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();

        // Item 3 (verify.test): claim -> VerificationPending -> TermsUnconfirmed -> StateBlocked -> ReadFailed -> Listed.
        let third = db
            .next_atom_standard_listing_work(&context, true)
            .unwrap()
            .unwrap();
        assert_eq!(third.domain(), "verify.test");
        db.claim_atom_standard_listing(&third, &[], AT, &context, &mut signer, || Ok(()))
            .unwrap();
        for (idx, (readback, expected_state)) in [
            (AtomStandardListingReadback::VerificationPending, "verification_pending"),
            (AtomStandardListingReadback::TermsUnconfirmed, "terms_unconfirmed"),
            (AtomStandardListingReadback::StateBlocked, "state_blocked"),
            (AtomStandardListingReadback::ReadFailed, "read_failed"),
        ]
        .into_iter()
        .enumerate()
        {
            let poll_time = format!("2026-11-25T00:{:02}:00Z", idx * 2 + 1);
            let mut poll_ctx = context.clone();
            poll_ctx.occurred_at = poll_time.clone();
            let pending = db
                .next_atom_standard_listing_work(&poll_ctx, false)
                .unwrap()
                .unwrap();
            assert_eq!(pending.domain(), "verify.test");
            assert!(pending.reconciliation_only());
            db.settle_atom_standard_listing_observation(
                &pending,
                readback,
                Some(30),
                &poll_time,
                &poll_ctx,
                &mut signer,
                || Ok(()),
            )
            .unwrap();
            let status = db
                .read_atom_standard_listing_status(
                    &DesktopAtomStandardListingStatusRequest {
                        schema_version: 1,
                        plan_id: Some(plan.plan_id.clone()),
                    },
                    &poll_time,
                    true,
                    true,
                    true,
                )
                .unwrap();
            let serialized = serde_json::to_value(&status).unwrap();
            assert_eq!(serialized["plan"]["items"][2]["state"], expected_state);
        }
        // Final settlement -> Listed completes the entire plan cleanly as `partially_failed` (since blocked.test refused).
        let final_time = "2026-11-25T00:15:00Z";
        let mut final_ctx = context.clone();
        final_ctx.occurred_at = final_time.to_owned();
        let pending = db
            .next_atom_standard_listing_work(&final_ctx, false)
            .unwrap()
            .unwrap();
        db.settle_atom_standard_listing_observation(
            &pending,
            AtomStandardListingReadback::Listed,
            None,
            final_time,
            &final_ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let final_status = db
            .read_atom_standard_listing_status(
                &DesktopAtomStandardListingStatusRequest {
                    schema_version: 1,
                    plan_id: Some(plan.plan_id.clone()),
                },
                final_time,
                true,
                true,
                true,
            )
            .unwrap();
        let serialized = serde_json::to_value(&final_status).unwrap();
        assert_eq!(serialized["plan"]["state"], "partially_failed");
        assert_eq!(serialized["plan"]["items"][0]["state"], "failed_final");
        assert_eq!(serialized["plan"]["items"][1]["state"], "listed");
        assert_eq!(serialized["plan"]["items"][2]["state"], "listed");
        assert!(
            db.next_atom_standard_listing_work(&final_ctx, true)
                .unwrap()
                .is_none()
        );

        // Confirmed listing on Atom blocks preview for `already.test`.
        let seeded = db.queue_atom_scan(&connection.connection_id, source, || Ok(())).unwrap();
        db.import_atom_inventory(
            &AtomInventoryCommit {
                seed: &seeded,
                listings: &[DesktopAtomListingFact {
                    domain: "already.test".into(),
                    resource_digest: "b".repeat(64),
                    state: DesktopAtomListingState::SellerApproved,
                    observed_in_standard_scan: true,
                }],
                standard_scan_checked: true,
                device_id: source.0,
                lease_epoch: source.1,
                at: final_time,
            },
            || Ok(()),
        )
        .unwrap();
        assert_eq!(
            db.preview_atom_standard_listing(
                &DesktopAtomStandardListingPreviewRequest {
                    schema_version: 1,
                    connection_id: connection.connection_id,
                    items: vec![ListingItem {
                        domain: "already.test".into(),
                        price_whole_usd: 999,
                    }],
                },
                final_time,
                final_time,
                || Ok(()),
            )
            .err(),
            Some(BusinessDatabaseError::MutationStale)
        );
    }
}
