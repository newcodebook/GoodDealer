//! One durable claim per Atom Standard listing item; uncertain outcomes reconcile via exact reads.
use super::{
    ACTION, BusinessDatabase, BusinessDatabaseError, Connection, EvidenceSigner,
    ExecutionEvidenceContext, FrozenItem, KIND, OptionalExtension, PURPOSE, Result,
    TransactionBehavior, current_asset_generation, current_scan, execution_evidence,
    marketplace_approval, next_sequence, params, read_plan, request_digest, storage,
    validate_timestamp,
};
use marketplace_approval::ReconciliationOutcome;

const STALE: BusinessDatabaseError = BusinessDatabaseError::MutationStale;
const MAX_REMOTE_INVENTORY_ROWS: usize = 10_000;

pub(crate) struct AtomStandardListingWorkSeed {
    operation_id: String,
    plan_id: String,
    connection_id: String,
    target: FrozenItem,
    request_digest: String,
    reconciliation_only: bool,
    retry_after: Option<String>,
}

impl AtomStandardListingWorkSeed {
    pub(crate) fn connection_id(&self) -> &str {
        &self.connection_id
    }

    pub(crate) fn incarnation(&self) -> &str {
        &self.target.connection_incarnation_id
    }

    pub(crate) fn domain(&self) -> &str {
        &self.target.terms.domain
    }

    pub(crate) fn price_whole_usd(&self) -> u64 {
        self.target.terms.price_whole_usd
    }

    pub(crate) fn reconciliation_only(&self) -> bool {
        self.reconciliation_only
    }
}

/// Exact readback classification from Atom `domain-details` after a Standard creation claim.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AtomStandardListingReadback {
    Listed,
    VerificationPending,
    TermsUnconfirmed,
    StateBlocked,
    ReadFailed,
}

impl AtomStandardListingReadback {
    const fn evidence(self) -> (ReconciliationOutcome, Option<&'static str>) {
        match self {
            Self::Listed => (ReconciliationOutcome::Matched, None),
            Self::VerificationPending => (
                ReconciliationOutcome::OwnershipPending,
                Some("ownership_verifying"),
            ),
            Self::TermsUnconfirmed => (
                ReconciliationOutcome::Different,
                Some("postcondition_pending"),
            ),
            Self::StateBlocked => (ReconciliationOutcome::StateBlocked, Some("not_on_sale")),
            Self::ReadFailed => (ReconciliationOutcome::ReadFailed, Some("read_failed")),
        }
    }
}

fn require_absent_in_remote_inventory(inventory: &[String], domain: &str) -> Result<()> {
    if inventory.len() > MAX_REMOTE_INVENTORY_ROWS {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    if inventory.iter().any(|entry| entry == domain) {
        return Err(STALE);
    }
    Ok(())
}

fn finish_operation(
    tx: &Connection,
    work: &AtomStandardListingWorkSeed,
    workspace: &str,
    at: &str,
    sequence: i64,
) -> Result<()> {
    let phase: Option<String> = tx
        .query_row(
            "SELECT CASE WHEN sum(status NOT IN ('succeeded','failed_final'))>0 THEN NULL
             WHEN sum(status='failed_final')>0 THEN 'partially_failed' ELSE 'completed' END
             FROM operation_attempts WHERE workspace_id=?1 AND operation_id=?2",
            params![workspace, work.operation_id],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if let Some(phase) = phase {
        tx.execute(
            "UPDATE operations SET phase=?3,completed_at=?4,local_commit_sequence=?5
             WHERE workspace_id=?1 AND operation_id=?2",
            params![workspace, work.operation_id, phase, at, sequence],
        )
        .map_err(storage)?;
        tx.execute(
            "UPDATE operation_plans SET phase='completed',local_commit_sequence=?3
             WHERE workspace_id=?1 AND plan_id=?2",
            params![workspace, work.plan_id, sequence],
        )
        .map_err(storage)?;
    }
    Ok(())
}

fn ensure_atom_standard_claim_ready(
    tx: &Connection,
    workspace: &str,
    work: &AtomStandardListingWorkSeed,
    context: &ExecutionEvidenceContext,
) -> Result<()> {
    let plan = read_plan(tx, workspace, &work.plan_id)?;
    if plan.connection_id != work.connection_id
        || plan.phase != "executing"
        || !plan.targets.iter().any(|item| item == &work.target)
    {
        return Err(STALE);
    }
    let pending: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
             JOIN afternic_listing_approvals b USING(workspace_id,operation_id,plan_id)
             WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
               AND a.request_digest=?5 AND a.attempt_number=1 AND a.status='queued'
               AND o.phase='running' AND a.retry_after IS ?6 AND b.action=?7
               AND b.source_device_id=?8 AND b.active_lease_epoch=?9
               AND b.source_installation_digest=?10 AND b.credential_epoch=?11
               AND b.signing_key_id=?12 AND b.signing_key_version=?13)",
            params![
                workspace,
                work.operation_id,
                work.plan_id,
                work.target.item_id,
                work.request_digest,
                work.retry_after,
                ACTION,
                context.source_device_id,
                execution_evidence::sql(context.active_lease_epoch)?,
                context.source_installation_digest,
                execution_evidence::sql(context.credential_epoch)?,
                context.signing_key_id,
                execution_evidence::sql(context.signing_key_version)?
            ],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if !pending {
        return Err(STALE);
    }
    Ok(())
}

struct AtomReconciliationWrite<'a> {
    workspace: &'a str,
    work: &'a AtomStandardListingWorkSeed,
    at: &'a str,
    audit_id: &'a str,
    audit_digest: &'a str,
    reason: Option<&'a str>,
    retry_after_seconds: Option<u32>,
    occurred_at: &'a str,
    source_device_id: &'a str,
    active_lease_epoch: u64,
}

