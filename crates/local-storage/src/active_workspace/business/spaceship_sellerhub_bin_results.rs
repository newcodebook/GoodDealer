//! Store exact read outcomes without creating another attempt for an uncertain write.
use super::{
    BusinessDatabase, BusinessDatabaseError, Connection, DesktopSellerHubListingFact,
    DesktopSellerHubListingState, EvidenceSigner, ExecutionEvidenceContext, OptionalExtension,
    PLAN_KIND, Result, SellerHubBinWorkSeed, TransactionBehavior, execution_evidence, load_target,
    next_sequence, params, price_cents, provider_block_reason, request_digest, storage,
    validate_timestamp,
};
use crate::active_workspace::business::{
    afternic::random_id,
    spaceship_sellerhub::{
        displayed_price, listing_observation_digest, listing_resource_digest,
        queue_scan_in_transaction, upsert_sellerhub_listing_binding,
    },
};
use execution_evidence::marketplace_approval::{
    self as evidence, ApprovalPurpose, ReconciliationOutcome,
};

const RECONCILIATION_EXPIRY_SECONDS: i64 = 180;

impl BusinessDatabase {
    #[expect(
        clippy::too_many_arguments,
        reason = "exact work, observation and signed authority have separate trust boundaries"
    )]
    pub(crate) fn settle_sellerhub_bin_observation<G>(
        &mut self,
        work: &SellerHubBinWorkSeed,
        observation: Option<&DesktopSellerHubListingFact>,
        retry_after_seconds: Option<u32>,
        provider_rejected: bool,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let stale = BusinessDatabaseError::MutationStale;
        let target = &work.target;
        if context.workspace_id != self.workspace_id
            || request_digest(target)? != work.request_digest
        {
            return Err(stale);
        }
        if observation.is_some_and(|fact| fact.domain != target.domain) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let started = current_attempt_start(&tx, workspace, work)?;
        let outcome = observed_bin_price(observation);
        let blocked = provider_block_reason(&tx, workspace, target)?;
        if work.needs_reconciliation && blocked.is_some() {
            return Err(stale);
        }
        let expired = work.needs_reconciliation
            && !provider_rejected
            && started
                .as_deref()
                .map(|started_at| reconciliation_expired(&tx, started_at, &context.occurred_at))
                .transpose()?
                .unwrap_or(false);
        let reconciliation_failure_reason = if provider_rejected {
            Some("provider_rejected")
        } else if expired {
            Some("reconciliation_expired")
        } else {
            None
        };
        let terminal = observation_evidence(
            &tx,
            work,
            outcome,
            at,
            context,
            signer,
            blocked,
            reconciliation_failure_reason,
        )?;
        let at = at.max(started.as_deref().unwrap_or(at));
        let sequence = next_sequence(&tx, at)?;
        if let Some((status, reason, audit_id, audit_hash)) = terminal {
            finish_item(
                &tx,
                workspace,
                work,
                at,
                sequence,
                status,
                reason,
                &audit_id,
                &audit_hash,
            )?;
            if status == "succeeded" {
                record_immediate_bin_observation(&tx, workspace, work, observation, at, sequence)?;
                queue_scan_in_transaction(
                    &tx,
                    workspace,
                    &target.connection_id,
                    (&context.source_device_id, context.active_lease_epoch),
                )?;
            }
        } else {
            let retry = retry_after_seconds.unwrap_or(30).max(30);
            let due: String = tx
                .query_row(
                    "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'+'||?2||' seconds')",
                    params![context.occurred_at, retry],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            validate_timestamp(Some(due.clone()))
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            tx.execute(
                "UPDATE operation_attempts SET retry_after=?4
                 WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
                params![workspace, work.operation_id, target.item_id, due],
            )
            .map_err(storage)?;
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }
}

fn record_immediate_bin_observation(
    tx: &Connection,
    workspace: &str,
    work: &SellerHubBinWorkSeed,
    observation: Option<&DesktopSellerHubListingFact>,
    at: &str,
    sequence: i64,
) -> Result<()> {
    let target = &work.target;
    let fact = observation.ok_or(BusinessDatabaseError::StorageRejected)?;
    let asset_generation: i64 = tx
        .query_row(
            "SELECT entity_generation FROM domain_assets
             WHERE workspace_id=?1 AND entity_id=?2 AND deleted_at IS NULL",
            params![workspace, target.domain],
            |row| row.get(0),
        )
        .map_err(storage)?;
    let amount = displayed_price(fact.enabled_bin_price_usd.as_deref())?;
    let run_id = random_id()?;
    tx.execute(
        "INSERT INTO provider_observation_runs
           (workspace_id,observation_run_id,connection_id,observation_capability,started_at,status,connector_version)
         VALUES (?1,?2,?3,'marketplace',?4,'running','spaceship-sellerhub-bin-v1')",
        params![workspace, run_id, target.connection_id, at],
    )
    .map_err(storage)?;
    let provider_resource_digest = listing_resource_digest(
        &target.domain,
        fact.state,
        fact.enabled_bin_price_usd.as_deref(),
    );
    let (resource, binding_generation) = upsert_sellerhub_listing_binding(
        tx,
        workspace,
        &target.connection_id,
        &target.connection_incarnation_id,
        &target.domain,
        asset_generation,
        sequence,
        at,
        &provider_resource_digest,
        fact.state,
    )?;
    let observed = listing_observation_digest(&resource, &target.domain, fact.state)?;
    tx.execute(
        "INSERT INTO provider_observation_targets
           (workspace_id,observation_run_id,entity_id,ordinal,status,requested_at)
         VALUES (?1,?2,?3,0,'requested',?4)",
        params![workspace, run_id, target.domain, at],
    )
    .map_err(storage)?;
    tx.execute(
        "INSERT INTO marketplace_listing_observations
           (workspace_id,listing_observation_id,observation_run_id,entity_id,marketplace_kind,
            listing_status,observed_at,provider_version_token,observation_availability,
            evidence_status,asking_price_currency,asking_price_amount,binding_connection_id,
            binding_resource_digest,binding_generation,sellerhub_asset_generation)
         VALUES (?1,?2,?3,?4,'spaceship',?5,?6,?7,'available','confirmed',
            CASE WHEN ?8 IS NOT NULL THEN 'USD' END,?8,?9,?10,?11,?12)",
        params![
            workspace,
            random_id()?,
            run_id,
            target.domain,
            fact.state.listing_status(),
            at,
            observed,
            amount,
            target.connection_id,
            resource,
            binding_generation,
            asset_generation,
        ],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE provider_observation_targets SET status='succeeded',completed_at=?1
         WHERE workspace_id=?2 AND observation_run_id=?3 AND entity_id=?4",
        params![at, workspace, run_id, target.domain],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE provider_observation_runs SET status='succeeded',completed_at=?1
         WHERE workspace_id=?2 AND observation_run_id=?3",
        params![at, workspace, run_id],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE active_workspace_metadata SET last_successful_provider_observation_at=?1,updated_at=?1
         WHERE singleton=1",
        [at],
    )
    .map_err(storage)?;
    Ok(())
}

type TerminalObservation = (&'static str, Option<&'static str>, String, String);

#[expect(
    clippy::too_many_arguments,
    reason = "evidence recording checks work, readback outcome, preflight blocks, and signed authority separately"
)]
fn observation_evidence(
    tx: &Connection,
    work: &SellerHubBinWorkSeed,
    outcome: ObservedBinPrice,
    at: &str,
    context: &ExecutionEvidenceContext,
    signer: &mut EvidenceSigner<'_>,
    blocked: Option<&'static str>,
    reconciliation_failure_reason: Option<&'static str>,
) -> Result<Option<TerminalObservation>> {
    let target = &work.target;
    let workspace = &context.workspace_id;
    let terminal = if work.needs_reconciliation {
        let kind = match outcome {
            ObservedBinPrice::Price(cents) if cents == target.price_cents => {
                ReconciliationOutcome::Matched
            }
            ObservedBinPrice::ReadFailed => ReconciliationOutcome::ReadFailed,
            _ => ReconciliationOutcome::Different,
        };
        let (audit_id, audit_hash) = evidence::record_reconciliation(
            ApprovalPurpose::SellerHubBinPrice,
            tx,
            context,
            &work.operation_id,
            &target.item_id,
            &work.request_digest,
            kind,
            signer,
        )?;
        match kind {
            ReconciliationOutcome::Matched => Some(("succeeded", None, audit_id, audit_hash)),
            ReconciliationOutcome::Different | ReconciliationOutcome::ReadFailed => {
                reconciliation_failure_reason
                    .map(|reason| ("failed_final", Some(reason), audit_id, audit_hash))
            }
            _ => None,
        }
    } else {
        let reason = if let Some(reason) = blocked {
            Some(reason)
        } else {
            let current = load_target(
                tx,
                workspace,
                &target.connection_id,
                &target.domain,
                target.price_cents,
                at,
                target.item_id.clone(),
            );
            match current {
                Ok(current) if current == *target => match outcome {
                    ObservedBinPrice::ReadFailed => None,
                    ObservedBinPrice::Price(cents) if cents == target.previous_price_cents => {
                        return Err(BusinessDatabaseError::MutationStale);
                    }
                    ObservedBinPrice::Price(_) => Some("precondition_changed"),
                    ObservedBinPrice::Blocked => Some("provider_state_blocked"),
                },
                Ok(_)
                | Err(BusinessDatabaseError::InvalidInput | BusinessDatabaseError::MutationStale) => {
                    Some("precondition_changed")
                }
                Err(other) => return Err(other),
            }
        };
        if let Some(reason) = reason {
            let (audit_id, audit_hash) = evidence::record_preflight_refusal(
                ApprovalPurpose::SellerHubBinPrice,
                tx,
                context,
                &work.operation_id,
                &work.plan_id,
                &target.item_id,
                &work.request_digest,
                reason,
                signer,
            )?;
            Some(("failed_final", Some(reason), audit_id, audit_hash))
        } else {
            None
        }
    };
    Ok(terminal)
}

