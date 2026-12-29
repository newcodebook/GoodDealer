//! Stage 4: One-click Switch DNS Provider (`biteyou.com`: Spaceship Registrar -> Cloudflare DNS)
//! with safe record migration, Spaceship >=65s NS polling + `DoH` + ADR-0033 succession verification,
//! followed by guaranteed baseline restoration (restores original Spaceship NS and removes any
//! newly provisioned Cloudflare zone) plus Cloud sync/evidence postcondition checks.

use std::time::{Duration, Instant};

use gooddealer_local_storage::{
    DnsSwitchTargetSpec, ProviderConnectionRecord, ProviderExecution, ProviderPlatform,
    WorkflowIntentSpec,
};
use gooddealer_secure_host_core::{AdapterContext, AdapterRegistry, ProviderSecret};
use serde_json::Value;

use super::{
    LiveHarness, approve_workflow, assert_write_allowed, check_sync_postcondition, flush_stdout,
    poll_workflow_settled, preview_workflow, read_dns_health_json, refresh_platform,
};
use crate::{
    native_cloud_runtime::NativeCloudCancelFence,
    provider_runtime::{
        admit_record_execution, binding_from_record, connections::load_secret_for_record,
        make_adapter_guard, sha256_hex,
    },
};

const DOMAIN: &str = "biteyou.com";
const SPACESHIP_POLL_SPACING_SECS: u64 = 65;

fn normalize_nameservers(values: &[String]) -> Vec<String> {
    let mut ns: Vec<String> = values
        .iter()
        .map(|v| v.trim().trim_end_matches('.').to_ascii_lowercase())
        .filter(|v| !v.is_empty())
        .collect();
    ns.sort();
    ns.dedup();
    ns
}

fn find_active_connection<'a>(
    conns: &'a [ProviderConnectionRecord],
    platform: &str,
    required_role: &str,
) -> Result<&'a ProviderConnectionRecord, String> {
    conns
        .iter()
        .find(|c| {
            c.platform == platform
                && c.lifecycle_status == "active"
                && c.roles.iter().any(|r| r == required_role)
        })
        .ok_or_else(|| format!("missing active {platform} connection with role {required_role}"))
}

