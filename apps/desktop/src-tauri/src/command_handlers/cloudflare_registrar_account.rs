//! Closed Registrar intents. Account identity and secrets are confined to the Native service.
use crate::{
    command_handlers::{provider_lane_view, run_host_blocking},
    native_cloud_runtime::NativeCloudCoordinator,
    provider_ipc::{
        decode_provider_request, deserialize_optional_display_label, is_provider_connection_uuid,
        resolve_display_label,
    },
    provider_lane::{ProviderOperation, ProviderSubmission},
};
use gooddealer_local_storage::{DesktopCloudflareRegistrarAccountStatus, DesktopLocalHost};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Intent {
    Connect {
        schema_version: u8,
        #[serde(default, deserialize_with = "deserialize_optional_display_label")]
        display_label: Option<String>,
    },
    Refresh {
        schema_version: u8,
        connection_id: String,
    },
    #[serde(rename = "refresh-dns")]
    RefreshDns {
        schema_version: u8,
        connection_id: String,
    },
    Revoke {
        schema_version: u8,
        connection_id: String,
    },
}

impl Intent {
    fn operation(self) -> Result<ProviderOperation, &'static str> {
        match self {
            Self::Connect {
                schema_version: 1,
                display_label,
            } => Ok(ProviderOperation::CloudflareRegistrarAccountConnect {
                display_label: resolve_display_label(display_label, "Cloudflare")
                    .map_err(|()| "CLOUDFLARE_REGISTRAR_ACCOUNT_INPUT_REJECTED")?,
            }),
            Self::Refresh {
                schema_version: 1,
                connection_id,
            } if is_provider_connection_uuid(&connection_id) => {
                Ok(ProviderOperation::CloudflareRegistrarAccountRefresh { connection_id })
            }
            Self::RefreshDns {
                schema_version: 1,
                connection_id,
            } if is_provider_connection_uuid(&connection_id) => {
                Ok(ProviderOperation::CloudflareRegistrarAccountRefreshDns { connection_id })
            }
            Self::Revoke {
                schema_version: 1,
                connection_id,
            } if is_provider_connection_uuid(&connection_id) => {
                Ok(ProviderOperation::CloudflareRegistrarAccountRevoke { connection_id })
            }
            _ => Err("CLOUDFLARE_REGISTRAR_ACCOUNT_INPUT_REJECTED"),
        }
    }
}

#[tauri::command]
pub(crate) async fn cloudflare_registrar_account_submit(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<(), &'static str> {
    let intent: Intent = decode_provider_request(&request, 1_024)
        .map_err(|_| "CLOUDFLARE_REGISTRAR_ACCOUNT_INPUT_REJECTED")?;
    let operation = intent.operation()?;
    let submission = match &operation {
        ProviderOperation::CloudflareRegistrarAccountRefresh { connection_id } => {
            cloud.submit_cloudflare_registrar_account_refresh(&host, connection_id)
        }
        ProviderOperation::CloudflareRegistrarAccountRefreshDns { connection_id } => {
            cloud.submit_cloudflare_account_dns_refresh(&host, connection_id)
        }
        _ => cloud.submit_provider(&operation),
    };
    match submission {
        ProviderSubmission::Accepted => Ok(()),
        ProviderSubmission::Busy => Err("CLOUDFLARE_REGISTRAR_ACCOUNT_BUSY"),
        ProviderSubmission::RateLimited => Err("CLOUDFLARE_REGISTRAR_ACCOUNT_RATE_LIMITED"),
        ProviderSubmission::Unavailable => Err("CLOUDFLARE_REGISTRAR_ACCOUNT_UNAVAILABLE"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegistrarStatus {
    #[serde(flatten)]
    local: DesktopCloudflareRegistrarAccountStatus,
    lane_state: &'static str,
    capturable: bool,
    last_operation: Option<LastOperation>,
}

#[derive(Serialize)]
struct LastOperation {
    kind: &'static str,
    outcome: &'static str,
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub(crate) async fn cloudflare_registrar_account_status(
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<RegistrarStatus, &'static str> {
    let host = Arc::clone(host.inner());
    let cloud = Arc::clone(cloud.inner());
    run_host_blocking("CLOUDFLARE_REGISTRAR_ACCOUNT_UNAVAILABLE", move || {
        let local = host
            .read_cloudflare_registrar_account_status()
            .map_err(|_| "CLOUDFLARE_REGISTRAR_ACCOUNT_UNAVAILABLE")?;
        let (lane_state, last_operation) = provider_lane_view(
            &host,
            &cloud,
            cloud.cloudflare_registrar_account_status(),
            "cloudflare_registrar_account_",
        );
        Ok(RegistrarStatus {
            local,
            lane_state,
            capturable: gooddealer_secure_host_core::CloudflareRegistrarCredential::capture_supported(),
            last_operation: last_operation.map(|(kind, outcome)| LastOperation { kind, outcome }),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_ipc::decode_provider_body;
    use tauri::ipc::InvokeBody;

    #[test]
    fn rejects_arbitrary_fields_old_versions_and_noncanonical_connections() {
        let parse = |wire: &str| -> Result<ProviderOperation, &'static str> {
            let intent: Intent =
                decode_provider_body(&InvokeBody::Raw(wire.as_bytes().to_vec()), 1_024)
                    .map_err(|_| "wire")?;
            intent.operation()
        };
        assert_eq!(
            parse(r#"{"action":"connect","schemaVersion":1}"#),
            Ok(ProviderOperation::CloudflareRegistrarAccountConnect {
                display_label: "Cloudflare".into()
            })
        );
        assert_eq!(
            parse(r#"{"action":"connect","schemaVersion":1,"displayLabel":"CF Org"}"#),
            Ok(ProviderOperation::CloudflareRegistrarAccountConnect {
                display_label: "CF Org".into()
            })
        );
        assert_eq!(
            parse(r#"{"action":"refresh","schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111"}"#),
            Ok(ProviderOperation::CloudflareRegistrarAccountRefresh {
                connection_id: "11111111-1111-4111-a111-111111111111".into()
            })
        );
        assert_eq!(
            parse(r#"{"action":"refresh-dns","schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111"}"#),
            Ok(ProviderOperation::CloudflareRegistrarAccountRefreshDns {
                connection_id: "11111111-1111-4111-a111-111111111111".into()
            })
        );
        for input in [
            r#"{"action":"connect","schemaVersion":1,"displayLabel":""}"#,
            r#"{"action":"connect","schemaVersion":1,"displayLabel":null}"#,
            &format!(r#"{{"action":"connect","schemaVersion":1,"displayLabel":"{}"}}"#, "a".repeat(121)),
            r#"{"action":"connect","schemaVersion":1,"apiKey":"refuse"}"#,
            r#"{"action":"connect","schemaVersion":1,"url":"https://example.test"}"#,
            r#"{"action":"connect","schemaVersion":1,"schemaVersion":1}"#,
            r#"{"action":"connect","schemaVersion":0}"#,
            r#"{"action":"refresh","schemaVersion":1,"connectionId":"11111111-1111-4111-A111-111111111111"}"#,
            r#"{"action":"update","schemaVersion":1}"#,
        ] {
            assert!(parse(input).is_err());
        }
    }
}