pub(super) fn current_attempt_start(
    tx: &Connection,
    workspace: &str,
    work: &SellerHubBinWorkSeed,
) -> Result<Option<String>> {
    let target = &work.target;
    let status = if work.needs_reconciliation {
        "running"
    } else {
        "queued"
    };
    let current: Option<Option<String>> = tx
        .query_row(
            "SELECT a.started_at FROM operation_attempts a
         JOIN operation_plans p USING(workspace_id,plan_id)
         JOIN operations o USING(workspace_id,operation_id,plan_id)
         WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
          AND a.request_digest=?5 AND a.attempt_number=1 AND a.status=?6 AND a.retry_after IS ?7
          AND p.operation_kind=?8 AND p.phase='executing' AND o.phase='running'",
            params![
                workspace,
                work.operation_id,
                work.plan_id,
                target.item_id,
                work.request_digest,
                status,
                work.retry_after,
                PLAN_KIND
            ],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage)?;
    current.ok_or(BusinessDatabaseError::MutationStale)
}

fn reconciliation_expired(tx: &Connection, started_at: &str, current_at: &str) -> Result<bool> {
    let elapsed: Option<i64> = tx
        .query_row(
            "SELECT CAST(strftime('%s', ?1) AS INTEGER) - CAST(strftime('%s', ?2) AS INTEGER)",
            params![current_at, started_at],
            |r| r.get(0),
        )
        .map_err(storage)?;
    let elapsed = elapsed.ok_or(BusinessDatabaseError::StorageRejected)?;
    Ok(elapsed >= RECONCILIATION_EXPIRY_SECONDS)
}

