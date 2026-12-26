//! Unified multi-role Provider connection lifecycle: connect, in-place rotate, refresh, revoke,
//! and safe single-domain observation without partial-scan detachment.

use std::collections::BTreeSet;
use std::sync::Arc;

use gooddealer_local_storage::{
    DesktopDelegationObservationRequest, DesktopLocalHost, DesktopNativeCloudAdmission,
    DesktopProviderConnectRequest, DesktopProviderRoleScanRequest, DesktopProviderRotateRequest,
    DnsRecordScanItem, DnsZoneScanItem, MarketplaceListingScanItem, ProviderConnectionRecord,
    ProviderExecution, ProviderPlatform, ProviderRole, ProviderStoredCredentialBinding,
    RegistrarScanItem, RoleScanPayload,
};
use gooddealer_secure_host_core::{
    AdapterContext, AdapterError, AdapterRegistry, CredentialSlotPlan, ProviderSecret,
    capture_provider_credential_guarded, load_provider_credential_guarded,
    publish_provider_credential_guarded, purge_provider_credential_guarded,
    rotate_provider_credential_guarded,
};

use super::{
    ProviderRuntimeError, admit_record_execution, binding_from_record, make_adapter_guard,
    make_credential_guard, new_uuid_v4, parse_platform, sha256_hex, slot_plan_from_record,
    webview_session_capture,
};
use crate::native_cloud_runtime::NativeCloudCancelFence;

struct ProbeOutcome {
    roles: Vec<String>,
    capabilities: Vec<String>,
    probed_domains: BTreeSet<String>,
    registrar_items: Option<Vec<RegistrarScanItem>>,
    dns_zones: Option<Vec<DnsZoneScanItem>>,
    marketplace_items: Option<Vec<MarketplaceListingScanItem>>,
}

pub(crate) fn default_label(platform: ProviderPlatform) -> &'static str {
    match platform {
        ProviderPlatform::Afternic => "Afternic",
        ProviderPlatform::Aliyun => "Aliyun",
        ProviderPlatform::Atom => "Atom",
        ProviderPlatform::Cloudflare => "Cloudflare",
        ProviderPlatform::Godaddy => "GoDaddy",
        ProviderPlatform::Namecheap => "Namecheap",
        ProviderPlatform::Porkbun => "Porkbun",
        ProviderPlatform::Sedo => "Sedo",
        ProviderPlatform::Spaceship => "Spaceship",
        ProviderPlatform::Ename => "eName",
        ProviderPlatform::TwentyTwoCn => "22.cn",
        ProviderPlatform::Dynadot => "Provider",
    }
}

async fn capture_secret_async(
    host: &Arc<DesktopLocalHost>,
    admission: DesktopNativeCloudAdmission,
    cancel: &Arc<NativeCloudCancelFence>,
    platform: ProviderPlatform,
) -> Result<(DesktopNativeCloudAdmission, ProviderSecret), ProviderRuntimeError> {
    let host = Arc::clone(host);
    let cancel = Arc::clone(cancel);
    tokio::task::spawn_blocking(move || {
        let res = {
            let mut cred_guard = make_credential_guard(&host, &admission, &cancel);
            capture_provider_credential_guarded(platform, &mut *cred_guard)
                .map_err(ProviderRuntimeError::from_custody)
        };
        (admission, res)
    })
    .await
    .map_err(|_| ProviderRuntimeError::CaptureCancelled)
    .and_then(|(admission, res)| res.map(|secret| (admission, secret)))
}

async fn capture_secret_for_platform(
    app_handle: Option<&tauri::AppHandle>,
    host: &Arc<DesktopLocalHost>,
    admission: DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    platform: ProviderPlatform,
) -> Result<(DesktopNativeCloudAdmission, ProviderSecret), ProviderRuntimeError> {
    if webview_session_capture::supports_webview_capture(platform)
        && let Some(app) = app_handle
    {
        let secret = webview_session_capture::capture_session_via_webview(
            app, host, &admission, registry, cancel, platform,
        )
        .await?;
        return Ok((admission, secret));
    }
    capture_secret_async(host, admission, cancel, platform).await
}

pub(crate) async fn connect(
    app_handle: Option<&tauri::AppHandle>,
    host: &Arc<DesktopLocalHost>,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    platform_raw: &str,
    display_label: Option<&str>,
) -> Result<ProviderConnectionRecord, ProviderRuntimeError> {
    let platform = parse_platform(platform_raw)?;
    let label = display_label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_label(platform));
    let admission = host
        .begin_native_cloud_run()
        .map_err(ProviderRuntimeError::from_host)?;

    let (admission, secret) =
        capture_secret_for_platform(app_handle, host, admission, registry, cancel, platform)
            .await?;
    connect_with_secret(host, registry, cancel, &admission, platform, label, secret).await
}

