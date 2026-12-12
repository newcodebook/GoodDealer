//! Bounded customer intents for a saved `SellerHub` DNS verification.
use crate::{
    native_cloud_runtime::NativeCloudCoordinator,
    provider_ipc::decode_provider_request,
    provider_lane::{ProviderOperation, ProviderSubmission},
};
use gooddealer_local_storage::{
    DesktopLocalHost, DesktopSellerHubDnsStatus, SellerHubDnsApproveRequest, SellerHubDnsPreview,
    SellerHubDnsRequest,
};
use std::{
    fmt,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::State;
use tokio::sync::oneshot;

const REJECTED: &str = "SELLERHUB_DNS_REJECTED";
type PreviewResult = Result<SellerHubDnsPreview, &'static str>;

#[derive(Clone)]
pub(crate) struct DnsPreviewOperation {
    request: SellerHubDnsRequest,
    result: Arc<Mutex<Option<oneshot::Sender<PreviewResult>>>>,
}

impl fmt::Debug for DnsPreviewOperation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("DnsPreviewOperation")
    }
}

impl PartialEq for DnsPreviewOperation {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.result, &other.result)
    }
}

impl Eq for DnsPreviewOperation {}

impl DnsPreviewOperation {
    #[cfg(any(test, all(debug_assertions, feature = "development-qualification")))]
    pub(crate) fn new(request: SellerHubDnsRequest) -> (Self, oneshot::Receiver<PreviewResult>) {
        let (sender, receiver) = oneshot::channel();
        (
            Self {
                request,
                result: Arc::new(Mutex::new(Some(sender))),
            },
            receiver,
        )
    }

    pub(crate) fn request(&self) -> &SellerHubDnsRequest {
        &self.request
    }

    pub(crate) fn finish(&self, result: PreviewResult) {
        if let Ok(mut pending) = self.result.lock()
            && let Some(sender) = pending.take()
        {
            let _ = sender.send(result);
        }
    }
}

#[tauri::command]
pub(crate) async fn sellerhub_dns_preview(
    request: tauri::ipc::Request<'_>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> PreviewResult {
    let request: SellerHubDnsRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    if request.schema_version != 1 || !cloud.sellerhub_dns_lane_available() {
        return Err(REJECTED);
    }
    let (sender, completion) = oneshot::channel();
    let operation = ProviderOperation::SellerHubDnsPreview(DnsPreviewOperation {
        request,
        result: Arc::new(Mutex::new(Some(sender))),
    });
    if cloud.submit_provider(&operation) != ProviderSubmission::Accepted {
        return Err(REJECTED);
    }
    drop(operation);
    tokio::time::timeout(Duration::from_secs(40), completion)
        .await
        .map_err(|_| REJECTED)?
        .map_err(|_| REJECTED)?
}

#[tauri::command]
pub(crate) async fn sellerhub_dns_approve(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<String, &'static str> {
    let request: SellerHubDnsApproveRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    if !cloud.sellerhub_dns_lane_available() {
        return Err(REJECTED);
    }
    let host = Arc::clone(host.inner());
    let fence = cloud.cancel_fence();
    let power = cloud.power_gate();
    let epoch = power.snapshot().epoch;
    let approved = tauri::async_runtime::spawn_blocking(move || {
        let _power = power.hold_write_epoch(epoch).map_err(|_| REJECTED)?;
        fence
            .commit(|| {
                let admission = host.begin_native_cloud_run()?;
                host.approve_sellerhub_dns(&admission, &request)
            })
            .ok_or(REJECTED)?
            .map_err(|_| REJECTED)
    })
    .await
    .map_err(|_| REJECTED)??;
    cloud.wake_sellerhub_operations();
    Ok(approved)
}

#[tauri::command]
pub(crate) async fn sellerhub_dns_status(
    request: tauri::ipc::Request<'_>,
    host: State<'_, Arc<DesktopLocalHost>>,
    cloud: State<'_, Arc<NativeCloudCoordinator>>,
) -> Result<DesktopSellerHubDnsStatus, &'static str> {
    let request: SellerHubDnsRequest =
        decode_provider_request(&request, 512).map_err(|_| REJECTED)?;
    let host = Arc::clone(host.inner());
    let mut status =
        tauri::async_runtime::spawn_blocking(move || host.read_sellerhub_dns_status(&request))
            .await
            .map_err(|_| REJECTED)?
            .map_err(|_| REJECTED)?;
    status.can_prepare &= cloud.sellerhub_dns_lane_available();
    Ok(status)
}
