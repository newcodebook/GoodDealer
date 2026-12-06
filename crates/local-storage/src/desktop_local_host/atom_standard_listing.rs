//! Host admission for Atom Standard fixed-price listing preview, confirmation, and Native claims.
use super::{
    DesktopAtomConnection, RuntimeRestriction, database_error, now, require_observe, stored_binding,
};
use crate::{
    AtomStandardListingReadback, BusinessDatabaseError, DesktopAtomConnectionState,
    DesktopAtomStandardListingApproveRequest, DesktopAtomStandardListingPreview,
    DesktopAtomStandardListingPreviewRequest, DesktopAtomStandardListingStatus,
    DesktopAtomStandardListingStatusRequest, DesktopLocalHost, DesktopLocalHostError,
    DesktopNativeCloudAdmission, ProviderAdmission, ProviderExecution, ProviderPlatform,
    ProviderRole,
    active_workspace::{
        business::{AtomStandardListingWorkSeed, BusinessDatabase},
        capability_qualification::{
            ATOM_MARKETPLACE_OBSERVE as OBSERVE, ATOM_MARKETPLACE_WRITE as WRITE,
            capability_qualified,
        },
    },
    desktop_sync_runtime::{
        DesktopSyncError, DesktopSyncRunAdmission, DesktopSyncRuntime, require_provider_dispatch,
    },
};

/// One Native-only Atom Standard creation attempt selected from the durable queue.
pub struct DesktopAtomStandardListingWork {
    slot: ListingSlot,
    seed: AtomStandardListingWorkSeed,
}

enum ListingSlot {
    Active(DesktopAtomConnection),
    Withdrawn(DesktopNativeCloudAdmission),
}

impl DesktopAtomStandardListingWork {
    #[must_use]
    pub fn connection(&self) -> Option<&DesktopAtomConnection> {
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
    pub fn price_whole_usd(&self) -> u64 {
        self.seed.price_whole_usd()
    }

    #[must_use]
    pub fn reconciliation_only(&self) -> bool {
        self.seed.reconciliation_only()
    }
}

/// Minted only by the transaction that commits the first and only dispatch claim.
pub struct DesktopAtomStandardListingClaim(DesktopAtomStandardListingWork);

impl DesktopAtomStandardListingClaim {
    #[must_use]
    pub fn connection(&self) -> Option<&DesktopAtomConnection> {
        self.0.connection()
    }

    #[must_use]
    pub fn details(&self) -> (&str, u64) {
        (self.0.domain(), self.0.price_whole_usd())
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
    connection: &DesktopAtomConnection,
) -> Result<(), DesktopSyncError> {
    let found = db
        .atom_connection(&connection.seed.connection_id)
        .map_err(database_error)?;
    if found.state != DesktopAtomConnectionState::Active
        || found.incarnation_id != connection.seed.incarnation_id
        || found.credential_proof != connection.seed.credential_proof
    {
        return Err(DesktopSyncError::StaleAuthority);
    }
    Ok(())
}

impl DesktopLocalHost {
    /// Freezes exact Standard fixed-price terms against active local domain assets and Atom scan.
    ///
    /// # Errors
    /// Refuses unavailable authority, out-of-range prices, or duplicate/existing Atom listings.
    pub fn preview_atom_standard_listing(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopAtomStandardListingPreviewRequest,
    ) -> Result<DesktopAtomStandardListingPreview, DesktopLocalHostError> {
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
                .preview_atom_standard_listing(request, &at, &context.occurred_at, || {
                    self.require_execution_context(run)
                        .map_err(|_| BusinessDatabaseError::MutationStale)?;
                    fence.verify(sync, run)
                })
                .map_err(database_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(plan)
        })
    }

