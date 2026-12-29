//! DNS Switch (Zone provision, safe record import, NS updates, ADR-0033 succession) and
//! TXT verification / manual-task recheck executors for the V2 workflow runner.

use std::time::Duration;

use gooddealer_local_storage::{
    DesktopLocalHost, DesktopNativeCloudAdmission, OpenManualTaskRecord, ProviderConnectionRecord,
    ProviderExecution, ProviderPlatform, ProviderRole, VerifiedTxtDigestUpdate,
    WorkflowClaimOutcome, WorkflowDispatchOutcome, WorkflowReconcileOutcome, WorkflowWorkItem,
    ZoneSuccessionOutcome,
};
use gooddealer_secure_host_core::{
    AdapterContext, AdapterError, AdapterRegistry, AliyunTaskStatus, DnsImportRecord,
    ProviderSecret, VerificationTxtSpec,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::workflow_runner::{
    StepAdvance, dispatch_adapter_error, find_active_connection_for_platform,
    reconcile_adapter_error,
};
use super::{
    ProviderRuntimeError, admit_record_execution, binding_from_record, connections,
    make_adapter_guard, parse_platform, sha256_hex,
};
use crate::native_cloud_runtime::NativeCloudCancelFence;

const SPACESHIP_NS_POLL_SECONDS: u64 = 65;
const DEFAULT_NS_POLL_SECONDS: u64 = 20;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportWireRecord {
    owner_name_ascii: String,
    record_type: String,
    canonical_value: String,
    ttl_seconds: Option<u32>,
    priority: Option<u16>,
    proxied: Option<bool>,
}

pub(super) fn normalized_ns(values: &[String]) -> Vec<String> {
    let mut ns: Vec<String> = values
        .iter()
        .map(|v| v.trim().trim_end_matches('.').to_ascii_lowercase())
        .filter(|v| !v.is_empty())
        .collect();
    ns.sort();
    ns.dedup();
    ns
}

pub(super) fn extract_target_nameservers(work: &WorkflowWorkItem) -> Vec<String> {
    let from_parent = work
        .parent_output
        .as_ref()
        .and_then(|v| v.get("newNameservers"))
        .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok())
        .unwrap_or_default();
    if !from_parent.is_empty() {
        return normalized_ns(&from_parent);
    }
    let from_payload = work
        .payload
        .get("targetNameservers")
        .or_else(|| work.payload.get("newNameservers"))
        .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok())
        .unwrap_or_default();
    normalized_ns(&from_payload)
}

