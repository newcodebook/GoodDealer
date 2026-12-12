//! Stage 1: 6-platform live permissions & refreshes, baselines, 5-registrar renewals,
//! multi-source DNS/Porkbun ADR-0033 readback, and Cloud Sync outbox drain & revert.

use super::{
    LiveHarness, active_ids, assert_write_allowed, from_json, gen_uuid_v4, read_detail_json,
    read_dns_health_json, submit_and_wait, to_json, today_utc_bounds,
    wait_execution_evidence_drained, wait_sync_drained,
};
use crate::{native_cloud_runtime::NativeCloudCoordinator, provider_lane::ProviderOperation};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Duration};

pub(crate) async fn run(h: &LiveHarness) -> Result<(), String> {
    println!("\n[STAGE1] === 1. Workspace, Lease & Storage Integrity ===");
    print_workspace_header(h)?;

    println!("\n[STAGE1] === 2. Live Refresh Across All 6 Connected Platforms ===");
    let refresh_failures = refresh_all_six_platforms(h).await;

    println!("\n[STAGE1] === 3. Asset Library, Sales Desk & Domain Baselines ===");
    print_portfolio_and_sales(h)?;

    println!("\n[STAGE1] === 4. 5-Registrar Renewals & Multi-Source DNS / Porkbun ===");
    verify_renewals_and_dns(h).await?;

    println!("\n[STAGE1] === 5. Cloud Sync Outbox Drain & Clean Revert (aie.cc) ===");
    verify_sync_outbox_roundtrip(h).await?;

    println!("\n[STAGE1] === 6. Multi-Domain Batch Pricing Rule Preview (Preview-Only) ===");
    verify_batch_pricing_rule_preview(h)?;

    if !refresh_failures.is_empty() {
        return Err(format!("platform refresh failures: {}", refresh_failures.join(" | ")));
    }

    println!("\n[STAGE1] ALL CHECKS PASSED");
    Ok(())
}

fn print_workspace_header(h: &LiveHarness) -> Result<(), String> {
    let business = to_json(&h.host.business_status())?;
    let lease = to_json(
        &h.host
            .device_lease()
            .map_err(|err| format!("device_lease failed: {err:?}"))?,
    )?;
    let sync = to_json(
        &h.host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot failed: {err:?}"))?,
    )?;
    let settings = to_json(
        &h.host
            .read_settings()
            .map_err(|err| format!("read_settings failed: {err:?}"))?,
    )?;
    let cf_retire = h
        .host
        .read_cloudflare_retirement_candidates()
        .map_err(|err| format!("read_cloudflare_retirement_candidates failed: {err:?}"))?;
    let backup = to_json(&h.host.backup_status())?;
    println!(
        "[STAGE1] business_state={} readGen={} leaseEpoch={} serverRev={} pendingMutations={}",
        business["state"],
        business["readGeneration"],
        lease["leaseEpoch"],
        sync["appliedThroughServerRevision"],
        sync["pendingMutationCount"],
    );
    println!(
        "[STAGE1] storageIntegrity={} cfLegacyCandidates={} backupAuthority={} exportAdmission={}",
        settings["storageIntegrity"],
        cf_retire.len(),
        backup["authority"],
        backup["exportAdmission"]
    );
    match h.host.portable_backup(
        br#"{"schemaVersion":1,"intent":{"action":"create","locale":"en-US","path":"/tmp/forbidden.gdbk"}}"#,
    ) {
        Err(gooddealer_local_storage::DesktopBackupError::OperationRejected) => {
            println!("[STAGE1][GDBK_IPC_GUARD] caller-supplied path rejected with DesktopBackupError::OperationRejected");
        }
        other => {
            return Err(format!(
                "expected portable_backup caller-path rejection OperationRejected, got {other:?}"
            ));
        }
    }
    Ok(())
}

fn check_confirmed(label: &str, ms: u128, out: &str) -> Result<(), String> {
    if out.ends_with(":confirmed") {
        Ok(())
    } else {
        Err(format!("{label} returned non-confirmed outcome {out} after {ms}ms"))
    }
}