fn persist_atom_reconciliation_outcome(
    tx: &Connection,
    write: &AtomReconciliationWrite<'_>,
) -> Result<()> {
    let item = &write.work.target.item_id;
    let (status, completed_at, next_read) = if write.reason.is_none() {
        ("succeeded", Some(write.at), None)
    } else {
        let retry = write.retry_after_seconds.unwrap_or(30).max(30);
        let due: String = tx
            .query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'+'||?2||' seconds')",
                params![write.occurred_at, retry],
                |row| row.get(0),
            )
            .map_err(storage)?;
        validate_timestamp(Some(due.clone()))
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        ("waiting_remote", None, Some(due))
    };
    let sequence = next_sequence(tx, write.at)?;
    tx.execute(
        "UPDATE operation_attempts SET status=?4,completed_at=?5,retry_after=?6,error_code=?7
         WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
        params![
            write.workspace,
            write.work.operation_id,
            item,
            status,
            completed_at,
            next_read,
            write.reason
        ],
    )
    .map_err(storage)?;
    tx.execute(
        "INSERT INTO operation_results(workspace_id,operation_id,plan_id,item_id,attempt_number,result_version,
          outcome,result_json,evidence_digest,observed_at)
         SELECT ?1,?2,?3,?4,1,coalesce(max(result_version),0)+1,?5,
             json_object('schemaVersion',1,'auditEventId',?6,'reason',?7),?8,?9
         FROM operation_results WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?4",
        params![
            write.workspace,
            write.work.operation_id,
            write.work.plan_id,
            item,
            status,
            write.audit_id,
            write.reason,
            write.audit_digest,
            write.at
        ],
    )
    .map_err(storage)?;
    if status == "succeeded" {
        crate::active_workspace::business::atom_marketplace::queue_scan_in_transaction(
            tx,
            write.workspace,
            &write.work.connection_id,
            (write.source_device_id, write.active_lease_epoch),
        )?;
        finish_operation(tx, write.work, write.workspace, write.at, sequence)?;
    }
    Ok(())
}

