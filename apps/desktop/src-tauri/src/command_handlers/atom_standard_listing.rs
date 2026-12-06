//! Customer preview, approval and readback for Atom Standard fixed-price listing creation.
use crate::{native_cloud_runtime::NativeCloudCoordinator, provider_ipc::decode_provider_request};
use gooddealer_local_storage::{
    DesktopAtomStandardListingApproveRequest, DesktopAtomStandardListingPreview,
    DesktopAtomStandardListingPreviewRequest, DesktopAtomStandardListingStatus,
    DesktopAtomStandardListingStatusRequest, DesktopLocalHost,
};
use std::sync::Arc;
use tauri::State;

const REJECTED: &str = "ATOM_STANDARD_LISTING_REJECTED";

#[tauri::command]
pub(crate) async fn atom_standard_listing_preview(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<DesktopAtomStandardListingPreview, &'static str> {
    let request: DesktopAtomStandardListingPreviewRequest =
        decode_provider_request(&request, 196_608).map_err(|_| REJECTED)?;
    let host = Arc::clone(host.inner());
    let fence = cloud.cancel_fence();
    tauri::async_runtime::spawn_blocking(move || {
        fence
            .commit(|| {
                let admission = host.begin_native_cloud_run()?;
                host.preview_atom_standard_listing(&admission, &request)
            })
            .ok_or(REJECTED)?
            .map_err(|_| REJECTED)
    })
    .await
    .map_err(|_| REJECTED)?
}

#[tauri::command]
pub(crate) async fn atom_standard_listing_approve(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<String, &'static str> {
    let request: DesktopAtomStandardListingApproveRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    if !cloud.atom_standard_listing_execution_available() {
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
                host.approve_atom_standard_listing(&admission, &request)
            })
            .ok_or(REJECTED)?
            .map_err(|_| REJECTED)
    })
    .await
    .map_err(|_| REJECTED)??;
    cloud.wake_atom_standard_listing();
    Ok(approval)
}

#[tauri::command]
pub(crate) async fn atom_standard_listing_status(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<DesktopAtomStandardListingStatus, &'static str> {
    let request: DesktopAtomStandardListingStatusRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    let host = Arc::clone(host.inner());
    let mut status = tauri::async_runtime::spawn_blocking(move || {
        host.read_atom_standard_listing_status(&request)
    })
    .await
    .map_err(|_| REJECTED)?
    .map_err(|_| REJECTED)?;
    status.execution_available &= cloud.atom_standard_listing_execution_available();
    Ok(status)
}

#[cfg(test)]
mod tests {
    use crate::provider_ipc::decode_provider_body;
    use gooddealer_local_storage::{
        DesktopAtomStandardListingApproveRequest, DesktopAtomStandardListingPreviewRequest,
    };
    use tauri::ipc::InvokeBody;

    #[test]
    fn atom_standard_listing_ipc_refuses_credentials_and_extra_instructions() {
        let preview = |item: &str| {
            decode_provider_body::<DesktopAtomStandardListingPreviewRequest>(
                &InvokeBody::Raw(
                    format!(
                        r#"{{"schemaVersion":1,"connectionId":"11111111-1111-4111-a111-111111111111","items":[{item}]}}"#
                    )
                    .into_bytes(),
                ),
                196_608,
            )
            .is_ok()
        };
        assert!(preview(r#"{"domain":"one.test","priceWholeUsd":1200}"#));
        for forbidden in [
            r#"{"domain":"one.test","priceWholeUsd":1200,"listingType":"premium"}"#,
            r#"{"domain":"one.test","priceWholeUsd":1200,"apiKey":"refuse"}"#,
            r#"{"domain":"one.test","priceWholeUsd":1200.5}"#,
        ] {
            assert!(!preview(forbidden));
        }
        assert!(decode_provider_body::<DesktopAtomStandardListingApproveRequest>(
            &InvokeBody::Raw(br#"{"schemaVersion":1,"planId":"11111111-1111-4111-a111-111111111111","planHash":"a","items":[]}"#.to_vec()),
            512,
        ).is_err());
    }
}