pub(crate) async fn connect_with_secret(
    host: &Arc<DesktopLocalHost>,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    admission: &DesktopNativeCloudAdmission,
    platform: ProviderPlatform,
    display_label: &str,
    secret: ProviderSecret,
) -> Result<ProviderConnectionRecord, ProviderRuntimeError> {
    let label = display_label.trim();
    let label = if label.is_empty() {
        default_label(platform)
    } else {
        label
    };
    let connection_id = new_uuid_v4();
    let incarnation_id = new_uuid_v4();
    let account_fingerprint = secret
        .derive_account_fingerprint(&connection_id)
        .map_err(ProviderRuntimeError::from_custody)?;
    let credential_proof = secret
        .derive_credential_proof(&connection_id, 1)
        .map_err(ProviderRuntimeError::from_custody)?;

    let probe = probe_secret(
        host,
        admission,
        registry,
        cancel,
        platform,
        &connection_id,
        &secret,
        None,
    )
    .await?;

    let slot = CredentialSlotPlan {
        platform,
        connection_id: connection_id.clone(),
        connection_incarnation: incarnation_id.clone(),
        connection_digest: sha256_hex(connection_id.as_bytes()),
        generation: 1,
        public_proof: credential_proof.clone(),
        expected_account_fingerprint: Some(account_fingerprint.clone()),
    };
    {
        let mut cred_guard = make_credential_guard(host, admission, cancel);
        publish_provider_credential_guarded(&slot, &secret, &mut *cred_guard)
            .map_err(ProviderRuntimeError::from_custody)?;
    }

    let request = DesktopProviderConnectRequest {
        connection_id: Some(connection_id),
        connection_incarnation_id: Some(incarnation_id),
        platform: platform.kind().to_owned(),
        display_label: label.to_owned(),
        roles: probe.roles.clone(),
        granted_capabilities: probe.capabilities.clone(),
        account_fingerprint: account_fingerprint.clone(),
        credential_proof: Some(credential_proof),
        validation_status: "valid".to_owned(),
    };
    let record = match host.connect_provider_connection(admission, &request) {
        Ok(record) => record,
        Err(err) => {
            let mut cred_guard = make_credential_guard(host, admission, cancel);
            let _ = purge_provider_credential_guarded(&slot, &mut *cred_guard);
            return Err(ProviderRuntimeError::from_host(err));
        }
    };

    if let Err(err) = commit_probe_scans(host, admission, &record, &account_fingerprint, probe) {
        let mut cred_guard = make_credential_guard(host, admission, cancel);
        let _ = purge_provider_credential_guarded(&slot, &mut *cred_guard);
        let _ = host.revoke_provider_connection(admission, &record.connection_id, true);
        return Err(err);
    }
    Ok(record)
}

fn make_portable_export_credential_guard<'a>(
    host: &'a DesktopLocalHost,
    epoch: u64,
    cancel: &'a NativeCloudCancelFence,
) -> Box<gooddealer_secure_host_core::CredentialGuard<'a>> {
    Box::new(move || {
        if cancel.is_cancelled() || host.recheck_portable_export_epoch(epoch).is_err() {
            return Err(gooddealer_secure_host_core::ProviderCredentialCustodyError::AuthorityStale);
        }
        Ok(())
    })
}

pub(crate) fn snapshot_for_portable_vault(
    host: &Arc<DesktopLocalHost>,
    cancel: &Arc<NativeCloudCancelFence>,
    connections_list: &[ProviderConnectionRecord],
) -> Result<
    Vec<gooddealer_local_storage::PortableVaultCredentialEntry>,
    gooddealer_local_storage::DesktopBackupError,
> {
    use gooddealer_local_storage::{DesktopBackupError, PortableVaultCredentialEntry};

    let epoch = host.begin_portable_export_epoch()?;
    let mut entries = Vec::with_capacity(connections_list.len());
    for record in connections_list {
        let slot = slot_plan_from_record(record)
            .map_err(|_| DesktopBackupError::OperationRejected)?;
        let mut cred_guard = make_portable_export_credential_guard(host, epoch, cancel);
        let secret = load_provider_credential_guarded(&slot, &mut *cred_guard)
            .map_err(|_| DesktopBackupError::OperationRejected)?
            .ok_or(DesktopBackupError::OperationRejected)?;
        let payload = secret
            .encode_portable_bytes()
            .map_err(|_| DesktopBackupError::OperationRejected)?;
        entries.push(PortableVaultCredentialEntry {
            platform: record.platform.clone(),
            display_label: record.display_label.clone(),
            roles: record.roles.clone(),
            credential_payload: Some(payload),
        });
    }
    Ok(entries)
}

