//! Native admission for a supplemental `SellerHub` DNS TXT approval.
use super::{
    DesktopLocalHost, DesktopLocalHostError, DesktopNativeCloudAdmission,
    DesktopSellerHubConnection, DesktopSpaceshipConnectionState, DesktopSyncError,
    DesktopSyncRunAdmission, DesktopSyncRuntime, Serialize, capability_qualified, database_error,
    now, require_observe, require_provider_dispatch, stored_binding,
};
pub use crate::active_workspace::business::sellerhub_dns_verification::{
    SellerHubDnsApproveRequest, SellerHubDnsObservation, SellerHubDnsPreview, SellerHubDnsProgress,
    SellerHubDnsRecord, SellerHubDnsRecordProgress, SellerHubDnsRequest,
};
use crate::{
    BusinessDatabaseError, DesktopCloudflareRegistrarAccount, PreparedCloudflareObservation,
    ProviderAdmission, ProviderExecution, ProviderPlatform, ProviderRole,
    ProviderStoredCredentialBinding,
    active_workspace::{
        business::sellerhub_dns_verification::{
            DNS_WRITE, SellerHubDnsClaim, SellerHubDnsTarget, SellerHubDnsWork,
        },
        capability_qualification::CLOUDFLARE_DNS_OBSERVE,
    },
};

const QUALIFICATION: &str = "cloudflare:dns:sellerhub-verification";

pub struct DesktopSellerHubDnsTarget {
    sellerhub: DesktopSellerHubConnection,
    target: SellerHubDnsTarget,
}

impl DesktopSellerHubDnsTarget {
    #[must_use]
    pub fn sellerhub(&self) -> &DesktopSellerHubConnection {
        &self.sellerhub
    }

    #[must_use]
    pub fn domain(&self) -> &str {
        &self.target.domain
    }
}

pub struct DesktopSellerHubDnsWork {
    admission: DnsWorkAdmission,
    work: SellerHubDnsWork,
}

enum DnsWorkAdmission {
    Preflight(DesktopSellerHubConnection),
    Reconcile(DesktopNativeCloudAdmission),
}

impl DesktopSellerHubDnsWork {
    #[must_use]
    pub fn sellerhub(&self) -> Option<&DesktopSellerHubConnection> {
        match &self.admission {
            DnsWorkAdmission::Preflight(connection) => Some(connection),
            DnsWorkAdmission::Reconcile(_) => None,
        }
    }

    fn admission(&self) -> &DesktopNativeCloudAdmission {
        match &self.admission {
            DnsWorkAdmission::Preflight(connection) => &connection.admission,
            DnsWorkAdmission::Reconcile(admission) => admission,
        }
    }

    #[must_use]
    pub fn domain(&self) -> &str {
        &self.work.target.domain
    }

    #[must_use]
    pub fn record(&self) -> &SellerHubDnsRecord {
        &self.work.record
    }

    #[must_use]
    pub fn approved_records(&self) -> &[SellerHubDnsRecord] {
        &self.work.approved_records
    }

    #[must_use]
    pub fn reconciliation_only(&self) -> bool {
        self.work.is_reconciliation()
    }
}

/// Only an in-process committed claim can enter the DNS send path.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSellerHubDnsStatus {
    pub schema_version: u8,
    pub can_prepare: bool,
    pub progress: Option<SellerHubDnsProgress>,
}

pub struct DesktopSellerHubDnsClaim {
    admission: DesktopNativeCloudAdmission,
    claim: SellerHubDnsClaim,
}

/// Prepared Cloudflare slot for a `SellerHub` DNS verification read/write turn.
pub enum DesktopSellerHubDnsSlot {
    Account {
        slot: DesktopCloudflareRegistrarAccount,
        scope_digest: String,
        zone_digest: String,
    },
    LegacyZone(PreparedCloudflareObservation),
}

impl DesktopSellerHubDnsSlot {
    /// Returns the stored credential binding for Native execution admission checks.
    ///
    /// # Errors
    /// Refuses candidate/revoked handles or malformed stored binding metadata.
    pub fn stored_credential_binding(
        &self,
    ) -> Result<ProviderStoredCredentialBinding, DesktopLocalHostError> {
        match self {
            Self::Account { slot, .. } => slot
                .expected_credential_binding()?
                .ok_or(DesktopLocalHostError::AuthorityRejected),
            Self::LegacyZone(prepared) => prepared
                .stored_credential_binding()
                .map_err(|_| DesktopLocalHostError::AuthorityRejected),
        }
    }
}

