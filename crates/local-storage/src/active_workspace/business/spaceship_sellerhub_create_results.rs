//! Exact seller-account observations of the existing creation claim.
use super::{
    BusinessDatabase, BusinessDatabaseError, EvidenceSigner, ExecutionEvidenceContext, KIND,
    OptionalExtension, Result, SellerHubCreateWork, TransactionBehavior, current_asset_generation,
    current_scan, execution_evidence, marketplace_approval, next_sequence, params, request_digest,
    storage, validate_timestamp,
};
use crate::DesktopSellerHubListingState;
use crate::active_workspace::business::{
    afternic::random_id,
    spaceship_sellerhub::{
        displayed_price, listing_observation_digest, listing_resource_digest,
        queue_scan_in_transaction, upsert_sellerhub_listing_binding,
    },
};
use marketplace_approval::{ApprovalPurpose, ReconciliationOutcome};

#[derive(Clone, Copy)]
pub enum SellerHubCreateReadback {
    Published,
    OwnershipPending,
    TermsUnconfirmed,
    StateBlocked,
    ReadFailed,
}

impl SellerHubCreateReadback {
    pub(super) fn evidence(self) -> (ReconciliationOutcome, Option<&'static str>) {
        match self {
            Self::Published => (ReconciliationOutcome::Matched, None),
            Self::OwnershipPending => (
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

impl BusinessDatabase {
    #[expect(
        clippy::too_many_arguments,
        reason = "the observed state, claimed work, and signing authority are separate inputs"
    )]
    #[expect(
        clippy::too_many_lines,
        reason = "the signed readback, DNS cancellation and inventory refresh share one commit fence"
    )]
    pub(crate) fn settle_sellerhub_create_observation<G>(
        &mut self,
        work: &SellerHubCreateWork,
        readback: SellerHubCreateReadback,
        retry_after_seconds: Option<u32>,
        observed_at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let stale = BusinessDatabaseError::MutationStale;
        if context.workspace_id != self.workspace_id
            || !work.reconciliation_only
            || request_digest(&work.connection_id, &work.target)? != work.request_digest
        {
            return Err(stale);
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
            || current_asset_generation(&tx, workspace, &work.target.terms.domain)?
                != work.target.asset_generation
        {
            return Err(stale);
        }
        let item = &work.target.item_id;
        let started_at: String = tx.query_row(
            "SELECT a.started_at FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
             JOIN operation_plans p USING(workspace_id,plan_id)
             WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
               AND a.attempt_number=1 AND a.request_digest=?5 AND a.status IN ('running','waiting_remote')
               AND a.retry_after IS ?6 AND p.operation_kind=?7 AND p.phase='executing' AND o.phase='running'",
            params![workspace,work.operation_id,work.plan_id,item,work.request_digest,work.retry_after,KIND],
            |row| row.get(0),
        ).optional().map_err(storage)?.ok_or(stale)?;
        let at = observed_at.max(&started_at);
        let (outcome, reason) = readback.evidence();
        let (audit_id, audit_digest) = marketplace_approval::record_reconciliation(
            ApprovalPurpose::SellerHubCreateListing,
            &tx,
            context,
            &work.operation_id,
            item,
            &work.request_digest,
            outcome,
            signer,
        )?;
        let (status, completed_at, next_read) = if reason.is_none() {
            ("succeeded", Some(at), None)
        } else {
            let retry = retry_after_seconds.unwrap_or(30).max(30);
            let due: String = tx
                .query_row(
                    "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'+'||?2||' seconds')",
                    params![context.occurred_at, retry],
                    |row| row.get(0),
                )
                .map_err(storage)?;
            validate_timestamp(Some(due.clone()))
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            ("waiting_remote", None, Some(due))
        };
        let sequence = next_sequence(&tx, at)?;
        tx.execute(
            "UPDATE operation_attempts SET status=?4,completed_at=?5,retry_after=?6,error_code=?7
             WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
            params![
                workspace,
                work.operation_id,
                item,
                status,
                completed_at,
                next_read,
                reason
            ],
        )
        .map_err(storage)?;
        tx.execute(
            "INSERT INTO operation_results(workspace_id,operation_id,plan_id,item_id,attempt_number,result_version,
              outcome,result_json,evidence_digest,observed_at)
             SELECT ?1,?2,?3,?4,1,coalesce(max(result_version),0)+1,?5,
                 json_object('schemaVersion',1,'auditEventId',?6,'reason',?7),?8,?9
             FROM operation_results WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?4",
            params![workspace,work.operation_id,work.plan_id,item,status,audit_id,reason,audit_digest,at],
        ).map_err(storage)?;
        if status == "succeeded" {
            super::dns_verification::cancel_after_listing_verified(
                &tx,
                workspace,
                &work.operation_id,
                item,
                sequence,
                at,
            )?;
            record_immediate_create_observation(&tx, workspace, work, at, sequence)?;
            queue_scan_in_transaction(
                &tx,
                workspace,
                &work.connection_id,
                (&context.source_device_id, context.active_lease_epoch),
            )?;
            finish_operation(&tx, work, workspace, at, sequence)?;
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }
}

impl BusinessDatabase {
    pub(crate) fn defer_or_refuse_sellerhub_create<G>(
        &mut self,
        work: &SellerHubCreateWork,
        remote_present: bool,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let stale = BusinessDatabaseError::MutationStale;
        if context.workspace_id != self.workspace_id || work.reconciliation_only {
            return Err(stale);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        execution_evidence::require_no_barrier(&tx, workspace)?;
        let current = current_scan(&tx, workspace, &work.connection_id);
        let reason = match current {
            Ok(scan) if scan.incarnation == work.target.connection_incarnation_id => {
                match current_asset_generation(&tx, workspace, &work.target.terms.domain) {
                    Ok(generation) if generation == work.target.asset_generation => {
                        remote_present.then_some("provider_state_blocked")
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
        let queued: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM operation_attempts a JOIN operations o USING(workspace_id,operation_id,plan_id)
             WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.plan_id=?3 AND a.item_id=?4
               AND a.attempt_number=1 AND a.request_digest=?5 AND a.status='queued' AND a.retry_after IS ?6
               AND o.phase='running')",
            params![workspace,work.operation_id,work.plan_id,item,work.request_digest,work.retry_after],
            |row| row.get(0),
        ).map_err(storage)?;
        if !queued {
            return Err(stale);
        }
        if let Some(reason) = reason {
            let (audit_id, audit_digest) = marketplace_approval::record_preflight_refusal(
                ApprovalPurpose::SellerHubCreateListing,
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
                params![workspace,work.operation_id,item,at,reason],
            ).map_err(storage)?;
            tx.execute(
                "INSERT INTO operation_results(workspace_id,operation_id,plan_id,item_id,attempt_number,result_version,
                 outcome,result_json,evidence_digest,observed_at)
                 VALUES(?1,?2,?3,?4,1,1,'failed_final',json_object('schemaVersion',1,'auditEventId',?5,'reason',?6),?7,?8)",
                params![workspace,work.operation_id,work.plan_id,item,audit_id,reason,audit_digest,at],
            ).map_err(storage)?;
            finish_operation(&tx, work, workspace, at, next_sequence(&tx, at)?)?;
        } else {
            tx.execute(
                "UPDATE operation_attempts SET retry_after=strftime('%Y-%m-%dT%H:%M:%SZ',?4,'+60 seconds')
                 WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
                params![workspace,work.operation_id,item,context.occurred_at],
            ).map_err(storage)?;
        }
        let _guard = guard()?;
        tx.commit().map_err(storage)
    }
}

fn finish_operation(
    tx: &rusqlite::Connection,
    work: &SellerHubCreateWork,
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

fn sellerhub_usd_amount(cents: u64) -> String {
    if cents.is_multiple_of(100) {
        (cents / 100).to_string()
    } else {
        format!("{}.{:02}", cents / 100, cents % 100)
    }
}

fn record_immediate_create_observation(
    tx: &rusqlite::Connection,
    workspace: &str,
    work: &SellerHubCreateWork,
    at: &str,
    sequence: i64,
) -> Result<()> {
    let domain = &work.target.terms.domain;
    let raw_usd = sellerhub_usd_amount(work.target.terms.price_cents);
    let amount = displayed_price(Some(&raw_usd))?;
    let anchor_scan_rowid: i64 = tx
        .query_row(
            "SELECT max(rowid) FROM spaceship_sellerhub_scans
             WHERE workspace_id=?1 AND connection_id=?2",
            params![workspace, work.connection_id],
            |row| row.get::<_, Option<i64>>(0),
        )
        .map_err(storage)?
        .ok_or(BusinessDatabaseError::MutationStale)?;
    let run_id = random_id()?;
    tx.execute(
        "INSERT INTO provider_observation_runs
           (workspace_id,observation_run_id,connection_id,observation_capability,started_at,status,connector_version)
         VALUES (?1,?2,?3,'marketplace',?4,'running','spaceship-sellerhub-create-v1')",
        params![workspace, run_id, work.connection_id, at],
    )
    .map_err(storage)?;
    tx.execute(
        "INSERT INTO spaceship_sellerhub_immediate_anchors
           (workspace_id,observation_run_id,connection_id,anchor_scan_rowid)
         VALUES (?1,?2,?3,?4)",
        params![workspace, run_id, work.connection_id, anchor_scan_rowid],
    )
    .map_err(storage)?;
    let state = DesktopSellerHubListingState::OnSale;
    let provider_resource_digest = listing_resource_digest(domain, state, Some(&raw_usd));
    let (resource, binding_generation) = upsert_sellerhub_listing_binding(
        tx,
        workspace,
        &work.connection_id,
        &work.target.connection_incarnation_id,
        domain,
        work.target.asset_generation,
        sequence,
        at,
        &provider_resource_digest,
        state,
    )?;
    let observed = listing_observation_digest(&resource, domain, state)?;
    tx.execute(
        "INSERT INTO provider_observation_targets
           (workspace_id,observation_run_id,entity_id,ordinal,status,requested_at)
         VALUES (?1,?2,?3,0,'requested',?4)",
        params![workspace, run_id, domain, at],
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
            domain,
            state.listing_status(),
            at,
            observed,
            amount,
            work.connection_id,
            resource,
            binding_generation,
            work.target.asset_generation,
        ],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE provider_observation_targets SET status='succeeded',completed_at=?1
         WHERE workspace_id=?2 AND observation_run_id=?3 AND entity_id=?4",
        params![at, workspace, run_id, domain],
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::{
        DomainAssetWrite, LocalDatabaseKey, SellerHubInventoryCommit,
    };
    use crate::{
        DesktopSellerHubCreateApproveRequest, DesktopSellerHubCreatePreviewRequest,
        DesktopSellerHubListingFact,
    };
    use serde_json::json;

    #[test]
    fn published_create_projects_immediately_even_from_empty_scan_and_yields_to_next_full_scan() {
        const AT: &str = "2026-11-20T00:00:00Z";
        const LATER: &str = "2026-11-20T00:00:30Z";
        const EXECUTION: (&str, u64) = ("device-local", 1);

        let dir = crate::test_tempdir::tempdir().unwrap();
        let mut db = BusinessDatabase::open(
            &dir.path().join("workspace.db"),
            &LocalDatabaseKey::from_bytes([0x6b; 32]),
            "workspace-local",
        )
        .unwrap();
        db.upsert_domain_asset(
            "550e8400-e29b-41d4-a716-446655440099",
            AT,
            &DomainAssetWrite {
                entity_id: "fresh.test".to_owned(),
                portfolio_id: None,
                note: None,
                tags: Vec::new(),
                target_price: None,
            },
        )
        .unwrap();
        let initial = db
            .prepare_sellerhub_connection("SellerHub", AT, EXECUTION, || Ok(()))
            .unwrap();
        // Start from a 0-listing SellerHub scan (`observation_run_id` is NULL).
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &initial,
                listings: &[],
                device_id: EXECUTION.0,
                lease_epoch: EXECUTION.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let req: DesktopSellerHubCreatePreviewRequest = serde_json::from_value(json!({
            "schemaVersion": 1,
            "connectionId": initial.connection_id,
            "items": [{ "domain": "fresh.test", "priceCents": 250_000 }]
        }))
        .unwrap();
        let preview = db.preview_sellerhub_create(&req, AT, AT, || Ok(())).unwrap();
        let (ctx, mut signer) = execution_evidence::test_context("workspace-local", AT);
        let approve: DesktopSellerHubCreateApproveRequest = serde_json::from_value(json!({
            "schemaVersion": 1,
            "planId": preview.plan_id,
            "planHash": preview.plan_hash
        }))
        .unwrap();
        db.approve_sellerhub_create(&approve, AT, &ctx, &mut signer, |_| Ok(()))
            .unwrap();
        let queued = db.next_sellerhub_create_work(true, &ctx).unwrap().unwrap();
        db.claim_sellerhub_create(&queued, &[], AT, &ctx, &mut signer, || Ok(()))
            .unwrap();
        let readonly = db.next_sellerhub_create_work(false, &ctx).unwrap().unwrap();
        db.settle_sellerhub_create_observation(
            &readonly,
            SellerHubCreateReadback::Published,
            None,
            LATER,
            &ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();

        // Immediate 0ms visibility in both Domain Detail and Sales Desk before background scan runs.
        let detail = db.read_domain_detail("fresh.test").unwrap();
        assert_eq!(detail.market_listings.len(), 1);
        assert_eq!(detail.market_listings[0].marketplace, "spaceship");
        assert_eq!(detail.market_listings[0].listing_status, "active");
        assert_eq!(detail.market_listings[0].asking_price.as_ref().unwrap().amount, "2500");
        let sales = db.read_sales(0, 20).unwrap();
        assert_eq!(sales.window.rows.len(), 1);
        assert_eq!(sales.window.rows[0].entity_id, "fresh.test");
        assert_eq!(sales.window.rows[0].listing.asking_price.as_ref().unwrap().amount, "2500");

        verify_followup_scans(&mut db, &initial.connection_id, &ctx);
    }

    fn verify_followup_scans(
        db: &mut BusinessDatabase,
        connection_id: &str,
        ctx: &ExecutionEvidenceContext,
    ) {
        let followup_seed = db.sellerhub_connection(connection_id).unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &followup_seed,
                listings: &[DesktopSellerHubListingFact {
                    domain: "fresh.test".to_owned(),
                    state: DesktopSellerHubListingState::OnSale,
                    enabled_bin_price_usd: Some("2600".to_owned()),
                }],
                device_id: &ctx.source_device_id,
                lease_epoch: ctx.active_lease_epoch,
                at: "2026-11-20T00:01:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        let after_followup = db.read_domain_detail("fresh.test").unwrap();
        assert_eq!(after_followup.market_listings[0].asking_price.as_ref().unwrap().amount, "2600");
        let empty_seed = db
            .queue_sellerhub_scan(
                connection_id,
                (&ctx.source_device_id, ctx.active_lease_epoch),
                || Ok(()),
            )
            .unwrap();
        db.import_sellerhub_inventory(
            &SellerHubInventoryCommit {
                seed: &empty_seed,
                listings: &[],
                device_id: &ctx.source_device_id,
                lease_epoch: ctx.active_lease_epoch,
                at: "2026-11-20T00:02:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        let after_empty_scan = db.read_domain_detail("fresh.test").unwrap();
        assert!(after_empty_scan.market_listings[0].actions.is_empty());
    }
}
