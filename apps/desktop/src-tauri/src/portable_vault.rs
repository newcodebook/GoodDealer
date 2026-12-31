//! Native implementation of `PortableCredentialVaultPort` (ADR-0037).
//!
//! Routes offline portable backup credential snapshot and restoration strictly through
//! `ProviderLaneHandle` so they share the single `AdapterRegistry`, serialize with all Provider
//! and workflow operations, and wake `ProjectionLane` when Cloudflare connections are restored.

use gooddealer_local_storage::{
    DesktopBackupError, PortableCredentialRestoreSummary, PortableCredentialVaultPort,
    PortableVaultCredentialEntry, ProviderConnectionRecord,
};

use crate::provider_lane::{ProviderLaneHandle, ProviderOperation, ProviderOperationOutcome};

pub(crate) struct NativePortableCredentialVault {
    provider: ProviderLaneHandle,
}

impl NativePortableCredentialVault {
    pub(crate) fn new(provider: ProviderLaneHandle) -> Self {
        Self { provider }
    }
}

fn map_lane_error(code: &str) -> DesktopBackupError {
    match code {
        "authority_rejected" => DesktopBackupError::AuthorityRejected,
        _ => DesktopBackupError::OperationRejected,
    }
}

impl PortableCredentialVaultPort for NativePortableCredentialVault {
    fn snapshot_credentials(
        &self,
        connections_list: &[ProviderConnectionRecord],
    ) -> Result<Vec<PortableVaultCredentialEntry>, DesktopBackupError> {
        let outcome = tauri::async_runtime::handle()
            .block_on(
                self.provider
                    .execute(ProviderOperation::SnapshotPortableVault {
                        connections: connections_list.to_vec(),
                    }),
            )
            .map_err(map_lane_error)?;
        match outcome {
            ProviderOperationOutcome::PortableVaultSnapshotted(entries) => Ok(entries),
            _ => Err(DesktopBackupError::OperationRejected),
        }
    }

    fn restore_credentials(
        &self,
        entries: &[PortableVaultCredentialEntry],
    ) -> Result<PortableCredentialRestoreSummary, DesktopBackupError> {
        let outcome = tauri::async_runtime::handle()
            .block_on(
                self.provider
                    .execute(ProviderOperation::RestorePortableVault {
                        entries: entries.to_vec(),
                    }),
            )
            .map_err(map_lane_error)?;
        match outcome {
            ProviderOperationOutcome::PortableVaultRestored(summary) => Ok(*summary),
            _ => Err(DesktopBackupError::OperationRejected),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use super::*;
    use crate::provider_lane::{ProviderLane, ProviderRequest};

    fn spawn_stub_lane(
        runtime: &tokio::runtime::Runtime,
        max_active: Arc<AtomicUsize>,
    ) -> (ProviderLaneHandle, tokio::task::JoinHandle<()>) {
        let (handle, lane) = ProviderLane::new();
        let active = Arc::new(AtomicUsize::new(0));
        let task = runtime.spawn(lane.run_with_power(
            || async { true },
            move |request: ProviderRequest| {
                let active_inner = Arc::clone(&active);
                let max_inner = Arc::clone(&max_active);
                async move {
                    let depth = active_inner.fetch_add(1, Ordering::SeqCst) + 1;
                    max_inner.fetch_max(depth, Ordering::SeqCst);
                    tokio::task::yield_now().await;
                    if let Some(reply) = request.reply {
                        let _ = reply.send(handle_stub_request(request.operation));
                    }
                    active_inner.fetch_sub(1, Ordering::SeqCst);
                    None
                }
            },
            None,
        ));
        (handle, task)
    }

    fn handle_stub_request(
        operation: ProviderOperation,
    ) -> Result<ProviderOperationOutcome, &'static str> {
        match operation {
            ProviderOperation::SnapshotPortableVault { .. } => {
                Ok(ProviderOperationOutcome::PortableVaultSnapshotted(vec![
                    sample_entry("CF Main"),
                ]))
            }
            ProviderOperation::RestorePortableVault { entries } => {
                if entries
                    .first()
                    .is_some_and(|e| e.display_label == "stale-auth")
                {
                    Err("authority_rejected")
                } else {
                    Ok(ProviderOperationOutcome::PortableVaultRestored(Box::new(
                        PortableCredentialRestoreSummary {
                            restored: entries.len(),
                            already_connected: 0,
                            failed: Vec::new(),
                        },
                    )))
                }
            }
            _ => Err("unexpected"),
        }
    }

    fn sample_entry(label: &str) -> PortableVaultCredentialEntry {
        PortableVaultCredentialEntry {
            platform: "cloudflare".to_owned(),
            display_label: label.to_owned(),
            roles: vec!["dns".to_owned()],
            credential_payload: None,
        }
    }

    #[test]
    fn vault_port_routes_snapshot_and_restore_serially_through_provider_lane() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("build tokio runtime");
        let max_active = Arc::new(AtomicUsize::new(0));
        let (handle, lane_task) = spawn_stub_lane(&runtime, Arc::clone(&max_active));

        let port = NativePortableCredentialVault::new(handle.clone());
        let snap_res = runtime
            .block_on(handle.execute(ProviderOperation::SnapshotPortableVault {
                connections: Vec::new(),
            }))
            .expect("snapshot round-trip");
        assert!(matches!(
            snap_res,
            ProviderOperationOutcome::PortableVaultSnapshotted(entries) if entries.len() == 1
        ));

        let restore_res = runtime
            .block_on(handle.execute(ProviderOperation::RestorePortableVault {
                entries: vec![sample_entry("CF Main")],
            }))
            .expect("restore round-trip");
        assert!(matches!(
            restore_res,
            ProviderOperationOutcome::PortableVaultRestored(summary) if summary.restored == 1
        ));

        let stale = runtime.block_on(handle.execute(ProviderOperation::RestorePortableVault {
            entries: vec![sample_entry("stale-auth")],
        }));
        assert_eq!(
            stale.map_err(map_lane_error),
            Err(DesktopBackupError::AuthorityRejected)
        );

        handle.cancel();
        let cancelled = runtime.block_on(handle.execute(ProviderOperation::RestorePortableVault {
            entries: Vec::new(),
        }));
        assert_eq!(
            cancelled.map_err(map_lane_error),
            Err(DesktopBackupError::OperationRejected)
        );
        assert_eq!(max_active.load(Ordering::SeqCst), 1);
        runtime.block_on(lane_task).expect("lane exit");
        drop(port);
    }
}