pub(crate) async fn restore_from_portable_vault(
    host: &Arc<DesktopLocalHost>,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    entries: &[gooddealer_local_storage::PortableVaultCredentialEntry],
) -> Result<
    (gooddealer_local_storage::PortableCredentialRestoreSummary, bool),
    gooddealer_local_storage::DesktopBackupError,
> {
    use gooddealer_local_storage::{
        DesktopBackupError, PortableCredentialRestoreFailure, PortableCredentialRestoreSummary,
    };

    let admission = host
        .begin_native_cloud_run()
        .map_err(|_| DesktopBackupError::AuthorityRejected)?;
    let existing = host
        .list_provider_connections()
        .map_err(|_| DesktopBackupError::AuthorityRejected)?
        .into_iter()
        .filter(|record| {
            record.lifecycle_status == "active" && record.credential_use_state == "active"
        })
        .collect::<Vec<_>>();

    let mut restored = 0usize;
    let mut already_connected = 0usize;
    let mut failed = Vec::new();
    let mut active_records = existing;
    let mut cf_touched = false;

    for entry in entries {
        let Some(payload) = entry.credential_payload.as_ref() else {
            continue;
        };
        let Ok(platform) = parse_platform(&entry.platform) else {
            failed.push(PortableCredentialRestoreFailure {
                platform: entry.platform.clone(),
                display_label: entry.display_label.clone(),
                reason: "input_rejected".to_owned(),
            });
            continue;
        };
        let Ok(secret) = ProviderSecret::decode_portable_bytes(platform, payload.as_slice()) else {
            failed.push(PortableCredentialRestoreFailure {
                platform: entry.platform.clone(),
                display_label: entry.display_label.clone(),
                reason: "input_rejected".to_owned(),
            });
            continue;
        };
        let is_duplicate = is_duplicate_connection(
            host,
            &admission,
            cancel,
            &active_records,
            platform,
            &secret,
        );
        if is_duplicate {
            already_connected += 1;
            continue;
        }
        match connect_with_secret(
            host,
            registry,
            cancel,
            &admission,
            platform,
            &entry.display_label,
            secret,
        )
        .await
        {
            Ok(record) => {
                if record.platform == "cloudflare" {
                    cf_touched = true;
                }
                restored += 1;
                active_records.push(record);
            }
            Err(ProviderRuntimeError::AuthorityStale) => {
                return Err(DesktopBackupError::AuthorityRejected);
            }
            Err(err) => {
                failed.push(PortableCredentialRestoreFailure {
                    platform: entry.platform.clone(),
                    display_label: entry.display_label.clone(),
                    reason: err.code().to_owned(),
                });
            }
        }
    }

    Ok((
        PortableCredentialRestoreSummary {
            restored,
            already_connected,
            failed,
        },
        cf_touched,
    ))
}

fn is_duplicate_connection(
    host: &Arc<DesktopLocalHost>,
    admission: &DesktopNativeCloudAdmission,
    cancel: &Arc<NativeCloudCancelFence>,
    active_records: &[ProviderConnectionRecord],
    platform: ProviderPlatform,
    incoming: &ProviderSecret,
) -> bool {
    let uses_external_identity = matches!(
        platform,
        ProviderPlatform::Cloudflare
            | ProviderPlatform::Atom
            | ProviderPlatform::Sedo
            | ProviderPlatform::Namecheap
    );
    for record in active_records {
        if record.platform != platform.kind() {
            continue;
        }
        if uses_external_identity
            && let Ok(fp) = incoming.derive_account_fingerprint(&record.connection_id)
            && record.account_fingerprint.as_deref() == Some(fp.as_str())
        {
            return true;
        }
        if let Ok(existing_secret) = load_secret_for_record(host, admission, cancel, record)
            && existing_secret == *incoming
        {
            return true;
        }
    }
    false
}