async fn refresh_all_six_platforms(h: &LiveHarness) -> Vec<String> {
    let mut failures = Vec::new();
    for (name, outcome) in [
        ("Cloudflare", refresh_cloudflare(h).await),
        ("Spaceship+SellerHub", refresh_spaceship_and_sellerhub(h).await),
        ("Afternic", refresh_afternic(h).await),
        ("GoDaddy", refresh_godaddy(h).await),
        ("Porkbun", refresh_porkbun(h).await),
        ("Aliyun", refresh_aliyun(h).await),
    ] {
        if let Err(err) = outcome {
            eprintln!("[STAGE1][{name}][ERROR] {err}");
            failures.push(format!("{name}: {err}"));
        }
    }
    failures
}

async fn refresh_cloudflare(h: &LiveHarness) -> Result<(), String> {
    let st = to_json(
        &h.host
            .read_cloudflare_registrar_account_status()
            .map_err(|err| format!("cf status failed: {err:?}"))?,
    )?;
    let conns = st["connections"].as_array().cloned().unwrap_or_default();
    let active: Vec<Value> = conns
        .into_iter()
        .filter(|r| r["state"].as_str() == Some("active"))
        .collect();
    if active.is_empty() {
        return Err("no active unified Cloudflare account connection found".to_owned());
    }
    let mut cf_failures = Vec::new();
    for row in &active {
        let cid = row["connectionId"].as_str().unwrap_or_default().to_owned();
        let label = row["displayLabel"].as_str().unwrap_or("?");
        let has_reg = row["hasRegistrar"].as_bool().unwrap_or(false);
        let has_dns = row["hasDns"].as_bool().unwrap_or(false);
        println!("[STAGE1][Cloudflare] conn={label} hasRegistrar={has_reg} hasDns={has_dns}");
        if has_reg {
            let cid_c = cid.clone();
            let (mut ms, mut out) = submit_and_wait(
                h,
                "cf-registrar-refresh",
                NativeCloudCoordinator::cloudflare_registrar_account_status,
                "cloudflare_registrar_account_",
                90,
                || h.cloud.submit_cloudflare_registrar_account_refresh(&h.host, &cid_c),
            )
            .await?;
            println!("[STAGE1][Cloudflare:Registrar] attempt=1 ms={ms} op={out}");
            if out.ends_with(":unreachable") {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let cid_retry = cid.clone();
                (ms, out) = submit_and_wait(
                    h,
                    "cf-registrar-refresh-retry",
                    NativeCloudCoordinator::cloudflare_registrar_account_status,
                    "cloudflare_registrar_account_",
                    90,
                    || h.cloud.submit_cloudflare_registrar_account_refresh(&h.host, &cid_retry),
                )
                .await?;
                println!("[STAGE1][Cloudflare:Registrar] attempt=2 ms={ms} op={out}");
            }
            let after = to_json(&h.host.read_cloudflare_registrar_account_status().unwrap())?;
            println!("[STAGE1][Cloudflare:Registrar] ms={ms} op={out} conns={}", after["connections"]);
            if let Err(err) = check_confirmed("Cloudflare:Registrar", ms, &out) {
                cf_failures.push(err);
            }
        }
        if has_dns {
            let cid_c = cid.clone();
            let (ms, out) = submit_and_wait(
                h,
                "cf-dns-refresh",
                NativeCloudCoordinator::cloudflare_registrar_account_status,
                "cloudflare_registrar_account_",
                180,
                || h.cloud.submit_cloudflare_account_dns_refresh(&h.host, &cid_c),
            )
            .await?;
            let after = to_json(&h.host.read_cloudflare_registrar_account_status().unwrap())?;
            println!("[STAGE1][Cloudflare:DNS] ms={ms} op={out} conns={}", after["connections"]);
            if let Err(err) = check_confirmed("Cloudflare:DNS", ms, &out) {
                cf_failures.push(err);
            }
        }
    }
    if cf_failures.is_empty() {
        Ok(())
    } else {
        Err(cf_failures.join("; "))
    }
}

