//! Generic DAG workflow execution loop (`WorkflowRunner`) over `DesktopLocalHost::next_workflow_work`
//! and the 10 capability adapter traits in `AdapterRegistry`.

use std::time::{Duration, Instant};

use gooddealer_local_storage::{
    DesktopLocalHost, ImmediateListingAnchorUpdate, MarketplaceListingTermsSpec,
    ProviderActionKind, ProviderConnectionRecord, ProviderExecution, ProviderPlatform,
    WorkflowClaimOutcome, WorkflowDispatchOutcome, WorkflowReconcileOutcome, WorkflowWorkItem,
    WorkflowWorkKind,
};
use gooddealer_secure_host_core::{
    AdapterContext, AdapterError, AdapterRegistry, NativePowerGate, ProviderSecret,
};
use serde_json::{Value, json};

use super::workflow_dns::{
    execute_dns_record_import, execute_dns_verification_txt, execute_dns_zone_delete,
    execute_dns_zone_provision, execute_registrar_ns_update, execute_zone_succession,
    reconcile_registrar_ns_update,
};
use super::{
    ProviderRuntimeError, admit_record_execution, binding_from_record, connections,
    make_adapter_guard, parse_platform, sha256_hex,
};
use crate::native_cloud_runtime::NativeCloudCancelFence;

const AFTERNIC_WRITE_PACING: Duration = Duration::from_millis(410);
const MARKETPLACE_RECONCILE_POLL_SECONDS: u64 = 30;
const TRANSIENT_RETRY_SECONDS: u64 = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StepAdvance {
    ContinueImmediately,
    WakeAfter(Duration),
    Idle,
}

#[derive(Default)]
pub(crate) struct WorkflowRunnerState {
    last_afternic_write_at: Option<Instant>,
}

/// Re-queues interrupted `running` workflow steps safely on cold start before stepping.
pub(crate) fn recover_on_start(
    host: &DesktopLocalHost,
    cancel: &NativeCloudCancelFence,
    on_progress: &(dyn Fn() + Send + Sync),
) -> bool {
    if cancel.is_cancelled() {
        return false;
    }
    let Ok(admission) = host.begin_native_cloud_run() else {
        return false;
    };
    let Ok(recovered) = host.recover_interrupted_workflows_on_cold_start(&admission) else {
        return false;
    };
    if recovered > 0 {
        on_progress();
    }
    true
}

/// Dequeues and executes at most one runnable DAG workflow item while obeying power & cancel fences.
pub(crate) async fn step_once(
    host: &DesktopLocalHost,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    power: &NativePowerGate,
    state: &mut WorkflowRunnerState,
    on_progress: &(dyn Fn() + Send + Sync),
) -> (StepAdvance, bool) {
    if cancel.is_cancelled() {
        return (StepAdvance::Idle, false);
    }
    let snap = power.snapshot();
    let allow_write = snap.ready && !snap.paused;
    let Ok(admission) = host.begin_native_cloud_run() else {
        return (StepAdvance::Idle, false);
    };
    let Ok(Some(work)) = host.next_workflow_work(&admission, None, allow_write) else {
        return (StepAdvance::Idle, false);
    };

    let Ok(record) = host.load_provider_connection(&work.connection_id) else {
        let _ = host.refuse_workflow_step_preflight(
            &admission,
            &work.operation_id,
            &work.item_id,
            "connection_changed",
        );
        on_progress();
        return (StepAdvance::ContinueImmediately, false);
    };
    let secret = match connections::load_secret_for_record(host, &admission, cancel, &record) {
        Ok(secret) => secret,
        Err(ProviderRuntimeError::KeychainUnavailable | ProviderRuntimeError::OutcomeUnknown) => {
            let _ = host.defer_workflow_step_preflight(
                &admission,
                &work.operation_id,
                &work.item_id,
                TRANSIENT_RETRY_SECONDS,
                "credential_store_unavailable",
            );
            on_progress();
            return (
                StepAdvance::WakeAfter(Duration::from_secs(TRANSIENT_RETRY_SECONDS)),
                false,
            );
        }
        Err(_) => {
            let _ = host.refuse_workflow_step_preflight(
                &admission,
                &work.operation_id,
                &work.item_id,
                "connection_changed",
            );
            on_progress();
            return (StepAdvance::ContinueImmediately, false);
        }
    };

    let (advance, cf_touched) = execute_work_item(
        host, &admission, registry, cancel, state, &record, &secret, &work,
    )
    .await;
    on_progress();
    (advance, cf_touched)
}