fn require_read(
    sync: &DesktopSyncRuntime,
    run: &DesktopSyncRunAdmission,
) -> Result<(), DesktopSyncError> {
    if !capability_qualified(CLOUDFLARE_DNS_OBSERVE) {
        return Err(DesktopSyncError::CapabilityUnqualified);
    }
    sync.require_provider_capability(run, CLOUDFLARE_DNS_OBSERVE)
}

fn require_write(
    sync: &DesktopSyncRuntime,
    run: &DesktopSyncRunAdmission,
) -> Result<(), DesktopSyncError> {
    require_observe(sync, run)?;
    if !capability_qualified(QUALIFICATION) {
        return Err(DesktopSyncError::CapabilityUnqualified);
    }
    sync.require_provider_capability(run, DNS_WRITE)
}

impl DesktopLocalHost {
    /// Prepares Native reads for the original waiting `SellerHub` item and exact Zone.
    ///
    /// # Errors
    /// Rejects inaccessible or stale bindings and unqualified authority.
    pub fn prepare_sellerhub_dns_target(
        &self,
        admission: DesktopNativeCloudAdmission,
        parent_plan: &str,
        domain: &str,
    ) -> Result<DesktopSellerHubDnsTarget, DesktopLocalHostError> {
        let (target, seed) = self.with_sync_runtime(Some(&admission.inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            require_write(sync, run)?;
            require_provider_dispatch(db)?;
            self.execution_evidence_context(run)?;
            let target = db
                .sellerhub_dns_target(parent_plan, domain)
                .map_err(database_error)?;
            let seed = db
                .sellerhub_connection(&target.sellerhub_connection)
                .map_err(database_error)?;
            if seed.incarnation_id != target.sellerhub_incarnation {
                return Err(DesktopSyncError::StaleAuthority);
            }
            Ok((target, seed))
        })?;
        Ok(DesktopSellerHubDnsTarget {
            sellerhub: DesktopSellerHubConnection::new(admission, seed),
            target,
        })
    }