pub(crate) async fn rotate(
    app_handle: Option<&tauri::AppHandle>,
    host: &Arc<DesktopLocalHost>,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    connection_id: &str,
    display_label: Option<&str>,
) -> Result<ProviderConnectionRecord, ProviderRuntimeError> {
    let existing = host
        .load_provider_connection(connection_id)
        .map_err(ProviderRuntimeError::from_host)?;
    let platform = parse_platform(&existing.platform)?;
    let bound_domains: BTreeSet<String> = host
        .list_connection_bound_domains(connection_id)
        .map_err(ProviderRuntimeError::from_host)?
        .into_iter()
        .collect();
    let admission = host
        .begin_native_cloud_run()
        .map_err(ProviderRuntimeError::from_host)?;

    let (admission, new_secret) =
        capture_secret_for_platform(app_handle, host, admission, registry, cancel, platform)
            .await?;

    let new_fp = new_secret
        .derive_account_fingerprint(connection_id)
        .map_err(ProviderRuntimeError::from_custody)?;
    if existing
        .account_fingerprint
        .as_deref()
        .is_some_and(|old_fp| old_fp != new_fp)
    {
        return Err(ProviderRuntimeError::CredentialAccountMismatch);
    }

    let probe = probe_secret(
        host,
        &admission,
        registry,
        cancel,
        platform,
        connection_id,
        &new_secret,
        None,
    )
    .await?;

    // Key-pair/PAT platforms bind fingerprint to connection_id; block foreign keys via domain overlap.
    if !bound_domains.is_empty()
        && !probe.probed_domains.is_empty()
        && bound_domains.is_disjoint(&probe.probed_domains)
    {
        return Err(ProviderRuntimeError::CredentialAccountMismatch);
    }

    let next_gen = existing
        .credential_generation
        .checked_add(1)
        .ok_or(ProviderRuntimeError::HostRejected)?;
    let new_proof = new_secret
        .derive_credential_proof(connection_id, next_gen)
        .map_err(ProviderRuntimeError::from_custody)?;
    let old_slot = slot_plan_from_record(&existing)?;
    let new_slot = CredentialSlotPlan {
        platform,
        connection_id: existing.connection_id.clone(),
        connection_incarnation: existing.connection_incarnation_id.clone(),
        connection_digest: sha256_hex(existing.connection_id.as_bytes()),
        generation: next_gen,
        public_proof: new_proof.clone(),
        expected_account_fingerprint: Some(new_fp.clone()),
    };

    {
        let mut cred_guard = make_credential_guard(host, &admission, cancel);
        rotate_provider_credential_guarded(&old_slot, &new_slot, &new_secret, &mut *cred_guard)
            .map_err(ProviderRuntimeError::from_custody)?;
    }

    let rotate_req = DesktopProviderRotateRequest {
        connection_id: existing.connection_id.clone(),
        display_label: display_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        roles: probe.roles.clone(),
        granted_capabilities: probe.capabilities.clone(),
        account_fingerprint: new_fp.clone(),
        credential_proof: Some(new_proof),
        validation_status: "valid".to_owned(),
    };
    let rotated = match host.rotate_provider_connection(&admission, &rotate_req) {
        Ok(record) => record,
        Err(err) => {
            let mut cred_guard = make_credential_guard(host, &admission, cancel);
            let _ = purge_provider_credential_guarded(&new_slot, &mut *cred_guard);
            return Err(ProviderRuntimeError::from_host(err));
        }
    };
    let mut purge_guard = make_credential_guard(host, &admission, cancel);
    let _ = purge_provider_credential_guarded(&old_slot, &mut *purge_guard);

    commit_probe_scans(host, &admission, &rotated, &new_fp, probe)?;
    Ok(rotated)
}

pub(crate) async fn refresh(
    host: &DesktopLocalHost,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    connection_id: Option<&str>,
    platform_filter: Option<&str>,
) -> Result<(usize, bool), ProviderRuntimeError> {
    let filter_platform = platform_filter.map(parse_platform).transpose()?;
    let connections = host
        .list_provider_connections()
        .map_err(ProviderRuntimeError::from_host)?;
    let targets: Vec<ProviderConnectionRecord> = connections
        .into_iter()
        .filter(|c| c.lifecycle_status == "active" && c.credential_use_state == "active")
        .filter(|c| connection_id.is_none_or(|id| c.connection_id == id))
        .filter(|c| filter_platform.is_none_or(|p| parse_platform(&c.platform).ok() == Some(p)))
        .collect();
    if connection_id.is_some() && targets.is_empty() {
        return Err(ProviderRuntimeError::NotFound);
    }

    let admission = host
        .begin_native_cloud_run()
        .map_err(ProviderRuntimeError::from_host)?;
    let multi = targets.len() > 1;
    let mut refreshed = 0usize;
    let mut cf_touched = false;
    let mut first_err: Option<ProviderRuntimeError> = None;

    for record in targets {
        if cancel.is_cancelled() {
            return Err(ProviderRuntimeError::AuthorityStale);
        }
        match refresh_single_target(host, &admission, registry, cancel, &record).await {
            Ok(is_cf) => {
                cf_touched |= is_cf;
                refreshed += 1;
            }
            Err(ProviderRuntimeError::AuthorityStale) => {
                return Err(ProviderRuntimeError::AuthorityStale);
            }
            Err(err) => {
                if !multi {
                    return Err(err);
                }
                if first_err.is_none() {
                    first_err = Some(err);
                }
            }
        }
    }
    if refreshed == 0
        && let Some(err) = first_err
    {
        return Err(err);
    }
    Ok((refreshed, cf_touched))
}