impl BusinessDatabase {
    pub(crate) fn next_atom_standard_listing_work(
        &self,
        context: &ExecutionEvidenceContext,
        allow_write: bool,
    ) -> Result<Option<AtomStandardListingWorkSeed>> {
        let workspace = &self.workspace_id;
        if context.workspace_id != *workspace {
            return Err(STALE);
        }
        let db = self.store.raw_connection();
        execution_evidence::require_no_barrier(db, workspace)?;
        let row = db
            .query_row(
                "SELECT a.operation_id,a.plan_id,a.item_id,a.request_digest,a.status,a.retry_after
                 FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
                 JOIN operation_plans p USING(workspace_id,plan_id)
                 JOIN operation_plan_items i USING(workspace_id,plan_id,item_id)
                 WHERE a.workspace_id=?1 AND p.operation_kind=?2 AND p.phase='executing'
                   AND o.phase='running' AND a.attempt_number=1
                   AND (a.retry_after IS NULL OR a.retry_after<=?3)
                   AND ((a.status IN ('running','waiting_remote') AND EXISTS(
                     SELECT 1 FROM atom_marketplace_connections c JOIN domain_assets d ON d.workspace_id=c.workspace_id
                     WHERE c.workspace_id=a.workspace_id AND c.connection_id=i.connection_id
                       AND c.state='active' AND c.purged_at IS NULL
                       AND c.incarnation_id=json_extract(i.precondition_json,'$.connectionIncarnationId')
                       AND d.entity_id=i.entity_id AND d.deleted_at IS NULL AND d.lifecycle_status='active'
                       AND d.entity_generation=json_extract(i.precondition_json,'$.assetGeneration')
                       AND NOT EXISTS(SELECT 1 FROM sync_domain_asset_provisional_re_adds r
                         WHERE r.workspace_id=d.workspace_id AND r.entity_id=d.entity_id)))
                     OR (?4 AND a.status='queued' AND EXISTS(
                       SELECT 1 FROM afternic_listing_approvals b WHERE b.workspace_id=a.workspace_id
                        AND b.operation_id=a.operation_id AND b.plan_id=a.plan_id AND b.action=?5
                        AND b.source_device_id=?6 AND b.active_lease_epoch=?7 AND b.source_installation_digest=?8
                        AND b.credential_epoch=?9 AND b.signing_key_id=?10 AND b.signing_key_version=?11)))
                 ORDER BY a.status='queued',o.requested_at,o.operation_id,i.ordinal LIMIT 1",
                params![
                    workspace,
                    KIND,
                    context.occurred_at,
                    allow_write,
                    ACTION,
                    context.source_device_id,
                    execution_evidence::sql(context.active_lease_epoch)?,
                    context.source_installation_digest,
                    execution_evidence::sql(context.credential_epoch)?,
                    context.signing_key_id,
                    execution_evidence::sql(context.signing_key_version)?
                ],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(storage)?;
        let Some((operation_id, plan_id, item_id, stored_request, status, retry_after)) = row
        else {
            return Ok(None);
        };
        let plan = read_plan(db, workspace, &plan_id)?;
        let target = plan
            .targets
            .into_iter()
            .find(|item| item.item_id == item_id)
            .ok_or(BusinessDatabaseError::StorageRejected)?;
        if !super::is_uuid_v4(&operation_id)
            || request_digest(&plan.connection_id, &target)? != stored_request
        {
            return Err(BusinessDatabaseError::StorageRejected);
        }
        Ok(Some(AtomStandardListingWorkSeed {
            operation_id,
            plan_id,
            connection_id: plan.connection_id,
            target,
            request_digest: stored_request,
            reconciliation_only: status != "queued",
            retry_after,
        }))
    }

    pub(crate) fn check_atom_standard_listing_scope(
        &self,
        work: &AtomStandardListingWorkSeed,
        dispatch: bool,
        context: &ExecutionEvidenceContext,
    ) -> Result<()> {
        let db = self.store.raw_connection();
        let workspace = &self.workspace_id;
        if context.workspace_id != *workspace {
            return Err(STALE);
        }
        execution_evidence::require_no_barrier(db, workspace)?;
        let scan = current_scan(db, workspace, &work.connection_id)?;
        if scan.incarnation != work.incarnation()
            || current_asset_generation(db, workspace, work.domain())?
                != work.target.asset_generation
        {
            return Err(STALE);
        }
        let approval = if dispatch || !work.reconciliation_only {
            Some((
                &context.source_device_id,
                &context.source_installation_digest,
            ))
        } else {
            None
        };
        let status = if dispatch {
            "running"
        } else if work.reconciliation_only {
            "reconcile"
        } else {
            "queued"
        };
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM operation_attempts a
                 JOIN operations o USING(workspace_id,operation_id,plan_id)
                 JOIN operation_plans op USING(workspace_id,plan_id)
                 JOIN afternic_listing_approvals p USING(workspace_id,operation_id,plan_id)
                 WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
                   AND a.request_digest=?5 AND a.retry_after IS ?6 AND a.attempt_number=1
                   AND o.phase='running' AND op.phase='executing' AND op.operation_kind=?15
                   AND (a.status=?7 OR (?7='reconcile' AND a.status IN ('running','waiting_remote')))
                   AND p.action=?16 AND (?8 IS NULL OR (
                     p.source_device_id=?8 AND p.source_installation_digest=?9 AND p.active_lease_epoch=?10
                     AND p.credential_epoch=?11 AND p.signing_key_id=?12 AND p.signing_key_version=?13))
                   AND (NOT ?14 OR EXISTS(SELECT 1 FROM device_execution_fact_outbox f
                     WHERE f.workspace_id=a.workspace_id AND f.operation_id=a.operation_id
                       AND f.item_id=a.item_id AND f.attempt_number=1
                       AND f.source_device_id=?8 AND f.active_lease_epoch=?10
                       AND f.source_installation_digest=?9
                       AND json_extract(f.envelope_json,'$.authorizationHash')=?17
                       AND json_extract(f.envelope_json,'$.eventType')='atom_standard_listing_dispatch_claimed')))",
                params![
                    workspace,
                    work.operation_id,
                    work.plan_id,
                    work.target.item_id,
                    work.request_digest,
                    if dispatch {
                        None
                    } else {
                        work.retry_after.as_deref()
                    },
                    status,
                    approval.map(|pair| pair.0),
                    approval.map(|pair| pair.1),
                    execution_evidence::sql(context.active_lease_epoch)?,
                    execution_evidence::sql(context.credential_epoch)?,
                    context.signing_key_id,
                    execution_evidence::sql(context.signing_key_version)?,
                    dispatch,
                    KIND,
                    ACTION,
                    context.authorization_hash
                ],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if !exists {
            return Err(STALE);
        }
        Ok(())
    }