    /// Rechecks the exact Native-only target immediately around `SellerHub` reads.
    ///
    /// # Errors
    /// Rejects a changed original listing, binding, or authority.
    pub fn recheck_sellerhub_dns_target(
        &self,
        target: &DesktopSellerHubDnsTarget,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&target.sellerhub.admission.inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            require_write(sync, run)?;
            require_provider_dispatch(db)?;
            self.execution_evidence_context(run)?;
            let current = db
                .sellerhub_dns_target(&target.target.parent_plan, &target.target.domain)
                .map_err(database_error)?;
            if current != target.target {
                return Err(DesktopSyncError::StaleAuthority);
            }
            let slot = db
                .sellerhub_connection(&target.target.sellerhub_connection)
                .map_err(database_error)?;
            if slot.state != DesktopSpaceshipConnectionState::Active
                || slot.incarnation_id != target.sellerhub.connection_incarnation()
                || slot.credential_proof != target.sellerhub.public_proof()
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            target.sellerhub.admission.admit_provider_execution(
                sync,
                db,
                ProviderPlatform::Spaceship,
                ProviderExecution::MarketplaceObserve,
                &[ProviderRole::Marketplace],
                Some(stored_binding(&target.sellerhub)?),
                false,
            )
        })
    }

    /// Reads existing verification digests for Native-only filtering of ordinary DNS observations.
    ///
    /// # Errors
    /// Rejects an invalid domain or inaccessible workspace.
    pub fn cloudflare_dns_verification_digests(
        &self,
        domain: &str,
    ) -> Result<std::collections::BTreeSet<String>, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime
                .database_for_backup()
                .cloudflare_dns_verification_digests(domain)
        })
    }

    /// Reads saved verification progress and reports whether preview is currently available.
    ///
    /// # Errors
    /// Rejects an inaccessible workspace or invalid request.
    pub fn read_sellerhub_dns_status(
        &self,
        request: &SellerHubDnsRequest,
    ) -> Result<DesktopSellerHubDnsStatus, DesktopLocalHostError> {
        let at = now()?;
        let can_prepare = self.begin_native_cloud_run().is_ok_and(|admission| {
            self.with_sync_runtime(Some(&admission.inner), |sync, db, run| {
                let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
                sync.recheck_sync_run(db, run)?;
                require_read(sync, run)?;
                require_write(sync, run)?;
                require_provider_dispatch(db)?;
                let context = self.execution_evidence_context(run)?;
                db.can_prepare_sellerhub_dns(request, &context)
                    .map_err(database_error)
            })
            .unwrap_or(false)
        });
        self.with_authorized_business(false, |runtime, _, _, _| {
            let progress = runtime
                .database_for_backup()
                .read_sellerhub_dns_progress(request, &at)?;
            Ok(DesktopSellerHubDnsStatus {
                schema_version: 1,
                can_prepare,
                progress,
            })
        })
    }

    /// Freezes only the owners and Native-generated digests for the approved option.
    ///
    /// # Errors
    /// Rejects changed authority, original listing, resource binding, or malformed scope.
    pub fn preview_sellerhub_dns(
        &self,
        target: &DesktopSellerHubDnsTarget,
        records: &[SellerHubDnsRecord],
    ) -> Result<SellerHubDnsPreview, DesktopLocalHostError> {
        self.with_sync_business_write(
            &target.sellerhub.admission.inner,
            |sync, business, run, fence| {
                let db = business.database_for_backup();
                sync.recheck_sync_run(db, run)?;
                require_read(sync, run)?;
                require_write(sync, run)?;
                require_provider_dispatch(db)?;
                if !business.has_read_generation_capacity() {
                    return Err(DesktopSyncError::StorageRejected);
                }
                let context = self.execution_evidence_context(run)?;
                let outcome = business
                    .database_for_backup_mut()
                    .preview_sellerhub_dns(&target.target, records, &context, || {
                        self.require_execution_context(run)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        fence.verify(sync, run)
                    })
                    .map_err(database_error)?;
                business.advance_read_generation_after_sync_commit();
                Ok(outcome)
            },
        )
    }

    /// Confirms the exact saved plan. This transition has no Provider side effect.
    ///
    /// # Errors
    /// Rejects stale or expired approval and unqualified write authority.
    pub fn approve_sellerhub_dns(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &SellerHubDnsApproveRequest,
    ) -> Result<String, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
            let db = business.database_for_backup();
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            require_write(sync, run)?;
            require_provider_dispatch(db)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let context = self.execution_evidence_context(run)?;
            let outcome = business
                .database_for_backup_mut()
                .approve_sellerhub_dns(
                    request,
                    &context,
                    &mut |purpose, bytes| self.sign_execution_evidence(purpose, bytes),
                    |expires| {
                        let current = self
                            .execution_evidence_context(run)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        if current.occurred_at.as_str() >= expires {
                            return Err(BusinessDatabaseError::MutationStale);
                        }
                        fence.verify(sync, run)
                    },
                )
                .map_err(database_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(outcome)
        })
    }

    /// Closes one queued DNS scope invalidated by a locally committed binding change.
    ///
    /// # Errors
    /// Rejects stale authority or a failed final commit fence.
    pub fn close_stale_sellerhub_dns_scope(
        &self,
        admission: &DesktopNativeCloudAdmission,
    ) -> Result<bool, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
            let db = business.database_for_backup();
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            require_provider_dispatch(db)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let context = self.execution_evidence_context(run)?;
            let closed = business
                .database_for_backup_mut()
                .close_stale_sellerhub_dns_scope(&context, || fence.verify(sync, run))
                .map_err(database_error)?;
            if closed {
                business.advance_read_generation_after_sync_commit();
            }
            Ok(closed)
        })
    }

    /// Reads the next due DNS attempt in the active workspace.
    ///
    /// # Errors
    /// Rejects revoked, stale, or unqualified observation authority.
    pub fn next_sellerhub_dns_work(
        &self,
        admission: DesktopNativeCloudAdmission,
    ) -> Result<Option<DesktopSellerHubDnsWork>, DesktopLocalHostError> {
        let work = self.with_sync_runtime(Some(&admission.inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            require_provider_dispatch(db)?;
            let context = self.execution_evidence_context(run)?;
            let Some(work) = db
                .next_sellerhub_dns_work(&context, require_write(sync, run).is_ok())
                .map_err(database_error)?
            else {
                return Ok(None);
            };
            db.check_sellerhub_dns_work(&work, &context)
                .map_err(database_error)?;
            let seed = if work.is_reconciliation() {
                None
            } else {
                let seed = db
                    .sellerhub_connection(&work.target.sellerhub_connection)
                    .map_err(database_error)?;
                if seed.incarnation_id != work.target.sellerhub_incarnation {
                    return Err(DesktopSyncError::StaleAuthority);
                }
                Some(seed)
            };
            Ok(Some((work, seed)))
        })?;
        Ok(work.map(|(work, seed)| DesktopSellerHubDnsWork {
            admission: match seed {
                Some(seed) => {
                    DnsWorkAdmission::Preflight(DesktopSellerHubConnection::new(admission, seed))
                }
                None => DnsWorkAdmission::Reconcile(admission),
            },
            work,
        }))
    }

    /// Prepares the exact Cloudflare slot (unified account or legacy zone) for verification.
    ///
    /// # Errors
    /// Rejects any replaced workspace authority, slot, or binding.
    pub fn prepare_sellerhub_dns_observation(
        &self,
        admission: DesktopNativeCloudAdmission,
        work: &DesktopSellerHubDnsWork,
    ) -> Result<DesktopSellerHubDnsSlot, DesktopLocalHostError> {
        let target = &work.work.target;
        let is_account = self.is_cloudflare_account_slot(&admission, &target.dns_connection)?;
        let slot = if is_account {
            let account = self.prepare_cloudflare_account_dns_verification(
                admission,
                &target.dns_connection,
                &target.dns_incarnation,
                &target.scope_digest,
                &target.public_proof,
            )?;
            DesktopSellerHubDnsSlot::Account {
                slot: account,
                scope_digest: target.scope_digest.clone(),
                zone_digest: target.zone_digest.clone(),
            }
        } else {
            let prepared = self.prepare_cloudflare_observation(
                admission,
                &target.dns_connection,
                &target.domain,
            )?;
            if prepared.connection_incarnation_id() != target.dns_incarnation
                || prepared.zone_digest() != target.zone_digest
                || prepared.scope_digest() != target.scope_digest
                || prepared.public_proof() != target.public_proof
                || i64::try_from(prepared.generation()).ok() != Some(target.credential_generation)
            {
                return Err(DesktopLocalHostError::AuthorityRejected);
            }
            DesktopSellerHubDnsSlot::LegacyZone(prepared)
        };
        let _ = self.recheck_sellerhub_dns_work(work)?;
        Ok(slot)
    }

    /// Rechecks the exact Cloudflare slot immediately around a verification read.
    ///
    /// # Errors
    /// Rejects stale workspace authority, revoked connections, or credential replacement.
    pub fn recheck_sellerhub_dns_observation(
        &self,
        slot: &DesktopSellerHubDnsSlot,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        match slot {
            DesktopSellerHubDnsSlot::Account {
                slot, scope_digest, ..
            } => self.recheck_cloudflare_account_dns_verification(slot, scope_digest),
            DesktopSellerHubDnsSlot::LegacyZone(prepared) => {
                self.recheck_cloudflare_observation(prepared)
            }
        }
    }

    /// Rechecks the saved parent and DNS scope before a Native read.
    ///
    /// # Errors
    /// Rejects revoked authorization or changes to the exact plan, binding, or attempt.
    pub fn recheck_sellerhub_dns_work(
        &self,
        work: &DesktopSellerHubDnsWork,
    ) -> Result<Option<ProviderAdmission>, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&work.admission().inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            if !work.reconciliation_only() {
                require_write(sync, run)?;
            }
            require_provider_dispatch(db)?;
            let context = self.execution_evidence_context(run)?;
            db.check_sellerhub_dns_work(&work.work, &context)
                .map_err(database_error)?;
            let Some(slot) = work.sellerhub() else {
                return Ok(None);
            };
            let current = db
                .sellerhub_connection(&work.work.target.sellerhub_connection)
                .map_err(database_error)?;
            if current.state != DesktopSpaceshipConnectionState::Active
                || current.incarnation_id != slot.connection_incarnation()
                || current.credential_proof != slot.public_proof()
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            slot.admission
                .admit_provider_execution(
                    sync,
                    db,
                    ProviderPlatform::Spaceship,
                    ProviderExecution::MarketplaceObserve,
                    &[ProviderRole::Marketplace],
                    Some(stored_binding(slot)?),
                    false,
                )
                .map(Some)
        })
    }

    /// Commits a single send authorization after the exact Native absence and delegation checks.
    ///
    /// # Errors
    /// Rejects duplicate claims, changes to held authority, or the final publication fence.
    pub fn claim_sellerhub_dns(
        &self,
        work: DesktopSellerHubDnsWork,
    ) -> Result<DesktopSellerHubDnsClaim, DesktopLocalHostError> {
        let DnsWorkAdmission::Preflight(connection) = work.admission else {
            return Err(DesktopLocalHostError::AuthorityRejected);
        };
        let admission = connection.admission;
        let claim =
            self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
                let db = business.database_for_backup();
                sync.recheck_sync_run(db, run)?;
                require_read(sync, run)?;
                require_write(sync, run)?;
                require_provider_dispatch(db)?;
                if !business.has_read_generation_capacity() {
                    return Err(DesktopSyncError::StorageRejected);
                }
                let context = self.execution_evidence_context(run)?;
                let claim = business
                    .database_for_backup_mut()
                    .claim_sellerhub_dns(
                        work.work,
                        &context,
                        &mut |purpose, bytes| self.sign_execution_evidence(purpose, bytes),
                        || {
                            self.require_execution_context(run)
                                .map_err(|_| BusinessDatabaseError::MutationStale)?;
                            fence.verify(sync, run)
                        },
                    )
                    .map_err(database_error)?;
                business.advance_read_generation_after_sync_commit();
                Ok(claim)
            })?;
        Ok(DesktopSellerHubDnsClaim { admission, claim })
    }

    /// Checks the one committed Native dispatch immediately around the network call.
    ///
    /// # Errors
    /// Refuses an old Lease, changed proof, withdrawn qualification, or invalid DNS binding.
    pub fn recheck_sellerhub_dns_dispatch(
        &self,
        claim: &DesktopSellerHubDnsClaim,
        slot: &DesktopSellerHubDnsSlot,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&claim.admission.inner), |sync, db, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            require_write(sync, run)?;
            require_provider_dispatch(db)?;
            let context = self.execution_evidence_context(run)?;
            db.check_sellerhub_dns_dispatch(&claim.claim, &context)
                .map_err(database_error)?;
            let binding = match slot {
                DesktopSellerHubDnsSlot::Account {
                    slot, scope_digest, ..
                } => super::super::cloudflare_registrar_account::verify_cloudflare_account_dns_verification_in_tx(
                    db,
                    slot,
                    scope_digest,
                )?,
                DesktopSellerHubDnsSlot::LegacyZone(prepared) => prepared
                    .stored_credential_binding()
                    .map_err(|_| DesktopSyncError::StaleAuthority)?,
            };
            claim.admission.admit_provider_execution(
                sync,
                db,
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsVerificationTxtWrite,
                &[ProviderRole::Dns],
                Some(binding),
                false,
            )
        })
    }

    /// Commits a bounded DNS result. A matching record leaves the `SellerHub` parent independent.
    ///
    /// # Errors
    /// Rejects an observation on a superseded task or stale authorization.
    pub fn settle_sellerhub_dns(
        &self,
        work: &DesktopSellerHubDnsWork,
        observation: SellerHubDnsObservation,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&work.admission().inner, |sync, business, run, fence| {
            let db = business.database_for_backup();
            sync.recheck_sync_run(db, run)?;
            require_read(sync, run)?;
            if !work.reconciliation_only() {
                require_write(sync, run)?;
            }
            require_provider_dispatch(db)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let context = self.execution_evidence_context(run)?;
            business
                .database_for_backup_mut()
                .settle_sellerhub_dns(
                    &work.work,
                    observation,
                    &context,
                    &mut |purpose, bytes| self.sign_execution_evidence(purpose, bytes),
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