#[expect(
    clippy::too_many_arguments,
    reason = "routes work item cleanly by kind and step kind"
)]
async fn execute_work_item(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    state: &mut WorkflowRunnerState,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> (StepAdvance, bool) {
    let result = match work.kind {
        WorkflowWorkKind::ReconcileAndSucceedZone => {
            return execute_zone_succession(
                host, admission, registry, cancel, record, secret, work,
            )
            .await
            .unwrap_or_else(|_| (StepAdvance::WakeAfter(Duration::from_secs(65)), false));
        }
        WorkflowWorkKind::ReconcileRemote => match work.action_kind {
            Some(ProviderActionKind::RegistrarNameserverUpdate) => {
                reconcile_registrar_ns_update(
                    host, admission, registry, cancel, record, secret, work,
                )
                .await
            }
            _ => {
                reconcile_marketplace_or_other(
                    host, admission, registry, cancel, record, secret, work,
                )
                .await
            }
        },
        WorkflowWorkKind::DispatchWrite => match work.action_kind {
            Some(
                ProviderActionKind::CreateListing
                | ProviderActionKind::RepriceListing
                | ProviderActionKind::UpdateTerms
                | ProviderActionKind::DelistListing,
            ) => {
                execute_marketplace_write(
                    host, admission, registry, cancel, state, record, secret, work,
                )
                .await
            }
            Some(ProviderActionKind::ReactivateOwnershipReview) => {
                execute_ownership_review(host, admission, registry, cancel, record, secret, work)
                    .await
            }
            Some(ProviderActionKind::DnsVerificationTxtPublish) => {
                execute_dns_verification_txt(
                    host, admission, registry, cancel, record, secret, work,
                )
                .await
            }
            Some(ProviderActionKind::DnsZoneProvision) => {
                let res = execute_dns_zone_provision(
                    host, admission, registry, cancel, record, secret, work,
                )
                .await;
                return (
                    res.unwrap_or(StepAdvance::WakeAfter(Duration::from_secs(
                        TRANSIENT_RETRY_SECONDS,
                    ))),
                    work.platform == "cloudflare",
                );
            }
            Some(ProviderActionKind::DnsRecordImport) => {
                execute_dns_record_import(host, admission, registry, cancel, record, secret, work)
                    .await
            }
            Some(ProviderActionKind::RegistrarNameserverUpdate) => {
                execute_registrar_ns_update(host, admission, registry, cancel, record, secret, work)
                    .await
            }
            Some(ProviderActionKind::DnsZoneDelete) => {
                execute_dns_zone_delete(host, admission, registry, cancel, record, secret, work)
                    .await
            }
            None => Ok(StepAdvance::Idle),
        },
    };
    let cf_touched = work.platform == "cloudflare";
    let advance = result.unwrap_or(StepAdvance::WakeAfter(Duration::from_secs(
        TRANSIENT_RETRY_SECONDS,
    )));
    (advance, cf_touched)
}

#[expect(
    clippy::too_many_arguments,
    reason = "checks preflight observation before claiming dispatch"
)]
async fn preflight_marketplace_write(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
    writer: &dyn gooddealer_secure_host_core::MarketplaceListingWriteAdapter,
    action: ProviderActionKind,
    terms: &MarketplaceListingTermsSpec,
    supports_anchor: bool,
) -> Result<bool, ProviderRuntimeError> {
    let obs_adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::MarketplaceObserve,
    )?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let obs_ctx = AdapterContext {
        admission: &obs_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut obs_guard = make_adapter_guard(host, admission, cancel);
    let preflight = writer
        .observe_listing(obs_ctx, secret, &work.entity_id, &mut *obs_guard)
        .await;
    if let Ok(Some(obs)) = &preflight
        && preflight_already_satisfied(action, obs, terms)
    {
        let now_str =
            DesktopLocalHost::format_utc_now().map_err(ProviderRuntimeError::from_host)?;
        let anchor = supports_anchor.then(|| ImmediateListingAnchorUpdate {
            listing_status: &obs.listing_status,
            currency: obs.asking_price_currency.as_deref(),
            amount: obs.asking_price_amount.as_deref(),
            for_sale: obs.for_sale,
            fixed_price: obs.fixed_price,
            observed_at: &now_str,
            provider_version_token: &obs.provider_version_token,
            external_listing_id: obs.external_listing_id.as_deref(),
        });
        host.satisfy_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            None,
            anchor.as_ref(),
            None,
        )
        .map_err(ProviderRuntimeError::from_host)?;
        return Ok(true);
    }
    Ok(false)
}