async fn read_spaceship_ns(
    h: &LiveHarness,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    sh_conn: &ProviderConnectionRecord,
    sh_secret: &ProviderSecret,
) -> Result<Vec<String>, String> {
    let reg_ns = registry
        .registrar_nameserver(ProviderPlatform::Spaceship)
        .ok_or("Spaceship RegistrarNameserverAdapter unavailable")?;
    let admission = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    let adm = admit_record_execution(
        &h.host,
        &admission,
        sh_conn,
        ProviderExecution::RegistrarNameserverRead,
    )
    .map_err(|e| format!("admit Spaceship read failed: {e:?}"))?;
    let binding =
        binding_from_record(sh_conn).map_err(|e| format!("Spaceship binding failed: {e:?}"))?;
    let digest = sha256_hex(sh_conn.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &sh_conn.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(&h.host, &admission, cancel);
    let ns = reg_ns
        .read_nameservers(ctx, sh_secret, DOMAIN, &mut *guard)
        .await
        .map_err(|e| format!("Spaceship read_nameservers({DOMAIN}) failed: {e}"))?;
    Ok(normalize_nameservers(&ns))
}

async fn write_spaceship_ns(
    h: &LiveHarness,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    sh_conn: &ProviderConnectionRecord,
    sh_secret: &ProviderSecret,
    nameservers: &[String],
) -> Result<bool, String> {
    let reg_ns = registry
        .registrar_nameserver(ProviderPlatform::Spaceship)
        .ok_or("Spaceship RegistrarNameserverAdapter unavailable")?;
    let admission = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    let adm = admit_record_execution(
        &h.host,
        &admission,
        sh_conn,
        ProviderExecution::RegistrarNameserverWrite,
    )
    .map_err(|e| format!("admit Spaceship write failed: {e:?}"))?;
    let binding =
        binding_from_record(sh_conn).map_err(|e| format!("Spaceship binding failed: {e:?}"))?;
    let digest = sha256_hex(sh_conn.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &sh_conn.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(&h.host, &admission, cancel);
    let receipt = reg_ns
        .update_nameservers(ctx, sh_secret, DOMAIN, nameservers, &mut *guard)
        .await
        .map_err(|e| format!("Spaceship update_nameservers({DOMAIN}) failed: {e}"))?;
    Ok(receipt.reconcile_required)
}

async fn find_cloudflare_zone_id(
    h: &LiveHarness,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    cf_conn: &ProviderConnectionRecord,
    cf_secret: &ProviderSecret,
) -> Result<Option<String>, String> {
    let prov = registry
        .dns_zone_provision(ProviderPlatform::Cloudflare)
        .ok_or("Cloudflare DnsZoneProvisionAdapter unavailable")?;
    let admission = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    let adm = admit_record_execution(&h.host, &admission, cf_conn, ProviderExecution::DnsObserve)
        .map_err(|e| format!("admit Cloudflare observe failed: {e:?}"))?;
    let binding =
        binding_from_record(cf_conn).map_err(|e| format!("Cloudflare binding failed: {e:?}"))?;
    let digest = sha256_hex(cf_conn.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &cf_conn.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(&h.host, &admission, cancel);
    let zone = prov
        .observe_zone_activation(ctx, cf_secret, DOMAIN, None, &mut *guard)
        .await
        .map_err(|e| format!("Cloudflare observe_zone_activation({DOMAIN}) failed: {e}"))?;
    Ok(zone.and_then(|item| item.external_zone_id))
}

async fn delete_cloudflare_zone(
    h: &LiveHarness,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    cf_conn: &ProviderConnectionRecord,
    cf_secret: &ProviderSecret,
    zone_id: &str,
) -> Result<(), String> {
    let prov = registry
        .dns_zone_provision(ProviderPlatform::Cloudflare)
        .ok_or("Cloudflare DnsZoneProvisionAdapter unavailable")?;
    let admission = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    let adm = admit_record_execution(
        &h.host,
        &admission,
        cf_conn,
        ProviderExecution::DnsZoneDelete,
    )
    .map_err(|e| format!("admit Cloudflare delete_zone failed: {e:?}"))?;
    let binding =
        binding_from_record(cf_conn).map_err(|e| format!("Cloudflare binding failed: {e:?}"))?;
    let digest = sha256_hex(cf_conn.connection_id.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: Some(&binding),
        connection_id: &cf_conn.connection_id,
        connection_digest: &digest,
    };
    let mut guard = make_adapter_guard(&h.host, &admission, cancel);
    prov.delete_zone(ctx, cf_secret, zone_id, &mut *guard)
        .await
        .map_err(|e| format!("Cloudflare delete_zone({zone_id}) failed: {e}"))
}

async fn execute_dns_switch_workflow(h: &LiveHarness, cf_label: &str) -> Result<(), String> {
    let intent = WorkflowIntentSpec::SwitchDnsProvider {
        targets: vec![DnsSwitchTargetSpec {
            entity_id: DOMAIN.to_owned(),
            target_dns_platform: "cloudflare".to_owned(),
            target_connection_label: Some(cf_label.to_owned()),
            migrate_observed_records: true,
        }],
    };
    let preview = preview_workflow(h, &intent)?;
    if preview.workflow_risk_level != "high" {
        return Err(format!(
            "expected high risk for DNS switch, got {}",
            preview.workflow_risk_level
        ));
    }
    let step_kinds: Vec<&str> = preview.steps.iter().map(|s| s.step_kind.as_str()).collect();
    for required in [
        "dns_zone_provision",
        "registrar_nameserver_update",
        "dns_zone_reconcile_and_succeed",
    ] {
        if !step_kinds.contains(&required) {
            return Err(format!(
                "switch workflow missing required step {required}: {step_kinds:?}"
            ));
        }
    }
    println!(
        "[STAGE4] previewed plan={} steps={step_kinds:?}",
        preview.plan_id
    );
    flush_stdout();

    approve_workflow(h, &preview, true)?;
    let settled = poll_workflow_settled(h, &preview.plan_id, 600).await?;
    println!(
        "[STAGE4] workflow settled phase={} steps={}",
        settled.plan_phase,
        settled.steps.len()
    );
    verify_dns_health_cloudflare_verified(h)?;
    Ok(())
}

fn verify_dns_health_cloudflare_verified(h: &LiveHarness) -> Result<(), String> {
    let dns = read_dns_health_json(h, DOMAIN, 10)?;
    let row = dns["window"]["rows"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["entityId"].as_str() == Some(DOMAIN)))
        .ok_or_else(|| format!("{DOMAIN} missing from dnsHealth after switch"))?;
    let provider = row["zoneBinding"]["providerKind"].as_str();
    let status = row["zoneBinding"]["validationStatus"].as_str();
    if provider != Some("cloudflare") || status != Some("verified") {
        return Err(format!(
            "{DOMAIN} expected verified Cloudflare binding, got provider={provider:?} status={status:?} row={row}"
        ));
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "restores registrar nameservers, temporary Cloudflare zone, and local scans"
)]
async fn restore_baseline(
    h: &LiveHarness,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    sh_conn: &ProviderConnectionRecord,
    sh_secret: &ProviderSecret,
    cf_conn: &ProviderConnectionRecord,
    cf_secret: &ProviderSecret,
    original_ns: &[String],
    had_existing_cf_zone: bool,
) -> Result<(), String> {
    let current_ns = read_spaceship_ns(h, registry, cancel, sh_conn, sh_secret).await?;
    if current_ns != original_ns {
        println!("[STAGE4][RESTORE] restoring Spaceship NS -> {original_ns:?}");
        flush_stdout();
        let wait_started = Instant::now();
        let reconcile =
            write_spaceship_ns(h, registry, cancel, sh_conn, sh_secret, original_ns).await?;
        if reconcile {
            let deadline = wait_started + Duration::from_secs(300);
            loop {
                tokio::time::sleep(Duration::from_secs(SPACESHIP_POLL_SPACING_SECS)).await;
                let observed = read_spaceship_ns(h, registry, cancel, sh_conn, sh_secret).await?;
                if observed == original_ns {
                    break;
                }
                if Instant::now() >= deadline {
                    return Err(format!(
                        "timed out restoring {DOMAIN} NS to {original_ns:?}; last observed={observed:?}"
                    ));
                }
            }
        }
    }

    if !had_existing_cf_zone
        && let Some(zone_id) =
            find_cloudflare_zone_id(h, registry, cancel, cf_conn, cf_secret).await?
    {
        println!("[STAGE4][RESTORE] removing temporary Cloudflare zone {zone_id}");
        flush_stdout();
        delete_cloudflare_zone(h, registry, cancel, cf_conn, cf_secret, &zone_id).await?;
    }

    let _ = refresh_platform(h, "cloudflare").await?;
    let _ = refresh_platform(h, "spaceship").await?;
    Ok(())
}

pub(crate) async fn run(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let conns = h
        .host
        .list_provider_connections()
        .map_err(|e| format!("list_provider_connections failed: {e:?}"))?;
    let sh_conn = find_active_connection(&conns, "spaceship", "registrar")?;
    let cf_conn = find_active_connection(&conns, "cloudflare", "dns")?;

    let registry = AdapterRegistry::production()
        .map_err(|e| format!("AdapterRegistry::production failed: {e}"))?;
    let cancel = NativeCloudCancelFence::default();
    let adm = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    let sh_secret = load_secret_for_record(&h.host, &adm, &cancel, sh_conn)
        .map_err(|e| format!("load Spaceship secret failed: {e:?}"))?;
    let cf_secret = load_secret_for_record(&h.host, &adm, &cancel, cf_conn)
        .map_err(|e| format!("load Cloudflare secret failed: {e:?}"))?;

    let original_ns = read_spaceship_ns(h, &registry, &cancel, sh_conn, &sh_secret).await?;
    if original_ns.is_empty()
        || original_ns
            .iter()
            .any(|ns| ns.ends_with(".ns.cloudflare.com"))
    {
        return Err(format!(
            "{DOMAIN} baseline NS invalid or already on Cloudflare: {original_ns:?}"
        ));
    }
    let had_existing_cf_zone = find_cloudflare_zone_id(h, &registry, &cancel, cf_conn, &cf_secret)
        .await?
        .is_some();
    println!("[STAGE4] baseline ns={original_ns:?} had_existing_cf_zone={had_existing_cf_zone}");
    flush_stdout();

    let switch_res = execute_dns_switch_workflow(h, &cf_conn.display_label).await;
    let restore_res = restore_baseline(
        h,
        &registry,
        &cancel,
        sh_conn,
        &sh_secret,
        cf_conn,
        &cf_secret,
        &original_ns,
        had_existing_cf_zone,
    )
    .await;
    switch_res?;
    restore_res?;

    let sync: Value = check_sync_postcondition(h, "stage4", 60).await?;
    println!(
        "[STAGE4] ALL CHECKS PASSED pendingMutations={}",
        sync["pendingMutationCount"]
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::normalize_nameservers;

    #[test]
    fn normalizes_sorts_and_dedups_nameservers() {
        let input = vec![
            "NS2.SPACESHIP.NET.".to_owned(),
            " ns1.spaceship.net ".to_owned(),
            "ns1.spaceship.net".to_owned(),
        ];
        assert_eq!(
            normalize_nameservers(&input),
            vec!["ns1.spaceship.net", "ns2.spaceship.net"]
        );
    }
}
