//! Native lifecycle and cycle composition for the `GoodDealer` Cloud data plane.

mod execution_evidence;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use gooddealer_local_storage::{
    DesktopAuthorityIdentity, DesktopCloudflareProjectionWork, DesktopLocalHost,
    DesktopSyncCheckpointDisposition, DesktopSyncPullDisposition, DesktopSyncPushClaim,
    DesktopSyncPushDisposition, DesktopSyncPushWork, DesktopSyncTransportState,
};
use tauri::async_runtime::JoinHandle;

use crate::native_cloud_session::{NativeCloudRequestError, NativeCloudSession};
use crate::projection_lane::{ProjectionCycleResult, ProjectionLane, ProjectionLaneHandle};
use crate::provider_lane::{
    ProviderLane, ProviderLaneHandle, ProviderOperation, ProviderOperationOutcome, ProviderRequest,
    ProviderStatus,
};
use crate::provider_runtime::{
    ProviderRuntimeError, connections, verify_and_resolve_manual_task,
    workflow_runner::{self, StepAdvance, WorkflowRunnerState},
};
use crate::sync_lane::{
    SyncCyclePlan, SyncCycleResult, SyncLane, SyncLaneHandle, SyncStageOutcome,
};

#[derive(Default)]
pub(crate) struct NativeCloudCancelFence {
    cancelled: Mutex<bool>,
}

impl NativeCloudCancelFence {
    pub(crate) fn cancel(&self) {
        if let Ok(mut cancelled) = self.cancelled.lock() {
            *cancelled = true;
        }
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.lock().map_or(true, |cancelled| *cancelled)
    }

    /// Serializes cancellation against the final Host commit. If a commit acquires the fence
    /// first, cancellation waits for it; if cancellation wins, no later commit can start.
    pub(crate) fn commit<T>(&self, commit: impl FnOnce() -> T) -> Option<T> {
        let cancelled = self.cancelled.lock().ok()?;
        if *cancelled {
            return None;
        }
        Some(commit())
    }
}

pub(crate) struct NativeCloudCoordinator {
    sync: SyncLaneHandle,
    device_switch: Arc<crate::device_switch_drain::DesktopDeviceSwitch>,
    target_bootstrap: Arc<crate::target_bootstrap_termination::DesktopTargetBootstrapTermination>,
    target_installation: Arc<crate::target_installation::DesktopTargetInstallation>,
    forced_takeover: Arc<crate::forced_takeover::DesktopForcedTakeover>,
    projection: ProjectionLaneHandle,
    provider: ProviderLaneHandle,
    cancel_fence: Arc<NativeCloudCancelFence>,
    session: Arc<NativeCloudSession>,
    tasks: Mutex<Option<[JoinHandle<()>; 3]>>,
    transport: Arc<Mutex<TransportObservation>>,
    provider_operations: Arc<ProviderOperationLog>,
}

/// The kind and closed outcome of the latest Provider operation, for the connection status. It
/// carries no identifier, token, digest or error text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ProviderOperationRecord {
    pub(crate) kind: &'static str,
    pub(crate) outcome: &'static str,
}

impl ProviderOperationRecord {
    pub(crate) fn of(
        kind: &'static str,
        result: Result<&'static str, &ProviderRuntimeError>,
    ) -> Self {
        let outcome = match result {
            Ok(outcome) => outcome,
            Err(error) => error.code(),
        };
        Self { kind, outcome }
    }
}

/// A recorded outcome with the authority and connection generation it was produced under. It is
/// reported only while both still match:
/// - the authority identity (account, workspace, device, lease epoch, security epoch) is not the
///   applied authority epoch, which also advances on every access-token refresh; a refresh or a
///   read-only round trip under the same identity keeps the outcome, any other authority hides it;
/// - the Host's connection generation advances on both sides of every connection create and
///   backup restore, so an outcome about a replaced connection is never shown beside the new one,
///   while a revoke or a failed activation that moved its own connection out of the active state
///   stays visible.
///
/// Both are captured before the operation starts, so a change during it also hides the outcome,
/// and an unknown authority never matches: it fails closed.
#[derive(Clone, Debug, PartialEq, Eq)]
struct StampedProviderOperation<A> {
    record: ProviderOperationRecord,
    authority: Option<A>,
    connection_generation: u64,
}

impl<A: PartialEq> StampedProviderOperation<A> {
    fn current_for(
        &self,
        authority: Option<&A>,
        connection_generation: u64,
    ) -> Option<ProviderOperationRecord> {
        let same_authority = matches!((self.authority.as_ref(), authority), (Some(stamped), Some(current)) if stamped == current);
        (same_authority && self.connection_generation == connection_generation)
            .then_some(self.record)
    }
}

type ProviderOperationLog = Mutex<Option<StampedProviderOperation<DesktopAuthorityIdentity>>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TransportObservation {
    pub(crate) state: DesktopSyncTransportState,
    pub(crate) syncing: bool,
    pub(crate) observed_at_unix_seconds: Option<u64>,
    /// Whether the last run left a frozen Standby replica. Kept only to notice a change: a late
    /// handoff receipt changes what the window shows without changing `state`.
    standby_frozen: bool,
}

impl Default for TransportObservation {
    fn default() -> Self {
        Self {
            state: DesktopSyncTransportState::Checking,
            syncing: false,
            observed_at_unix_seconds: None,
            standby_frozen: false,
        }
    }
}

