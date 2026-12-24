use super::{
    BusinessDatabaseError, ConnectionGenerationAdvance, DesktopLocalHost, DesktopLocalHostError,
    DesktopSyncError, DesktopSyncRunAdmission, current_unix_seconds, format_timestamp,
};
use crate::DesktopNativeCloudAdmission;
use crate::active_workspace::business::{
    AuditEmissionReceipt, ConnectProviderInput, DelegationObservationInput, DnsZoneScanItem,
    EvidenceReadFence, ImmediateListingAnchorUpdate, OpenManualTaskRecord,
    ProviderConnectionRecord, RoleScanCommitInput, RoleScanPayload, RoleScanReceipt,
    RotateProviderInput, VerifiedTxtDigestUpdate, WorkflowApprovalReceipt, WorkflowClaimOutcome,
    WorkflowDispatchOutcome, WorkflowIntentSpec, WorkflowPlanPreview, WorkflowPlanStatus,
    WorkflowReconcileOutcome, WorkflowWorkItem, ZoneSuccessionOutcome,
};
use crate::{
    ProviderAdmission, ProviderExecution, ProviderPlatform, ProviderRole,
    ProviderStoredCredentialBinding,
};

const MAX_PLAN_EXPIRY_SECONDS: u64 = 7 * 24 * 60 * 60;
const MAX_RETRY_DELAY_SECONDS: u64 = 24 * 60 * 60;

/// Host-boundary parameters for registering an active Provider connection without caller-supplied clocks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopProviderConnectRequest {
    pub connection_id: Option<String>,
    pub connection_incarnation_id: Option<String>,
    pub platform: String,
    pub display_label: String,
    pub roles: Vec<String>,
    pub granted_capabilities: Vec<String>,
    pub account_fingerprint: String,
    pub credential_proof: Option<String>,
    pub validation_status: String,
}

/// Host-boundary parameters for rotating credentials in place on an active Provider connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopProviderRotateRequest {
    pub connection_id: String,
    pub display_label: Option<String>,
    pub roles: Vec<String>,
    pub granted_capabilities: Vec<String>,
    pub account_fingerprint: String,
    pub credential_proof: Option<String>,
    pub validation_status: String,
}

/// Host-boundary parameters for committing one role observation scan without exposing authority fields.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopProviderRoleScanRequest {
    pub connection_id: String,
    pub account_scope_digest: Option<String>,
    pub payload: RoleScanPayload,
}

/// Host-boundary parameters for committing a registrar nameserver delegation observation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopDelegationObservationRequest {
    pub entity_id: String,
    pub connection_id: String,
    pub nameservers: Vec<String>,
}

const fn map_business_sync_error(error: BusinessDatabaseError) -> DesktopSyncError {
    match error {
        BusinessDatabaseError::MutationConflict => DesktopSyncError::AcknowledgementMismatch,
        BusinessDatabaseError::MutationStale => DesktopSyncError::StaleAuthority,
        BusinessDatabaseError::StorageRejected => DesktopSyncError::StorageRejected,
        _ => DesktopSyncError::InvalidInput,
    }
}

fn host_now_seconds() -> Result<i64, DesktopSyncError> {
    current_unix_seconds().map_err(|_| DesktopSyncError::StorageRejected)
}

fn host_now_timestamp() -> Result<String, DesktopSyncError> {
    Ok(format_timestamp(host_now_seconds()?))
}

fn host_future_timestamp(
    offset_seconds: u64,
    max_seconds: u64,
) -> Result<String, DesktopSyncError> {
    if offset_seconds == 0 || offset_seconds > max_seconds {
        return Err(DesktopSyncError::InvalidInput);
    }
    let delta = i64::try_from(offset_seconds).map_err(|_| DesktopSyncError::InvalidInput)?;
    let target = host_now_seconds()?
        .checked_add(delta)
        .ok_or(DesktopSyncError::InvalidInput)?;
    Ok(format_timestamp(target))
}

impl DesktopLocalHost {
    /// Formats the current RFC3339 UTC timestamp from the Host clock.
    ///
    /// # Errors
    ///
    /// Rejects unavailable system time.
    pub fn format_utc_now() -> Result<String, DesktopLocalHostError> {
        host_now_timestamp().map_err(|_| DesktopLocalHostError::StorageRejected)
    }