    /// Approves the stored Standard listing preview once; replay returns the same operation ID.
    ///
    /// # Errors
    /// Refuses expired plans, mismatched hashes, or competing open operations.
    pub fn approve_atom_standard_listing(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopAtomStandardListingApproveRequest,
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
                .approve_atom_standard_listing(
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

    /// Reads redacted persisted Atom Standard listing status.
    ///
    /// # Errors
    /// Refuses malformed identifiers or unavailable workspace authority.
    pub fn read_atom_standard_listing_status(
        &self,
        request: &DesktopAtomStandardListingStatusRequest,
    ) -> Result<DesktopAtomStandardListingStatus, DesktopLocalHostError> {
        let at = now()?;
        self.with_authorized_business(false, |runtime, authority, _, restriction| {
            let write_qualified = capability_qualified(OBSERVE) && capability_qualified(WRITE);
            let write_entitled = restriction == RuntimeRestriction::Active
                && [OBSERVE, WRITE]
                    .into_iter()
                    .all(|cap| authority.capabilities.iter().any(|value| value == cap));
            runtime
                .database_for_backup()
                .read_atom_standard_listing_status(
                    request,
                    &at,
                    write_qualified,
                    write_entitled,
                    write_qualified && write_entitled,
                )
        })
    }

    /// Selects one due Atom Standard listing attempt under current workspace authority.
    ///
    /// # Errors
    /// Refuses stale authorization, handoff barrier, or corrupt persisted claims.
    pub fn next_atom_standard_listing_work(
        &self,
        admission: DesktopNativeCloudAdmission,
    ) -> Result<Option<DesktopAtomStandardListingWork>, DesktopLocalHostError> {
        let selected = self.with_sync_runtime(Some(&admission.inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_observe(sync, run)?;
            require_provider_dispatch(db)?;
            let context = self.execution_evidence_context(run)?;
            let writable = require_write(sync, run).is_ok();
            let Some(seed) = db
                .next_atom_standard_listing_work(&context, writable)
                .map_err(database_error)?
            else {
                return Ok(None);
            };
            let connection = match db.atom_connection(seed.connection_id()) {
                Ok(connection)
                    if connection.incarnation_id == seed.incarnation()
                        && connection.state == DesktopAtomConnectionState::Active =>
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
            selected.map(|(seed, connection)| DesktopAtomStandardListingWork {
                slot: match connection {
                    Some(connection) => {
                        ListingSlot::Active(DesktopAtomConnection::new(admission, connection))
                    }
                    None => ListingSlot::Withdrawn(admission),
                },
                seed,
            }),
        )
    }

    /// Rechecks exact credential scope and work preconditions before Native Atom read I/O.
    ///
    /// # Errors
    /// Refuses revoked slots, changed assets, or stale authority.
    pub fn recheck_atom_standard_listing_read(
        &self,
        work: &DesktopAtomStandardListingWork,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.check_atom_standard_listing_io(work, false)
    }

    /// Rechecks the committed one-shot dispatch claim before sending `add-domain`.
    ///
    /// # Errors
    /// Refuses withdrawn write authority or missing signed dispatch claim.
    pub fn recheck_atom_standard_listing_dispatch(
        &self,
        claim: &DesktopAtomStandardListingClaim,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.check_atom_standard_listing_io(&claim.0, true)
    }

    fn check_atom_standard_listing_io(
        &self,
        work: &DesktopAtomStandardListingWork,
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
            db.check_atom_standard_listing_scope(&work.seed, dispatch, &context)
                .map_err(database_error)?;
            slot.admission.admit_provider_execution(
                sync,
                db,
                ProviderPlatform::Atom,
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

    /// Commits authenticated complete inventory preflight, minting at most one claim for absence.
    ///
    /// # Errors
    /// Refuses stale authority, invalid work, or already-claimed attempts.
    pub fn commit_atom_standard_listing_preflight(
        &self,
        work: DesktopAtomStandardListingWork,
        inventory: Option<&[String]>,
    ) -> Result<Option<DesktopAtomStandardListingClaim>, DesktopLocalHostError> {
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
                let remote_present =
                    inventory.is_some_and(|rows| rows.iter().any(|domain| domain == work.domain()));
                let db = business.database_for_backup_mut();
                if let Some(rows) = inventory.filter(|_| !remote_present)
                    && db
                        .check_atom_standard_listing_scope(&work.seed, false, &context)
                        .is_ok()
                {
                    db.claim_atom_standard_listing(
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
                db.defer_or_refuse_atom_standard_listing(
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
        Ok(claimed.then_some(DesktopAtomStandardListingClaim(work)))
    }

    /// Commits a signed post-claim `domain-details` observation under current observation authority.
    ///
    /// # Errors
    /// Refuses stale authority, revoked slots, or un-claimed attempts.
    pub fn settle_atom_standard_listing(
        &self,
        work: &DesktopAtomStandardListingWork,
        readback: AtomStandardListingReadback,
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
                .settle_atom_standard_listing_observation(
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