async fn refresh_single_target(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
) -> Result<bool, ProviderRuntimeError> {
    let secret = load_secret_for_record(host, admission, cancel, record)?;
    let platform = parse_platform(&record.platform)?;
    let binding = binding_from_record(record)?;
    let probe = probe_secret(
        host,
        admission,
        registry,
        cancel,
        platform,
        &record.connection_id,
        &secret,
        Some(&binding),
    )
    .await?;
    commit_probe_scans(
        host,
        admission,
        record,
        record.account_fingerprint.as_deref().unwrap_or(""),
        probe,
    )?;
    Ok(platform == ProviderPlatform::Cloudflare)
}

pub(crate) fn revoke(
    host: &DesktopLocalHost,
    cancel: &NativeCloudCancelFence,
    connection_id: &str,
    purge_secret: bool,
) -> Result<ProviderConnectionRecord, ProviderRuntimeError> {
    let existing = host
        .load_provider_connection(connection_id)
        .map_err(ProviderRuntimeError::from_host)?;
    let admission = host
        .begin_native_cloud_run()
        .map_err(ProviderRuntimeError::from_host)?;
    let mut purged = false;
    if purge_secret {
        let slot = slot_plan_from_record(&existing)?;
        let mut cred_guard = make_credential_guard(host, &admission, cancel);
        purge_provider_credential_guarded(&slot, &mut *cred_guard)
            .map_err(ProviderRuntimeError::from_custody)?;
        purged = true;
    }
    host.revoke_provider_connection(&admission, connection_id, purged)
        .map_err(ProviderRuntimeError::from_host)
}

pub(crate) async fn observe_domain(
    host: &DesktopLocalHost,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    entity_id: &str,
    platform_filter: Option<&str>,
) -> Result<bool, ProviderRuntimeError> {
    let filter_platform = platform_filter.map(parse_platform).transpose()?;
    let connections = host
        .list_provider_connections()
        .map_err(ProviderRuntimeError::from_host)?;
    let admission = host
        .begin_native_cloud_run()
        .map_err(ProviderRuntimeError::from_host)?;
    let mut cf_touched = false;

    for record in connections {
        if record.lifecycle_status != "active" || record.credential_use_state != "active" {
            continue;
        }
        let Ok(platform) = parse_platform(&record.platform) else {
            continue;
        };
        if filter_platform.is_some_and(|p| p != platform) {
            continue;
        }
        let secret = load_secret_for_record(host, &admission, cancel, &record)?;
        cf_touched |= observe_single_connection_domain(
            host, &admission, registry, cancel, &record, &secret, entity_id,
        )
        .await?;
    }
    Ok(cf_touched)
}

async fn observe_single_connection_domain(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    entity_id: &str,
) -> Result<bool, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let binding = binding_from_record(record)?;
    let conn_digest = sha256_hex(record.connection_id.as_bytes());
    let mut cf_touched = false;
    let mut observed_ns: Vec<String> = Vec::new();

    if record.roles.iter().any(|r| r == "registrar")
        && let Some(ns_adapter) = registry.registrar_nameserver(platform)
        && let Ok(adm) = admit_record_execution(
            host,
            admission,
            record,
            ProviderExecution::RegistrarNameserverRead,
        )
    {
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &record.connection_id,
            connection_digest: &conn_digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if let Ok(ns) = ns_adapter
            .read_nameservers(ctx, secret, entity_id, &mut *guard)
            .await
            && !ns.is_empty()
        {
            observed_ns.clone_from(&ns);
            let _ = host.record_registrar_delegation_observation(
                admission,
                &DesktopDelegationObservationRequest {
                    entity_id: entity_id.to_owned(),
                    connection_id: record.connection_id.clone(),
                    nameservers: ns,
                },
            );
        }
    }

    if record.roles.iter().any(|r| r == "dns")
        && let Some(record_adapter) = registry.dns_record_read(platform)
        && let Ok(adm) =
            admit_record_execution(host, admission, record, ProviderExecution::DnsObserve)
    {
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(&binding),
            connection_id: &record.connection_id,
            connection_digest: &conn_digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if let Ok(records) = record_adapter
            .read_zone_records(ctx, secret, entity_id, None, &mut *guard)
            .await
        {
            let zone = build_single_zone_item(
                host,
                admission,
                registry,
                cancel,
                record,
                secret,
                &binding,
                entity_id,
                records,
                &observed_ns,
            )
            .await;
            if let Some(zone_item) = zone {
                if platform == ProviderPlatform::Cloudflare {
                    cf_touched = true;
                }
                let _ = host.record_single_dns_zone_observation(
                    admission,
                    &record.connection_id,
                    &zone_item,
                );
            }
        }
    }
    Ok(cf_touched)
}