#[derive(Clone, Copy)]
enum ObservedBinPrice {
    Price(u64),
    Blocked,
    ReadFailed,
}

fn observed_bin_price(observation: Option<&DesktopSellerHubListingFact>) -> ObservedBinPrice {
    match observation {
        None => ObservedBinPrice::ReadFailed,
        Some(fact) if matches!(fact.state, DesktopSellerHubListingState::OnSale) => fact
            .enabled_bin_price_usd
            .as_deref()
            .and_then(price_cents)
            .map_or(ObservedBinPrice::Blocked, ObservedBinPrice::Price),
        Some(_) => ObservedBinPrice::Blocked,
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "the completed status and signed audit must be persisted together"
)]
fn finish_item(
    tx: &Connection,
    workspace: &str,
    work: &SellerHubBinWorkSeed,
    at: &str,
    sequence: i64,
    status: &str,
    reason: Option<&str>,
    audit_id: &str,
    audit_hash: &str,
) -> Result<()> {
    tx.execute(
        "UPDATE operation_attempts SET status=?4,started_at=coalesce(started_at,?5),
         completed_at=?5,retry_after=NULL,error_code=?6
         WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
        params![
            workspace,
            work.operation_id,
            work.target.item_id,
            status,
            at,
            reason
        ],
    )
    .map_err(storage)?;
    tx.execute(
        "INSERT INTO operation_results(workspace_id,operation_id,plan_id,item_id,attempt_number,result_version,
         outcome,result_json,evidence_digest,observed_at)
         VALUES(?1,?2,?3,?4,1,1,?5,json_object('schemaVersion',1,'auditEventId',?6,'reason',?7),?8,?9)",
        params![workspace,work.operation_id,work.plan_id,work.target.item_id,status,audit_id,reason,audit_hash,at],
    ).map_err(storage)?;
    let next_phase: Option<String> = tx
        .query_row(
            "SELECT CASE WHEN sum(status IN ('queued','running'))!=0 THEN NULL
          WHEN sum(status='failed_final')!=0 THEN 'partially_failed' ELSE 'completed' END
         FROM operation_attempts WHERE workspace_id=?1 AND operation_id=?2",
            params![workspace, work.operation_id],
            |r| r.get(0),
        )
        .map_err(storage)?;
    if let Some(phase) = next_phase {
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