    pub(crate) fn claim_atom_standard_listing<G>(
        &mut self,
        work: &AtomStandardListingWorkSeed,
        remote_inventory: &[String],
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        if context.workspace_id != self.workspace_id || work.reconciliation_only {
            return Err(STALE);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        require_absent_in_remote_inventory(remote_inventory, work.domain())?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let scan = current_scan(&tx, workspace, &work.connection_id)?;
        let confirmed_present: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM marketplace_listing_observations m
                 WHERE m.workspace_id=?1 AND m.entity_id=?2 AND m.observation_run_id=?3
                   AND m.binding_connection_id=?4 AND m.marketplace_kind='atom' AND m.confirmed=1)",
                params![
                    workspace,
                    work.domain(),
                    scan.observation_run,
                    work.connection_id
                ],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if scan.incarnation != work.target.connection_incarnation_id
            || confirmed_present
            || current_asset_generation(&tx, workspace, work.domain())?
                != work.target.asset_generation
            || request_digest(&work.connection_id, &work.target)? != work.request_digest
        {
            return Err(STALE);
        }
        ensure_atom_standard_claim_ready(&tx, workspace, work, context)?;
        marketplace_approval::record_claim(
            PURPOSE,
            &tx,
            context,
            &work.operation_id,
            &work.plan_id,
            &work.target.item_id,
            &work.request_digest,
            signer,
        )?;
        let changed = tx
            .execute(
                "UPDATE operation_attempts SET status='running',started_at=?6,retry_after=NULL,error_code=NULL
                 WHERE workspace_id=?1 AND operation_id=?2 AND plan_id=?3 AND item_id=?4
                   AND request_digest=?5 AND attempt_number=1 AND status='queued'",
                params![
                    workspace,
                    work.operation_id,
                    work.plan_id,
                    work.target.item_id,
                    work.request_digest,
                    at
                ],
            )
            .map_err(storage)?;
        if changed != 1 {
            return Err(STALE);
        }
        next_sequence(&tx, at)?;
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "the observed readback, claimed work, and signing authority are separate inputs"
    )]
    pub(crate) fn settle_atom_standard_listing_observation<G>(
        &mut self,
        work: &AtomStandardListingWorkSeed,
        readback: AtomStandardListingReadback,
        retry_after_seconds: Option<u32>,
        observed_at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        if context.workspace_id != self.workspace_id
            || !work.reconciliation_only
            || request_digest(&work.connection_id, &work.target)? != work.request_digest
        {
            return Err(STALE);
        }
        validate_timestamp(Some(observed_at.to_owned()))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let scan = current_scan(&tx, workspace, &work.connection_id)?;
        if scan.incarnation != work.target.connection_incarnation_id
            || current_asset_generation(&tx, workspace, work.domain())?
                != work.target.asset_generation
        {
            return Err(STALE);
        }
        let item = &work.target.item_id;
        let started_at: String = tx
            .query_row(
                "SELECT a.started_at FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
                 JOIN operation_plans p USING(workspace_id,plan_id)
                 WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
                   AND a.attempt_number=1 AND a.request_digest=?5 AND a.status IN ('running','waiting_remote')
                   AND a.retry_after IS ?6 AND p.operation_kind=?7 AND p.phase='executing' AND o.phase='running'",
                params![
                    workspace,
                    work.operation_id,
                    work.plan_id,
                    item,
                    work.request_digest,
                    work.retry_after,
                    KIND
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or(STALE)?;
        let at = observed_at.max(&started_at);
        let (outcome, reason) = readback.evidence();
        let (audit_id, audit_digest) = marketplace_approval::record_reconciliation(
            PURPOSE,
            &tx,
            context,
            &work.operation_id,
            item,
            &work.request_digest,
            outcome,
            signer,
        )?;
        persist_atom_reconciliation_outcome(
            &tx,
            &AtomReconciliationWrite {
                workspace,
                work,
                at,
                audit_id: &audit_id,
                audit_digest: &audit_digest,
                reason,
                retry_after_seconds,
                occurred_at: &context.occurred_at,
                source_device_id: &context.source_device_id,
                active_lease_epoch: context.active_lease_epoch,
            },
        )?;
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }

    pub(crate) fn defer_or_refuse_atom_standard_listing<G>(
        &mut self,
        work: &AtomStandardListingWorkSeed,
        remote_present: bool,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        if context.workspace_id != self.workspace_id || work.reconciliation_only {
            return Err(STALE);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let reason = match current_scan(&tx, workspace, &work.connection_id) {
            Ok(scan) if scan.incarnation == work.target.connection_incarnation_id => {
                let confirmed_present: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM marketplace_listing_observations m
                         WHERE m.workspace_id=?1 AND m.entity_id=?2 AND m.observation_run_id=?3
                           AND m.binding_connection_id=?4 AND m.marketplace_kind='atom' AND m.confirmed=1)",
                        params![workspace, work.domain(), scan.observation_run, work.connection_id],
                        |row| row.get(0),
                    )
                    .map_err(storage)?;
                match current_asset_generation(&tx, workspace, work.domain()) {
                    Ok(generation) if generation == work.target.asset_generation => {
                        (confirmed_present || remote_present).then_some("provider_state_blocked")
                    }
                    Ok(_) | Err(BusinessDatabaseError::MutationStale) => {
                        Some("precondition_changed")
                    }
                    Err(error) => return Err(error),
                }
            }
            Ok(_) | Err(BusinessDatabaseError::MutationStale) => Some("connection_changed"),
            Err(error) => return Err(error),
        };
        let item = &work.target.item_id;
        let queued: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
                 WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
                   AND a.attempt_number=1 AND a.request_digest=?5 AND a.status='queued' AND a.retry_after IS ?6
                   AND o.phase='running')",
                params![workspace, work.operation_id, work.plan_id, item, work.request_digest, work.retry_after],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if !queued {
            return Err(STALE);
        }
        if let Some(reason) = reason {
            let (audit_id, audit_digest) = marketplace_approval::record_preflight_refusal(
                PURPOSE,
                &tx,
                context,
                &work.operation_id,
                &work.plan_id,
                item,
                &work.request_digest,
                reason,
                signer,
            )?;
            tx.execute(
                "UPDATE operation_attempts SET status='failed_final',started_at=?4,completed_at=?4,
                 retry_after=NULL,error_code=?5 WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
                params![workspace, work.operation_id, item, at, reason],
            )
            .map_err(storage)?;
            tx.execute(
                "INSERT INTO operation_results(workspace_id,operation_id,plan_id,item_id,attempt_number,result_version,
                 outcome,result_json,evidence_digest,observed_at)
                 VALUES(?1,?2,?3,?4,1,1,'failed_final',json_object('schemaVersion',1,'auditEventId',?5,'reason',?6),?7,?8)",
                params![workspace, work.operation_id, work.plan_id, item, audit_id, reason, audit_digest, at],
            )
            .map_err(storage)?;
            finish_operation(&tx, work, workspace, at, next_sequence(&tx, at)?)?;
        } else {
            tx.execute(
                "UPDATE operation_attempts SET retry_after=strftime('%Y-%m-%dT%H:%M:%SZ',?4,'+60 seconds'),error_code='read_failed'
                 WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
                params![workspace, work.operation_id, item, context.occurred_at],
            )
            .map_err(storage)?;
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }
}