#[expect(
    clippy::too_many_arguments,
    reason = "merges optional zone activation metadata with single-domain record reads"
)]
async fn build_single_zone_item(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
    secret: &ProviderSecret,
    binding: &ProviderStoredCredentialBinding,
    entity_id: &str,
    records: Vec<DnsRecordScanItem>,
    fallback_ns: &[String],
) -> Option<DnsZoneScanItem> {
    let platform = parse_platform(&record.platform).ok()?;
    let conn_digest = sha256_hex(record.connection_id.as_bytes());
    if let Some(prov) = registry.dns_zone_provision(platform)
        && let Ok(adm) =
            admit_record_execution(host, admission, record, ProviderExecution::DnsObserve)
    {
        let ctx = AdapterContext {
            admission: &adm,
            expected_binding: Some(binding),
            connection_id: &record.connection_id,
            connection_digest: &conn_digest,
        };
        let mut guard = make_adapter_guard(host, admission, cancel);
        if let Ok(Some(mut zone)) = prov
            .observe_zone_activation(ctx, secret, entity_id, None, &mut *guard)
            .await
        {
            zone.records = records;
            return Some(zone);
        }
    }
    Some(DnsZoneScanItem {
        domain: entity_id.to_owned(),
        zone_status: "active".to_owned(),
        authoritative_nameservers: fallback_ns.to_vec(),
        dnssec_status: "unknown".to_owned(),
        availability: "available".to_owned(),
        provider_version_token: format!("{}-records-{}", record.platform, records.len()),
        records,
        external_zone_id: None,
    })
}

pub(crate) fn load_secret_for_record(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
    record: &ProviderConnectionRecord,
) -> Result<ProviderSecret, ProviderRuntimeError> {
    let slot = slot_plan_from_record(record)?;
    let mut cred_guard = make_credential_guard(host, admission, cancel);
    load_provider_credential_guarded(&slot, &mut *cred_guard)
        .map_err(ProviderRuntimeError::from_custody)?
        .ok_or(ProviderRuntimeError::CredentialRejected)
}

struct ProbeAccum {
    roles: BTreeSet<String>,
    caps: BTreeSet<String>,
    domains: BTreeSet<String>,
    registrar_items: Option<Vec<RegistrarScanItem>>,
    dns_zones: Option<Vec<DnsZoneScanItem>>,
    marketplace_items: Option<Vec<MarketplaceListingScanItem>>,
    auth_failed: bool,
    first_err: Option<ProviderRuntimeError>,
}

impl ProbeAccum {
    fn new() -> Self {
        Self {
            roles: BTreeSet::new(),
            caps: BTreeSet::new(),
            domains: BTreeSet::new(),
            registrar_items: None,
            dns_zones: None,
            marketplace_items: None,
            auth_failed: false,
            first_err: None,
        }
    }

    fn note_error(&mut self, err: ProviderRuntimeError) {
        if self.first_err.is_none() {
            self.first_err = Some(err);
        }
    }