impl NativeCloudCoordinator {
    #[allow(
        clippy::too_many_lines,
        reason = "startup composes the three native lanes and their shared fences"
    )]
    pub(crate) fn start(
        host: &Arc<DesktopLocalHost>,
        session: &Arc<NativeCloudSession>,
        power: &gooddealer_secure_host_core::NativePowerGate,
        signer: &Arc<crate::oauth_runtime::DesktopOAuthRuntime>,
        on_workspace_changed: &Arc<dyn Fn() + Send + Sync>,
        app_handle: Option<tauri::AppHandle>,
    ) -> Arc<Self> {
        let last_notified_generation =
            Arc::new(AtomicU64::new(host.business_status().read_generation()));
        let (sync_handle, sync_lane) = SyncLane::production();
        let (projection_handle, projection_lane) = ProjectionLane::new();
        let (provider_handle, provider_lane) =
            ProviderLane::with_status_notifier(Arc::clone(on_workspace_changed));
        let session_sync = sync_handle.clone();
        let session_projection = projection_handle.clone();
        let session_provider = provider_handle.clone();
        let _ = session.subscribe_successful_publication(Arc::new(move || {
            session_sync.wake();
            session_projection.wake();
            session_provider.recover();
        }));
        let cancel_fence = Arc::new(NativeCloudCancelFence::default());
        let switch_sync = sync_handle.clone();
        let device_switch = Arc::new(crate::device_switch_drain::DesktopDeviceSwitch::new(
            Arc::clone(host),
            Arc::clone(session),
            Arc::clone(signer),
            Arc::clone(&cancel_fence),
            Arc::new(move || switch_sync.wake()),
        ));
        let target_serialized = Arc::new(tokio::sync::Mutex::new(()));
        let bootstrap_sync = sync_handle.clone();
        let target_bootstrap = Arc::new(
            crate::target_bootstrap_termination::DesktopTargetBootstrapTermination::new(
                Arc::clone(host),
                Arc::clone(session),
                Arc::clone(&cancel_fence),
                Arc::new(power.clone()),
                Arc::new(move || bootstrap_sync.wake()),
                Arc::clone(&target_serialized),
            ),
        );
        let installation_sync = sync_handle.clone();
        let target_installation =
            Arc::new(crate::target_installation::DesktopTargetInstallation::new(
                Arc::clone(host),
                Arc::clone(session),
                Arc::clone(&cancel_fence),
                Arc::new(power.clone()),
                Arc::new(move || installation_sync.wake_installation()),
                Arc::clone(&target_serialized),
            ));
        let forced_sync = sync_handle.clone();
        let forced_installation_sync = sync_handle.clone();
        let forced_takeover = Arc::new(crate::forced_takeover::DesktopForcedTakeover::new(
            Arc::clone(host),
            Arc::clone(session),
            Arc::clone(&cancel_fence),
            Arc::new(power.clone()),
            Arc::new(move || forced_sync.wake_forced()),
            Arc::new(move || forced_installation_sync.wake_installation()),
            target_serialized,
        ));
        let sync_forced = Arc::clone(&forced_takeover);
        let sync_installation = Arc::clone(&target_installation);
        let sync_bootstrap = Arc::clone(&target_bootstrap);
        let sync_switch = Arc::clone(&device_switch);
        let sync_host = Arc::clone(host);
        let sync_session = Arc::clone(session);
        let sync_cancel_fence = Arc::clone(&cancel_fence);
        let transport = Arc::new(Mutex::new(TransportObservation::default()));
        let sync_transport = Arc::clone(&transport);
        let sync_notify_host = Arc::clone(host);
        let sync_notified_gen = Arc::clone(&last_notified_generation);
        let sync_notifier = Arc::clone(on_workspace_changed);
        let sync_projection = projection_handle.clone();
        let sync_task = tauri::async_runtime::spawn(async move {
            sync_lane
                .run(move |plan| {
                    let host = Arc::clone(&sync_host);
                    let session = Arc::clone(&sync_session);
                    let fence = Arc::clone(&sync_cancel_fence);
                    let observation = Arc::clone(&sync_transport);
                    let switch = Arc::clone(&sync_switch);
                    let bootstrap = Arc::clone(&sync_bootstrap);
                    let installation = Arc::clone(&sync_installation);
                    let forced = Arc::clone(&sync_forced);
                    let notify_host = Arc::clone(&sync_notify_host);
                    let notified_gen = Arc::clone(&sync_notified_gen);
                    let notifier = Arc::clone(&sync_notifier);
                    let projection = sync_projection.clone();
                    async move {
                        if let Ok(mut current) = observation.lock() {
                            current.syncing = true;
                        }
                        let mut result =
                            run_sync_cycle(host, session, Arc::clone(&fence), plan).await;
                        if result.push == SyncStageOutcome::Valid && !fence.is_cancelled() {
                            projection.wake();
                        }
                        // Resume durable source handoff even when its settings panel is closed.
                        // A waiting background advance must not wake itself into a busy loop.
                        if plan.handoff_due && !fence.is_cancelled() {
                            result.handoff = handoff_stage(switch.advance_background().await);
                        }
                        if plan.bootstrap_due && !fence.is_cancelled() {
                            result.bootstrap =
                                bootstrap_stage(&bootstrap.advance_background().await);
                        }
                        if plan.forced_due && !fence.is_cancelled() {
                            let advance = forced.advance_background().await;
                            result.forced = forced_stage(&advance);
                            result.forced_more = advance.as_ref().is_ok_and(|value| value.more);
                        }
                        if plan.installation_due && !fence.is_cancelled() {
                            let advance = installation.advance_background().await;
                            result.installation = installation_stage(&advance);
                            result.installation_more =
                                advance.as_ref().is_ok_and(|value| value.more);
                        }
                        let frozen_host = Arc::clone(&notify_host);
                        let standby_frozen = tokio::task::spawn_blocking(move || {
                            frozen_host.standby_replica_frozen()
                        })
                        .await
                        .unwrap_or(false);
                        let transport_changed = publish_sync_cycle_observation(
                            &fence,
                            &observation,
                            result,
                            standby_frozen,
                            std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .ok()
                                .map(|duration| duration.as_secs()),
                        );
                        if !fence.is_cancelled() {
                            let current_gen = notify_host.business_status().read_generation();
                            let gen_changed =
                                advance_notified_generation(&notified_gen, current_gen);
                            if transport_changed || gen_changed {
                                notifier();
                            }
                        }
                        result
                    }
                })
                .await;
        });
        let projection_host = Arc::clone(host);
        let projection_session = Arc::clone(session);
        let projection_cancel_fence = Arc::clone(&cancel_fence);
        let projection_notified_gen = Arc::clone(&last_notified_generation);
        let projection_notifier = Arc::clone(on_workspace_changed);
        let provider_projection = projection_handle.clone();
        let projection_task = tauri::async_runtime::spawn(async move {
            projection_lane
                .run(move || {
                    let host = Arc::clone(&projection_host);
                    let session = Arc::clone(&projection_session);
                    let fence = Arc::clone(&projection_cancel_fence);
                    let notified_gen = Arc::clone(&projection_notified_gen);
                    let notifier = Arc::clone(&projection_notifier);
                    async move {
                        let result =
                            run_projection_cycle(Arc::clone(&host), session, Arc::clone(&fence))
                                .await;
                        if !fence.is_cancelled() {
                            notify_if_read_generation_changed(&host, &notified_gen, &*notifier);
                        }
                        result
                    }
                })
                .await;
        });
        let provider_host = Arc::clone(host);
        let provider_recovery_host = Arc::clone(host);
        let provider_cancel_fence = Arc::clone(&cancel_fence);
        let provider_recovery_cancel_fence = Arc::clone(&cancel_fence);
        let provider_recovery_notified_gen = Arc::clone(&last_notified_generation);
        let provider_recovery_notifier = Arc::clone(on_workspace_changed);
        let provider_op_notified_gen = Arc::clone(&last_notified_generation);
        let provider_op_notifier = Arc::clone(on_workspace_changed);
        let provider_operations: Arc<ProviderOperationLog> = Arc::new(Mutex::new(None));
        let provider_record = Arc::clone(&provider_operations);
        let provider_power = power.clone();
        let lane_power = power.clone();
        let provider_registry = Arc::new(
            gooddealer_secure_host_core::AdapterRegistry::production()
                .expect("failed to construct AdapterRegistry"),
        );
        let workflow_state = Arc::new(tokio::sync::Mutex::new(WorkflowRunnerState::default()));
        let provider_task = tauri::async_runtime::spawn(async move {
            Box::pin(provider_lane.run_with_power(
                move || {
                    let host = Arc::clone(&provider_recovery_host);
                    let cancel_fence = Arc::clone(&provider_recovery_cancel_fence);
                    let notified_gen = Arc::clone(&provider_recovery_notified_gen);
                    let notifier = Arc::clone(&provider_recovery_notifier);
                    async move {
                        let on_progress = || {
                            if !cancel_fence.is_cancelled() {
                                notify_if_read_generation_changed(&host, &notified_gen, &*notifier);
                            }
                        };
                        let ok =
                            workflow_runner::recover_on_start(&host, &cancel_fence, &on_progress);
                        if !cancel_fence.is_cancelled() {
                            notify_if_read_generation_changed(&host, &notified_gen, &*notifier);
                        }
                        ok
                    }
                },
                move |request| {
                    let host = Arc::clone(&provider_host);
                    let cancel = Arc::clone(&provider_cancel_fence);
                    let projection = provider_projection.clone();
                    let record = Arc::clone(&provider_record);
                    let power = provider_power.clone();
                    let registry = Arc::clone(&provider_registry);
                    let workflow_state = Arc::clone(&workflow_state);
                    let notified_gen = Arc::clone(&provider_op_notified_gen);
                    let notifier = Arc::clone(&provider_op_notifier);
                    let app_handle = app_handle.clone();
                    async move {
                        let notify_host = Arc::clone(&host);
                        let notify_cancel = Arc::clone(&cancel);
                        let on_progress_host = Arc::clone(&host);
                        let on_progress_cancel = Arc::clone(&cancel);
                        let on_progress_gen = Arc::clone(&notified_gen);
                        let on_progress_notifier = Arc::clone(&notifier);
                        let on_progress = move || {
                            if !on_progress_cancel.is_cancelled() {
                                notify_if_read_generation_changed(
                                    &on_progress_host,
                                    &on_progress_gen,
                                    &*on_progress_notifier,
                                );
                            }
                        };
                        let advance = run_provider_operation(
                            ProviderExecutionContext {
                                host,
                                registry,
                                cancel_fence: cancel,
                                projection,
                                record,
                                power,
                                workflow_state,
                                app_handle,
                            },
                            request,
                            &on_progress,
                        )
                        .await;
                        if !notify_cancel.is_cancelled() {
                            notify_if_read_generation_changed(
                                &notify_host,
                                &notified_gen,
                                &*notifier,
                            );
                        }
                        advance
                    }
                },
                Some(lane_power),
            ))
            .await;
        });
        let coordinator = Arc::new(Self {
            device_switch,
            target_bootstrap,
            target_installation,
            forced_takeover,
            sync: sync_handle,
            projection: projection_handle,
            provider: provider_handle,
            cancel_fence,
            session: Arc::clone(session),
            tasks: Mutex::new(Some([sync_task, projection_task, provider_task])),
            transport,
            provider_operations,
        });
        coordinator.wake();
        coordinator
    }

    pub(crate) fn wake(&self) {
        self.sync.wake();
        self.projection.wake();
        self.provider.recover();
    }

    pub(crate) fn wake_sync(&self) {
        self.sync.wake();
    }

    /// The same coordinator is driven by both customer commands and the background sync lane.
    pub(crate) fn device_switch(&self) -> Arc<crate::device_switch_drain::DesktopDeviceSwitch> {
        Arc::clone(&self.device_switch)
    }

    pub(crate) fn target_bootstrap(
        &self,
    ) -> Arc<crate::target_bootstrap_termination::DesktopTargetBootstrapTermination> {
        Arc::clone(&self.target_bootstrap)
    }

    pub(crate) fn forced_takeover(&self) -> Arc<crate::forced_takeover::DesktopForcedTakeover> {
        Arc::clone(&self.forced_takeover)
    }

    pub(crate) fn target_installation(
        &self,
    ) -> Arc<crate::target_installation::DesktopTargetInstallation> {
        Arc::clone(&self.target_installation)
    }

    pub(crate) fn provider_lane(&self) -> ProviderLaneHandle {
        self.provider.clone()
    }

    pub(crate) fn cancel(&self) {
        self.session.close_mutation_admission();
        self.cancel_fence.cancel();
        self.sync.cancel();
        self.projection.cancel();
        self.provider.cancel();
    }

    pub(crate) fn wake_workflows(&self) {
        self.provider.wake_durable_operations();
    }

    pub(crate) async fn execute_provider(
        &self,
        operation: ProviderOperation,
    ) -> Result<ProviderOperationOutcome, &'static str> {
        if self.cancel_fence.is_cancelled() {
            return Err("local_operation_blocked");
        }
        self.provider.execute(operation).await
    }

    pub(crate) fn provider_status(&self) -> ProviderStatus {
        self.provider.status()
    }

    /// The latest Provider operation's closed outcome; none after the session is cancelled.
    ///
    /// It is read apart from `provider_status`, so while an operation runs it still names the
    /// previous one: a `busy` status takes precedence over it, and readers must not present it
    /// as the in-flight operation's result.
    pub(crate) fn last_provider_operation(
        &self,
        authority: Option<&DesktopAuthorityIdentity>,
        connection_generation: u64,
    ) -> Option<ProviderOperationRecord> {
        if self.cancel_fence.is_cancelled() {
            return None;
        }
        self.provider_operations.lock().ok().and_then(|stamped| {
            stamped
                .as_ref()
                .and_then(|stamped| stamped.current_for(authority, connection_generation))
        })
    }

    pub(crate) fn transport_observation(&self) -> Option<TransportObservation> {
        if self.cancel_fence.is_cancelled() {
            return None;
        }
        self.transport.lock().ok().map(|value| *value)
    }

    pub(crate) async fn join(&self) {
        let tasks = self.tasks.lock().ok().and_then(|mut tasks| tasks.take());
        if let Some(tasks) = tasks {
            for task in tasks {
                let _ = task.await;
            }
        }
        self.session.join_mutations().await;
    }
}

