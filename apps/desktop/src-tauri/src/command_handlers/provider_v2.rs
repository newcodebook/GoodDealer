//! Narrow V2 IPC handlers for unified Provider connection lifecycle and single-domain observation.

use std::sync::Arc;

use gooddealer_local_storage::DesktopLocalHost;
use serde::Deserialize;
use tauri::State;

use crate::command_handlers::run_host_blocking;
use crate::native_cloud_runtime::NativeCloudCoordinator;
use crate::provider_ipc::{
    decode_provider_body, deserialize_optional_display_label, resolve_display_label,
    validate_domain_id, validate_schema_version_v2, validate_uuid_v4,
};
use crate::provider_lane::{ProviderOperation, ProviderOperationOutcome};
use crate::provider_runtime::{ProviderRuntimeError, connections::default_label, parse_platform};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderConnectRequest {
    schema_version: u8,
    platform: String,
    #[serde(default, deserialize_with = "deserialize_optional_display_label")]
    display_label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderRotateRequest {
    schema_version: u8,
    connection_id: String,
    #[serde(default, deserialize_with = "deserialize_optional_display_label")]
    display_label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderRefreshRequest {
    schema_version: u8,
    #[serde(default, deserialize_with = "deserialize_optional_display_label")]
    connection_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_display_label")]
    platform: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderRevokeRequest {
    schema_version: u8,
    connection_id: String,
    purge_secret: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderDomainObserveRequest {
    schema_version: u8,
    entity_id: String,
    #[serde(default, deserialize_with = "deserialize_optional_display_label")]
    platform: Option<String>,
}

fn validate_connect_body(body: &tauri::ipc::InvokeBody) -> Result<ProviderOperation, String> {
    let req: ProviderConnectRequest = decode_provider_body(body, 1_024)?;
    validate_schema_version_v2(req.schema_version)?;
    let platform =
        parse_platform(&req.platform).map_err(|_| "PROVIDER_INPUT_REJECTED".to_owned())?;
    let label = resolve_display_label(req.display_label, default_label(platform))
        .map_err(|()| "PROVIDER_INPUT_REJECTED".to_owned())?;
    Ok(ProviderOperation::Connect {
        platform: req.platform,
        display_label: Some(label),
    })
}

fn validate_rotate_body(body: &tauri::ipc::InvokeBody) -> Result<ProviderOperation, String> {
    let req: ProviderRotateRequest = decode_provider_body(body, 1_024)?;
    validate_schema_version_v2(req.schema_version)?;
    validate_uuid_v4(&req.connection_id)?;
    let label = match req.display_label {
        Some(raw) => Some(
            resolve_display_label(Some(raw), "")
                .map_err(|()| "PROVIDER_INPUT_REJECTED".to_owned())?,
        ),
        None => None,
    };
    Ok(ProviderOperation::Rotate {
        connection_id: req.connection_id,
        display_label: label,
    })
}

fn validate_refresh_body(body: &tauri::ipc::InvokeBody) -> Result<ProviderOperation, String> {
    let req: ProviderRefreshRequest = decode_provider_body(body, 1_024)?;
    validate_schema_version_v2(req.schema_version)?;
    if let Some(ref connection_id) = req.connection_id {
        validate_uuid_v4(connection_id)?;
    }
    if let Some(ref platform) = req.platform {
        parse_platform(platform).map_err(|_| "PROVIDER_INPUT_REJECTED".to_owned())?;
    }
    Ok(ProviderOperation::Refresh {
        connection_id: req.connection_id,
        platform: req.platform,
    })
}

fn validate_revoke_body(body: &tauri::ipc::InvokeBody) -> Result<ProviderOperation, String> {
    let req: ProviderRevokeRequest = decode_provider_body(body, 512)?;
    validate_schema_version_v2(req.schema_version)?;
    validate_uuid_v4(&req.connection_id)?;
    Ok(ProviderOperation::Revoke {
        connection_id: req.connection_id,
        purge_secret: req.purge_secret,
    })
}

fn validate_observe_domain_body(
    body: &tauri::ipc::InvokeBody,
) -> Result<ProviderOperation, String> {
    let req: ProviderDomainObserveRequest = decode_provider_body(body, 1_024)?;
    validate_schema_version_v2(req.schema_version)?;
    validate_domain_id(&req.entity_id)?;
    if let Some(ref platform) = req.platform {
        parse_platform(platform).map_err(|_| "PROVIDER_INPUT_REJECTED".to_owned())?;
    }
    Ok(ProviderOperation::ObserveDomain {
        entity_id: req.entity_id,
        platform: req.platform,
    })
}

#[tauri::command]
pub(crate) async fn provider_connection_connect(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let op = validate_connect_body(request.body())?;
    match cloud.execute_provider(op).await {
        Ok(ProviderOperationOutcome::Connected(connection)) => Ok(serde_json::json!({
            "schemaVersion": 2,
            "connection": connection,
        })),
        Ok(_) => Err("local_operation_blocked".to_owned()),
        Err(code) => Err(code.to_owned()),
    }
}

#[tauri::command]
pub(crate) async fn provider_connection_rotate(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let op = validate_rotate_body(request.body())?;
    match cloud.execute_provider(op).await {
        Ok(ProviderOperationOutcome::Rotated(connection)) => Ok(serde_json::json!({
            "schemaVersion": 2,
            "connection": connection,
        })),
        Ok(_) => Err("local_operation_blocked".to_owned()),
        Err(code) => Err(code.to_owned()),
    }
}

#[tauri::command]
pub(crate) async fn provider_connection_refresh(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let op = validate_refresh_body(request.body())?;
    match cloud.execute_provider(op).await {
        Ok(ProviderOperationOutcome::Refreshed { refreshed_count }) => Ok(serde_json::json!({
            "schemaVersion": 2,
            "refreshedCount": refreshed_count,
        })),
        Ok(_) => Err("local_operation_blocked".to_owned()),
        Err(code) => Err(code.to_owned()),
    }
}

#[tauri::command]
pub(crate) async fn provider_connection_revoke(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let op = validate_revoke_body(request.body())?;
    match cloud.execute_provider(op).await {
        Ok(ProviderOperationOutcome::Revoked(connection)) => Ok(serde_json::json!({
            "schemaVersion": 2,
            "connection": connection,
        })),
        Ok(_) => Err("local_operation_blocked".to_owned()),
        Err(code) => Err(code.to_owned()),
    }
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub(crate) async fn provider_connection_status(
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let host = Arc::clone(host.inner());
    let cloud = Arc::clone(cloud.inner());
    run_host_blocking("PROVIDER_STATUS_UNAVAILABLE".to_owned(), move || {
        let connections = host
            .list_provider_connections()
            .map_err(|err| ProviderRuntimeError::from_host(err).code().to_owned())?;
        let last_operation = cloud
            .last_provider_operation(
                host.authority_identity().as_ref(),
                host.provider_connection_generation(),
            )
            .map(|record| {
                serde_json::json!({
                    "kind": record.kind,
                    "outcome": record.outcome,
                })
            });
        Ok(serde_json::json!({
            "schemaVersion": 2,
            "laneState": cloud.provider_status().as_str(),
            "connections": connections,
            "lastOperation": last_operation,
            "captureSupported": gooddealer_secure_host_core::ProviderCredentialCapture::supported(),
            "readGeneration": host.business_status().read_generation(),
        }))
    })
    .await
}

#[tauri::command]
pub(crate) async fn provider_domain_observe(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<serde_json::Value, String> {
    let op = validate_observe_domain_body(request.body())?;
    match cloud.execute_provider(op).await {
        Ok(ProviderOperationOutcome::DomainObserved) => Ok(serde_json::json!({
            "schemaVersion": 2,
            "observed": true,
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
    fn connect_and_rotate_boundaries_reject_unknown_fields_invalid_platforms_and_bad_labels() {
        let valid_connect =
            br#"{"schemaVersion":2,"platform":"cloudflare","displayLabel":"Main CF"}"#;
        assert!(validate_connect_body(&InvokeBody::Raw(valid_connect.to_vec())).is_ok());

        for bad_connect in [
            br#"{"schemaVersion":1,"platform":"cloudflare"}"#.as_slice(),
            br#"{"schemaVersion":2,"platform":"unknown_reg"}"#.as_slice(),
            br#"{"schemaVersion":2,"platform":"cloudflare","displayLabel":null}"#.as_slice(),
            br#"{"schemaVersion":2,"platform":"cloudflare","displayLabel":""}"#.as_slice(),
            br#"{"schemaVersion":2,"platform":"cloudflare","secret":"tok"}"#.as_slice(),
        ] {
            assert_eq!(
                validate_connect_body(&InvokeBody::Raw(bad_connect.to_vec())),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }

        let valid_rotate = format!(r#"{{"schemaVersion":2,"connectionId":"{TEST_UUID}"}}"#);
        assert!(validate_rotate_body(&InvokeBody::Raw(valid_rotate.into_bytes())).is_ok());

        for bad_rotate in [
            r#"{"schemaVersion":2,"connectionId":"not-a-uuid"}"#.to_owned(),
            format!(r#"{{"schemaVersion":2,"connectionId":"{TEST_UUID}","displayLabel":null}}"#),
            format!(r#"{{"schemaVersion":2,"connectionId":"{TEST_UUID}","generation":9}}"#),
        ] {
            assert_eq!(
                validate_rotate_body(&InvokeBody::Raw(bad_rotate.into_bytes())),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }
    }

    #[test]
    fn refresh_revoke_and_observe_boundaries_reject_malformed_wire_inputs() {
        assert!(
            validate_refresh_body(&InvokeBody::Raw(br#"{"schemaVersion":2}"#.to_vec())).is_ok()
        );
        assert_eq!(
            validate_refresh_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"platform":"invalid"}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );

        let valid_revoke =
            format!(r#"{{"schemaVersion":2,"connectionId":"{TEST_UUID}","purgeSecret":false}}"#);
        assert!(validate_revoke_body(&InvokeBody::Raw(valid_revoke.into_bytes())).is_ok());
        assert_eq!(
            validate_revoke_body(&InvokeBody::Raw(
                br#"{"schemaVersion":2,"connectionId":"bad","purgeSecret":true}"#.to_vec()
            )),
            Err("PROVIDER_INPUT_REJECTED".to_owned())
        );

        let valid_observe = br#"{"schemaVersion":2,"entityId":"example.com","platform":"porkbun"}"#;
        assert!(validate_observe_domain_body(&InvokeBody::Raw(valid_observe.to_vec())).is_ok());
        for bad_observe in [
            br#"{"schemaVersion":2,"entityId":"Example.com"}"#.as_slice(),
            br#"{"schemaVersion":2,"entityId":"-bad.com"}"#.as_slice(),
            br#"{"schemaVersion":2,"entityId":"example.com","platform":"bad"}"#.as_slice(),
            br#"{"schemaVersion":2,"entityId":"example.com","extra":1}"#.as_slice(),
        ] {
            assert_eq!(
                validate_observe_domain_body(&InvokeBody::Raw(bad_observe.to_vec())),
                Err("PROVIDER_INPUT_REJECTED".to_owned())
            );
        }
    }
}