    fn note_auth_failed(&mut self) {
        self.auth_failed = true;
        self.note_error(ProviderRuntimeError::CredentialRejected);
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "probes supported capabilities for candidate or active credentials"
)]
async fn probe_secret(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    connection_id: &str,
    secret: &ProviderSecret,
    binding: Option<&ProviderStoredCredentialBinding>,
) -> Result<ProbeOutcome, ProviderRuntimeError> {
    let conn_digest = sha256_hex(connection_id.as_bytes());
    let mut acc = ProbeAccum::new();
    probe_registrar_role(
        host,
        admission,
        registry,
        cancel,
        platform,
        connection_id,
        &conn_digest,
        secret,
        binding,
        &mut acc,
    )
    .await?;
    probe_dns_role(
        host,
        admission,
        registry,
        cancel,
        platform,
        connection_id,
        &conn_digest,
        secret,
        binding,
        &mut acc,
    )
    .await?;
    probe_marketplace_role(
        host,
        admission,
        registry,
        cancel,
        platform,
        connection_id,
        &conn_digest,
        secret,
        binding,
        &mut acc,
    )
    .await?;
    if acc.roles.is_empty() {
        if acc.auth_failed {
            return Err(ProviderRuntimeError::CredentialRejected);
        }
        return Err(acc
            .first_err
            .unwrap_or(ProviderRuntimeError::InsufficientScope));
    }
    Ok(ProbeOutcome {
        roles: acc.roles.into_iter().collect(),
        capabilities: acc.caps.into_iter().collect(),
        probed_domains: acc.domains,
        registrar_items: acc.registrar_items,
        dns_zones: acc.dns_zones,
        marketplace_items: acc.marketplace_items,
    })
}

#[expect(clippy::too_many_arguments, reason = "internal role probe helper")]
async fn probe_registrar_role(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    connection_id: &str,
    conn_digest: &str,
    secret: &ProviderSecret,
    binding: Option<&ProviderStoredCredentialBinding>,
    acc: &mut ProbeAccum,
) -> Result<(), ProviderRuntimeError> {
    let Some(reg_adapter) = registry.registrar_inventory(platform) else {
        return Ok(());
    };
    let adm = match host.admit_provider_execution(
        admission,
        platform,
        ProviderExecution::RegistrarObserve,
        &[ProviderRole::Registrar],
        binding.cloned(),
    ) {
        Ok(adm) => adm,
        Err(err) => {
            acc.note_error(ProviderRuntimeError::from_host(err));
            return Ok(());
        }
    };
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: binding,
        connection_id,
        connection_digest: conn_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match reg_adapter
        .scan_registrations(ctx, secret, &mut *guard)
        .await
    {
        Ok(items) => {
            for item in &items {
                acc.domains.insert(item.domain.clone());
            }
            acc.roles.insert("registrar".to_owned());
            acc.caps
                .insert(format!("{}:registrar:observe", platform.kind()));
            if registry.registrar_nameserver(platform).is_some() {
                acc.caps
                    .insert(format!("{}:registrar:write", platform.kind()));
            }
            // Only infer registrar-coupled DNS when the platform has no standalone zone inventory (e.g., Porkbun).
            if registry.dns_zone_inventory(platform).is_none()
                && registry.dns_record_read(platform).is_some()
                && host
                    .admit_provider_execution(
                        admission,
                        platform,
                        ProviderExecution::DnsObserve,
                        &[ProviderRole::Dns],
                        binding.cloned(),
                    )
                    .is_ok()
            {
                acc.roles.insert("dns".to_owned());
                acc.caps.insert(format!("{}:dns:observe", platform.kind()));
                if registry.dns_verification_txt(platform).is_some()
                    && host
                        .admit_provider_execution(
                            admission,
                            platform,
                            ProviderExecution::DnsVerificationTxtWrite,
                            &[ProviderRole::Dns],
                            binding.cloned(),
                        )
                        .is_ok()
                {
                    acc.caps.insert(format!("{}:dns:write", platform.kind()));
                }
            }
            acc.registrar_items = Some(items);
        }
        Err(AdapterError::AuthorityStale) => return Err(ProviderRuntimeError::AuthorityStale),
        Err(AdapterError::AuthenticationRequired) => acc.note_auth_failed(),
        Err(err) => acc.note_error(ProviderRuntimeError::from_adapter(err)),
    }
    Ok(())
}