impl Drop for NativeCloudCoordinator {
    fn drop(&mut self) {
        self.session.close_mutation_admission();
        self.cancel_fence.cancel();
        self.sync.cancel();
        self.projection.cancel();
        self.provider.cancel();
    }
}

fn advance_notified_generation(last_notified: &AtomicU64, current: u64) -> bool {
    last_notified.fetch_max(current, Ordering::AcqRel) < current
}

fn notify_if_read_generation_changed(
    host: &DesktopLocalHost,
    last_notified: &AtomicU64,
    notify: &(dyn Fn() + Send + Sync),
) {
    let current = host.business_status().read_generation();
    if advance_notified_generation(last_notified, current) {
        notify();
    }
}

fn aggregate_transport_state<const N: usize>(
    outcomes: [SyncStageOutcome; N],
) -> Option<DesktopSyncTransportState> {
    match SyncStageOutcome::aggregate(outcomes) {
        SyncStageOutcome::RecoveryRequired | SyncStageOutcome::SecurityBlocked => {
            Some(DesktopSyncTransportState::SecurityBlocked)
        }
        SyncStageOutcome::AuthorizationBlocked => {
            Some(DesktopSyncTransportState::AuthorizationBlocked)
        }
        SyncStageOutcome::Retryable => Some(DesktopSyncTransportState::Offline),
        SyncStageOutcome::Valid => Some(DesktopSyncTransportState::Reachable),
        SyncStageOutcome::NotAttempted => None,
    }
}

fn publish_sync_cycle_observation(
    cancel_fence: &NativeCloudCancelFence,
    observation: &Mutex<TransportObservation>,
    result: SyncCycleResult,
    standby_frozen: bool,
    observed_at_unix_seconds: Option<u64>,
) -> bool {
    cancel_fence
        .commit(|| {
            let Ok(mut current) = observation.lock() else {
                return false;
            };
            let prev_state = current.state;
            let role_changed =
                std::mem::replace(&mut current.standby_frozen, standby_frozen) != standby_frozen;
            current.syncing = false;
            if let Some(state) = aggregate_transport_state([
                result.push,
                result.pull,
                result.checkpoint,
                result.evidence,
                result.handoff,
                result.bootstrap,
                result.installation,
                result.forced,
            ]) {
                current.state = state;
                current.observed_at_unix_seconds = observed_at_unix_seconds;
                return role_changed || prev_state != state;
            }
            role_changed
        })
        .unwrap_or(false)
}

struct ProviderExecutionContext {
    host: Arc<DesktopLocalHost>,
    registry: Arc<gooddealer_secure_host_core::AdapterRegistry>,
    cancel_fence: Arc<NativeCloudCancelFence>,
    projection: ProjectionLaneHandle,
    record: Arc<ProviderOperationLog>,
    power: gooddealer_secure_host_core::NativePowerGate,
    workflow_state: Arc<tokio::sync::Mutex<WorkflowRunnerState>>,
    app_handle: Option<tauri::AppHandle>,
}

struct OperationOutcomeSummary {
    record: Option<ProviderOperationRecord>,
    cf_touched: bool,
    step_advance: Option<StepAdvance>,
}

async fn run_provider_operation(
    ctx: ProviderExecutionContext,
    request: ProviderRequest,
    on_progress: &(dyn Fn() + Send + Sync),
) -> Option<StepAdvance> {
    let authority = ctx.host.authority_identity();
    let connection_generation = ctx.host.provider_connection_generation();
    let summary = match request.operation {
        ProviderOperation::WorkflowStep => {
            let mut state = ctx.workflow_state.lock().await;
            let (advance, cf_touched) = workflow_runner::step_once(
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                &ctx.power,
                &mut state,
                on_progress,
            )
            .await;
            if let Some(reply) = request.reply {
                let _ = reply.send(Ok(ProviderOperationOutcome::WorkflowStep(advance)));
            }
            OperationOutcomeSummary {
                record: None,
                cf_touched,
                step_advance: Some(advance),
            }
        }
        ProviderOperation::ManualTaskRecheck { task_id } => {
            let res = verify_and_resolve_manual_task(
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                &task_id,
            )
            .await;
            let resolved_ok = res.as_ref().is_ok_and(|&resolved| resolved);
            let record = Some(ProviderOperationRecord::of(
                "manual_task_recheck",
                res.as_ref()
                    .map(|&resolved| if resolved { "confirmed" } else { "unconfirmed" }),
            ));
            if let Some(reply) = request.reply {
                let _ = reply.send(
                    res.map(|resolved| ProviderOperationOutcome::ManualRecheck { resolved })
                        .map_err(|e| e.code()),
                );
            }
            OperationOutcomeSummary {
                record,
                cf_touched: resolved_ok,
                step_advance: resolved_ok.then_some(StepAdvance::ContinueImmediately),
            }
        }
        ProviderOperation::SnapshotPortableVault { .. }
        | ProviderOperation::RestorePortableVault { .. } => {
            run_portable_vault_operation(&ctx, request.operation, request.reply).await
        }
        other => run_connection_operation(&ctx, other, request.reply).await,
    };

    if let (Some(outcome), Ok(mut current)) = (summary.record, ctx.record.lock()) {
        *current = Some(StampedProviderOperation {
            record: outcome,
            authority,
            connection_generation,
        });
    }
    if summary.cf_touched {
        ctx.projection.wake();
    }
    summary.step_advance
}

async fn run_portable_vault_operation(
    ctx: &ProviderExecutionContext,
    operation: ProviderOperation,
    reply: Option<tokio::sync::oneshot::Sender<Result<ProviderOperationOutcome, &'static str>>>,
) -> OperationOutcomeSummary {
    let (cf_touched, outcome_res) = match operation {
        ProviderOperation::SnapshotPortableVault { connections } => {
            let res = connections::snapshot_for_portable_vault(
                &ctx.host,
                &ctx.cancel_fence,
                &connections,
            );
            (
                false,
                res.map(ProviderOperationOutcome::PortableVaultSnapshotted)
                    .map_err(map_portable_vault_error),
            )
        }
        ProviderOperation::RestorePortableVault { entries } => {
            let res = connections::restore_from_portable_vault(
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                &entries,
            )
            .await;
            let cf = res.as_ref().is_ok_and(|&(_, touched)| touched);
            (
                cf,
                res.map(|(summary, _)| {
                    ProviderOperationOutcome::PortableVaultRestored(Box::new(summary))
                })
                .map_err(map_portable_vault_error),
            )
        }
        _ => unreachable!("handled before run_portable_vault_operation"),
    };
    if let Some(reply_tx) = reply {
        let _ = reply_tx.send(outcome_res);
    }
    OperationOutcomeSummary {
        record: None,
        cf_touched,
        step_advance: None,
    }
}

fn map_portable_vault_error(error: gooddealer_local_storage::DesktopBackupError) -> &'static str {
    match error {
        gooddealer_local_storage::DesktopBackupError::AuthorityRejected => "authority_rejected",
        _ => "operation_rejected",
    }
}

fn map_conn_outcome<T>(
    kind: &'static str,
    res: Result<T, ProviderRuntimeError>,
    cf_touched: bool,
    wrap: impl FnOnce(T) -> ProviderOperationOutcome,
) -> (
    ProviderOperationRecord,
    bool,
    Result<ProviderOperationOutcome, &'static str>,
) {
    let rec = ProviderOperationRecord::of(kind, res.as_ref().map(|_| "confirmed"));
    (rec, cf_touched, res.map(wrap).map_err(|e| e.code()))
}

async fn run_connection_operation(
    ctx: &ProviderExecutionContext,
    operation: ProviderOperation,
    reply: Option<tokio::sync::oneshot::Sender<Result<ProviderOperationOutcome, &'static str>>>,
) -> OperationOutcomeSummary {
    let (record, cf_touched, outcome_res) = match operation {
        ProviderOperation::Connect {
            platform,
            display_label,
        } => {
            let res = connections::connect(
                ctx.app_handle.as_ref(),
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                &platform,
                display_label.as_deref(),
            )
            .await;
            let cf = res.as_ref().is_ok_and(|r| r.platform == "cloudflare");
            map_conn_outcome("connect", res, cf, |r| {
                ProviderOperationOutcome::Connected(Box::new(r))
            })
        }
        ProviderOperation::Rotate {
            connection_id,
            display_label,
        } => {
            let res = connections::rotate(
                ctx.app_handle.as_ref(),
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                &connection_id,
                display_label.as_deref(),
            )
            .await;
            let cf = res.as_ref().is_ok_and(|r| r.platform == "cloudflare");
            map_conn_outcome("rotate", res, cf, |r| {
                ProviderOperationOutcome::Rotated(Box::new(r))
            })
        }
        ProviderOperation::Refresh {
            connection_id,
            platform,
        } => {
            let res = connections::refresh(
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                connection_id.as_deref(),
                platform.as_deref(),
            )
            .await;
            let cf = res.as_ref().is_ok_and(|&(_, touched)| touched);
            map_conn_outcome("refresh", res, cf, |(refreshed_count, _)| {
                ProviderOperationOutcome::Refreshed { refreshed_count }
            })
        }
        ProviderOperation::Revoke {
            connection_id,
            purge_secret,
        } => {
            let res =
                connections::revoke(&ctx.host, &ctx.cancel_fence, &connection_id, purge_secret);
            let cf = res.as_ref().is_ok_and(|r| r.platform == "cloudflare");
            map_conn_outcome("revoke", res, cf, |r| {
                ProviderOperationOutcome::Revoked(Box::new(r))
            })
        }
        ProviderOperation::ObserveDomain {
            entity_id,
            platform,
        } => {
            let res = connections::observe_domain(
                &ctx.host,
                &ctx.registry,
                &ctx.cancel_fence,
                &entity_id,
                platform.as_deref(),
            )
            .await;
            let cf = res.as_ref().copied().unwrap_or(false);
            map_conn_outcome("observe_domain", res, cf, |_| {
                ProviderOperationOutcome::DomainObserved
            })
        }
        ProviderOperation::WorkflowStep
        | ProviderOperation::ManualTaskRecheck { .. }
        | ProviderOperation::SnapshotPortableVault { .. }
        | ProviderOperation::RestorePortableVault { .. } => {
            unreachable!("handled before run_connection_operation")
        }
    };
    if let Some(reply_tx) = reply {
        let _ = reply_tx.send(outcome_res);
    }
    OperationOutcomeSummary {
        record: Some(record),
        cf_touched,
        step_advance: None,
    }
}

