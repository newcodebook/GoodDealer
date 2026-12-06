//! Customer preview, approval and readback for Sedo marketplace listing writes.
use crate::{native_cloud_runtime::NativeCloudCoordinator, provider_ipc::decode_provider_request};
use gooddealer_local_storage::{
    DesktopLocalHost, DesktopSedoListingWriteApproveRequest, DesktopSedoListingWritePreview,
    DesktopSedoListingWritePreviewRequest, DesktopSedoListingWriteStatus,
    DesktopSedoListingWriteStatusRequest,
};
use std::sync::Arc;
use tauri::State;

const REJECTED: &str = "SEDO_LISTING_WRITE_REJECTED";

#[tauri::command]
pub(crate) async fn sedo_listing_write_preview(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<DesktopSedoListingWritePreview, &'static str> {
    let request: DesktopSedoListingWritePreviewRequest =
        decode_provider_request(&request, 65_536).map_err(|_| REJECTED)?;
    let host = Arc::clone(host.inner());
    let fence = cloud.cancel_fence();
    tauri::async_runtime::spawn_blocking(move || {
        fence
            .commit(|| {
                let admission = host.begin_native_cloud_run()?;
                host.preview_sedo_listing_write(&admission, &request)
            })
            .ok_or(REJECTED)?
            .map_err(|_| REJECTED)
    })
    .await
    .map_err(|_| REJECTED)?
}

#[tauri::command]
pub(crate) async fn sedo_listing_write_approve(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<String, &'static str> {
    let request: DesktopSedoListingWriteApproveRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    if !cloud.sedo_listing_write_execution_available() {
        return Err(REJECTED);
    }
    let host = Arc::clone(host.inner());
    let fence = cloud.cancel_fence();
    let power = cloud.power_gate();
    let epoch = power.snapshot().epoch;
    let approval = tauri::async_runtime::spawn_blocking(move || {
        let _power = power.hold_write_epoch(epoch).map_err(|_| REJECTED)?;
        fence
            .commit(|| {
                let admission = host.begin_native_cloud_run()?;
                host.approve_sedo_listing_write(&admission, &request)
            })
            .ok_or(REJECTED)?
            .map_err(|_| REJECTED)
    })
    .await
    .map_err(|_| REJECTED)??;
    cloud.wake_sedo_listing_write();
    Ok(approval)
}

#[tauri::command]
pub(crate) async fn sedo_listing_write_status(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<DesktopSedoListingWriteStatus, &'static str> {
    let request: DesktopSedoListingWriteStatusRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    let host = Arc::clone(host.inner());
    let mut status =
        tauri::async_runtime::spawn_blocking(move || host.read_sedo_listing_write_status(&request))
            .await
            .map_err(|_| REJECTED)?
            .map_err(|_| REJECTED)?;
    status.execution_available &= cloud.sedo_listing_write_execution_available();
    Ok(status)
}

#[cfg(test)]
mod tests {
    use crate::provider_ipc::decode_provider_body;
    use gooddealer_local_storage::{
        DesktopSedoListingWriteApproveRequest, DesktopSedoListingWritePreviewRequest,
    };
    use tauri::ipc::InvokeBody;

    #[test]
    fn sedo_listing_write_ipc_refuses_credentials_and_extra_instructions() {
        let preview = |payload: &str| {
            decode_provider_body::<DesktopSedoListingWritePreviewRequest>(
                &InvokeBody::Raw(payload.as_bytes().to_vec()),
                65_536,
            )
            .is_ok()
        };
        assert!(preview(
            r#"{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","action":"domain_insert","parkingDisclosureAcknowledged":true,"items":[{"domain":"one.test","forSale":true,"fixedPrice":true,"priceCents":15000,"minimumPriceCents":5000,"currency":"EUR","domainLanguage":"en"}]}"#
        ));
        assert!(preview(
            r#"{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","action":"domain_delete","parkingDisclosureAcknowledged":false,"items":[{"domain":"one.test"}]}"#
        ));
        for forbidden in [
            r#"{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","action":"domain_insert","parkingDisclosureAcknowledged":true,"items":[{"domain":"one.test","signkey":"refuse"}]}"#,
            r#"{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","action":"domain_delete","items":[{"domain":"one.test"}]}"#,
            r#"{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","action":"unknown","parkingDisclosureAcknowledged":false,"items":[{"domain":"one.test"}]}"#,
            r#"{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","action":"domain_insert","parkingDisclosureAcknowledged":true,"items":[{"domain":"one.test","forSale":true,"fixedPrice":true,"priceCents":150.5,"currency":"USD","domainLanguage":"en"}]}"#,
        ] {
            assert!(!preview(forbidden), "{forbidden}");
        }
        assert!(
            decode_provider_body::<DesktopSedoListingWriteApproveRequest>(
                &InvokeBody::Raw(
                    br#"{"schemaVersion":1,"planId":"11111111-1111-4111-a111-111111111111","planHash":"a","extra":true}"#
                        .to_vec()
                ),
                512,
            )
            .is_err()
        );
    }
}