fn parse_marketplace_work_args(
    work: &WorkflowWorkItem,
) -> Result<(ProviderActionKind, MarketplaceListingTermsSpec, bool), ProviderRuntimeError> {
    let action = work
        .action_kind
        .ok_or(ProviderRuntimeError::InputRejected)?;
    let terms: MarketplaceListingTermsSpec = work
        .payload
        .get("terms")
        .cloned()
        .ok_or(ProviderRuntimeError::InputRejected)
        .and_then(|v| serde_json::from_value(v).map_err(|_| ProviderRuntimeError::InputRejected))?;
    let supports_anchor = work
        .payload
        .get("supportsImmediateAnchor")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok((action, terms, supports_anchor))
}

async fn wait_afternic_pacing(platform: ProviderPlatform, prev_at: Option<Instant>) {
    if platform == ProviderPlatform::Afternic
        && let Some(prev) = prev_at
        && let Some(delay) = AFTERNIC_WRITE_PACING.checked_sub(prev.elapsed())
    {
        tokio::time::sleep(delay).await;
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "dispatches marketplace listing mutations with Afternic pacing"
)]
#[expect(
    clippy::too_many_lines,
    reason = "preflight, single dispatch claim, fresh admission, and the one write stay contiguous"
)]
async fn execute_marketplace_write(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    state: &mut WorkflowRunnerState,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(writer) = registry.marketplace_write(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    let (action, terms, supports_anchor) = parse_marketplace_work_args(work)?;
    wait_afternic_pacing(platform, state.last_afternic_write_at).await;

    if preflight_marketplace_write(
        host,
        admission,
        cancel,
        record,
        secret,
        work,
        writer,
        action,
        &terms,
        supports_anchor,
    )
    .await?
    {
        return Ok(StepAdvance::ContinueImmediately);
    }

    if !matches!(
        host.claim_workflow_step_dispatch(
            admission,
            &work.operation_id,
            &work.item_id,
            &work.step_id,
            None,
        )
        .map_err(ProviderRuntimeError::from_host)?,
        WorkflowClaimOutcome::Claimed(_)
    ) {
        return Ok(StepAdvance::ContinueImmediately);
    }

    let exec = execution_for_marketplace_action(platform, action)?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let write_adm = admit_record_execution(host, admission, record, exec)?;
    let write_ctx = AdapterContext {
        admission: &write_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut write_guard = make_adapter_guard(host, admission, cancel);
    let res = match action {
        ProviderActionKind::CreateListing => {
            writer
                .create_listing(
                    write_ctx,
                    secret,
                    &work.entity_id,
                    &terms,
                    &mut *write_guard,
                )
                .await
        }
        ProviderActionKind::RepriceListing => {
            writer
                .reprice_listing(
                    write_ctx,
                    secret,
                    &work.entity_id,
                    &terms,
                    &mut *write_guard,
                )
                .await
        }
        ProviderActionKind::UpdateTerms => {
            writer
                .update_listing(
                    write_ctx,
                    secret,
                    &work.entity_id,
                    &terms,
                    &mut *write_guard,
                )
                .await
        }
        ProviderActionKind::DelistListing => {
            writer
                .delist_listing(write_ctx, secret, &work.entity_id, &mut *write_guard)
                .await
        }
        _ => return Err(ProviderRuntimeError::InputRejected),
    };
    if platform == ProviderPlatform::Afternic {
        state.last_afternic_write_at = Some(Instant::now());
    }

    match res {
        Ok(receipt) => {
            finish_marketplace_receipt(
                host,
                admission,
                registry,
                cancel,
                record,
                secret,
                work,
                action,
                supports_anchor,
                receipt,
            )
            .await
        }
        Err(err) => dispatch_adapter_error(host, admission, work, err),
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "records immediate anchor, TXT challenge, or remote wait"
)]
async fn finish_marketplace_receipt(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
    action: ProviderActionKind,
    supports_anchor: bool,
    receipt: gooddealer_secure_host_core::MarketplaceWriteReceipt,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let mut challenge_json: Option<Value> = None;
    let platform = parse_platform(&record.platform)?;
    if receipt.ownership_challenge_required
        && let Some(challenge) = registry.marketplace_challenge(platform)
        && let Ok(adm) = admit_record_execution(
            host,
            admission,
            record,
            ProviderExecution::MarketplaceOwnershipChallengeRead,
        )
    {
        let binding = binding_from_record(record)?;
        let digest = sha256_hex(record.connection_id.as_bytes());
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &record.connection_id,
            connection_digest: &digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if let Ok(Some(spec)) = challenge
            .read_ownership_challenge(ctx, secret, &work.entity_id, &mut *guard)
            .await
        {
            challenge_json = Some(json!({
                "verificationRecord": {
                    "name": spec.owner_name_ascii,
                    "value": spec.txt_value,
                }
            }));
        }
    }

    if receipt.async_reconcile_required && !receipt.ownership_challenge_required {
        let retry_at =
            DesktopLocalHost::format_utc_after_seconds(MARKETPLACE_RECONCILE_POLL_SECONDS)
                .map_err(ProviderRuntimeError::from_host)?;
        host.record_workflow_step_dispatch_result(
            admission,
            &work.operation_id,
            &work.item_id,
            WorkflowDispatchOutcome::WaitingRemote {
                next_retry_at: &retry_at,
                provider_request_id: receipt.external_listing_id.as_deref(),
                runtime_output: challenge_json.as_ref(),
            },
        )
        .map_err(ProviderRuntimeError::from_host)?;
        return Ok(StepAdvance::WakeAfter(Duration::from_secs(
            MARKETPLACE_RECONCILE_POLL_SECONDS,
        )));
    }

    let now_str = DesktopLocalHost::format_utc_now().map_err(ProviderRuntimeError::from_host)?;
    let allow_anchor = supports_anchor && action != ProviderActionKind::DelistListing;
    let immediate_anchor =
        if allow_anchor || (supports_anchor && receipt.listing_status == "unlisted") {
            Some(ImmediateListingAnchorUpdate {
                listing_status: &receipt.listing_status,
                currency: receipt.currency.as_deref(),
                amount: receipt.amount.as_deref(),
                for_sale: receipt.for_sale,
                fixed_price: receipt.fixed_price,
                observed_at: &now_str,
                provider_version_token: &receipt.provider_version_token,
                external_listing_id: receipt.external_listing_id.as_deref(),
            })
        } else {
            None
        };

    host.record_workflow_step_dispatch_result(
        admission,
        &work.operation_id,
        &work.item_id,
        WorkflowDispatchOutcome::Succeeded {
            outcome: "matched",
            reason: None,
            runtime_output: challenge_json.as_ref(),
            immediate_anchor,
            verified_txt: None,
        },
    )
    .map_err(ProviderRuntimeError::from_host)?;
    Ok(StepAdvance::ContinueImmediately)
}

async fn execute_ownership_review(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(writer) = registry.marketplace_write(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    if !matches!(
        host.claim_workflow_step_dispatch(
            admission,
            &work.operation_id,
            &work.item_id,
            &work.step_id,
            None,
        )
        .map_err(ProviderRuntimeError::from_host)?,
        WorkflowClaimOutcome::Claimed(_)
    ) {
        return Ok(StepAdvance::ContinueImmediately);
    }
    let adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::MarketplaceOwnershipReview,
    )?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match writer
        .reactivate_ownership_review(ctx, secret, &work.entity_id, &mut *guard)
        .await
    {
        Ok(_receipt) => {
            host.record_workflow_step_dispatch_result(
                admission,
                &work.operation_id,
                &work.item_id,
                WorkflowDispatchOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: None,
                    immediate_anchor: None,
                    verified_txt: None,
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            Ok(StepAdvance::ContinueImmediately)
        }
        Err(err) => dispatch_adapter_error(host, admission, work, err),
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "every read-back outcome settles the step beside the fence that admitted it"
)]
async fn reconcile_marketplace_or_other(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(writer) = registry.marketplace_write(platform) else {
        return reconcile_adapter_error(host, admission, work, AdapterError::OfficialApiAbsent);
    };
    let adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::MarketplaceObserve,
    )?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match writer
        .observe_listing(ctx, secret, &work.entity_id, &mut *guard)
        .await
    {
        Ok(Some(obs)) => {
            let fence = host
                .open_reconciliation_read_fence(admission)
                .map_err(ProviderRuntimeError::from_host)?;
            if !marketplace_reconcile_postcondition_met(work, &obs) {
                let retry_at =
                    DesktopLocalHost::format_utc_after_seconds(MARKETPLACE_RECONCILE_POLL_SECONDS)
                        .map_err(ProviderRuntimeError::from_host)?;
                host.reconcile_workflow_step(
                    admission,
                    &work.operation_id,
                    &work.item_id,
                    Some(&fence),
                    WorkflowReconcileOutcome::StillPending {
                        next_retry_at: &retry_at,
                        outcome: "pending",
                        reason: Some("postcondition_pending"),
                        provider_request_id: work.provider_request_id.as_deref(),
                        runtime_output: None,
                    },
                )
                .map_err(ProviderRuntimeError::from_host)?;
                return Ok(StepAdvance::WakeAfter(Duration::from_secs(
                    MARKETPLACE_RECONCILE_POLL_SECONDS,
                )));
            }
            let now_str =
                DesktopLocalHost::format_utc_now().map_err(ProviderRuntimeError::from_host)?;
            let anchor = ImmediateListingAnchorUpdate {
                listing_status: &obs.listing_status,
                currency: obs.asking_price_currency.as_deref(),
                amount: obs.asking_price_amount.as_deref(),
                for_sale: obs.for_sale,
                fixed_price: obs.fixed_price,
                observed_at: &now_str,
                provider_version_token: &obs.provider_version_token,
                external_listing_id: obs.external_listing_id.as_deref(),
            };
            host.reconcile_workflow_step(
                admission,
                &work.operation_id,
                &work.item_id,
                Some(&fence),
                WorkflowReconcileOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: None,
                    immediate_anchor: Some(anchor),
                    verified_txt: None,
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            Ok(StepAdvance::ContinueImmediately)
        }
        Ok(None) if work.action_kind == Some(ProviderActionKind::DelistListing) => {
            let fence = host
                .open_reconciliation_read_fence(admission)
                .map_err(ProviderRuntimeError::from_host)?;
            host.reconcile_workflow_step(
                admission,
                &work.operation_id,
                &work.item_id,
                Some(&fence),
                WorkflowReconcileOutcome::Succeeded {
                    outcome: "absent",
                    reason: None,
                    runtime_output: None,
                    immediate_anchor: None,
                    verified_txt: None,
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            Ok(StepAdvance::ContinueImmediately)
        }
        Ok(None) => reconcile_adapter_error(host, admission, work, AdapterError::OutcomeUnknown),
        Err(err) => reconcile_adapter_error(host, admission, work, err),
    }
}

pub(super) fn find_active_connection_for_platform(
    host: &DesktopLocalHost,
    platform: &str,
) -> Option<ProviderConnectionRecord> {
    host.list_provider_connections()
        .ok()?
        .into_iter()
        .find(|c| {
            c.platform == platform
                && c.lifecycle_status == "active"
                && c.credential_use_state == "active"
        })
}

pub(super) fn dispatch_adapter_error(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    work: &WorkflowWorkItem,
    err: AdapterError,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let runtime_err = ProviderRuntimeError::from_adapter(err);
    if err.is_retryable() {
        let secs = match err {
            AdapterError::RateLimited {
                retry_after_seconds,
            } => u64::from(retry_after_seconds).max(15),
            _ => TRANSIENT_RETRY_SECONDS,
        };
        let retry_at = DesktopLocalHost::format_utc_after_seconds(secs)
            .map_err(ProviderRuntimeError::from_host)?;
        host.record_workflow_step_dispatch_result(
            admission,
            &work.operation_id,
            &work.item_id,
            WorkflowDispatchOutcome::OutcomeUnknown {
                next_retry_at: &retry_at,
                error_code: Some(runtime_err.code()),
            },
        )
        .map_err(ProviderRuntimeError::from_host)?;
        return Ok(StepAdvance::WakeAfter(Duration::from_secs(secs)));
    }
    host.record_workflow_step_dispatch_result(
        admission,
        &work.operation_id,
        &work.item_id,
        WorkflowDispatchOutcome::FailedFinal {
            outcome: "rejected",
            reason: Some("provider_rejected"),
            error_code: runtime_err.code(),
        },
    )
    .map_err(ProviderRuntimeError::from_host)?;
    Ok(StepAdvance::ContinueImmediately)
}

pub(super) fn reconcile_adapter_error(
    host: &DesktopLocalHost,
    admission: &gooddealer_local_storage::DesktopNativeCloudAdmission,
    work: &WorkflowWorkItem,
    err: AdapterError,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let fence = host
        .open_reconciliation_read_fence(admission)
        .map_err(ProviderRuntimeError::from_host)?;
    if err.is_retryable() {
        let secs = match err {
            AdapterError::RateLimited {
                retry_after_seconds,
            } => u64::from(retry_after_seconds).max(15),
            _ => TRANSIENT_RETRY_SECONDS,
        };
        let retry_at = DesktopLocalHost::format_utc_after_seconds(secs)
            .map_err(ProviderRuntimeError::from_host)?;
        host.reconcile_workflow_step(
            admission,
            &work.operation_id,
            &work.item_id,
            Some(&fence),
            WorkflowReconcileOutcome::StillPending {
                next_retry_at: &retry_at,
                outcome: "pending",
                reason: Some("postcondition_pending"),
                provider_request_id: work.provider_request_id.as_deref(),
                runtime_output: None,
            },
        )
        .map_err(ProviderRuntimeError::from_host)?;
        return Ok(StepAdvance::WakeAfter(Duration::from_secs(secs)));
    }
    host.reconcile_workflow_step(
        admission,
        &work.operation_id,
        &work.item_id,
        Some(&fence),
        WorkflowReconcileOutcome::FailedFinal {
            outcome: "rejected",
            reason: Some("provider_rejected"),
            error_code: ProviderRuntimeError::from_adapter(err).code(),
        },
    )
    .map_err(ProviderRuntimeError::from_host)?;
    Ok(StepAdvance::ContinueImmediately)
}

fn execution_for_marketplace_action(
    platform: ProviderPlatform,
    action: ProviderActionKind,
) -> Result<ProviderExecution, ProviderRuntimeError> {
    match (platform, action) {
        (
            ProviderPlatform::Sedo,
            ProviderActionKind::CreateListing
            | ProviderActionKind::RepriceListing
            | ProviderActionKind::UpdateTerms
            | ProviderActionKind::DelistListing,
        ) => Ok(ProviderExecution::MarketplaceListingWrite),
        (ProviderPlatform::Atom, ProviderActionKind::CreateListing) => {
            Ok(ProviderExecution::MarketplaceListingWrite)
        }
        (ProviderPlatform::Spaceship, ProviderActionKind::UpdateTerms) => {
            Ok(ProviderExecution::MarketplacePriceWrite)
        }
        (_, ProviderActionKind::CreateListing) => Ok(ProviderExecution::MarketplaceListingCreate),
        (_, ProviderActionKind::RepriceListing) => Ok(ProviderExecution::MarketplacePriceWrite),
        (_, ProviderActionKind::UpdateTerms) => Ok(ProviderExecution::MarketplaceListingWrite),
        (_, ProviderActionKind::DelistListing) => Ok(ProviderExecution::MarketplaceListingDelist),
        _ => Err(ProviderRuntimeError::InputRejected),
    }
}

fn preflight_already_satisfied(
    action: ProviderActionKind,
    obs: &gooddealer_local_storage::MarketplaceListingScanItem,
    terms: &MarketplaceListingTermsSpec,
) -> bool {
    match action {
        ProviderActionKind::DelistListing => {
            obs.listing_status == "unlisted" || obs.for_sale == Some(false)
        }
        ProviderActionKind::CreateListing | ProviderActionKind::RepriceListing => {
            if terms.floor_price_cents.is_some()
                || terms.min_offer_cents.is_some()
                || terms.auto_accept_cents.is_some()
                || terms.hidden.is_some()
                || terms.lease_to_own.is_some()
                || terms.lease_max_months.is_some()
                || terms.for_sale.is_some()
                || terms.extensions.is_some()
            {
                return false;
            }
            let Some(cents) = terms.buy_now_cents.filter(|&v| v > 0) else {
                return false;
            };
            let currency_match = obs
                .asking_price_currency
                .as_deref()
                .is_some_and(|c| c.eq_ignore_ascii_case(&terms.currency));
            let price_match = obs
                .asking_price_amount
                .as_deref()
                .is_some_and(|amount| amount_to_cents(amount) == Some(cents));
            currency_match && price_match && obs.listing_status == "active"
        }
        _ => false,
    }
}

fn marketplace_reconcile_postcondition_met(
    work: &WorkflowWorkItem,
    obs: &gooddealer_local_storage::MarketplaceListingScanItem,
) -> bool {
    match work.action_kind {
        Some(ProviderActionKind::DelistListing) => {
            obs.listing_status == "unlisted" || obs.for_sale == Some(false)
        }
        Some(
            ProviderActionKind::CreateListing
            | ProviderActionKind::RepriceListing
            | ProviderActionKind::UpdateTerms,
        ) => {
            let Ok(terms) = work.payload.get("terms").cloned().ok_or(()).and_then(|v| {
                serde_json::from_value::<MarketplaceListingTermsSpec>(v).map_err(|_| ())
            }) else {
                return false;
            };
            if terms.hidden == Some(true) || terms.for_sale == Some(false) {
                return obs.listing_status == "unlisted" || obs.for_sale == Some(false);
            }
            if obs.listing_status != "active"
                || !obs
                    .asking_price_currency
                    .as_deref()
                    .is_some_and(|c| c.eq_ignore_ascii_case(&terms.currency))
            {
                return false;
            }
            match terms.buy_now_cents {
                None => true,
                Some(0) => obs.asking_price_amount.is_none(),
                Some(cents) => obs
                    .asking_price_amount
                    .as_deref()
                    .is_some_and(|a| amount_to_cents(a) == Some(cents)),
            }
        }
        _ => true,
    }
}

fn amount_to_cents(raw: &str) -> Option<u64> {
    let (whole, frac) = match raw.split_once('.') {
        Some((w, f)) => (w, f),
        None => (raw, ""),
    };
    if whole.is_empty() || frac.len() > 2 || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if !frac.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let whole_val = whole.parse::<u64>().ok()?;
    let frac_val = match frac.len() {
        0 => 0,
        1 => frac.parse::<u64>().ok()?.checked_mul(10)?,
        2 => frac.parse::<u64>().ok()?,
        _ => return None,
    };
    whole_val.checked_mul(100)?.checked_add(frac_val)
}

#[cfg(test)]
mod tests {
    use gooddealer_local_storage::MarketplaceListingScanItem;

    use super::*;

    fn sample_terms(buy_now_cents: Option<u64>) -> MarketplaceListingTermsSpec {
        MarketplaceListingTermsSpec {
            currency: "USD".to_owned(),
            buy_now_cents,
            floor_price_cents: None,
            min_offer_cents: None,
            auto_accept_cents: None,
            hidden: None,
            lease_to_own: None,
            lease_max_months: None,
            for_sale: None,
            disclosure_accepted: true,
            extensions: None,
        }
    }

    fn sample_obs(
        status: &str,
        amount: Option<&str>,
        for_sale: Option<bool>,
    ) -> MarketplaceListingScanItem {
        MarketplaceListingScanItem {
            domain: "biteyou.com".to_owned(),
            listing_status: status.to_owned(),
            asking_price_currency: Some("USD".to_owned()),
            asking_price_amount: amount.map(str::to_owned),
            for_sale,
            fixed_price: Some(true),
            provider_version_token: "v1".to_owned(),
            availability: "available".to_owned(),
            external_listing_id: None,
        }
    }

    #[test]
    fn execution_for_marketplace_action_matches_all_platform_admissions() {
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Sedo,
                ProviderActionKind::CreateListing
            ),
            Ok(ProviderExecution::MarketplaceListingWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Sedo,
                ProviderActionKind::RepriceListing
            ),
            Ok(ProviderExecution::MarketplaceListingWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Sedo,
                ProviderActionKind::DelistListing
            ),
            Ok(ProviderExecution::MarketplaceListingWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Atom,
                ProviderActionKind::CreateListing
            ),
            Ok(ProviderExecution::MarketplaceListingWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Spaceship,
                ProviderActionKind::UpdateTerms
            ),
            Ok(ProviderExecution::MarketplacePriceWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Afternic,
                ProviderActionKind::RepriceListing
            ),
            Ok(ProviderExecution::MarketplacePriceWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Afternic,
                ProviderActionKind::UpdateTerms
            ),
            Ok(ProviderExecution::MarketplaceListingWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Ename,
                ProviderActionKind::RepriceListing
            ),
            Ok(ProviderExecution::MarketplacePriceWrite)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::Ename,
                ProviderActionKind::DelistListing
            ),
            Ok(ProviderExecution::MarketplaceListingDelist)
        );
        assert_eq!(
            execution_for_marketplace_action(
                ProviderPlatform::TwentyTwoCn,
                ProviderActionKind::RepriceListing
            ),
            Ok(ProviderExecution::MarketplacePriceWrite)
        );
    }

    #[test]
    fn preflight_never_skips_update_terms_or_non_bin_fields() {
        let obs = sample_obs("active", Some("1200.00"), Some(true));
        let bin_terms = sample_terms(Some(120_000));
        assert!(preflight_already_satisfied(
            ProviderActionKind::RepriceListing,
            &obs,
            &bin_terms
        ));
        assert!(!preflight_already_satisfied(
            ProviderActionKind::UpdateTerms,
            &obs,
            &bin_terms
        ));
        let mut with_min_offer = bin_terms;
        with_min_offer.min_offer_cents = Some(50_000);
        assert!(!preflight_already_satisfied(
            ProviderActionKind::RepriceListing,
            &obs,
            &with_min_offer
        ));
    }

    #[test]
    fn reconcile_postcondition_rejects_stale_delist_or_price_mismatch() {
        let active_work = WorkflowWorkItem {
            operation_id: "op".to_owned(),
            plan_id: "plan".to_owned(),
            item_id: "item".to_owned(),
            step_id: "step".to_owned(),
            attempt_id: "att".to_owned(),
            ordinal: 0,
            kind: WorkflowWorkKind::ReconcileRemote,
            entity_id: "biteyou.com".to_owned(),
            connection_id: "conn".to_owned(),
            credential_generation: Some(1),
            platform: "spaceship".to_owned(),
            capability: "marketplace:listing:reprice".to_owned(),
            action_kind: Some(ProviderActionKind::RepriceListing),
            step_kind: "marketplace_listing_reprice".to_owned(),
            terms_digest: "a".repeat(64),
            payload: json!({ "terms": sample_terms(Some(180_000)) }),
            parent_item_id: None,
            parent_output: None,
            provider_request_id: None,
        };
        assert!(!marketplace_reconcile_postcondition_met(
            &active_work,
            &sample_obs("active", Some("1500.00"), Some(true))
        ));
        assert!(marketplace_reconcile_postcondition_met(
            &active_work,
            &sample_obs("active", Some("1800.00"), Some(true))
        ));

        let mut delist_work = active_work;
        delist_work.action_kind = Some(ProviderActionKind::DelistListing);
        assert!(!marketplace_reconcile_postcondition_met(
            &delist_work,
            &sample_obs("active", Some("1800.00"), Some(true))
        ));
        assert!(marketplace_reconcile_postcondition_met(
            &delist_work,
            &sample_obs("unlisted", None, Some(false))
        ));
    }
}
