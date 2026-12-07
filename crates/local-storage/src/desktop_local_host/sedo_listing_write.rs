//! Host admission for Sedo listing write preview, confirmation, and Native claims.
use super::{
    DesktopSedoConnection, RuntimeRestriction, database_error, now, require_observe, stored_binding,
};
use crate::{
    BusinessDatabaseError, DesktopLocalHost, DesktopLocalHostError, DesktopNativeCloudAdmission,
    DesktopSedoConnectionState, DesktopSedoListingObservation,
    DesktopSedoListingWriteApproveRequest, DesktopSedoListingWritePreview,
    DesktopSedoListingWritePreviewRequest, DesktopSedoListingWriteStatus,
    DesktopSedoListingWriteStatusRequest, DesktopSedoListingWriteTerms, DesktopSedoWriteAction,
    ProviderAdmission, ProviderExecution, ProviderPlatform, ProviderRole, SedoListingWriteReadback,
    active_workspace::{
        business::{BusinessDatabase, SedoListingWriteWorkSeed},
        capability_qualification::{
            SEDO_MARKETPLACE_OBSERVE as OBSERVE, SEDO_MARKETPLACE_WRITE as WRITE,
            capability_qualified,
        },
    },
    desktop_sync_runtime::{
        DesktopSyncError, DesktopSyncRunAdmission, DesktopSyncRuntime, require_provider_dispatch,
    },
};

/// One Native-only Sedo listing write attempt selected from the durable queue.
pub struct DesktopSedoListingWriteWork {
    slot: ListingSlot,
    seed: SedoListingWriteWorkSeed,
}

enum ListingSlot {
    Active(DesktopSedoConnection),
    Withdrawn(DesktopNativeCloudAdmission),
}

impl DesktopSedoListingWriteWork {
    #[must_use]
    pub fn connection(&self) -> Option<&DesktopSedoConnection> {
        match &self.slot {
            ListingSlot::Active(connection) => Some(connection),
            ListingSlot::Withdrawn(_) => None,
        }
    }

    fn admission(&self) -> &DesktopNativeCloudAdmission {
        match &self.slot {
            ListingSlot::Active(connection) => &connection.admission,
            ListingSlot::Withdrawn(admission) => admission,
        }
    }

    #[must_use]
    pub fn domain(&self) -> &str {
        self.seed.domain()
    }

    #[must_use]
    pub fn action(&self) -> DesktopSedoWriteAction {
        self.seed.action()
    }

    #[must_use]
    pub fn terms(&self) -> &DesktopSedoListingWriteTerms {
        self.seed.terms()
    }

    #[must_use]
    pub fn reconciliation_only(&self) -> bool {
        self.seed.reconciliation_only()
    }
}

/// Minted only by the transaction that commits the first and only dispatch claim.
pub struct DesktopSedoListingWriteClaim(DesktopSedoListingWriteWork);

impl DesktopSedoListingWriteClaim {
    #[must_use]
    pub fn connection(&self) -> Option<&DesktopSedoConnection> {
        self.0.connection()
    }

    #[must_use]
    pub fn terms(&self) -> &DesktopSedoListingWriteTerms {
        self.0.terms()
    }

    #[must_use]
    pub fn into_work(mut self) -> DesktopSedoListingWriteWork {
        self.0.seed.mark_reconciliation_only();
        self.0
    }
}

fn require_write(
    sync: &DesktopSyncRuntime,
    run: &DesktopSyncRunAdmission,
) -> Result<(), DesktopSyncError> {
    require_observe(sync, run)?;
    if !capability_qualified(WRITE) {
        return Err(DesktopSyncError::CapabilityUnqualified);
    }
    sync.require_provider_capability(run, WRITE)
}

fn require_exact_slot(
    db: &BusinessDatabase,
    connection: &DesktopSedoConnection,
) -> Result<(), DesktopSyncError> {
    let found = db
        .sedo_connection(&connection.seed.connection_id)
        .map_err(database_error)?;
    if found.state != DesktopSedoConnectionState::Active
        || found.incarnation_id != connection.seed.incarnation_id
        || found.credential_proof != connection.seed.credential_proof
    {
        return Err(DesktopSyncError::StaleAuthority);
    }
    Ok(())
}