async fn refresh_spaceship_and_sellerhub(h: &LiveHarness) -> Result<(), String> {
    let sp = to_json(
        &h.host
            .read_spaceship_registrar_status()
            .map_err(|err| format!("spaceship status failed: {err:?}"))?,
    )?;
    for (cid, label) in active_ids(sp["connections"].as_array()) {
        let (ms, out) = submit_and_wait(
            h,
            "spaceship-refresh",
            NativeCloudCoordinator::spaceship_provider_status,
            "spaceship_",
            90,
            || h.cloud.submit_spaceship_inventory_refresh(&h.host, &cid),
        )
        .await?;
        let after = to_json(&h.host.read_spaceship_registrar_status().unwrap())?;
        println!("[STAGE1][Spaceship:Registrar] label={label} ms={ms} op={out} conns={}", after["connections"]);
        check_confirmed("Spaceship:Registrar", ms, &out)?;
    }
    let sh = to_json(
        &h.host
            .read_sellerhub_status()
            .map_err(|err| format!("sellerhub status failed: {err:?}"))?,
    )?;
    let sh_active = active_ids(sh["connections"].as_array());
    if sh_active.is_empty() {
        return Err("no active SellerHub connection found".to_owned());
    }
    for (cid, label) in sh_active {
        let (ms, out) = submit_and_wait(
            h,
            "sellerhub-refresh",
            NativeCloudCoordinator::sellerhub_provider_status,
            "sellerhub_",
            90,
            || h.cloud.submit_sellerhub_inventory_refresh(&h.host, &cid),
        )
        .await?;
        let after = to_json(&h.host.read_sellerhub_status().unwrap())?;
        println!("[STAGE1][Spaceship:SellerHub] label={label} ms={ms} op={out} conns={}", after["connections"]);
        check_confirmed("Spaceship:SellerHub", ms, &out)?;
    }
    Ok(())
}

async fn refresh_afternic(h: &LiveHarness) -> Result<(), String> {
    let af = to_json(
        &h.host
            .read_afternic_connections()
            .map_err(|err| format!("afternic status failed: {err:?}"))?,
    )?;
    let af_active = active_ids(af["connections"].as_array());
    if af_active.is_empty() {
        return Err("no active Afternic connection found".to_owned());
    }
    for (cid, label) in af_active {
        let (ms, out) = submit_and_wait(
            h,
            "afternic-refresh",
            NativeCloudCoordinator::afternic_provider_status,
            "afternic_",
            90,
            || {
                h.cloud.submit_provider(&ProviderOperation::AfternicRefresh {
                    connection_id: cid.clone(),
                })
            },
        )
        .await?;
        let after = to_json(&h.host.read_afternic_connections().unwrap())?;
        println!("[STAGE1][Afternic] label={label} ms={ms} op={out} conns={}", after["connections"]);
        check_confirmed("Afternic", ms, &out)?;
    }
    Ok(())
}

async fn refresh_godaddy(h: &LiveHarness) -> Result<(), String> {
    let gd = to_json(
        &h.host
            .read_godaddy_registrar_status()
            .map_err(|err| format!("godaddy status failed: {err:?}"))?,
    )?;
    let gd_active = active_ids(gd["connections"].as_array());
    if gd_active.is_empty() {
        return Err("no active GoDaddy connection found".to_owned());
    }
    for (cid, label) in gd_active {
        let (ms, out) = submit_and_wait(
            h,
            "godaddy-refresh",
            NativeCloudCoordinator::godaddy_provider_status,
            "godaddy_",
            90,
            || h.cloud.submit_godaddy_inventory_refresh(&h.host, &cid),
        )
        .await?;
        let after = to_json(&h.host.read_godaddy_registrar_status().unwrap())?;
        println!("[STAGE1][GoDaddy] label={label} ms={ms} op={out} conns={}", after["connections"]);
        check_confirmed("GoDaddy", ms, &out)?;
    }
    Ok(())
}