fn bootstrap_stage(
    result: &Result<
        gooddealer_local_storage::DesktopTargetBootstrapView,
        crate::target_bootstrap_termination::TargetBootstrapError,
    >,
) -> SyncStageOutcome {
    use crate::target_bootstrap_termination::TargetBootstrapError;
    match result {
        Ok(_) => SyncStageOutcome::Valid,
        Err(TargetBootstrapError::Paused | TargetBootstrapError::Cancelled) => {
            SyncStageOutcome::NotAttempted
        }
        Err(TargetBootstrapError::Retryable) => SyncStageOutcome::Retryable,
        Err(TargetBootstrapError::AuthorizationRequired) => SyncStageOutcome::AuthorizationBlocked,
        Err(TargetBootstrapError::Blocked) => SyncStageOutcome::SecurityBlocked,
    }
}

fn installation_stage(
    result: &Result<
        crate::target_installation::TargetInstallationAdvance,
        crate::target_bootstrap_termination::TargetBootstrapError,
    >,
) -> SyncStageOutcome {
    use crate::target_bootstrap_termination::TargetBootstrapError;
    match result {
        Ok(_) => SyncStageOutcome::Valid,
        Err(TargetBootstrapError::Paused | TargetBootstrapError::Cancelled) => {
            SyncStageOutcome::NotAttempted
        }
        Err(TargetBootstrapError::Retryable) => SyncStageOutcome::Retryable,
        Err(TargetBootstrapError::AuthorizationRequired) => SyncStageOutcome::AuthorizationBlocked,
        Err(TargetBootstrapError::Blocked) => SyncStageOutcome::SecurityBlocked,
    }
}

fn forced_stage(
    result: &Result<
        crate::forced_takeover::ForcedTakeoverAdvance,
        crate::target_bootstrap_termination::TargetBootstrapError,
    >,
) -> SyncStageOutcome {
    use crate::target_bootstrap_termination::TargetBootstrapError;
    match result {
        Ok(_) => SyncStageOutcome::Valid,
        Err(TargetBootstrapError::Paused | TargetBootstrapError::Cancelled) => {
            SyncStageOutcome::NotAttempted
        }
        Err(TargetBootstrapError::Retryable) => SyncStageOutcome::Retryable,
        Err(TargetBootstrapError::AuthorizationRequired) => SyncStageOutcome::AuthorizationBlocked,
        Err(TargetBootstrapError::Blocked) => SyncStageOutcome::SecurityBlocked,
    }
}

fn handoff_stage(
    result: Result<
        crate::device_switch_drain::DeviceSwitchStep,
        crate::device_switch_drain::DeviceSwitchError,
    >,
) -> SyncStageOutcome {
    use crate::device_switch_drain::{DeviceSwitchError, DeviceSwitchStep};
    match result {
        Ok(
            DeviceSwitchStep::Idle
            | DeviceSwitchStep::RequestPending
            | DeviceSwitchStep::WaitingForSync { .. },
        )
        | Err(DeviceSwitchError::Cancelled) => SyncStageOutcome::NotAttempted,
        Ok(DeviceSwitchStep::Blocked | DeviceSwitchStep::ReceiptsMissing)
        | Err(DeviceSwitchError::Blocked) => SyncStageOutcome::SecurityBlocked,
        Ok(_) => SyncStageOutcome::Valid,
        Err(DeviceSwitchError::Retryable) => SyncStageOutcome::Retryable,
        Err(DeviceSwitchError::AuthorizationRequired) => SyncStageOutcome::AuthorizationBlocked,
    }
}

async fn run_sync_cycle(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
    plan: SyncCyclePlan,
) -> SyncCycleResult {
    let evidence = if plan.evidence_due && !cancel_fence.is_cancelled() {
        execution_evidence::run(
            Arc::clone(&host),
            Arc::clone(&session),
            Arc::clone(&cancel_fence),
        )
        .await
    } else {
        execution_evidence::EvidenceCycleResult::stopped(SyncStageOutcome::NotAttempted)
    };
    let push = run_push(
        Arc::clone(&host),
        Arc::clone(&session),
        Arc::clone(&cancel_fence),
    )
    .await;
    let pull = if plan.pull_due && !cancel_fence.is_cancelled() {
        run_pull(
            Arc::clone(&host),
            Arc::clone(&session),
            Arc::clone(&cancel_fence),
        )
        .await
    } else {
        SyncStageOutcome::NotAttempted
    };
    let checkpoint = if plan.checkpoint_due && !cancel_fence.is_cancelled() {
        run_checkpoint(host, session, cancel_fence).await
    } else {
        SyncStageOutcome::NotAttempted
    };
    SyncCycleResult {
        handoff: SyncStageOutcome::NotAttempted,
        bootstrap: SyncStageOutcome::NotAttempted,
        forced: SyncStageOutcome::NotAttempted,
        forced_more: false,
        installation: SyncStageOutcome::NotAttempted,
        installation_more: false,
        evidence: evidence.outcome,
        evidence_more: evidence.more,
        push: push.outcome,
        pull,
        checkpoint,
        durable_push_wake: push.durable_wake,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PushCycleResult {
    outcome: SyncStageOutcome,
    durable_wake: Option<tokio::time::Instant>,
}

impl PushCycleResult {
    const fn new(outcome: SyncStageOutcome, durable_wake: Option<tokio::time::Instant>) -> Self {
        Self {
            outcome,
            durable_wake,
        }
    }
}

#[allow(
    clippy::too_many_lines,
    reason = "one Push claim must retain its admission, split, lease, and durable retry invariants"
)]
async fn run_push(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
) -> PushCycleResult {
    if cancel_fence.is_cancelled() {
        return PushCycleResult::new(SyncStageOutcome::NotAttempted, None);
    }
    if let Err(error) = session.preflight_data_plane_access() {
        return PushCycleResult::new(push_stage_from_request_error(error), None);
    }
    let role_host = Arc::clone(&host);
    if matches!(tokio::task::spawn_blocking(move || role_host.begin_native_cloud_read_run()).await,
        Ok(Ok(admission)) if !admission.is_active())
    {
        // Standby leaves the Outbox untouched; a role refresh cannot restart old-device work.
        return PushCycleResult::new(SyncStageOutcome::NotAttempted, None);
    }
    let prepared_host = Arc::clone(&host);
    let prepared = tokio::task::spawn_blocking(move || {
        let admission = prepared_host.begin_native_cloud_run()?;
        // ADR-0032 S2d: a switch barrier from an earlier Lease epoch (a switch this device handed
        // off, or one whose Lease it lost) would keep writes closed under the Lease it holds now.
        // Every push first clears such a barrier; one under the current epoch stays.
        prepared_host.clear_left_over_device_switch_barrier(&admission)?;
        let claim = prepared_host.claim_native_sync_push(&admission)?;
        Ok::<_, gooddealer_local_storage::DesktopLocalHostError>((admission, claim))
    })
    .await;
    let (mut admission, claim) = match prepared {
        Ok(Ok((_, DesktopSyncPushWork::NotDue(retry_after)))) => {
            return PushCycleResult::new(
                SyncStageOutcome::NotAttempted,
                Some(tokio::time::Instant::now() + retry_after),
            );
        }
        Ok(Ok((_, DesktopSyncPushWork::Empty))) => {
            return PushCycleResult::new(SyncStageOutcome::NotAttempted, None);
        }
        Ok(Err(error)) => return PushCycleResult::new(stage_from_host_error(error), None),
        Err(_) => return PushCycleResult::new(SyncStageOutcome::Retryable, None),
        Ok(Ok((admission, DesktopSyncPushWork::Ready(claim)))) => (Some(admission), claim),
    };
    // A stack preserves canonical left-first traversal while isolating at most eight times.
    let retained_until = tokio::time::Instant::now() + claim.retry_after();
    let mut unresolved = vec![claim];
    let mut requests = 0_u8;
    while let Some(claim) = unresolved.pop() {
        if requests >= 9 || cancel_fence.is_cancelled() {
            unresolved.push(claim);
            let cancelled = cancel_fence.is_cancelled();
            let wake = defer_push_claims(host, cancel_fence, unresolved)
                .await
                .or(Some(retained_until));
            return PushCycleResult::new(
                if cancelled {
                    SyncStageOutcome::NotAttempted
                } else {
                    SyncStageOutcome::Retryable
                },
                wake,
            );
        }
        let request_admission = if let Some(admission) = admission.take() {
            admission
        } else {
            let admission_host = Arc::clone(&host);
            match tokio::task::spawn_blocking(move || admission_host.begin_native_cloud_run()).await
            {
                Ok(Ok(admission)) => admission,
                Ok(Err(error)) => {
                    return PushCycleResult::new(stage_from_host_error(error), None);
                }
                Err(_) => {
                    return PushCycleResult::new(SyncStageOutcome::Retryable, None);
                }
            }
        };
        requests = requests.saturating_add(1);
        let request_body = claim.request_body().to_vec();
        let response = match session
            .send_sync_push(request_admission, request_body)
            .await
        {
            Ok(response) => response,
            Err(error) => match durable_wake_from_request_error(error) {
                DurableWakeDisposition::Defer => {
                    let wake =
                        defer_push_claim(host, cancel_fence, unresolved, claim, retained_until)
                            .await;
                    return PushCycleResult::new(push_stage_from_request_error(error), wake);
                }
                DurableWakeDisposition::RetainLease => {
                    return PushCycleResult::new(
                        push_stage_from_request_error(error),
                        Some(retained_until),
                    );
                }
                DurableWakeDisposition::None => {
                    return PushCycleResult::new(push_stage_from_request_error(error), None);
                }
            },
        };
        let (response_admission, body, credential_instance) = response.into_parts();
        let commit_host = Arc::clone(&host);
        let commit_session = Arc::clone(&session);
        let commit_fence = Arc::clone(&cancel_fence);
        let completion = tokio::task::spawn_blocking(move || {
            commit_fence.commit(|| {
                let result = commit_session.commit_response(credential_instance, || {
                    commit_host.complete_native_sync_push(&response_admission, &claim, &body)
                });
                (claim, result)
            })
        })
        .await;
        let (claim, result) = match resolve_push_completion_join(completion, retained_until) {
            Ok(completion) => completion,
            Err(wake) => {
                return PushCycleResult::new(
                    if wake.is_some() {
                        SyncStageOutcome::Retryable
                    } else {
                        SyncStageOutcome::NotAttempted
                    },
                    wake,
                );
            }
        };
        match result {
            Ok(
                DesktopSyncPushDisposition::Completed
                | DesktopSyncPushDisposition::DeterministicRejected,
            ) => {}
            Ok(DesktopSyncPushDisposition::IsolationRequired) => {
                let Ok((left, right)) = host.split_native_sync_push(claim) else {
                    return PushCycleResult::new(SyncStageOutcome::SecurityBlocked, None);
                };
                unresolved.push(right);
                unresolved.push(left);
            }
            Ok(DesktopSyncPushDisposition::Retryable) => {
                let wake =
                    defer_push_claim(host, cancel_fence, unresolved, claim, retained_until).await;
                return PushCycleResult::new(SyncStageOutcome::Retryable, wake);
            }
            Ok(DesktopSyncPushDisposition::AuthorizationBlocked) => {
                return PushCycleResult::new(SyncStageOutcome::AuthorizationBlocked, None);
            }
            Ok(DesktopSyncPushDisposition::SecurityBlocked) => {
                return PushCycleResult::new(SyncStageOutcome::SecurityBlocked, None);
            }
            Err(error) => match durable_wake_from_completion_error(error) {
                DurableWakeDisposition::Defer | DurableWakeDisposition::None => {
                    return PushCycleResult::new(push_stage_from_request_error(error), None);
                }
                DurableWakeDisposition::RetainLease => {
                    return PushCycleResult::new(
                        push_stage_from_request_error(error),
                        Some(retained_until),
                    );
                }
            },
        }
    }
    PushCycleResult::new(SyncStageOutcome::Valid, None)
}