impl DesktopLocalHost {
    /// Freezes exact Sedo listing write terms against active local domain assets and latest scan.
    ///
    /// # Errors
    /// Refuses unavailable authority, missing parking disclosure on insert, out-of-range prices,
    /// or scan precondition mismatches.
    pub fn preview_sedo_listing_write(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopSedoListingWritePreviewRequest,
    ) -> Result<DesktopSedoListingWritePreview, DesktopLocalHostError> {
        let at = now()?;
        self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
            let db = business.database_for_backup();
            sync.recheck_sync_run(db, run)?;
            require_write(sync, run)?;
            require_provider_dispatch(db)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let context = self.execution_evidence_context(run)?;
            let plan = business
                .database_for_backup_mut()
                .preview_sedo_listing_write(request, &at, &context.occurred_at, || {
                    self.require_execution_context(run)
                        .map_err(|_| BusinessDatabaseError::MutationStale)?;
                    fence.verify(sync, run)
                })
                .map_err(database_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(plan)
        })
    }

    /// Approves the stored Sedo write preview once; replay returns the same operation ID.
    ///
    /// # Errors
    /// Refuses expired plans, mismatched hashes, or competing open operations.
    pub fn approve_sedo_listing_write(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopSedoListingWriteApproveRequest,
    ) -> Result<String, DesktopLocalHostError> {
        let at = now()?;
        self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
            let db = business.database_for_backup();
            sync.recheck_sync_run(db, run)?;
            require_write(sync, run)?;
            require_provider_dispatch(db)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let context = self.execution_evidence_context(run)?;
            let mut inserted = false;
            let operation = business
                .database_for_backup_mut()
                .approve_sedo_listing_write(
                    request,
                    &at,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    |deadline| {
                        let current = self
                            .execution_evidence_context(run)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        if deadline.is_some_and(|limit| current.occurred_at.as_str() >= limit) {
                            return Err(BusinessDatabaseError::MutationStale);
                        }
                        fence.verify(sync, run)
                    },
                )
                .map(|(operation_id, changed)| {
                    inserted = changed;
                    operation_id
                })
                .map_err(database_error)?;
            if inserted {
                business.advance_read_generation_after_sync_commit();
            }
            Ok(operation)
        })
    }

    /// Reads redacted persisted Sedo listing write batch status.
    ///
    /// # Errors
    /// Refuses malformed identifiers or unavailable workspace authority.
    pub fn read_sedo_listing_write_status(
        &self,
        request: &DesktopSedoListingWriteStatusRequest,
    ) -> Result<DesktopSedoListingWriteStatus, DesktopLocalHostError> {
        let at = now()?;
        self.with_authorized_business(false, |runtime, authority, _, restriction| {
            let write_qualified = capability_qualified(OBSERVE) && capability_qualified(WRITE);
            let write_entitled = restriction == RuntimeRestriction::Active
                && [OBSERVE, WRITE]
                    .into_iter()
                    .all(|cap| authority.capabilities.iter().any(|value| value == cap));
            runtime
                .database_for_backup()
                .read_sedo_listing_write_status(
                    request,
                    &at,
                    write_qualified,
                    write_entitled,
                    write_qualified && write_entitled,
                )
        })
    }

    /// Selects one due Sedo write attempt under current workspace authority.
    ///
    /// # Errors
    /// Refuses stale authorization, handoff barrier, or corrupt persisted claims.
    pub fn next_sedo_listing_write_work(
        &self,
        admission: DesktopNativeCloudAdmission,
    ) -> Result<Option<DesktopSedoListingWriteWork>, DesktopLocalHostError> {
        self.select_sedo_listing_write_work(admission, false)
    }

    /// Selects one due queued Sedo write attempt while previously dispatched batch items stay in `running`.
    ///
    /// # Errors
    /// Refuses stale authorization, withdrawn write authority, handoff barrier, or corrupt persisted claims.
    pub fn next_sedo_queued_listing_write_work(
        &self,
        admission: DesktopNativeCloudAdmission,
    ) -> Result<Option<DesktopSedoListingWriteWork>, DesktopLocalHostError> {
        self.select_sedo_listing_write_work(admission, true)
    }

    fn select_sedo_listing_write_work(
        &self,
        admission: DesktopNativeCloudAdmission,
        queued_only: bool,
    ) -> Result<Option<DesktopSedoListingWriteWork>, DesktopLocalHostError> {
        let selected = self.with_sync_runtime(Some(&admission.inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_observe(sync, run)?;
            require_provider_dispatch(db)?;
            let context = self.execution_evidence_context(run)?;
            let writable = require_write(sync, run).is_ok();
            let Some(seed) = if queued_only {
                db.next_sedo_queued_listing_write_work(&context, writable)
            } else {
                db.next_sedo_listing_write_work(&context, writable)
            }
            .map_err(database_error)?
            else {
                return Ok(None);
            };
            let connection = match db.sedo_connection(seed.connection_id()) {
                Ok(connection)
                    if connection.incarnation_id == seed.incarnation()
                        && connection.state == DesktopSedoConnectionState::Active =>
                {
                    Some(connection)
                }
                Ok(_) | Err(BusinessDatabaseError::MutationStale)
                    if !seed.reconciliation_only() =>
                {
                    None
                }
                Ok(_) => return Err(DesktopSyncError::StaleAuthority),
                Err(error) => return Err(database_error(error)),
            };
            Ok(Some((seed, connection)))
        })?;
        Ok(
            selected.map(|(seed, connection)| DesktopSedoListingWriteWork {
                slot: match connection {
                    Some(connection) => {
                        ListingSlot::Active(DesktopSedoConnection::new(admission, connection))
                    }
                    None => ListingSlot::Withdrawn(admission),
                },
                seed,
            }),
        )
    }

    /// Rechecks exact credential scope and work preconditions before Native Sedo `DomainListExtended`.
    ///
    /// # Errors
    /// Refuses revoked slots, changed assets, or stale authority.
    pub fn recheck_sedo_listing_write_read(
        &self,
        work: &DesktopSedoListingWriteWork,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.check_sedo_listing_write_io(work, false)
    }

    /// Rechecks the committed one-shot dispatch claim before sending the Sedo write mutation.
    ///
    /// # Errors
    /// Refuses withdrawn write authority or missing signed dispatch claim.
    pub fn recheck_sedo_listing_write_dispatch(
        &self,
        claim: &DesktopSedoListingWriteClaim,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.check_sedo_listing_write_io(&claim.0, true)
    }

    fn check_sedo_listing_write_io(
        &self,
        work: &DesktopSedoListingWriteWork,
        dispatch: bool,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&work.admission().inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            if !dispatch && work.reconciliation_only() {
                require_observe(sync, run)?;
            } else {
                require_write(sync, run)?;
            }
            require_provider_dispatch(db)?;
            self.require_execution_context(run)?;
            let slot = work.connection().ok_or(DesktopSyncError::StaleAuthority)?;
            require_exact_slot(db, slot)?;
            let context = self.execution_evidence_context(run)?;
            db.check_sedo_listing_write_scope(&work.seed, dispatch, &context)
                .map_err(database_error)?;
            slot.admission.admit_provider_execution(
                sync,
                db,
                ProviderPlatform::Sedo,
                if dispatch {
                    ProviderExecution::MarketplaceListingWrite
                } else {
                    ProviderExecution::MarketplaceObserve
                },
                &[ProviderRole::Marketplace],
                Some(stored_binding(slot)?),
                false,
            )
        })
    }

    /// Commits authenticated complete `DomainListExtended` preflight, minting at most one claim.
    ///
    /// # Errors
    /// Refuses stale authority, invalid work, or already-claimed attempts.
    pub fn commit_sedo_listing_write_preflight(
        &self,
        work: DesktopSedoListingWriteWork,
        remote_inventory: Option<&[DesktopSedoListingObservation]>,
    ) -> Result<Option<DesktopSedoListingWriteClaim>, DesktopLocalHostError> {
        if work.reconciliation_only() {
            return Err(DesktopLocalHostError::AuthorityRejected);
        }
        let at = now()?;
        let claimed = self.with_sync_business_write(
            &work.admission().inner,
            |sync, business, run, fence| {
                let db = business.database_for_backup();
                sync.recheck_sync_run(db, run)?;
                require_write(sync, run)?;
                require_provider_dispatch(db)?;
                if !business.has_read_generation_capacity() {
                    return Err(DesktopSyncError::StorageRejected);
                }
                let context = self.execution_evidence_context(run)?;
                let guard = || {
                    self.require_execution_context(run)
                        .map_err(|_| BusinessDatabaseError::MutationStale)?;
                    fence.verify(sync, run)
                };
                let mut signer =
                    |purpose, bytes: &[u8]| self.sign_execution_evidence(purpose, bytes);
                let remote_present = remote_inventory
                    .map(|rows| rows.iter().any(|entry| entry.domain == work.domain()));
                let expected_present = match work.action() {
                    DesktopSedoWriteAction::DomainInsert => false,
                    DesktopSedoWriteAction::DomainEdit | DesktopSedoWriteAction::DomainDelete => {
                        true
                    }
                };
                let db = business.database_for_backup_mut();
                if let Some(rows) = remote_inventory
                    && remote_present == Some(expected_present)
                    && db
                        .check_sedo_listing_write_scope(&work.seed, false, &context)
                        .is_ok()
                {
                    db.claim_sedo_listing_write(
                        &work.seed,
                        rows,
                        &at,
                        &context,
                        &mut signer,
                        guard,
                    )
                    .map_err(database_error)?;
                    business.advance_read_generation_after_sync_commit();
                    return Ok(true);
                }
                db.defer_or_refuse_sedo_listing_write(
                    &work.seed,
                    remote_present,
                    &at,
                    &context,
                    &mut signer,
                    guard,
                )
                .map_err(database_error)?;
                business.advance_read_generation_after_sync_commit();
                Ok(false)
            },
        )?;
        Ok(claimed.then_some(DesktopSedoListingWriteClaim(work)))
    }

    /// Commits a signed post-claim `DomainListExtended` observation under observation authority.
    ///
    /// # Errors
    /// Refuses stale authority, revoked slots, or un-claimed attempts.
    pub fn settle_sedo_listing_write(
        &self,
        work: &DesktopSedoListingWriteWork,
        readback: SedoListingWriteReadback,
        retry: Option<u32>,
    ) -> Result<(), DesktopLocalHostError> {
        let at = now()?;
        self.with_sync_business_write(&work.admission().inner, |sync, business, run, fence| {
            let db = business.database_for_backup();
            sync.recheck_sync_run(db, run)?;
            require_observe(sync, run)?;
            require_provider_dispatch(db)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let context = self.execution_evidence_context(run)?;
            business
                .database_for_backup_mut()
                .settle_sedo_listing_write_observation(
                    &work.seed,
                    readback,
                    retry,
                    &at,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        self.require_execution_context(run)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        fence.verify(sync, run)
                    },
                )
                .map_err(database_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }
}