#[expect(clippy::too_many_arguments, reason = "internal role probe helper")]
async fn probe_dns_role(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    connection_id: &str,
    conn_digest: &str,
    secret: &ProviderSecret,
    binding: Option<&ProviderStoredCredentialBinding>,
    acc: &mut ProbeAccum,
) -> Result<(), ProviderRuntimeError> {
    let Some(dns_adapter) = registry.dns_zone_inventory(platform) else {
        return Ok(());
    };
    let adm = match host.admit_provider_execution(
        admission,
        platform,
        ProviderExecution::DnsObserve,
        &[ProviderRole::Dns],
        binding.cloned(),
    ) {
        Ok(adm) => adm,
        Err(err) => {
            acc.note_error(ProviderRuntimeError::from_host(err));
            return Ok(());
        }
    };
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: binding,
        connection_id,
        connection_digest: conn_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match dns_adapter.scan_zones(ctx, secret, &mut *guard).await {
        Ok(zones) => {
            for z in &zones {
                acc.domains.insert(z.domain.clone());
            }
            acc.roles.insert("dns".to_owned());
            acc.caps.insert(format!("{}:dns:observe", platform.kind()));
            let can_write_dns = (registry.dns_zone_provision(platform).is_some()
                && host
                    .admit_provider_execution(
                        admission,
                        platform,
                        ProviderExecution::DnsZoneProvision,
                        &[ProviderRole::Dns],
                        binding.cloned(),
                    )
                    .is_ok())
                || (registry.dns_verification_txt(platform).is_some()
                    && host
                        .admit_provider_execution(
                            admission,
                            platform,
                            ProviderExecution::DnsVerificationTxtWrite,
                            &[ProviderRole::Dns],
                            binding.cloned(),
                        )
                        .is_ok());
            if can_write_dns {
                acc.caps.insert(format!("{}:dns:write", platform.kind()));
            }
            acc.dns_zones = Some(zones);
        }
        Err(AdapterError::AuthorityStale) => return Err(ProviderRuntimeError::AuthorityStale),
        Err(AdapterError::AuthenticationRequired) => acc.note_auth_failed(),
        Err(err) => acc.note_error(ProviderRuntimeError::from_adapter(err)),
    }
    Ok(())
}

#[expect(clippy::too_many_arguments, reason = "internal role probe helper")]
async fn probe_marketplace_role(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    connection_id: &str,
    conn_digest: &str,
    secret: &ProviderSecret,
    binding: Option<&ProviderStoredCredentialBinding>,
    acc: &mut ProbeAccum,
) -> Result<(), ProviderRuntimeError> {
    let Some(mkt_adapter) = registry.marketplace_inventory(platform) else {
        return Ok(());
    };
    let adm = match host.admit_provider_execution(
        admission,
        platform,
        ProviderExecution::MarketplaceObserve,
        &[ProviderRole::Marketplace],
        binding.cloned(),
    ) {
        Ok(adm) => adm,
        Err(err) => {
            acc.note_error(ProviderRuntimeError::from_host(err));
            return Ok(());
        }
    };
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: binding,
        connection_id,
        connection_digest: conn_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match mkt_adapter.scan_listings(ctx, secret, &mut *guard).await {
        Ok(listings) => {
            for l in &listings {
                acc.domains.insert(l.domain.clone());
            }
            acc.roles.insert("marketplace".to_owned());
            acc.caps
                .insert(format!("{}:marketplace:observe", platform.kind()));
            if registry.marketplace_write(platform).is_some() {
                acc.caps
                    .insert(format!("{}:marketplace:write", platform.kind()));
            }
            acc.marketplace_items = Some(listings);
        }
        Err(AdapterError::AuthorityStale) => return Err(ProviderRuntimeError::AuthorityStale),
        Err(AdapterError::AuthenticationRequired) => acc.note_auth_failed(),
        Err(err) => acc.note_error(ProviderRuntimeError::from_adapter(err)),
    }
    Ok(())
}

fn commit_probe_scans(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    record: &ProviderConnectionRecord,
    account_scope_digest: &str,
    probe: ProbeOutcome,
) -> Result<(), ProviderRuntimeError> {
    let scope = (!account_scope_digest.is_empty()).then(|| account_scope_digest.to_owned());
    if let Some(items) = probe.registrar_items {
        host.record_provider_role_scan(
            admission,
            DesktopProviderRoleScanRequest {
                connection_id: record.connection_id.clone(),
                account_scope_digest: scope.clone(),
                payload: RoleScanPayload::Registrar(items),
            },
        )
        .map_err(ProviderRuntimeError::from_host)?;
    }
    if let Some(zones) = probe.dns_zones {
        host.record_provider_role_scan(
            admission,
            DesktopProviderRoleScanRequest {
                connection_id: record.connection_id.clone(),
                account_scope_digest: scope.clone(),
                payload: RoleScanPayload::Dns(zones),
            },
        )
        .map_err(ProviderRuntimeError::from_host)?;
    }
    if let Some(listings) = probe.marketplace_items {
        host.record_provider_role_scan(
            admission,
            DesktopProviderRoleScanRequest {
                connection_id: record.connection_id.clone(),
                account_scope_digest: scope,
                payload: RoleScanPayload::Marketplace(listings),
            },
        )
        .map_err(ProviderRuntimeError::from_host)?;
    }
    Ok(())
}