fn resolve_push_completion_join<T>(
    completion: Result<Option<T>, tokio::task::JoinError>,
    retained_until: tokio::time::Instant,
) -> Result<T, Option<tokio::time::Instant>> {
    match completion {
        Ok(Some(completion)) => Ok(completion),
        Ok(None) => Err(None),
        Err(_) => Err(Some(retained_until)),
    }
}

async fn defer_push_claims(
    host: Arc<DesktopLocalHost>,
    cancel_fence: Arc<NativeCloudCancelFence>,
    claims: Vec<DesktopSyncPushClaim>,
) -> Option<tokio::time::Instant> {
    let deferred = tokio::task::spawn_blocking(move || {
        let admission = host.begin_native_cloud_run()?;
        cancel_fence
            .commit(|| host.defer_native_sync_push(&admission, claims))
            .ok_or(gooddealer_local_storage::DesktopLocalHostError::AuthorityRejected)?
    })
    .await;
    match deferred {
        Ok(Ok(retry_after)) => Some(tokio::time::Instant::now() + retry_after),
        Ok(Err(_)) | Err(_) => None,
    }
}

async fn defer_push_claim(
    host: Arc<DesktopLocalHost>,
    cancel_fence: Arc<NativeCloudCancelFence>,
    mut unresolved: Vec<DesktopSyncPushClaim>,
    claim: DesktopSyncPushClaim,
    retained_until: tokio::time::Instant,
) -> Option<tokio::time::Instant> {
    unresolved.push(claim);
    defer_push_claims(host, cancel_fence, unresolved)
        .await
        .or(Some(retained_until))
}

async fn run_pull(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
) -> SyncStageOutcome {
    if cancel_fence.is_cancelled() {
        return SyncStageOutcome::NotAttempted;
    }
    // A successful handoff may have lost its HTTP response before the source restarted as
    // Standby. Reconcile the durable attempt before asking the Host to admit Inbox application.
    let reconciliation = reconcile_handoff(
        Arc::clone(&host),
        Arc::clone(&session),
        Arc::clone(&cancel_fence),
    )
    .await;
    if let Err(outcome) = reconciliation {
        return outcome;
    }
    let prepared_host = Arc::clone(&host);
    let prepared = tokio::task::spawn_blocking(move || {
        let admission = prepared_host.begin_native_cloud_read_run()?;
        let exchange = prepared_host.prepare_native_sync_pull(&admission)?;
        Ok::<_, gooddealer_local_storage::DesktopLocalHostError>((admission, exchange))
    })
    .await;
    let (admission, exchange) = match prepared {
        Ok(Ok(prepared)) => prepared,
        Ok(Err(error)) => return stage_from_host_error(error),
        Err(_) => return SyncStageOutcome::Retryable,
    };
    let request_body = exchange.request_body().to_vec();
    let response = match session.send_sync_pull(admission, request_body).await {
        Ok(response) => response,
        Err(error) => return stage_from_request_error(error),
    };
    let (admission, body, credential_instance) = response.into_parts();
    let commit_session = Arc::clone(&session);
    match tokio::task::spawn_blocking(move || {
        cancel_fence.commit(|| {
            commit_session.commit_response(credential_instance, || {
                host.complete_native_sync_pull(&admission, &exchange, &body)
            })
        })
    })
    .await
    {
        Ok(Some(Ok(DesktopSyncPullDisposition::Completed))) => SyncStageOutcome::Valid,
        Ok(Some(Ok(disposition))) => match disposition {
            DesktopSyncPullDisposition::Completed => SyncStageOutcome::Valid,
            DesktopSyncPullDisposition::Retryable => SyncStageOutcome::Retryable,
            DesktopSyncPullDisposition::AuthorizationBlocked => {
                SyncStageOutcome::AuthorizationBlocked
            }
            DesktopSyncPullDisposition::SecurityBlocked => SyncStageOutcome::SecurityBlocked,
            DesktopSyncPullDisposition::RebootstrapRequired => SyncStageOutcome::RecoveryRequired,
        },
        Ok(Some(Err(error))) => stage_from_request_error(error),
        Err(_) => SyncStageOutcome::Retryable,
        Ok(None) => SyncStageOutcome::NotAttempted,
    }
}

async fn reconcile_handoff(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
) -> Result<(), SyncStageOutcome> {
    let prepared_host = Arc::clone(&host);
    let prepared = tokio::task::spawn_blocking(move || {
        let admission = prepared_host.begin_native_cloud_read_run()?;
        let Some(id) = prepared_host.native_device_switch_in_progress(&admission)? else {
            return Ok(None);
        };
        if admission.is_active() && !prepared_host.native_drain_attempt_pending(&admission, &id)? {
            return Ok(None);
        }
        if prepared_host.native_drain_attempt_succeeded(&admission, &id)? {
            return Ok(None);
        }
        let body = DesktopLocalHost::native_device_switch_lookup(&id)?;
        Ok::<_, gooddealer_local_storage::DesktopLocalHostError>(Some((admission, id, body)))
    })
    .await;
    let (admission, id, body) = match prepared {
        Ok(Ok(None)) => return Ok(()),
        Ok(Ok(Some(prepared))) => prepared,
        Ok(Err(error)) => return Err(stage_from_host_error(error)),
        Err(_) => return Err(SyncStageOutcome::Retryable),
    };
    let response = session
        .send_device_switch(
            admission,
            crate::native_cloud_session::DeviceSwitchExchange::Status,
            body,
        )
        .await
        .map_err(stage_from_request_error)?;
    let (admission, body, credential_instance) = response.into_parts();
    let commit_host = Arc::clone(&host);
    let commit_session = Arc::clone(&session);
    let commit_fence = Arc::clone(&cancel_fence);
    let resume = tokio::task::spawn_blocking(move || {
        commit_fence.commit(|| {
            commit_session.commit_response(credential_instance, || {
                let outcome =
                    commit_host.complete_native_device_switch_response(&admission, &id, &body)?;
                let succeeded = commit_host.native_drain_attempt_succeeded(&admission, &id)?;
                if admission.is_active()
                    && !succeeded
                    && matches!(
                        outcome,
                        gooddealer_local_storage::DesktopDeviceSwitchOutcome::Accepted(
                            gooddealer_local_storage::DesktopDeviceSwitchStatus::Cancelled
                                | gooddealer_local_storage::DesktopDeviceSwitchStatus::Failed
                        )
                    )
                {
                    commit_host.clear_native_device_switch_barrier(&admission, &id)?;
                }
                let replay = if admission.is_active()
                    && matches!(
                        outcome,
                        gooddealer_local_storage::DesktopDeviceSwitchOutcome::Accepted(
                            gooddealer_local_storage::DesktopDeviceSwitchStatus::Requested
                                | gooddealer_local_storage::DesktopDeviceSwitchStatus::Draining
                        )
                    )
                    && !succeeded
                {
                    commit_host.native_pending_drain_submission(&admission, &id, &body)?
                } else {
                    None
                };
                Ok((admission, id, replay))
            })
        })
    })
    .await;
    let (admission, id, replay) = match resume {
        Ok(Some(Ok(resume))) => resume,
        Ok(Some(Err(error))) => return Err(stage_from_request_error(error)),
        Ok(None) => return Err(SyncStageOutcome::NotAttempted),
        Err(_) => return Err(SyncStageOutcome::Retryable),
    };
    let Some(replay) = replay else {
        return Ok(());
    };
    submit_reconciled_handoff(host, session, cancel_fence, admission, id, replay).await
}