async fn refresh_porkbun(h: &LiveHarness) -> Result<(), String> {
    let pb = to_json(
        &h.host
            .read_porkbun_registrar_status()
            .map_err(|err| format!("porkbun status failed: {err:?}"))?,
    )?;
    let pb_active = active_ids(pb["connections"].as_array());
    if pb_active.is_empty() {
        return Err("no active Porkbun connection found".to_owned());
    }
    for (cid, label) in pb_active {
        let (ms, out) = submit_and_wait(
            h,
            "porkbun-refresh",
            NativeCloudCoordinator::porkbun_provider_status,
            "porkbun_",
            90,
            || h.cloud.submit_porkbun_inventory_refresh(&h.host, &cid),
        )
        .await?;
        let after = to_json(&h.host.read_porkbun_registrar_status().unwrap())?;
        println!("[STAGE1][Porkbun] label={label} ms={ms} op={out} conns={}", after["connections"]);
        check_confirmed("Porkbun", ms, &out)?;
    }
    Ok(())
}

async fn refresh_aliyun(h: &LiveHarness) -> Result<(), String> {
    let al = to_json(
        &h.host
            .read_aliyun_registrar_status()
            .map_err(|err| format!("aliyun status failed: {err:?}"))?,
    )?;
    let al_active = active_ids(al["connections"].as_array());
    if al_active.is_empty() {
        return Err("no active Aliyun connection found".to_owned());
    }
    for (cid, label) in al_active {
        let (ms, out) = submit_and_wait(
            h,
            "aliyun-refresh",
            NativeCloudCoordinator::aliyun_provider_status,
            "aliyun_",
            90,
            || h.cloud.submit_aliyun_inventory_refresh(&h.host, &cid),
        )
        .await?;
        let after = to_json(&h.host.read_aliyun_registrar_status().unwrap())?;
        println!("[STAGE1][Aliyun] label={label} ms={ms} op={out} conns={}", after["connections"]);
        check_confirmed("Aliyun", ms, &out)?;
    }
    Ok(())
}

fn print_portfolio_and_sales(h: &LiveHarness) -> Result<(), String> {
    let lib = to_json(
        &h.host
            .read_asset_library(from_json(json!({ "startIndex": 0, "size": 50, "query": "" }))?)
            .map_err(|err| format!("read_asset_library failed: {err:?}"))?,
    )?;
    let sales = to_json(
        &h.host
            .read_sales(from_json(json!({ "startIndex": 0, "size": 200 }))?)
            .map_err(|err| format!("read_sales failed: {err:?}"))?,
    )?;
    let conflicts = to_json(
        &h.host
            .read_conflict_center()
            .map_err(|err| format!("read_conflict_center failed: {err:?}"))?,
    )?;
    let manual = to_json(
        &h.host
            .read_manual_tasks(from_json(json!({ "startIndex": 0, "size": 50 }))?)
            .map_err(|err| format!("read_manual_tasks failed: {err:?}"))?,
    )?;
    println!(
        "[STAGE1] portfolio totalRows={} listingCount={} expiringSoon={} conflicts={} salesTotal={} manualTasks={}",
        lib["totalRows"],
        lib["listingCount"],
        lib["expiringWithin60Days"],
        conflicts["conflicts"].as_array().map_or(0, Vec::len),
        sales["totalRows"],
        manual["totalRows"]
    );
    for domain in ["aie.cc", "biteyou.com"] {
        let detail = read_detail_json(h, domain)?;
        println!(
            "[STAGE1][BASELINE:{domain}] registrar={} regOn={} expOn={} autoRenew={} lock={} targetPrice={} markets={}",
            detail["asset"]["registrar"],
            detail["asset"]["registeredOn"],
            detail["asset"]["expiresOn"],
            detail["asset"]["autoRenew"],
            detail["asset"]["registrarLock"],
            detail["asset"]["targetPrice"],
            detail["marketListings"]
        );
    }
    Ok(())
}

type RegistrarScanSummary = (BTreeMap<String, usize>, Option<String>, Vec<String>);