pub(super) async fn execute_dns_zone_provision(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(prov) = registry.dns_zone_provision(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    let adm = admit_record_execution(host, admission, record, ProviderExecution::DnsZoneProvision)?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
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

    let mut guard = make_adapter_guard(host, admission, cancel);
    match prov
        .ensure_zone(ctx, secret, &work.entity_id, &mut *guard)
        .await
    {
        Ok(zone) => {
            let output = json!({
                "zoneId": zone.zone_id,
                "newNameservers": zone.authoritative_nameservers,
                "zoneStatus": zone.zone_status,
                "createdNew": zone.created_new,
            });
            host.record_workflow_step_dispatch_result(
                admission,
                &work.operation_id,
                &work.item_id,
                WorkflowDispatchOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: Some(&output),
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

async fn resolve_or_ensure_import_zone_id(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    prov: &dyn gooddealer_secure_host_core::DnsZoneProvisionAdapter,
    work: &WorkflowWorkItem,
) -> Result<Result<String, StepAdvance>, ProviderRuntimeError> {
    if let Some(id) = work
        .parent_output
        .as_ref()
        .and_then(|v| v.get("zoneId"))
        .and_then(Value::as_str)
    {
        return Ok(Ok(id.to_owned()));
    }
    let prov_adm =
        admit_record_execution(host, admission, record, ProviderExecution::DnsZoneProvision)?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let prov_ctx = AdapterContext {
        admission: &prov_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match prov
        .ensure_zone(prov_ctx, secret, &work.entity_id, &mut *guard)
        .await
    {
        Ok(z) => Ok(Ok(z.zone_id)),
        Err(err) => Ok(Err(defer_or_refuse_preflight(host, admission, work, err))),
    }
}

pub(super) async fn execute_dns_record_import(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(prov) = registry.dns_zone_provision(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    let wire_records: Vec<ImportWireRecord> = work
        .payload
        .get("records")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let records: Vec<DnsImportRecord> = wire_records
        .into_iter()
        .map(|r| DnsImportRecord {
            owner_name_ascii: r.owner_name_ascii,
            record_type: r.record_type,
            content: r.canonical_value,
            ttl_seconds: r.ttl_seconds.unwrap_or(1),
            priority: r.priority,
            proxied: r.proxied,
        })
        .collect();

    let new_ns = extract_target_nameservers(work);
    let zone_id =
        match resolve_or_ensure_import_zone_id(host, admission, cancel, record, secret, prov, work)
            .await?
        {
            Ok(id) => id,
            Err(advance) => return Ok(advance),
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

    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let adm = admit_record_execution(host, admission, record, ProviderExecution::DnsRecordImport)?;
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };

    let mut guard = make_adapter_guard(host, admission, cancel);
    match prov
        .import_records(
            ctx,
            secret,
            &work.entity_id,
            &zone_id,
            &records,
            &mut *guard,
        )
        .await
    {
        Ok(receipt) => {
            let out = json!({
                "zoneId": zone_id,
                "newNameservers": new_ns,
                "importedCount": receipt.imported_count,
                "skippedCount": receipt.skipped_count,
            });
            host.record_workflow_step_dispatch_result(
                admission,
                &work.operation_id,
                &work.item_id,
                WorkflowDispatchOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: Some(&out),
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

pub(super) async fn execute_registrar_ns_update(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(reg_ns) = registry.registrar_nameserver(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    let target_ns = extract_target_nameservers(work);
    if target_ns.is_empty() {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "precondition_changed",
        );
        return Ok(StepAdvance::ContinueImmediately);
    }
    if check_ns_already_matches(
        host, admission, cancel, record, secret, reg_ns, work, &target_ns,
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
    submit_nameservers_write(
        host, admission, cancel, record, secret, reg_ns, platform, work, &target_ns,
    )
    .await
}

#[expect(
    clippy::too_many_arguments,
    reason = "preflight nameserver check helper"
)]
async fn check_ns_already_matches(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    reg_ns: &dyn gooddealer_secure_host_core::RegistrarNameserverAdapter,
    work: &WorkflowWorkItem,
    target_ns: &[String],
) -> Result<bool, ProviderRuntimeError> {
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let read_adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::RegistrarNameserverRead,
    )?;
    let read_ctx = AdapterContext {
        admission: &read_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut read_guard = make_adapter_guard(host, admission, cancel);
    if let Ok(current_ns) = reg_ns
        .read_nameservers(read_ctx, secret, &work.entity_id, &mut *read_guard)
        .await
        && normalized_ns(&current_ns) == target_ns
    {
        let out = json!({ "newNameservers": target_ns });
        host.satisfy_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            Some(&out),
            None,
            None,
        )
        .map_err(ProviderRuntimeError::from_host)?;
        return Ok(true);
    }
    Ok(false)
}

#[expect(
    clippy::too_many_arguments,
    reason = "nameserver update dispatch helper"
)]
async fn submit_nameservers_write(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    reg_ns: &dyn gooddealer_secure_host_core::RegistrarNameserverAdapter,
    platform: ProviderPlatform,
    work: &WorkflowWorkItem,
    target_ns: &[String],
) -> Result<StepAdvance, ProviderRuntimeError> {
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let write_adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::RegistrarNameserverWrite,
    )?;
    let write_ctx = AdapterContext {
        admission: &write_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut write_guard = make_adapter_guard(host, admission, cancel);
    match reg_ns
        .update_nameservers(
            write_ctx,
            secret,
            &work.entity_id,
            target_ns,
            &mut *write_guard,
        )
        .await
    {
        Ok(receipt) if !receipt.reconcile_required => {
            let out = json!({ "newNameservers": receipt.nameservers });
            host.record_workflow_step_dispatch_result(
                admission,
                &work.operation_id,
                &work.item_id,
                WorkflowDispatchOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: Some(&out),
                    immediate_anchor: None,
                    verified_txt: None,
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            Ok(StepAdvance::ContinueImmediately)
        }
        Ok(receipt) => {
            let secs = if platform == ProviderPlatform::Spaceship {
                SPACESHIP_NS_POLL_SECONDS
            } else {
                DEFAULT_NS_POLL_SECONDS
            };
            let retry_at = DesktopLocalHost::format_utc_after_seconds(secs)
                .map_err(ProviderRuntimeError::from_host)?;
            let out = json!({ "newNameservers": target_ns });
            host.record_workflow_step_dispatch_result(
                admission,
                &work.operation_id,
                &work.item_id,
                WorkflowDispatchOutcome::WaitingRemote {
                    next_retry_at: &retry_at,
                    provider_request_id: receipt.provider_request_id.as_deref(),
                    runtime_output: Some(&out),
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            Ok(StepAdvance::WakeAfter(Duration::from_secs(secs)))
        }
        Err(err) => dispatch_adapter_error(host, admission, work, err),
    }
}

enum NsCheck {
    Confirmed,
    Pending,
    Handled(StepAdvance),
}

pub(super) async fn reconcile_registrar_ns_update(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let target_ns = extract_target_nameservers(work);
    if platform == ProviderPlatform::Aliyun
        && let Some(advance) =
            check_aliyun_ns_task(host, admission, registry, cancel, record, secret, work).await?
    {
        return Ok(advance);
    }
    match confirm_ns_via_doh_or_registrar(
        host, admission, registry, cancel, record, secret, platform, work, &target_ns,
    )
    .await?
    {
        NsCheck::Handled(advance) => return Ok(advance),
        NsCheck::Confirmed => {
            let fence = host
                .open_reconciliation_read_fence(admission)
                .map_err(ProviderRuntimeError::from_host)?;
            let out = json!({ "newNameservers": target_ns });
            host.reconcile_workflow_step(
                admission,
                &work.operation_id,
                &work.item_id,
                Some(&fence),
                WorkflowReconcileOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: Some(&out),
                    immediate_anchor: None,
                    verified_txt: None,
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            return Ok(StepAdvance::ContinueImmediately);
        }
        NsCheck::Pending => {}
    }
    let secs = if platform == ProviderPlatform::Spaceship {
        SPACESHIP_NS_POLL_SECONDS
    } else {
        DEFAULT_NS_POLL_SECONDS
    };
    defer_reconcile_ns(host, admission, work, secs)
}

async fn check_aliyun_ns_task(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<Option<StepAdvance>, ProviderRuntimeError> {
    let Some(task_no) = work.provider_request_id.as_deref() else {
        return Ok(None);
    };
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::RegistrarNameserverRead,
    )?;
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match registry
        .query_aliyun_dns_task_status(ctx, secret, task_no, &mut *guard)
        .await
    {
        Ok(AliyunTaskStatus::Failed) => {
            let fence = host
                .open_reconciliation_read_fence(admission)
                .map_err(ProviderRuntimeError::from_host)?;
            let _ = host.reconcile_workflow_step(
                admission,
                &work.operation_id,
                &work.item_id,
                Some(&fence),
                WorkflowReconcileOutcome::FailedFinal {
                    outcome: "rejected",
                    reason: Some("provider_rejected"),
                    error_code: "provider_rejected",
                },
            );
            Ok(Some(StepAdvance::ContinueImmediately))
        }
        Ok(AliyunTaskStatus::Pending) => Ok(Some(defer_reconcile_ns(
            host,
            admission,
            work,
            DEFAULT_NS_POLL_SECONDS,
        )?)),
        Ok(AliyunTaskStatus::Succeeded) => Ok(None),
        Err(err) => Ok(Some(reconcile_adapter_error(host, admission, work, err)?)),
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "checks DoH and registrar NS readback"
)]
async fn confirm_ns_via_doh_or_registrar(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    platform: ProviderPlatform,
    work: &WorkflowWorkItem,
    target_ns: &[String],
) -> Result<NsCheck, ProviderRuntimeError> {
    if target_ns.is_empty() {
        return Ok(NsCheck::Pending);
    }
    if platform == ProviderPlatform::Spaceship
        && let Some(doh_ns) =
            query_public_doh_ns(host, admission, registry, cancel, &work.entity_id).await
        && normalized_ns(&doh_ns) == target_ns
    {
        return Ok(NsCheck::Confirmed);
    }
    if let Some(reg_ns) = registry.registrar_nameserver(platform) {
        let binding = binding_from_record(record)?;
        let digest = sha256_hex(record.connection_id.as_bytes());
        let adm = admit_record_execution(
            host,
            admission,
            record,
            ProviderExecution::RegistrarNameserverRead,
        )?;
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &record.connection_id,
            connection_digest: &digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        match reg_ns
            .read_nameservers(ctx, secret, &work.entity_id, &mut *guard)
            .await
        {
            Ok(ns) if normalized_ns(&ns) == target_ns => return Ok(NsCheck::Confirmed),
            Ok(_) => {}
            Err(err) => {
                return Ok(NsCheck::Handled(reconcile_adapter_error(
                    host, admission, work, err,
                )?));
            }
        }
    }
    Ok(NsCheck::Pending)
}

async fn query_public_doh_ns(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    domain: &str,
) -> Option<Vec<String>> {
    let adm = host
        .admit_provider_execution(
            admission,
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            &[ProviderRole::Dns],
            None,
        )
        .ok()?;
    let zero_digest = "0".repeat(64);
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: None,
        connection_id: "",
        connection_digest: &zero_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    registry
        .public_delegation_probe()
        .observe_public_ns(ctx, ProviderPlatform::Cloudflare, domain, &mut *guard)
        .await
        .ok()
}

async fn query_public_doh_txt(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    owner_fqdn: &str,
) -> Option<Vec<String>> {
    let adm = host
        .admit_provider_execution(
            admission,
            ProviderPlatform::Cloudflare,
            ProviderExecution::DnsObserve,
            &[ProviderRole::Dns],
            None,
        )
        .ok()?;
    let zero_digest = "0".repeat(64);
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: None,
        connection_id: "",
        connection_digest: &zero_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    registry
        .public_delegation_probe()
        .observe_public_txt(ctx, ProviderPlatform::Cloudflare, owner_fqdn, &mut *guard)
        .await
        .ok()
}

async fn query_registrar_ns_fallback(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    domain: &str,
) -> Option<Vec<String>> {
    let connections = host.list_provider_connections().ok()?;
    for conn in connections {
        if conn.lifecycle_status != "active"
            || conn.credential_use_state != "active"
            || !conn.roles.iter().any(|r| r == "registrar")
        {
            continue;
        }
        let Ok(plat) = parse_platform(&conn.platform) else {
            continue;
        };
        let Some(reg_ns) = registry.registrar_nameserver(plat) else {
            continue;
        };
        let Ok(secret) = connections::load_secret_for_record(host, admission, cancel, &conn) else {
            continue;
        };
        let Ok(adm) = admit_record_execution(
            host,
            admission,
            &conn,
            ProviderExecution::RegistrarNameserverRead,
        ) else {
            continue;
        };
        let Ok(binding) = binding_from_record(&conn) else {
            continue;
        };
        let digest = sha256_hex(conn.connection_id.as_bytes());
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &conn.connection_id,
            connection_digest: &digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if let Ok(ns) = reg_ns
            .read_nameservers(ctx, &secret, domain, &mut *guard)
            .await
            && !ns.is_empty()
        {
            return Some(ns);
        }
    }
    None
}

pub(super) async fn execute_zone_succession(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<(StepAdvance, bool), ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(prov) = registry.dns_zone_provision(platform) else {
        return Err(ProviderRuntimeError::OfficialApiAbsent);
    };
    let adm = admit_record_execution(host, admission, record, ProviderExecution::DnsObserve)?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let zone_id = work
        .parent_output
        .as_ref()
        .and_then(|v| v.get("zoneId"))
        .and_then(Value::as_str);
    let mut guard = make_adapter_guard(host, admission, cancel);
    let observed_zone = prov
        .observe_zone_activation(ctx, secret, &work.entity_id, zone_id, &mut *guard)
        .await
        .ok()
        .flatten();
    let mut observed_ns =
        query_public_doh_ns(host, admission, registry, cancel, &work.entity_id).await;
    if observed_ns.is_none() {
        observed_ns =
            query_registrar_ns_fallback(host, admission, registry, cancel, &work.entity_id).await;
    }

    let outcome = host
        .complete_dns_zone_succession_step(
            admission,
            &work.operation_id,
            &work.item_id,
            observed_zone.as_ref(),
            observed_ns.as_deref(),
            SPACESHIP_NS_POLL_SECONDS,
        )
        .map_err(ProviderRuntimeError::from_host)?;
    let cf_touched = platform == ProviderPlatform::Cloudflare;
    match outcome {
        ZoneSuccessionOutcome::Succeeded(_) => Ok((StepAdvance::ContinueImmediately, cf_touched)),
        ZoneSuccessionOutcome::PendingPropagation { .. } => Ok((
            StepAdvance::WakeAfter(Duration::from_secs(SPACESHIP_NS_POLL_SECONDS)),
            cf_touched,
        )),
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "checks existing TXT record before creating"
)]
async fn preflight_existing_txt(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    txt_adapter: &dyn gooddealer_secure_host_core::DnsVerificationTxtAdapter,
    work: &WorkflowWorkItem,
    spec: &VerificationTxtSpec,
) -> Result<bool, ProviderRuntimeError> {
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let read_adm = admit_record_execution(host, admission, record, ProviderExecution::DnsObserve)?;
    let read_ctx = AdapterContext {
        admission: &read_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    if let Ok(existing) = txt_adapter
        .read_verification_txt(
            read_ctx,
            secret,
            &work.entity_id,
            &spec.owner_name_ascii,
            None,
            &mut *guard,
        )
        .await
        && existing.iter().any(|r| r.txt_value == spec.txt_value)
    {
        let verified = VerifiedTxtDigestUpdate {
            record_name_ascii: &spec.owner_name_ascii,
            txt_value: &spec.txt_value,
        };
        host.satisfy_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            None,
            None,
            Some(&verified),
        )
        .map_err(ProviderRuntimeError::from_host)?;
        return Ok(true);
    }
    Ok(false)
}

pub(super) async fn execute_dns_verification_txt(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(txt_adapter) = registry.dns_verification_txt(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    let Some(spec) = resolve_txt_spec_for_work(host, admission, registry, cancel, work).await?
    else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "precondition_changed",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };

    if preflight_existing_txt(
        host,
        admission,
        cancel,
        record,
        secret,
        txt_adapter,
        work,
        &spec,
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

    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let write_adm = admit_record_execution(
        host,
        admission,
        record,
        ProviderExecution::DnsVerificationTxtWrite,
    )?;
    let write_ctx = AdapterContext {
        admission: &write_adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut write_guard = make_adapter_guard(host, admission, cancel);
    match txt_adapter
        .create_verification_txt(
            write_ctx,
            secret,
            &work.entity_id,
            &spec,
            None,
            &mut *write_guard,
        )
        .await
    {
        Ok(()) => {
            let verified = VerifiedTxtDigestUpdate {
                record_name_ascii: &spec.owner_name_ascii,
                txt_value: &spec.txt_value,
            };
            host.record_workflow_step_dispatch_result(
                admission,
                &work.operation_id,
                &work.item_id,
                WorkflowDispatchOutcome::Succeeded {
                    outcome: "matched",
                    reason: None,
                    runtime_output: None,
                    immediate_anchor: None,
                    verified_txt: Some(verified),
                },
            )
            .map_err(ProviderRuntimeError::from_host)?;
            Ok(StepAdvance::ContinueImmediately)
        }
        Err(err) => dispatch_adapter_error(host, admission, work, err),
    }
}

pub(super) async fn execute_dns_zone_delete(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    work: &WorkflowWorkItem,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let Some(prov) = registry.dns_zone_provision(platform) else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "official_api_absent",
        );
        return Ok(StepAdvance::ContinueImmediately);
    };
    let Some(zone_id) = work
        .payload
        .get("zoneId")
        .and_then(Value::as_str)
        .or_else(|| {
            work.parent_output
                .as_ref()
                .and_then(|v| v.get("zoneId"))
                .and_then(Value::as_str)
        })
    else {
        let _ = host.refuse_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            "precondition_changed",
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
    let adm = admit_record_execution(host, admission, record, ProviderExecution::DnsZoneDelete)?;
    let binding = binding_from_record(record)?;
    let digest = sha256_hex(record.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &record.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match prov.delete_zone(ctx, secret, zone_id, &mut *guard).await {
        Ok(()) => {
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

pub(crate) async fn verify_and_resolve_manual_task(
    host: &DesktopLocalHost,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    task_id: &str,
) -> Result<bool, ProviderRuntimeError> {
    let tasks = host
        .list_open_manual_tasks(200)
        .map_err(ProviderRuntimeError::from_host)?;
    let Some(task) = tasks.into_iter().find(|t| t.task_id == task_id) else {
        return Err(ProviderRuntimeError::NotFound);
    };
    let admission = host
        .begin_native_cloud_run()
        .map_err(ProviderRuntimeError::from_host)?;
    let confirmed = match task.task_kind.as_str() {
        "nameserver_switch" => {
            recheck_nameserver_task(host, &admission, registry, cancel, &task).await
        }
        "dns_verification_txt" => recheck_txt_task(host, &admission, registry, cancel, &task).await,
        _ => false,
    };
    if confirmed {
        host.resolve_manual_task(&admission, &task.task_id, true)
            .map_err(ProviderRuntimeError::from_host)?;
    }
    Ok(confirmed)
}

async fn recheck_nameserver_task(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    task: &OpenManualTaskRecord,
) -> bool {
    let target_ns = normalized_ns(&task.target_nameservers);
    if target_ns.is_empty() {
        return false;
    }
    if let Ok(plat) = parse_platform(&task.platform)
        && let Some(conn) = find_active_connection_for_platform(host, &task.platform)
        && let Ok(secret) = connections::load_secret_for_record(host, admission, cancel, &conn)
        && let Some(reg_ns) = registry.registrar_nameserver(plat)
        && let Ok(adm) = admit_record_execution(
            host,
            admission,
            &conn,
            ProviderExecution::RegistrarNameserverRead,
        )
        && let Ok(binding) = binding_from_record(&conn)
    {
        let digest = sha256_hex(conn.connection_id.as_bytes());
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &conn.connection_id,
            connection_digest: &digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if let Ok(ns) = reg_ns
            .read_nameservers(ctx, &secret, &task.entity_id, &mut *guard)
            .await
            && normalized_ns(&ns) == target_ns
        {
            return true;
        }
    }
    if let Some(doh_ns) =
        query_public_doh_ns(host, admission, registry, cancel, &task.entity_id).await
    {
        return normalized_ns(&doh_ns) == target_ns;
    }
    false
}

pub(super) fn resolve_fqdn_owner(owner: &str, domain: &str) -> String {
    let o = owner.trim().trim_end_matches('.');
    let d = domain.trim().trim_end_matches('.');
    if o.is_empty() || o == "@" || o.eq_ignore_ascii_case(d) {
        return d.to_ascii_lowercase();
    }
    let o_lower = o.to_ascii_lowercase();
    let d_lower = d.to_ascii_lowercase();
    if o_lower.ends_with(&format!(".{d_lower}")) {
        return o_lower;
    }
    format!("{o_lower}.{d_lower}")
}

async fn recheck_txt_task(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    task: &OpenManualTaskRecord,
) -> bool {
    let Some(ver) = &task.verification_record else {
        return false;
    };
    let (Some(name), Some(val)) = (
        ver.get("name").and_then(Value::as_str),
        ver.get("value").and_then(Value::as_str),
    ) else {
        return false;
    };
    if let Some(cid) = task.connection_id.as_deref()
        && let Ok(record) = host.load_provider_connection(cid)
        && let Ok(plat) = parse_platform(&record.platform)
        && let Some(txt_adapter) = registry.dns_verification_txt(plat)
        && let Ok(secret) = connections::load_secret_for_record(host, admission, cancel, &record)
        && let Ok(adm) =
            admit_record_execution(host, admission, &record, ProviderExecution::DnsObserve)
        && let Ok(binding) = binding_from_record(&record)
    {
        let digest = sha256_hex(record.connection_id.as_bytes());
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &record.connection_id,
            connection_digest: &digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if txt_adapter
            .read_verification_txt(ctx, &secret, &task.entity_id, name, None, &mut *guard)
            .await
            .is_ok_and(|rows| rows.iter().any(|r| r.txt_value == val))
        {
            return true;
        }
    }
    let owner_fqdn = resolve_fqdn_owner(name, &task.entity_id);
    query_public_doh_txt(host, admission, registry, cancel, &owner_fqdn)
        .await
        .is_some_and(|rows| rows.iter().any(|r| r == val))
}

async fn resolve_txt_spec_for_work(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    work: &WorkflowWorkItem,
) -> Result<Option<VerificationTxtSpec>, ProviderRuntimeError> {
    if let Some(rec) = work
        .parent_output
        .as_ref()
        .and_then(|v| v.get("verificationRecord"))
        && let (Some(name), Some(value)) = (
            rec.get("name").and_then(Value::as_str),
            rec.get("value").and_then(Value::as_str),
        )
    {
        return Ok(Some(VerificationTxtSpec {
            owner_name_ascii: name.to_owned(),
            txt_value: value.to_owned(),
        }));
    }
    let Some(mkt_platform_str) = work
        .payload
        .get("marketplacePlatform")
        .and_then(Value::as_str)
    else {
        return Ok(None);
    };
    let mkt_platform = parse_platform(mkt_platform_str)?;
    let Some(challenge) = registry.marketplace_challenge(mkt_platform) else {
        return Ok(None);
    };
    let Some(mkt_conn) = find_active_connection_for_platform(host, mkt_platform_str) else {
        return Ok(None);
    };
    let secret = connections::load_secret_for_record(host, admission, cancel, &mkt_conn)?;
    let adm = admit_record_execution(
        host,
        admission,
        &mkt_conn,
        ProviderExecution::MarketplaceOwnershipChallengeRead,
    )?;
    let binding = binding_from_record(&mkt_conn)?;
    let digest = sha256_hex(mkt_conn.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &mkt_conn.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    challenge
        .read_ownership_challenge(ctx, &secret, &work.entity_id, &mut *guard)
        .await
        .map_err(ProviderRuntimeError::from_adapter)
}

fn defer_or_refuse_preflight(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    work: &WorkflowWorkItem,
    err: AdapterError,
) -> StepAdvance {
    if err.is_retryable() {
        let secs = match err {
            AdapterError::RateLimited {
                retry_after_seconds,
            } => u64::from(retry_after_seconds).max(15),
            _ => 20,
        };
        let _ = host.defer_workflow_step_preflight(
            admission,
            &work.operation_id,
            &work.item_id,
            secs,
            ProviderRuntimeError::from_adapter(err).code(),
        );
        return StepAdvance::WakeAfter(Duration::from_secs(secs));
    }
    let reason = match err {
        AdapterError::OfficialApiAbsent => "official_api_absent",
        _ => "precondition_changed",
    };
    let _ =
        host.refuse_workflow_step_preflight(admission, &work.operation_id, &work.item_id, reason);
    StepAdvance::ContinueImmediately
}

fn defer_reconcile_ns(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    work: &WorkflowWorkItem,
    secs: u64,
) -> Result<StepAdvance, ProviderRuntimeError> {
    let fence = host
        .open_reconciliation_read_fence(admission)
        .map_err(ProviderRuntimeError::from_host)?;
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
    Ok(StepAdvance::WakeAfter(Duration::from_secs(secs)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_fqdn_owner_normalizes_apex_relative_and_fqdn_labels() {
        assert_eq!(resolve_fqdn_owner("@", "Example.COM"), "example.com");
        assert_eq!(
            resolve_fqdn_owner("_spaceship", "Example.COM"),
            "_spaceship.example.com"
        );
        assert_eq!(
            resolve_fqdn_owner("_spaceship.Example.COM.", "example.com"),
            "_spaceship.example.com"
        );
    }
}
