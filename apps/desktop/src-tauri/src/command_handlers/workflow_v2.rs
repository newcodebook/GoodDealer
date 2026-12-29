//! Narrow V2 IPC handlers for capability descriptors, causal DAG workflow lifecycle, and manual task rechecks.

use std::sync::Arc;

use gooddealer_local_storage::{
    DesktopLocalHost, WorkflowIntentSpec, dns_provider_capability_descriptors,
    marketplace_capability_descriptors, registrar_nameserver_capability_descriptors,
};
use serde::Deserialize;
use tauri::State;

use crate::command_handlers::run_host_blocking;
use crate::native_cloud_runtime::NativeCloudCoordinator;
use crate::provider_ipc::{
    decode_provider_body, deserialize_optional_display_label, validate_schema_version_v2,
    validate_sha256_hex, validate_uuid_v4,
};
use crate::provider_lane::{ProviderOperation, ProviderOperationOutcome};
use crate::provider_runtime::ProviderRuntimeError;

const DEFAULT_PLAN_EXPIRY_SECONDS: u64 = 900;
const MAX_PLAN_EXPIRY_SECONDS: u64 = 7 * 24 * 60 * 60;
const DEFAULT_STATUS_LIMIT: usize = 20;
const MAX_STATUS_LIMIT: usize = 50;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkflowPlanPreviewRequest {
    schema_version: u8,
    expires_in_seconds: Option<u64>,
    intent: WorkflowIntentSpec,
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkflowPlanApproveRequest {
    schema_version: u8,
    plan_id: String,
    expected_plan_hash: String,
    high_risk_acknowledged: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkflowPlanStatusRequest {
    schema_version: u8,
    #[serde(default, deserialize_with = "deserialize_optional_display_label")]
    plan_id: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkflowPlanCancelRequest {
    schema_version: u8,
    plan_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManualTaskRecheckRequest {
    schema_version: u8,
    task_id: String,
}

fn decode_preview_body(body: &tauri::ipc::InvokeBody) -> Result<(WorkflowIntentSpec, u64), String> {
    let req: WorkflowPlanPreviewRequest = decode_provider_body(body, 262_144)?;
    validate_schema_version_v2(req.schema_version)?;
    let expires_in = req
        .expires_in_seconds
        .unwrap_or(DEFAULT_PLAN_EXPIRY_SECONDS);
    if !(1..=MAX_PLAN_EXPIRY_SECONDS).contains(&expires_in) {
        return Err("PROVIDER_INPUT_REJECTED".to_owned());
    }
    Ok((req.intent, expires_in))
}

fn decode_approve_body(
    body: &tauri::ipc::InvokeBody,
) -> Result<WorkflowPlanApproveRequest, String> {
    let req: WorkflowPlanApproveRequest = decode_provider_body(body, 1_024)?;
    validate_schema_version_v2(req.schema_version)?;
    validate_uuid_v4(&req.plan_id)?;
    validate_sha256_hex(&req.expected_plan_hash)?;
    Ok(req)
}

fn decode_status_body(body: &tauri::ipc::InvokeBody) -> Result<(Option<String>, usize), String> {
    let req: WorkflowPlanStatusRequest = decode_provider_body(body, 512)?;
    validate_schema_version_v2(req.schema_version)?;
    if let Some(ref plan_id) = req.plan_id {
        validate_uuid_v4(plan_id)?;
    }
    let limit = req.limit.unwrap_or(DEFAULT_STATUS_LIMIT);
    if !(1..=MAX_STATUS_LIMIT).contains(&limit) {
        return Err("PROVIDER_INPUT_REJECTED".to_owned());
    }
    Ok((req.plan_id, limit))
}

fn decode_cancel_body(body: &tauri::ipc::InvokeBody) -> Result<String, String> {
    let req: WorkflowPlanCancelRequest = decode_provider_body(body, 512)?;
    validate_schema_version_v2(req.schema_version)?;
    validate_uuid_v4(&req.plan_id)?;
    Ok(req.plan_id)
}

fn decode_manual_task_recheck_body(body: &tauri::ipc::InvokeBody) -> Result<String, String> {
    let req: ManualTaskRecheckRequest = decode_provider_body(body, 512)?;
    validate_schema_version_v2(req.schema_version)?;
    validate_uuid_v4(&req.task_id)?;
    Ok(req.task_id)
}

#[tauri::command]
pub(crate) async fn workflow_capabilities_read() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "schemaVersion": 2,
        "marketplaces": marketplace_capability_descriptors(),
        "dnsProviders": dns_provider_capability_descriptors(),
        "registrarNameservers": registrar_nameserver_capability_descriptors(),
    }))
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub(crate) async fn workflow_plan_preview(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
) -> Result<serde_json::Value, String> {
    let (intent, expires_in) = decode_preview_body(request.body())?;
    let host = Arc::clone(host.inner());
    run_host_blocking("local_operation_blocked".to_owned(), move || {
        let admission = host
            .begin_native_cloud_run()
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        let preview = host
            .preview_workflow_plan(&admission, &intent, expires_in)
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        Ok(serde_json::json!({
            "schemaVersion": 2,
            "preview": preview,
        }))
    })
    .await
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub(crate) async fn workflow_plan_approve(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let req = decode_approve_body(request.body())?;
    let host = Arc::clone(host.inner());
    let cloud = Arc::clone(cloud.inner());
    run_host_blocking("local_operation_blocked".to_owned(), move || {
        let admission = host
            .begin_native_cloud_run()
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        let receipt = host
            .approve_workflow_plan(
                &admission,
                &req.plan_id,
                &req.expected_plan_hash,
                req.high_risk_acknowledged,
            )
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        cloud.wake_workflows();
        cloud.wake_sync();
        Ok(serde_json::json!({
            "schemaVersion": 2,
            "receipt": receipt,
        }))
    })
    .await
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub(crate) async fn workflow_plan_status(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
) -> Result<serde_json::Value, String> {
    let (plan_id, limit) = decode_status_body(request.body())?;
    let host = Arc::clone(host.inner());
    run_host_blocking("WORKFLOW_STATUS_UNAVAILABLE".to_owned(), move || {
        let plans = match plan_id {
            Some(ref id) => host
                .read_workflow_plan_status(id)
                .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?
                .into_iter()
                .collect(),
            None => host
                .list_workflow_plan_statuses(limit)
                .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?,
        };
        let open_manual_tasks = host
            .list_open_manual_tasks(MAX_STATUS_LIMIT)
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        Ok(serde_json::json!({
            "schemaVersion": 2,
            "plans": plans,
            "openManualTasks": open_manual_tasks,
            "readGeneration": host.business_status().read_generation(),
        }))
    })
    .await
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub(crate) async fn workflow_plan_cancel(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let plan_id = decode_cancel_body(request.body())?;
    let host = Arc::clone(host.inner());
    let cloud = Arc::clone(cloud.inner());
    run_host_blocking("local_operation_blocked".to_owned(), move || {
        let admission = host
            .begin_native_cloud_run()
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        host.cancel_workflow_plan(&admission, &plan_id)
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        cloud.wake_sync();
        Ok(serde_json::json!({
            "schemaVersion": 2,
            "cancelled": true,
        }))
    })
    .await
}

#[tauri::command]
pub(crate) async fn manual_task_recheck(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let task_id = decode_manual_task_recheck_body(request.body())?;
    match cloud
        .execute_provider(ProviderOperation::ManualTaskRecheck { task_id })
        .await
    {
        Ok(ProviderOperationOutcome::ManualRecheck { resolved }) => Ok(serde_json::json!({
            "schemaVersion": 2,
            "resolved": resolved,
        })),
        Ok(_) => Err("local_operation_blocked".to_owned()),
        Err(code) => Err(code.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use tauri::ipc::InvokeBody;

    use super::*;

    const TEST_UUID: &str = "11111111-1111-4111-8111-111111111111";

    #[test]
    fn preview_boundary_accepts_camel_case_intents_and_rejects_bad_expiry_or_extra_fields() {
        let valid = br#"{
            "schemaVersion": 2,
            "intent": {
                "intentKind": "reactivate_ownership_review",
                "entityIds": ["example.com"],
                "targetPlatforms": ["spaceship"]
            }
        }"#;
        let (_, expiry) = decode_preview_body(&InvokeBody::Raw(valid.to_vec())).unwrap();
        assert_eq!(expiry, DEFAULT_PLAN_EXPIRY_SECONDS);

        for invalid in [
            br#"{"schemaVersion":1,"intent":{"intentKind":"reactivate_ownership_review","entityIds":["a.com"],"targetPlatforms":["spaceship"]}}"#.as_slice(),
            br#"{"schemaVersion":2,"expiresInSeconds":0,"intent":{"intentKind":"reactivate_ownership_review","entityIds":["a.com"],"targetPlatforms":["spaceship"]}}"#.as_slice(),
            br#"{"schemaVersion":2,"intent":{"intentKind":"reactivate_ownership_review","entityIds":["a.com"],"targetPlatforms":["spaceship"],"unknown":1}}"#.as_slice(),
        ] {
            assert_eq!(
                decode_preview_body(&InvokeBody::Raw(invalid.to_vec())),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }
    }

    #[test]
    fn approve_status_cancel_and_recheck_boundaries_reject_invalid_ids_hashes_and_limits() {
        let good_hash = "a".repeat(64);
        let valid_approve = format!(
            r#"{{"schemaVersion":2,"planId":"{TEST_UUID}","expectedPlanHash":"{good_hash}","highRiskAcknowledged":true}}"#
        );
        assert!(decode_approve_body(&InvokeBody::Raw(valid_approve.into_bytes())).is_ok());

        for bad_approve in [
            format!(
                r#"{{"schemaVersion":2,"planId":"bad","expectedPlanHash":"{good_hash}","highRiskAcknowledged":true}}"#
            ),
            format!(
                r#"{{"schemaVersion":2,"planId":"{TEST_UUID}","expectedPlanHash":"short","highRiskAcknowledged":true}}"#
            ),
            format!(
                r#"{{"schemaVersion":2,"planId":"{TEST_UUID}","expectedPlanHash":"{}","highRiskAcknowledged":true}}"#,
                "A".repeat(64)
            ),
        ] {
            assert_eq!(
                decode_approve_body(&InvokeBody::Raw(bad_approve.into_bytes())),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }

        assert!(decode_status_body(&InvokeBody::Raw(br#"{"schemaVersion":2}"#.to_vec())).is_ok());
        assert_eq!(
            decode_status_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"limit":0}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );
        assert_eq!(
            decode_status_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"limit":51}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );
        assert_eq!(
            decode_status_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"planId":null}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );

        assert_eq!(
            decode_cancel_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"planId":"not-uuid"}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );
        assert_eq!(
            decode_manual_task_recheck_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"taskId":"not-uuid","extra":true}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );
    }
}