fn scan_library_registrars(h: &LiveHarness) -> Result<RegistrarScanSummary, String> {
    let mut lib_by_registrar: BTreeMap<String, usize> = BTreeMap::new();
    let mut porkbun_sample: Option<String> = None;
    let mut unknown_sample: Vec<String> = Vec::new();
    let mut lib_idx = 0u32;
    loop {
        let lib = to_json(
            &h.host
                .read_asset_library(from_json(json!({ "startIndex": lib_idx, "size": 200, "query": "" }))?)
                .map_err(|err| format!("read_asset_library(registrar scan) failed: {err:?}"))?,
        )?;
        let rows = lib["window"]["rows"].as_array().cloned().unwrap_or_default();
        let count = rows.len();
        for row in &rows {
            let reg = row["registrar"].as_str().unwrap_or("unknown").to_owned();
            if reg.eq_ignore_ascii_case("porkbun") && porkbun_sample.is_none() {
                porkbun_sample = row["domain"].as_str().map(str::to_owned);
            } else if reg == "unknown"
                && unknown_sample.len() < 10
                && let Some(domain) = row["domain"].as_str()
            {
                unknown_sample.push(domain.to_owned());
            }
            *lib_by_registrar.entry(reg).or_insert(0) += 1;
        }
        lib_idx += u32::try_from(count).unwrap_or(0);
        let total = lib["totalRows"].as_u64().unwrap_or(0);
        if u64::from(lib_idx) >= total || count == 0 {
            break;
        }
    }
    Ok((lib_by_registrar, porkbun_sample, unknown_sample))
}

async fn verify_renewals_and_dns(h: &LiveHarness) -> Result<(), String> {
    let mut reg_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut renewal_rows = Vec::new();
    let mut start_idx = 0u32;
    loop {
        let renewals = to_json(
            &h.host
                .read_renewals(from_json(json!({ "startIndex": start_idx, "size": 200 }))?)
                .map_err(|err| format!("read_renewals failed: {err:?}"))?,
        )?;
        let rows = renewals["window"]["rows"].as_array().cloned().unwrap_or_default();
        let count = rows.len();
        for row in &rows {
            let reg = row["registrarName"].as_str().unwrap_or("unknown").to_owned();
            *reg_counts.entry(reg).or_insert(0) += 1;
        }
        renewal_rows.extend(rows);
        start_idx += u32::try_from(count).unwrap_or(0);
        let total = renewals["totalRows"].as_u64().unwrap_or(0);
        if u64::from(start_idx) >= total || count == 0 {
            break;
        }
    }
    println!("[STAGE1] renewals_by_registrar={reg_counts:?} renewals_rows={}", Value::Array(renewal_rows));

    let (lib_by_registrar, porkbun_sample, _) = scan_library_registrars(h)?;
    println!("[STAGE1] library_by_registrar={lib_by_registrar:?} porkbun_sample={porkbun_sample:?}");

    let dns_all = read_dns_health_json(h, "", 50)?;
    println!(
        "[STAGE1] dnsHealth assets={} observed={} warnings={} delegationIssues={}",
        dns_all["assetCount"],
        dns_all["observedCount"],
        dns_all["warningCount"],
        dns_all["delegationIssueCount"]
    );
    for domain in ["aie.cc", "biteyou.com"] {
        let dns = read_dns_health_json(h, domain, 10)?;
        println!("[STAGE1][DNS:{domain}] rows={}", dns["window"]["rows"]);
    }
    if let Ok(detail) = read_detail_json(h, "brandingsavvy.com") {
        let reg = detail["asset"]["registrar"].as_str();
        println!("[STAGE1][Porkbun:notLocal-check] domain=brandingsavvy.com registrar={reg:?}");
        if reg != Some("Spaceship") {
            return Err(format!(
                "expected brandingsavvy.com registrar=Spaceship after notLocal=1 fix, got {reg:?}"
            ));
        }
    }
    let is_local_porkbun = porkbun_sample.is_some();
    let pb_domain = porkbun_sample
        .or_else(|| {
            read_detail_json(h, "brandingsavvy.com")
                .ok()
                .map(|_| "brandingsavvy.com".to_owned())
        })
        .ok_or("no Porkbun domain or brandingsavvy.com found in asset library")?;
    observe_porkbun_domain(h, &pb_domain, is_local_porkbun).await?;
    Ok(())
}