async fn submit_reconciled_handoff(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
    admission: gooddealer_local_storage::DesktopNativeCloudAdmission,
    id: String,
    replay: Vec<u8>,
) -> Result<(), SyncStageOutcome> {
    // The status read precedes replay, and custody returns only the exact original signed bytes.
    // Cloud's proof identity/digest contract handles concurrent duplicate delivery; no new proof
    // is created by this background lane.
    let response = session
        .send_device_switch(
            admission,
            crate::native_cloud_session::DeviceSwitchExchange::Drain,
            replay,
        )
        .await
        .map_err(stage_from_request_error)?;
    let (admission, body, credential_instance) = response.into_parts();
    match tokio::task::spawn_blocking(move || {
        cancel_fence.commit(|| {
            session.commit_response(credential_instance, || {
                host.complete_native_device_switch_response(&admission, &id, &body)
            })
        })
    })
    .await
    {
        Ok(Some(Ok(_))) => Ok(()),
        Ok(Some(Err(error))) => Err(stage_from_request_error(error)),
        Ok(None) => Err(SyncStageOutcome::NotAttempted),
        Err(_) => Err(SyncStageOutcome::Retryable),
    }
}

async fn run_checkpoint(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
) -> SyncStageOutcome {
    if cancel_fence.is_cancelled() {
        return SyncStageOutcome::NotAttempted;
    }
    let prepared_host = Arc::clone(&host);
    let prepared = tokio::task::spawn_blocking(move || {
        let admission = prepared_host.begin_native_cloud_read_run()?;
        if !admission.is_active() {
            return Ok(None);
        }
        if !prepared_host.native_checkpoint_due(&admission)? {
            return Ok(None);
        }
        Ok::<_, gooddealer_local_storage::DesktopLocalHostError>(Some((
            admission,
            DesktopLocalHost::prepare_native_checkpoint(),
        )))
    })
    .await;
    let (admission, exchange) = match prepared {
        Ok(Ok(Some(prepared))) => prepared,
        Ok(Ok(None)) => return SyncStageOutcome::NotAttempted,
        Ok(Err(error)) => return stage_from_host_error(error),
        Err(_) => return SyncStageOutcome::Retryable,
    };
    let request_body = exchange.request_body().to_vec();
    let response = match session.send_sync_checkpoint(admission, request_body).await {
        Ok(response) => response,
        Err(error) => return stage_from_request_error(error),
    };
    let (admission, body, credential_instance) = response.into_parts();
    let commit_session = Arc::clone(&session);
    match tokio::task::spawn_blocking(move || {
        cancel_fence.commit(|| {
            commit_session.commit_response(credential_instance, || {
                host.complete_native_checkpoint(&admission, &exchange, &body)
            })
        })
    })
    .await
    {
        Ok(Some(Ok(DesktopSyncCheckpointDisposition::Completed))) => SyncStageOutcome::Valid,
        Ok(Some(Err(error))) => stage_from_request_error(error),
        Ok(None) => SyncStageOutcome::NotAttempted,
        Err(_) => SyncStageOutcome::Retryable,
    }
}