    /// Formats a bounded future RFC3339 UTC timestamp from the Host clock for retry scheduling.
    ///
    /// # Errors
    ///
    /// Rejects out-of-range offsets or unavailable system time.
    pub fn format_utc_after_seconds(offset_seconds: u64) -> Result<String, DesktopLocalHostError> {
        host_future_timestamp(offset_seconds, MAX_PLAN_EXPIRY_SECONDS)
            .map_err(|_| DesktopLocalHostError::StorageRejected)
    }

    /// Issues an authority-bound, generation-fenced admission handle for one Provider execution.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, unqualified capabilities, missing signed grants, or role drift.
    pub fn admit_provider_execution(
        &self,
        admission: &DesktopNativeCloudAdmission,
        platform: ProviderPlatform,
        execution: ProviderExecution,
        declared_roles: &[ProviderRole],
        credential_binding: Option<ProviderStoredCredentialBinding>,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&admission.inner), |sync, database, _| {
            admission.admit_provider_execution(
                sync,
                database,
                platform,
                execution,
                declared_roles,
                credential_binding,
            )
        })
    }

    /// Lists all non-secret local Provider connection metadata records under Host read admission.
    ///
    /// # Errors
    ///
    /// Returns a closed authority or storage error when local reads are not admitted.
    pub fn list_provider_connections(
        &self,
    ) -> Result<Vec<ProviderConnectionRecord>, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.database().list_provider_connections()
        })
    }

    /// Loads one non-secret Provider connection metadata record by identifier.
    ///
    /// # Errors
    ///
    /// Returns an authority, not-found, or storage error when unavailable.
    pub fn load_provider_connection(
        &self,
        connection_id: &str,
    ) -> Result<ProviderConnectionRecord, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.database().load_provider_connection(connection_id)
        })
    }

    /// Lists distinct non-detached domain bindings owned by a Provider connection under Host read admission.
    ///
    /// # Errors
    ///
    /// Returns a closed authority, invalid-input, not-found, or storage error when unavailable.
    pub fn list_connection_bound_domains(
        &self,
        connection_id: &str,
    ) -> Result<Vec<String>, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime
                .database()
                .list_connection_bound_domains(connection_id)
        })
    }

    /// Registers a validated active Provider connection while advancing connection liveness generation.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, invalid metadata, duplicate active connections, or commit-fence failures.
    pub fn connect_provider_connection(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopProviderConnectRequest,
    ) -> Result<ProviderConnectionRecord, DesktopLocalHostError> {
        let _generation = ConnectionGenerationAdvance::new(&self.provider_connection_generation);
        let allocated_id;
        let connection_id = if let Some(id) = request.connection_id.as_deref() {
            id
        } else {
            allocated_id = crate::desktop_sync_runtime::random_uuid_v4()
                .map_err(|_| DesktopLocalHostError::StorageRejected)?;
            &allocated_id
        };
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let input = ConnectProviderInput {
                connection_id,
                connection_incarnation_id: request.connection_incarnation_id.as_deref(),
                platform: &request.platform,
                display_label: &request.display_label,
                roles: &request.roles,
                granted_capabilities: &request.granted_capabilities,
                account_fingerprint: &request.account_fingerprint,
                credential_proof: request.credential_proof.as_deref(),
                validation_status: &request.validation_status,
                at: &at,
            };
            let record = business
                .database_for_backup_mut()
                .connect_provider_connection_guarded(&input, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(record)
        })
    }

    /// Rotates credentials in place on an active connection while preserving account fingerprint continuity.
    ///
    /// # Errors
    ///
    /// Rejects cross-account replacement, revoked connections, stale authority, or commit-fence drift.
    pub fn rotate_provider_connection(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopProviderRotateRequest,
    ) -> Result<ProviderConnectionRecord, DesktopLocalHostError> {
        let _generation = ConnectionGenerationAdvance::new(&self.provider_connection_generation);
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let input = RotateProviderInput {
                connection_id: &request.connection_id,
                display_label: request.display_label.as_deref(),
                roles: &request.roles,
                granted_capabilities: &request.granted_capabilities,
                account_fingerprint: &request.account_fingerprint,
                credential_proof: request.credential_proof.as_deref(),
                validation_status: &request.validation_status,
                at: &at,
            };
            let record = business
                .database_for_backup_mut()
                .rotate_provider_connection_guarded(&input, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(record)
        })
    }

    /// Marks a Provider connection revoking or revoked after credential purge.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, unknown connections, or commit-fence drift.
    pub fn revoke_provider_connection(
        &self,
        admission: &DesktopNativeCloudAdmission,
        connection_id: &str,
        purged: bool,
    ) -> Result<ProviderConnectionRecord, DesktopLocalHostError> {
        let _generation = ConnectionGenerationAdvance::new(&self.provider_connection_generation);
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let record = business
                .database_for_backup_mut()
                .revoke_provider_connection_guarded(connection_id, &at, purged, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(record)
        })
    }

    /// Atomically commits one normalized registrar, DNS, or marketplace observation scan.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, mismatched connection state, or invalid domain items.
    pub fn record_provider_role_scan(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: DesktopProviderRoleScanRequest,
    ) -> Result<RoleScanReceipt, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let observed_at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let input = RoleScanCommitInput {
                connection_id: &request.connection_id,
                device_id: admitted.device_id(),
                lease_epoch: admitted.lease_epoch(),
                observed_at: &observed_at,
                account_scope_digest: request.account_scope_digest.as_deref(),
                payload: request.payload,
            };
            let receipt = business
                .database_for_backup_mut()
                .record_provider_role_scan_guarded(&input, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(receipt)
        })
    }

    /// Records one single-domain DNS zone observation (`scan_scope = 'single_entity'`) without
    /// replacing account-wide DNS zone visibility for other domains on the same connection.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, mismatched connection state, tombstoned domains, or commit-fence failures.
    pub fn record_single_dns_zone_observation(
        &self,
        admission: &DesktopNativeCloudAdmission,
        connection_id: &str,
        zone: &DnsZoneScanItem,
    ) -> Result<Vec<String>, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let observed_at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let ns = business
                .database_for_backup_mut()
                .record_single_dns_zone_observation_guarded(
                    connection_id,
                    admitted.device_id(),
                    admitted.lease_epoch(),
                    &observed_at,
                    zone,
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(ns)
        })
    }

    /// Records observed registrar authoritative nameservers for one domain under Host authority.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, invalid domains, malformed nameservers, or commit-fence failures.
    pub fn record_registrar_delegation_observation(
        &self,
        admission: &DesktopNativeCloudAdmission,
        request: &DesktopDelegationObservationRequest,
    ) -> Result<Vec<String>, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let observed_at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let input = DelegationObservationInput {
                entity_id: &request.entity_id,
                connection_id: &request.connection_id,
                nameservers: &request.nameservers,
                observed_at: &observed_at,
            };
            let result = business
                .database_for_backup_mut()
                .record_registrar_delegation_observation_guarded(&input, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(result)
        })
    }

    /// Resolves and persists one unapproved attribute-driven workflow preview plan.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, invalid terms or targets, or expiry bounds.
    pub fn preview_workflow_plan(
        &self,
        admission: &DesktopNativeCloudAdmission,
        intent: &WorkflowIntentSpec,
        expires_in_seconds: u64,
    ) -> Result<WorkflowPlanPreview, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let expires_at = host_future_timestamp(expires_in_seconds, MAX_PLAN_EXPIRY_SECONDS)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let preview = business
                .database_for_backup_mut()
                .preview_workflow_plan_guarded(intent, &at, &expires_at, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(preview)
        })
    }

    /// Approves one exact previewed workflow plan and emits signed v2 execution evidence.
    ///
    /// # Errors
    ///
    /// Rejects plan hash mismatch, unacknowledged high-risk workflows, stale execution context, or commit-fence failures.
    pub fn approve_workflow_plan(
        &self,
        admission: &DesktopNativeCloudAdmission,
        plan_id: &str,
        expected_plan_hash: &str,
        high_risk_acknowledged: bool,
    ) -> Result<WorkflowApprovalReceipt, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let receipt = business
                .database_for_backup_mut()
                .approve_workflow_plan_guarded(
                    plan_id,
                    expected_plan_hash,
                    high_risk_acknowledged,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(receipt)
        })
    }

    /// Selects the next ready DAG work item (write dispatch, remote reconciliation, or zone succession).
    ///
    /// # Errors
    ///
    /// Rejects stale authority, missing execution context, or storage corruption.
    pub fn next_workflow_work(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: Option<&str>,
        allow_write: bool,
    ) -> Result<Option<WorkflowWorkItem>, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let now = host_now_timestamp()?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let work = business
                .database_for_backup_mut()
                .next_workflow_work_guarded(
                    operation_id,
                    &now,
                    allow_write,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(work)
        })
    }

    /// Atomically claims remote write dispatch for a workflow step after verifying connection generation.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, active handoff barriers, non-queued steps, or commit-fence failures.
    pub fn claim_workflow_step_dispatch(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        workflow_node_id: &str,
        preflight_observation: Option<&serde_json::Value>,
    ) -> Result<WorkflowClaimOutcome, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let outcome = business
                .database_for_backup_mut()
                .claim_workflow_step_dispatch_guarded(
                    operation_id,
                    item_id,
                    workflow_node_id,
                    preflight_observation,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(outcome)
        })
    }

    /// Defers a queued step's retry deadline after a transient preflight observation error.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, invalid bounds, or commit-fence failures.
    pub fn defer_workflow_step_preflight(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        retry_after_seconds: u64,
        error_code: &str,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let next_retry_at =
                host_future_timestamp(retry_after_seconds, MAX_RETRY_DELAY_SECONDS)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            business
                .database_for_backup_mut()
                .defer_workflow_step_preflight_guarded(
                    operation_id,
                    item_id,
                    &next_retry_at,
                    error_code,
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Records signed preflight refusal for a queued step without dispatching an external write.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, invalid refusal reason, missing execution context, or commit-fence failures.
    pub fn refuse_workflow_step_preflight(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        reason: &str,
    ) -> Result<AuditEmissionReceipt, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let receipt = business
                .database_for_backup_mut()
                .refuse_workflow_step_preflight_guarded(
                    operation_id,
                    item_id,
                    reason,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(receipt)
        })
    }

    /// Marks a queued step already satisfied during preflight and commits any local anchor/output.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, missing execution context, or commit-fence failures.
    pub fn satisfy_workflow_step_preflight(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        runtime_output: Option<&serde_json::Value>,
        immediate_anchor: Option<&ImmediateListingAnchorUpdate<'_>>,
        verified_txt: Option<&VerifiedTxtDigestUpdate<'_>>,
    ) -> Result<AuditEmissionReceipt, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let receipt = business
                .database_for_backup_mut()
                .satisfy_workflow_step_preflight_guarded(
                    operation_id,
                    item_id,
                    runtime_output,
                    immediate_anchor,
                    verified_txt,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(receipt)
        })
    }

    /// Records the immediate outcome of a claimed remote workflow step dispatch.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, missing execution context, state mismatch, or commit-fence failures.
    pub fn record_workflow_step_dispatch_result(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        outcome: WorkflowDispatchOutcome<'_>,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            business
                .database_for_backup_mut()
                .record_workflow_step_dispatch_result_guarded(
                    operation_id,
                    item_id,
                    outcome,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Opens an opaque reconciliation read fence before performing a remote read-only verification check.
    ///
    /// # Errors
    ///
    /// Rejects stale authority or missing execution context.
    pub fn open_reconciliation_read_fence(
        &self,
        admission: &DesktopNativeCloudAdmission,
    ) -> Result<EvidenceReadFence, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&admission.inner), |sync, database, admitted| {
            let admitted = admitted.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(database, admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            database
                .open_reconciliation_read_fence(&context)
                .map_err(map_business_sync_error)
        })
    }

    /// Reconciles an `outcome_unknown` or `waiting_remote` workflow step into append-only history.
    ///
    /// # Errors
    ///
    /// Rejects fence drift, stale authority, invalid outcomes, or commit-fence failures.
    pub fn reconcile_workflow_step(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        fence: Option<&EvidenceReadFence>,
        outcome: WorkflowReconcileOutcome<'_>,
    ) -> Result<AuditEmissionReceipt, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let receipt = business
                .database_for_backup_mut()
                .reconcile_workflow_step_guarded(
                    operation_id,
                    item_id,
                    fence,
                    outcome,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(receipt)
        })
    }

    /// Completes the ADR-0033 atomic DNS zone succession verification step once delegation and zone activation match.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, invalid delay bounds, or commit-fence failures.
    pub fn complete_dns_zone_succession_step(
        &self,
        admission: &DesktopNativeCloudAdmission,
        operation_id: &str,
        item_id: &str,
        observed_zone: Option<&DnsZoneScanItem>,
        observed_delegation_nameservers: Option<&[String]>,
        retry_after_seconds: u64,
    ) -> Result<ZoneSuccessionOutcome, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let next_retry_at =
                host_future_timestamp(retry_after_seconds, MAX_RETRY_DELAY_SECONDS)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let outcome = business
                .database_for_backup_mut()
                .complete_dns_zone_succession_step_guarded(
                    operation_id,
                    item_id,
                    admitted.device_id(),
                    admitted.lease_epoch(),
                    observed_zone,
                    observed_delegation_nameservers,
                    &next_retry_at,
                    &at,
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(outcome)
        })
    }

    /// Resolves or dismisses a manual workflow task and resumes downstream DAG verification steps.
    ///
    /// # Errors
    ///
    /// Rejects unknown/closed tasks, stale authority, missing execution context, or commit-fence failures.
    pub fn resolve_manual_task(
        &self,
        admission: &DesktopNativeCloudAdmission,
        task_id: &str,
        mark_resolved: bool,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            business
                .database_for_backup_mut()
                .resolve_manual_task_guarded(
                    task_id,
                    mark_resolved,
                    &at,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Cancels queued or unstarted steps in a workflow plan while letting in-flight remote claims reconcile.
    ///
    /// # Errors
    ///
    /// Rejects stale authority, unknown plans, missing execution context, or commit-fence failures.
    pub fn cancel_workflow_plan(
        &self,
        admission: &DesktopNativeCloudAdmission,
        plan_id: &str,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let context = self.execution_evidence_context(admitted)?;
            let has_generation_capacity = business.has_read_generation_capacity();
            business
                .database_for_backup_mut()
                .cancel_workflow_plan_guarded(
                    plan_id,
                    &context,
                    &mut |purpose, transcript| self.sign_execution_evidence(purpose, transcript),
                    || {
                        if !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_execution_context(admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)?;
                        guard
                            .verify(sync, admitted)
                            .map_err(|_| BusinessDatabaseError::MutationStale)
                    },
                )
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Recovers interrupted in-flight workflow steps after process restart under fresh Active authority.
    ///
    /// # Errors
    ///
    /// Rejects stale authority or storage failures.
    pub fn recover_interrupted_workflows_on_cold_start(
        &self,
        admission: &DesktopNativeCloudAdmission,
    ) -> Result<usize, DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, admitted, guard| {
            sync.recheck_sync_run(business.database(), admitted)?;
            let at = host_now_timestamp()?;
            let has_generation_capacity = business.has_read_generation_capacity();
            let recovered = business
                .database_for_backup_mut()
                .recover_interrupted_workflows_on_cold_start_guarded(&at, || {
                    if !has_generation_capacity {
                        return Err(BusinessDatabaseError::SequenceExhausted);
                    }
                    guard
                        .verify(sync, admitted)
                        .map_err(|_| BusinessDatabaseError::MutationStale)
                })
                .map_err(map_business_sync_error)?;
            business.advance_read_generation_after_sync_commit();
            Ok(recovered)
        })
    }

    /// Reads the effective step statuses of one workflow plan under Host read admission.
    ///
    /// # Errors
    ///
    /// Returns a closed authority or storage error when local reads are not admitted.
    pub fn read_workflow_plan_status(
        &self,
        plan_id: &str,
    ) -> Result<Option<WorkflowPlanStatus>, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.database().read_workflow_plan_status(plan_id)
        })
    }

    /// Lists recent workflow plan statuses under Host read admission (newest first, limit clamped to `1..=50`).
    ///
    /// # Errors
    ///
    /// Returns a closed authority or storage error when local reads are not admitted.
    pub fn list_workflow_plan_statuses(
        &self,
        limit: usize,
    ) -> Result<Vec<WorkflowPlanStatus>, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.database().list_workflow_plan_statuses(limit)
        })
    }

    /// Lists open manual workflow tasks under Host read admission.
    ///
    /// # Errors
    ///
    /// Returns a closed authority or storage error when local reads are not admitted.
    pub fn list_open_manual_tasks(
        &self,
        limit: usize,
    ) -> Result<Vec<OpenManualTaskRecord>, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.database().list_open_manual_tasks(limit)
        })
    }

    /// Reads the bounded, non-secret Cloudflare connection marker under Host authority.
    ///
    /// # Errors
    ///
    /// Returns a closed authority or storage error when local reads are not admitted.
    pub fn read_cloudflare_connection(
        &self,
    ) -> Result<crate::DesktopCloudflareConnectionRead, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.read_cloudflare_connection()
        })
    }

    /// Reads the latest committed local Cloudflare DNS evidence under Host authority.
    ///
    /// # Errors
    ///
    /// Returns a closed protocol, authority, or storage error for invalid or unavailable reads.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "the IPC-facing request contract is intentionally accepted as an owned wire value"
    )]
    pub fn read_cloudflare_observation(
        &self,
        request: crate::DesktopCloudflareObservationReadRequest,
    ) -> Result<crate::DesktopCloudflareObservationRead, DesktopLocalHostError> {
        if request.schema_version != 1 {
            return Err(DesktopLocalHostError::CloudProtocolRejected);
        }
        self.with_authorized_business(false, |runtime, _, _, _| {
            runtime.read_cloudflare_observation(&request.entity_id)
        })
    }

    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "projection inspection remains a test oracle; production claims through the sealed Native exchange"
        )
    )]
    pub(crate) fn pending_cloudflare_projections(
        &self,
        admission: &DesktopSyncRunAdmission,
        limit: usize,
    ) -> Result<Vec<crate::PendingCloudflareDnsProjection>, DesktopLocalHostError> {
        self.with_sync_runtime(Some(admission), |sync, database, admission| {
            sync.pending_cloudflare_projections(
                database,
                admission.expect("admission checked"),
                limit,
            )
        })
    }

    pub(crate) fn claim_cloudflare_projection(
        &self,
        admission: &DesktopSyncRunAdmission,
    ) -> Result<crate::desktop_sync_runtime::CloudflareProjectionClaimSchedule, DesktopLocalHostError>
    {
        self.with_sync_write(admission, |sync, database, admission, guard| {
            sync.claim_cloudflare_projection(database, admission, guard)
        })
    }

    pub(crate) fn acknowledge_cloudflare_projection(
        &self,
        admission: &DesktopSyncRunAdmission,
        delivery_owner: &str,
        acknowledgement: &crate::CloudflareDnsProjectionAcknowledgement,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_write(admission, |sync, database, admission, guard| {
            sync.acknowledge_cloudflare_projection(
                database,
                admission,
                delivery_owner,
                acknowledgement,
                guard,
            )
        })
    }

    pub(crate) fn defer_cloudflare_projection(
        &self,
        admission: &DesktopSyncRunAdmission,
        delivery_owner: &str,
        projection: &crate::ClaimedCloudflareDnsProjection,
    ) -> Result<std::time::Duration, DesktopLocalHostError> {
        self.with_sync_write(admission, |sync, database, admission, guard| {
            sync.defer_cloudflare_projection(database, admission, delivery_owner, projection, guard)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_utc_now_returns_zulu_timestamp_while_future_helper_keeps_zero_rejected() {
        let now = DesktopLocalHost::format_utc_now().expect("host clock should format now");
        assert!(now.ends_with('Z'));
        assert_eq!(now.len(), 20);
        assert!(matches!(
            DesktopLocalHost::format_utc_after_seconds(0),
            Err(DesktopLocalHostError::StorageRejected)
        ));
    }
}