async fn observe_porkbun_domain(
    h: &LiveHarness,
    domain: &str,
    require_confirmed: bool,
) -> Result<(), String> {
    let pb = to_json(&h.host.read_porkbun_registrar_status().map_err(|err| format!("{err:?}"))?)?;
    let Some((cid, _)) = active_ids(pb["connections"].as_array()).into_iter().next() else {
        return Ok(());
    };
    let (ms_del, out_del) = submit_and_wait(
        h,
        "porkbun-delegation-observe",
        NativeCloudCoordinator::porkbun_provider_status,
        "porkbun_",
        90,
        || {
            h.cloud
                .submit_provider(&ProviderOperation::PorkbunDelegationObserve {
                    connection_id: cid.clone(),
                    entity_id: domain.to_owned(),
                })
        },
    )
    .await?;
    let (ms_dns, out_dns) = submit_and_wait(
        h,
        "porkbun-dns-observe",
        NativeCloudCoordinator::porkbun_provider_status,
        "porkbun_",
        90,
        || {
            h.cloud
                .submit_provider(&ProviderOperation::PorkbunDnsObserve {
                    connection_id: cid.clone(),
                    entity_id: domain.to_owned(),
                })
        },
    )
    .await?;
    let dns = read_dns_health_json(h, domain, 10)?;
    println!(
        "[STAGE1][Porkbun:ADR0033:{domain}] deleg_ms={ms_del}({out_del}) dns_ms={ms_dns}({out_dns}) row={}",
        dns["window"]["rows"]
    );
    if require_confirmed {
        check_confirmed("Porkbun:DelegationObserve", ms_del, &out_del)?;
        check_confirmed("Porkbun:DnsObserve", ms_dns, &out_dns)?;
    } else {
        if !(out_del.ends_with(":confirmed") || out_del.ends_with(":api_access_disabled")) {
            return Err(format!(
                "Porkbun:DelegationObserve returned unexpected outcome {out_del} after {ms_del}ms"
            ));
        }
        if !(out_dns.ends_with(":confirmed")
            || out_dns.ends_with(":answered_elsewhere")
            || out_dns.ends_with(":api_access_disabled"))
        {
            return Err(format!(
                "Porkbun:DnsObserve returned unexpected outcome {out_dns} after {ms_dns}ms"
            ));
        }
    }
    Ok(())
}