async fn run_projection_cycle(
    host: Arc<DesktopLocalHost>,
    session: Arc<NativeCloudSession>,
    cancel_fence: Arc<NativeCloudCancelFence>,
) -> ProjectionCycleResult {
    if cancel_fence.is_cancelled() {
        return ProjectionCycleResult {
            next_durable_attempt: None,
        };
    }
    if session.preflight_data_plane_access().is_err() {
        return ProjectionCycleResult {
            next_durable_attempt: None,
        };
    }
    let prepared_host = Arc::clone(&host);
    let prepared = tokio::task::spawn_blocking(move || {
        let admission = prepared_host.begin_native_cloud_run()?;
        let claim = prepared_host.claim_native_cloudflare_projection(&admission)?;
        Ok::<_, gooddealer_local_storage::DesktopLocalHostError>((admission, claim))
    })
    .await;
    let claim = match prepared {
        Ok(Ok((_, DesktopCloudflareProjectionWork::Deferred(retry_after)))) => {
            return ProjectionCycleResult {
                next_durable_attempt: Some(tokio::time::Instant::now() + retry_after),
            };
        }
        Ok(Ok((_, DesktopCloudflareProjectionWork::Empty)) | Err(_)) | Err(_) => {
            return ProjectionCycleResult {
                next_durable_attempt: None,
            };
        }
        Ok(Ok((admission, DesktopCloudflareProjectionWork::Ready(claim)))) => (admission, claim),
    };
    let (admission, claim) = claim;
    let retry_at = tokio::time::Instant::now() + claim.retry_after();
    let request_body = claim.request_body().to_vec();
    let response = match session
        .send_cloudflare_projection(admission, request_body)
        .await
    {
        Ok(response) => response,
        Err(error) => match durable_wake_from_request_error(error) {
            DurableWakeDisposition::Defer => {
                let deferred_host = Arc::clone(&host);
                let deferred_fence = Arc::clone(&cancel_fence);
                let deferred = tokio::task::spawn_blocking(move || {
                    let admission = deferred_host.begin_native_cloud_run()?;
                    deferred_fence
                        .commit(|| {
                            deferred_host.defer_native_cloudflare_projection(&admission, &claim)
                        })
                        .ok_or(gooddealer_local_storage::DesktopLocalHostError::AuthorityRejected)?
                })
                .await;
                return ProjectionCycleResult {
                    next_durable_attempt: match deferred {
                        Ok(Ok(retry_after)) => Some(tokio::time::Instant::now() + retry_after),
                        Ok(Err(_)) | Err(_) => Some(retry_at),
                    },
                };
            }
            DurableWakeDisposition::RetainLease => {
                return ProjectionCycleResult {
                    next_durable_attempt: Some(retry_at),
                };
            }
            DurableWakeDisposition::None => {
                return ProjectionCycleResult {
                    next_durable_attempt: None,
                };
            }
        },
    };
    let (admission, body, credential_instance) = response.into_parts();
    let commit_session = Arc::clone(&session);
    let completion = tokio::task::spawn_blocking(move || {
        cancel_fence.commit(|| {
            commit_session.commit_response(credential_instance, || {
                host.complete_native_cloudflare_projection(&admission, &claim, &body)
            })
        })
    })
    .await;
    ProjectionCycleResult {
        next_durable_attempt: match completion {
            Ok(Some(Ok(_))) => Some(tokio::time::Instant::now()),
            Ok(Some(Err(error))) => match durable_wake_from_completion_error(error) {
                DurableWakeDisposition::RetainLease => Some(retry_at),
                DurableWakeDisposition::Defer | DurableWakeDisposition::None => None,
            },
            Err(_) => Some(retry_at),
            Ok(None) => None,
        },
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DurableWakeDisposition {
    Defer,
    RetainLease,
    None,
}

const fn durable_wake_from_request_error(error: NativeCloudRequestError) -> DurableWakeDisposition {
    match error {
        NativeCloudRequestError::Retryable => DurableWakeDisposition::Defer,
        NativeCloudRequestError::OutcomeUnknown | NativeCloudRequestError::Unavailable => {
            DurableWakeDisposition::RetainLease
        }
        NativeCloudRequestError::AuthorityStale
        | NativeCloudRequestError::AuthorizationRequired
        | NativeCloudRequestError::AuthorizationDenied
        | NativeCloudRequestError::ProtocolBlocked
        | NativeCloudRequestError::ConfigurationBlocked => DurableWakeDisposition::None,
    }
}

const fn durable_wake_from_completion_error(
    error: NativeCloudRequestError,
) -> DurableWakeDisposition {
    match error {
        NativeCloudRequestError::Unavailable => DurableWakeDisposition::RetainLease,
        NativeCloudRequestError::Retryable
        | NativeCloudRequestError::OutcomeUnknown
        | NativeCloudRequestError::AuthorityStale
        | NativeCloudRequestError::AuthorizationRequired
        | NativeCloudRequestError::AuthorizationDenied
        | NativeCloudRequestError::ProtocolBlocked
        | NativeCloudRequestError::ConfigurationBlocked => DurableWakeDisposition::None,
    }
}

const fn stage_from_request_error(error: NativeCloudRequestError) -> SyncStageOutcome {
    match error {
        NativeCloudRequestError::Retryable
        | NativeCloudRequestError::Unavailable
        | NativeCloudRequestError::OutcomeUnknown => SyncStageOutcome::Retryable,
        NativeCloudRequestError::AuthorizationRequired
        | NativeCloudRequestError::AuthorizationDenied => SyncStageOutcome::AuthorizationBlocked,
        NativeCloudRequestError::ProtocolBlocked
        | NativeCloudRequestError::ConfigurationBlocked => SyncStageOutcome::SecurityBlocked,
        NativeCloudRequestError::AuthorityStale => SyncStageOutcome::NotAttempted,
    }
}

const fn push_stage_from_request_error(error: NativeCloudRequestError) -> SyncStageOutcome {
    match error {
        NativeCloudRequestError::Retryable
        | NativeCloudRequestError::Unavailable
        | NativeCloudRequestError::OutcomeUnknown => SyncStageOutcome::Retryable,
        NativeCloudRequestError::AuthorizationRequired
        | NativeCloudRequestError::AuthorizationDenied => SyncStageOutcome::AuthorizationBlocked,
        NativeCloudRequestError::ProtocolBlocked
        | NativeCloudRequestError::ConfigurationBlocked => SyncStageOutcome::SecurityBlocked,
        NativeCloudRequestError::AuthorityStale => SyncStageOutcome::NotAttempted,
    }
}

const fn stage_from_host_error(
    error: gooddealer_local_storage::DesktopLocalHostError,
) -> SyncStageOutcome {
    match error {
        gooddealer_local_storage::DesktopLocalHostError::AuthorityRejected => {
            SyncStageOutcome::NotAttempted
        }
        // Sync never consults the qualification register, so an unqualified refusal here is a
        // contract breach and blocks like a protocol violation.
        gooddealer_local_storage::DesktopLocalHostError::CloudProtocolRejected
        | gooddealer_local_storage::DesktopLocalHostError::ApplicationRootRejected
        | gooddealer_local_storage::DesktopLocalHostError::CapabilityUnqualified
        | gooddealer_local_storage::DesktopLocalHostError::ZoneUnimportable => {
            SyncStageOutcome::SecurityBlocked
        }
        gooddealer_local_storage::DesktopLocalHostError::StorageRejected
        | gooddealer_local_storage::DesktopLocalHostError::Unavailable
        | gooddealer_local_storage::DesktopLocalHostError::AssetExists
        | gooddealer_local_storage::DesktopLocalHostError::AssetDeleted
        | gooddealer_local_storage::DesktopLocalHostError::AssetReAddBlocked
        | gooddealer_local_storage::DesktopLocalHostError::AssetReAddPending => {
            SyncStageOutcome::Retryable
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn provider_operation_record_is_reported_only_under_its_authority_and_connection() {
        use super::{ProviderOperationRecord, StampedProviderOperation};
        let stamped = StampedProviderOperation {
            record: ProviderOperationRecord::of("revoke", Ok("confirmed")),
            authority: Some("device-a/lease-7"),
            connection_generation: 2,
        };
        assert_eq!(
            stamped.current_for(Some(&"device-a/lease-7"), 2),
            Some(stamped.record)
        );
        // Another authority, a later connection generation, or an unknown authority hides it.
        assert_eq!(stamped.current_for(Some(&"device-a/lease-8"), 2), None);
        assert_eq!(stamped.current_for(Some(&"device-a/lease-7"), 3), None);
        assert_eq!(stamped.current_for(None, 2), None);
        let unstamped = StampedProviderOperation {
            authority: None,
            ..stamped
        };
        assert_eq!(unstamped.current_for(None, 2), None);
    }

    #[test]
    fn provider_operation_record_keeps_only_closed_outcomes() {
        use super::ProviderOperationRecord;
        use crate::provider_runtime::ProviderRuntimeError;
        assert_eq!(
            ProviderOperationRecord::of("connect", Ok("confirmed")),
            ProviderOperationRecord {
                kind: "connect",
                outcome: "confirmed"
            }
        );
        for (error, outcome) in [
            (ProviderRuntimeError::AuthorityStale, "authority_stale"),
            (ProviderRuntimeError::InputRejected, "input_rejected"),
            (ProviderRuntimeError::CaptureCancelled, "capture_cancelled"),
            (
                ProviderRuntimeError::KeychainUnavailable,
                "credential_store_unavailable",
            ),
            (
                ProviderRuntimeError::CredentialAccountMismatch,
                "credential_account_mismatch",
            ),
            (
                ProviderRuntimeError::CredentialRejected,
                "credential_rejected",
            ),
            (
                ProviderRuntimeError::InsufficientScope,
                "insufficient_scope",
            ),
            (ProviderRuntimeError::Unqualified, "unqualified"),
            (ProviderRuntimeError::NotFound, "not_found"),
            (ProviderRuntimeError::RateLimited(60), "retry_later"),
            (ProviderRuntimeError::Unreachable, "unreachable"),
            (
                ProviderRuntimeError::ProtocolRejected,
                "provider_response_rejected",
            ),
            (ProviderRuntimeError::ProviderRejected, "provider_rejected"),
            (ProviderRuntimeError::OutcomeUnknown, "outcome_unknown"),
            (
                ProviderRuntimeError::OfficialApiAbsent,
                "official_api_absent",
            ),
            (
                ProviderRuntimeError::HostRejected,
                "local_operation_blocked",
            ),
        ] {
            assert_eq!(
                ProviderOperationRecord::of("refresh", Err(&error)).outcome,
                outcome
            );
        }
    }

    use std::{
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        thread,
        time::Duration,
    };

    use tokio::sync::Notify;

    use super::{
        DurableWakeDisposition, NativeCloudCancelFence, TransportObservation,
        aggregate_transport_state, durable_wake_from_completion_error,
        durable_wake_from_request_error, publish_sync_cycle_observation,
        resolve_push_completion_join,
    };

    #[test]
    fn coordinator_transport_starts_checking_without_reusing_last_success() {
        let observation = TransportObservation::default();
        assert_eq!(observation.state, DesktopSyncTransportState::Checking);
        assert!(!observation.syncing);
        assert_eq!(observation.observed_at_unix_seconds, None);
    }

    #[test]
    fn transport_precedence_includes_push_without_success_masking() {
        use DesktopSyncTransportState::{
            AuthorizationBlocked, Offline, Reachable, SecurityBlocked,
        };
        use SyncStageOutcome::{
            AuthorizationBlocked as Auth, NotAttempted, RecoveryRequired, Retryable,
            SecurityBlocked as Security, Valid,
        };

        assert_eq!(
            aggregate_transport_state([Retryable, Valid, Valid]),
            Some(Offline)
        );
        assert_eq!(
            aggregate_transport_state([Auth, Valid, Valid]),
            Some(AuthorizationBlocked)
        );
        assert_eq!(
            aggregate_transport_state([Security, Valid, Valid]),
            Some(SecurityBlocked)
        );
        assert_eq!(
            aggregate_transport_state([Valid, RecoveryRequired, Valid]),
            Some(SecurityBlocked)
        );
        assert_eq!(
            aggregate_transport_state([NotAttempted, Valid, NotAttempted]),
            Some(Reachable)
        );
        assert_eq!(
            aggregate_transport_state([NotAttempted, NotAttempted, NotAttempted]),
            None
        );
    }

    #[test]
    fn transport_publication_preserves_empty_cycles_and_recovers_from_security() {
        let fence = NativeCloudCancelFence::default();
        let observation = Mutex::new(TransportObservation::default());
        let result = |push, pull, checkpoint| SyncCycleResult {
            handoff: SyncStageOutcome::NotAttempted,
            bootstrap: SyncStageOutcome::NotAttempted,
            forced: SyncStageOutcome::NotAttempted,
            forced_more: false,
            installation: SyncStageOutcome::NotAttempted,
            installation_more: false,
            evidence: SyncStageOutcome::NotAttempted,
            evidence_more: false,
            push,
            pull,
            checkpoint,
            durable_push_wake: None,
        };

        publish_sync_cycle_observation(
            &fence,
            &observation,
            result(
                SyncStageOutcome::SecurityBlocked,
                SyncStageOutcome::Valid,
                SyncStageOutcome::Valid,
            ),
            false,
            Some(11),
        );
        assert_eq!(
            *observation.lock().unwrap(),
            TransportObservation {
                state: DesktopSyncTransportState::SecurityBlocked,
                syncing: false,
                observed_at_unix_seconds: Some(11),
                standby_frozen: false,
            }
        );

        publish_sync_cycle_observation(
            &fence,
            &observation,
            result(
                SyncStageOutcome::NotAttempted,
                SyncStageOutcome::NotAttempted,
                SyncStageOutcome::NotAttempted,
            ),
            false,
            Some(12),
        );
        assert_eq!(
            observation.lock().unwrap().observed_at_unix_seconds,
            Some(11)
        );

        publish_sync_cycle_observation(
            &fence,
            &observation,
            result(
                SyncStageOutcome::NotAttempted,
                SyncStageOutcome::Valid,
                SyncStageOutcome::NotAttempted,
            ),
            false,
            Some(13),
        );
        assert_eq!(
            *observation.lock().unwrap(),
            TransportObservation {
                state: DesktopSyncTransportState::Reachable,
                syncing: false,
                observed_at_unix_seconds: Some(13),
                standby_frozen: false,
            }
        );
    }

    #[test]
    fn a_changed_standby_freeze_is_announced_once_without_a_new_observation() {
        let fence = NativeCloudCancelFence::default();
        let observation = Mutex::new(TransportObservation::default());
        let publish = |fence: &NativeCloudCancelFence, standby_frozen| {
            publish_sync_cycle_observation(
                fence,
                &observation,
                SyncCycleResult {
                    handoff: SyncStageOutcome::NotAttempted,
                    bootstrap: SyncStageOutcome::NotAttempted,
                    forced: SyncStageOutcome::NotAttempted,
                    forced_more: false,
                    installation: SyncStageOutcome::NotAttempted,
                    installation_more: false,
                    evidence: SyncStageOutcome::NotAttempted,
                    evidence_more: false,
                    push: SyncStageOutcome::NotAttempted,
                    pull: SyncStageOutcome::NotAttempted,
                    checkpoint: SyncStageOutcome::NotAttempted,
                    durable_push_wake: None,
                },
                standby_frozen,
                Some(44),
            )
        };

        assert!(publish(&fence, true));
        assert!(!publish(&fence, true));
        assert!(publish(&fence, false));
        assert_eq!(
            *observation.lock().unwrap(),
            TransportObservation::default()
        );
        fence.cancel();
        assert!(!publish(&fence, true));
    }

    #[test]
    fn restart_empty_cycle_stays_checking_without_observation_time() {
        let fence = NativeCloudCancelFence::default();
        let observation = Mutex::new(TransportObservation::default());
        publish_sync_cycle_observation(
            &fence,
            &observation,
            SyncCycleResult {
                handoff: SyncStageOutcome::NotAttempted,
                bootstrap: SyncStageOutcome::NotAttempted,
                forced: SyncStageOutcome::NotAttempted,
                forced_more: false,
                installation: SyncStageOutcome::NotAttempted,
                installation_more: false,
                evidence: SyncStageOutcome::NotAttempted,
                evidence_more: false,
                push: SyncStageOutcome::NotAttempted,
                pull: SyncStageOutcome::NotAttempted,
                checkpoint: SyncStageOutcome::NotAttempted,
                durable_push_wake: None,
            },
            false,
            Some(22),
        );

        assert_eq!(
            *observation.lock().unwrap(),
            TransportObservation::default()
        );
    }

    #[test]
    fn cancellation_prevents_drained_cycle_from_publishing_late_success() {
        let fence = NativeCloudCancelFence::default();
        let observation = Mutex::new(TransportObservation {
            syncing: true,
            ..TransportObservation::default()
        });
        fence.cancel();

        publish_sync_cycle_observation(
            &fence,
            &observation,
            SyncCycleResult {
                handoff: SyncStageOutcome::NotAttempted,
                bootstrap: SyncStageOutcome::NotAttempted,
                forced: SyncStageOutcome::NotAttempted,
                forced_more: false,
                installation: SyncStageOutcome::NotAttempted,
                installation_more: false,
                evidence: SyncStageOutcome::NotAttempted,
                evidence_more: false,
                push: SyncStageOutcome::Valid,
                pull: SyncStageOutcome::Valid,
                checkpoint: SyncStageOutcome::Valid,
                durable_push_wake: None,
            },
            false,
            Some(33),
        );

        assert_eq!(
            *observation.lock().unwrap(),
            TransportObservation {
                state: DesktopSyncTransportState::Checking,
                syncing: true,
                observed_at_unix_seconds: None,
                standby_frozen: false,
            }
        );
    }

    #[test]
    fn outcome_unknown_is_retryable_but_pre_request_stale_is_not_attempted() {
        assert_eq!(
            super::stage_from_request_error(NativeCloudRequestError::OutcomeUnknown),
            SyncStageOutcome::Retryable
        );
        assert_eq!(
            super::stage_from_request_error(NativeCloudRequestError::AuthorityStale),
            SyncStageOutcome::NotAttempted
        );
    }
    use crate::{
        native_cloud_session::NativeCloudRequestError,
        projection_lane::{ProjectionCycleResult, ProjectionLane},
        provider_lane::{ProviderLane, ProviderOperation, ProviderSubmission},
        sync_lane::{SyncCycleResult, SyncLane, SyncStageOutcome},
    };
    use gooddealer_local_storage::DesktopSyncTransportState;

    #[test]
    fn durable_request_failures_schedule_only_the_exact_retry_contract() {
        let cases = [
            (
                NativeCloudRequestError::Retryable,
                DurableWakeDisposition::Defer,
            ),
            (
                NativeCloudRequestError::OutcomeUnknown,
                DurableWakeDisposition::RetainLease,
            ),
            (
                NativeCloudRequestError::Unavailable,
                DurableWakeDisposition::RetainLease,
            ),
            (
                NativeCloudRequestError::AuthorityStale,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::AuthorizationRequired,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::AuthorizationDenied,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::ProtocolBlocked,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::ConfigurationBlocked,
                DurableWakeDisposition::None,
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(
                durable_wake_from_request_error(error),
                expected,
                "{error:?}"
            );
        }
    }

    #[test]
    fn durable_completion_failures_schedule_only_retained_unavailable_leases() {
        let cases = [
            (
                NativeCloudRequestError::Unavailable,
                DurableWakeDisposition::RetainLease,
            ),
            (
                NativeCloudRequestError::Retryable,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::OutcomeUnknown,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::AuthorityStale,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::AuthorizationRequired,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::AuthorizationDenied,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::ProtocolBlocked,
                DurableWakeDisposition::None,
            ),
            (
                NativeCloudRequestError::ConfigurationBlocked,
                DurableWakeDisposition::None,
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(
                durable_wake_from_completion_error(error),
                expected,
                "{error:?}"
            );
        }
    }

    #[tokio::test]
    async fn push_completion_join_failure_retains_the_lease_but_cancellation_does_not() {
        let retained_until = tokio::time::Instant::now() + Duration::from_secs(30);
        let join_error = tokio::task::spawn_blocking(|| panic!("completion task failed"))
            .await
            .unwrap_err();

        assert_eq!(
            resolve_push_completion_join::<()>(Err(join_error), retained_until),
            Err(Some(retained_until))
        );
        assert_eq!(
            resolve_push_completion_join::<()>(Ok(None), retained_until),
            Err(None)
        );
    }

    #[test]
    fn cancellation_that_wins_the_fence_prevents_later_commits() {
        let fence = NativeCloudCancelFence::default();
        let committed = AtomicBool::new(false);

        fence.cancel();

        assert_eq!(
            fence.commit(|| committed.store(true, Ordering::SeqCst)),
            None
        );
        assert!(!committed.load(Ordering::SeqCst));
    }

    #[test]
    fn admitted_commit_drains_before_cancellation_returns() {
        let fence = Arc::new(NativeCloudCancelFence::default());
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let (cancelled_tx, cancelled_rx) = mpsc::channel();
        let commit_fence = Arc::clone(&fence);
        let commit = thread::spawn(move || {
            commit_fence.commit(|| {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            })
        });
        entered_rx.recv().unwrap();

        let cancel_fence = Arc::clone(&fence);
        let cancel = thread::spawn(move || {
            cancel_fence.cancel();
            cancelled_tx.send(()).unwrap();
        });
        assert!(
            cancelled_rx
                .recv_timeout(Duration::from_millis(25))
                .is_err()
        );

        release_tx.send(()).unwrap();
        assert_eq!(commit.join().unwrap(), Some(()));
        cancelled_rx.recv().unwrap();
        cancel.join().unwrap();
        assert_eq!(fence.commit(|| ()), None);
    }

    #[tokio::test]
    async fn blocked_sync_does_not_block_projection_or_provider_lanes() {
        let (sync_handle, sync_lane) = SyncLane::production();
        let (projection_handle, projection_lane) = ProjectionLane::new();
        let (provider_handle, provider_lane) = ProviderLane::new();
        let sync_admitted = Arc::new(Notify::new());
        let sync_release = Arc::new(Notify::new());
        let projection_completed = Arc::new(Notify::new());
        let provider_completed = Arc::new(Notify::new());

        let sync_admitted_for_cycle = Arc::clone(&sync_admitted);
        let sync_release_for_cycle = Arc::clone(&sync_release);
        let sync_task = tokio::spawn(sync_lane.run(move |_| {
            let admitted = Arc::clone(&sync_admitted_for_cycle);
            let release = Arc::clone(&sync_release_for_cycle);
            async move {
                admitted.notify_one();
                release.notified().await;
                SyncCycleResult {
                    handoff: SyncStageOutcome::NotAttempted,
                    bootstrap: SyncStageOutcome::NotAttempted,
                    forced: SyncStageOutcome::NotAttempted,
                    forced_more: false,
                    installation: SyncStageOutcome::NotAttempted,
                    installation_more: false,
                    evidence: SyncStageOutcome::NotAttempted,
                    evidence_more: false,
                    push: SyncStageOutcome::Valid,
                    pull: SyncStageOutcome::Valid,
                    checkpoint: SyncStageOutcome::Valid,
                    durable_push_wake: None,
                }
            }
        }));
        let projection_completed_for_cycle = Arc::clone(&projection_completed);
        let projection_task = tokio::spawn(projection_lane.run(move || {
            let completed = Arc::clone(&projection_completed_for_cycle);
            async move {
                completed.notify_one();
                ProjectionCycleResult {
                    next_durable_attempt: None,
                }
            }
        }));
        let provider_completed_for_operation = Arc::clone(&provider_completed);
        let provider_recovered = Arc::new(Notify::new());
        let provider_recovered_for_cycle = Arc::clone(&provider_recovered);
        provider_handle.recover();
        let provider_task = tokio::spawn(provider_lane.run(
            move || {
                let recovered = Arc::clone(&provider_recovered_for_cycle);
                async move {
                    recovered.notify_one();
                    true
                }
            },
            move |_| {
                let completed = Arc::clone(&provider_completed_for_operation);
                async move { completed.notify_one() }
            },
        ));

        sync_handle.wake();
        projection_handle.wake();
        provider_recovered.notified().await;
        sync_admitted.notified().await;
        assert_eq!(
            provider_handle.submit(&ProviderOperation::ObserveDomain {
                entity_id: "example.com".to_owned(),
                platform: None,
            }),
            ProviderSubmission::Accepted
        );
        tokio::time::timeout(Duration::from_millis(250), projection_completed.notified())
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_millis(250), provider_completed.notified())
            .await
            .unwrap();

        sync_handle.cancel();
        projection_handle.cancel();
        provider_handle.cancel();
        sync_release.notify_one();
        sync_task.await.unwrap();
        projection_task.await.unwrap();
        provider_task.await.unwrap();
    }

    #[test]
    fn read_generation_notifications_are_strictly_monotonic() {
        let last_notified = std::sync::atomic::AtomicU64::new(0);
        assert!(super::advance_notified_generation(&last_notified, 5));
        assert!(!super::advance_notified_generation(&last_notified, 3));
        assert!(!super::advance_notified_generation(&last_notified, 5));
        assert_eq!(last_notified.load(std::sync::atomic::Ordering::Acquire), 5);
        assert!(super::advance_notified_generation(&last_notified, 6));
    }
}