fn extract_tags(asset: &Value) -> Vec<String> {
    asset["tags"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn edit_aie_tags(h: &LiveHarness, detail: &Value, tags: &[String]) -> Result<Value, String> {
    let asset = &detail["asset"];
    let req = from_json(json!({
        "mutationId": gen_uuid_v4(),
        "expectedReadGeneration": detail["readGeneration"].as_u64().ok_or("missing readGeneration")?,
        "expectedAssetVersion": asset["assetVersion"].as_u64().ok_or("missing assetVersion")?,
        "asset": {
            "entityId": "aie.cc",
            "note": asset["note"],
            "portfolioId": asset["portfolioId"],
            "tags": tags,
            "targetPrice": asset["targetPrice"],
        }
    }))?;
    to_json(
        &h.host
            .edit_domain_asset(req)
            .map_err(|err| format!("edit_domain_asset failed: {err:?}"))?,
    )
}

fn history_contains_aie(h: &LiveHarness) -> Result<bool, String> {
    let (from, until) = today_utc_bounds();
    let hist = to_json(
        &h.host
            .read_history(from_json(
                json!({ "startIndex": 0, "size": 20, "todayFrom": from, "todayUntil": until }),
            )?)
            .map_err(|err| format!("read_history failed: {err:?}"))?,
    )?;
    Ok(hist["window"]["rows"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|row| row["entityId"].as_str() == Some("aie.cc")))
}

async fn verify_sync_outbox_roundtrip(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed("aie.cc")?;
    let dir = to_json(
        &h.session
            .device_directory(None)
            .await
            .map_err(|err| format!("device_directory failed: {err:?}"))?,
    )?;
    let is_active_bound = dir["devices"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|d| {
            d["currentDevice"].as_bool() == Some(true)
                && d["role"].as_str() == Some("active")
                && d["status"].as_str() == Some("bound")
        });
    if !is_active_bound {
        return Err(format!("device_directory does not show current active+bound device: {dir}"));
    }
    println!("[STAGE1][DEVICE_DIR] {dir}");

    let ev_ms = wait_execution_evidence_drained(h, 240).await?;
    println!("[STAGE1][EVIDENCE] drained_ms={ev_ms}");

    let (pre_ms, baseline_sync) = wait_sync_drained(h, 0, 120).await?;
    let rev_before = baseline_sync["appliedThroughServerRevision"]
        .as_u64()
        .unwrap_or(0);
    println!(
        "[STAGE1][SYNC:pre-drain] ms={pre_ms} rev={} pending={} recoveryRequired={}",
        rev_before,
        baseline_sync["pendingMutationCount"],
        baseline_sync["recoveryRequired"]
    );

    let detail = read_detail_json(h, "aie.cc")?;
    let orig_tags = extract_tags(&detail["asset"]);
    let mut new_tags = orig_tags.clone();
    if !new_tags.iter().any(|t| t == "live-qa-sync") {
        new_tags.push("live-qa-sync".to_owned());
    }

    let receipt = edit_aie_tags(h, &detail, &new_tags)?;
    let post_edit_outcome = wait_sync_drained(h, rev_before + 1, 60).await;

    let found = history_contains_aie(h)?;
    let detail2 = read_detail_json(h, "aie.cc")?;
    edit_aie_tags(h, &detail2, &orig_tags)?;

    let (drain_ms, after_sync) = post_edit_outcome?;
    println!(
        "[STAGE1][SYNC:push] drain_ms={drain_ms} revBefore={rev_before} revAfter={} pending={} localSeq={}",
        after_sync["appliedThroughServerRevision"],
        after_sync["pendingMutationCount"],
        receipt["localCommitSequence"]
    );
    if !found {
        return Err("read_history did not contain aie.cc sync edit".to_owned());
    }

    let detail_reverted = read_detail_json(h, "aie.cc")?;
    let reverted_tags = extract_tags(&detail_reverted["asset"]);
    if reverted_tags != orig_tags {
        return Err(format!(
            "aie.cc tags did not revert cleanly: want={orig_tags:?} got={reverted_tags:?}"
        ));
    }
    let (rev_ms, final_sync) = wait_sync_drained(h, rev_before + 2, 60).await?;
    println!(
        "[STAGE1][SYNC:revert] drain_ms={rev_ms} finalRev={} pending={}",
        final_sync["appliedThroughServerRevision"], final_sync["pendingMutationCount"]
    );
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "batch pricing preview test verifies uniform and percentage rules in one pass"
)]
fn verify_batch_pricing_rule_preview(h: &LiveHarness) -> Result<(), String> {
    let sales = to_json(
        &h.host
            .read_sales(from_json(json!({ "startIndex": 0, "size": 200 }))?)
            .map_err(|err| format!("read_sales failed: {err:?}"))?,
    )?;
    let rows = sales["window"]["rows"]
        .as_array()
        .ok_or("missing sales window.rows")?;
    let mut by_conn: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
    for row in rows {
        let Some(domain) = row["entityId"].as_str() else {
            continue;
        };
        if !row["marketplaces"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|m| m.as_str() == Some("spaceship"))
        {
            continue;
        }
        let detail = read_detail_json(h, domain)?;
        if let Some((conn_id, Some(amount))) = super::find_market_listing(&detail, "spaceship")
            && let Ok(cents) = super::stage2::parse_cents(&amount)
            && cents > 0
        {
            by_conn
                .entry(conn_id)
                .or_default()
                .push((domain.to_owned(), cents));
        }
    }
    let (conn_id, selected) = by_conn
        .into_iter()
        .filter(|(_, list)| list.len() >= 2)
        .max_by_key(|(_, list)| list.iter().any(|(d, _)| d == "biteyou.com"))
        .ok_or("expected >= 2 active SellerHub listings on the same connection for batch pricing rule preview")?;
    let sample: Vec<(String, u64)> = {
        let mut chosen = Vec::new();
        if let Some(bite) = selected.iter().find(|(d, _)| d == "biteyou.com") {
            chosen.push(bite.clone());
        }
        for item in &selected {
            if item.0 != "biteyou.com" {
                chosen.push(item.clone());
                if chosen.len() >= 3 {
                    break;
                }
            }
        }
        chosen
    };

    // Rule A: uniform fixed price rule (strictly different from all selected prices).
    let mut uniform_cents: u64 = 250_000;
    while sample.iter().any(|(_, cents)| *cents == uniform_cents) {
        uniform_cents += 5_000;
    }
    let uniform_items: Vec<Value> = sample
        .iter()
        .map(|(domain, _)| json!({ "domain": domain, "priceCents": uniform_cents }))
        .collect();
    let adm1 = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run(uniform) failed: {e:?}"))?;
    let uniform_plan = to_json(
        &h.host
            .preview_sellerhub_bin_price(
                &adm1,
                &from_json(json!({
                    "schemaVersion": 1,
                    "connectionId": conn_id,
                    "items": uniform_items
                }))?,
            )
            .map_err(|e| format!("preview_sellerhub_bin_price(uniform) failed: {e:?}"))?,
    )?;
    assert_preview_matches(&uniform_plan, &sample, |_| uniform_cents, "uniform")?;

    // Rule B: percentage adjustment rule (+10%).
    let pct_items: Vec<Value> = sample
        .iter()
        .map(|(domain, cents)| json!({ "domain": domain, "priceCents": cents + cents / 10 }))
        .collect();
    let adm2 = h
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run(pct) failed: {e:?}"))?;
    let pct_plan = to_json(
        &h.host
            .preview_sellerhub_bin_price(
                &adm2,
                &from_json(json!({
                    "schemaVersion": 1,
                    "connectionId": conn_id,
                    "items": pct_items
                }))?,
            )
            .map_err(|e| format!("preview_sellerhub_bin_price(pct) failed: {e:?}"))?,
    )?;
    assert_preview_matches(&pct_plan, &sample, |cents| cents + cents / 10, "pct+10%")?;
    println!(
        "[STAGE1][BATCH_RULE_PREVIEW] PASS domains={} uniformTarget={} pctRuleVerified=true",
        sample.iter().map(|(d, _)| d.as_str()).collect::<Vec<_>>().join(","),
        uniform_cents
    );
    Ok(())
}

fn assert_preview_matches(
    plan: &Value,
    sample: &[(String, u64)],
    expected_fn: impl Fn(u64) -> u64,
    label: &str,
) -> Result<(), String> {
    if plan["planId"].as_str().unwrap_or("").is_empty()
        || plan["planHash"].as_str().unwrap_or("").is_empty()
    {
        return Err(format!("{label} preview missing planId/planHash: {plan}"));
    }
    let items = plan["items"]
        .as_array()
        .ok_or_else(|| format!("{label} preview missing items: {plan}"))?;
    if items.len() != sample.len() {
        return Err(format!(
            "{label} preview item count mismatch: want={} got={}",
            sample.len(),
            items.len()
        ));
    }
    for (domain, prev_cents) in sample {
        let want_cents = expected_fn(*prev_cents);
        let item = items
            .iter()
            .find(|item| item["domain"].as_str() == Some(domain.as_str()))
            .ok_or_else(|| format!("{label} preview missing domain={domain}"))?;
        if item["previousPriceCents"].as_u64() != Some(*prev_cents)
            || item["priceCents"].as_u64() != Some(want_cents)
        {
            return Err(format!(
                "{label} preview mismatch for {domain}: want ({prev_cents} -> {want_cents}), got {item}"
            ));
        }
    }
    Ok(())
}
