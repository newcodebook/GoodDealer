//! Headless backend live verification runner for all connected providers, sync, and workflows.
#![allow(clippy::print_stdout, clippy::print_stderr)]

mod stage1;
mod stage2;
mod stage3;
mod stage4_dns_switch;

use crate::{
    native_cloud_runtime::NativeCloudCoordinator,
    native_cloud_session::{NativeCloudSession, PRODUCTION_CLOUD_ORIGIN},
    oauth_runtime::{DesktopOAuthRuntime, PRODUCTION_ACCOUNT_ORIGIN},
    provider_lane::{ProviderOperation, ProviderOperationOutcome, ProviderStatus},
};
use gooddealer_local_storage::{
    DesktopApplicationRoot, DesktopDrainProgress, DesktopLocalHost, WorkflowApprovalReceipt,
    WorkflowIntentSpec, WorkflowPlanPreview, WorkflowPlanStatus,
};
use gooddealer_secure_host_core::{
    NativePowerGate, NativePowerMonitor, load_or_create_desktop_device_identity,
};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub(crate) const ALLOWED_WRITE_DOMAINS: &[&str] = &["aie.cc", "biteyou.com"];
static UUID_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn assert_write_allowed(domain: &str) -> Result<(), String> {
    if ALLOWED_WRITE_DOMAINS.contains(&domain) {
        Ok(())
    } else {
        Err(format!("WRITE_ALLOWLIST_REJECTED domain={domain}"))
    }
}

pub(crate) fn maybe_run_from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    let position = args.iter().position(|arg| arg == "--live-investor-suite")?;
    let command = args.get(position + 1).map_or("stage1", String::as_str);
    let extra = args.get(position + 2..).unwrap_or(&[]);
    let result = tauri::async_runtime::block_on(run_command(command, extra));
    match result {
        Ok(()) => {
            println!("[LIVE_SUITE] PASS command={command}");
            flush_stdout();
            Some(0)
        }
        Err(error) => {
            flush_stdout();
            eprintln!("[LIVE_SUITE] FAIL command={command} error={error}");
            Some(1)
        }
    }
}

async fn run_command(command: &str, extra: &[String]) -> Result<(), String> {
    if command == "all" {
        return run_all_chain().await;
    }
    let harness = LiveHarness::boot().await?;
    let outcome = match command {
        "stage1" => stage1::run(&harness).await,
        "stage2" => stage2::run(&harness).await,
        "stage2-restore" => stage2::run_restore(&harness, extra).await,
        "stage2-reprice-start" => stage2::run_reprice_start(&harness).await,
        "stage2-reprice-resume" => stage2::run_reprice_resume(&harness, extra).await,
        "stage3" => stage3::run(&harness).await,
        "stage3-settle" => {
            let plan_id = extra
                .first()
                .ok_or_else(|| "stage3-settle requires <plan_id> argument".to_owned())?;
            stage3::settle_pending_aie_plan(&harness, plan_id).await
        }
        "stage4" => stage4_dns_switch::run(&harness).await,
        "sync-diag" => run_sync_diag(&harness).await,
        "drain-evidence" => run_drain_evidence(&harness).await,
        "export-backup" => {
            let dir = extra.first().map_or(
                "/home/sean/Programs/GoodDealer/.artifacts/pre-v2-backup-20261212",
                String::as_str,
            );
            run_export_backup(&harness, dir)
        }
        "import-backup" => {
            let dir = extra.first().map_or(
                "/home/sean/Programs/GoodDealer/.artifacts/pre-v2-backup-20261212",
                String::as_str,
            );
            run_import_backup(&harness, dir).await
        }
        other => Err(format!("unknown --live-investor-suite subcommand: {other}")),
    };
    harness.shutdown().await;
    outcome
}

async fn run_all_chain() -> Result<(), String> {
    {
        let harness = LiveHarness::boot().await?;
        let stage1_res = stage1::run(&harness).await;
        let stage2_res = if stage1_res.is_ok() {
            stage2::run(&harness).await
        } else {
            Ok(())
        };
        harness.shutdown().await;
        stage1_res?;
        stage2_res?;
    }

    println!("\n[ALL] === Running Real 2-Process Mid-Flight Restart Recovery ===");
    flush_stdout();
    let exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
    let start_out = std::process::Command::new(&exe)
        .args(["--live-investor-suite", "stage2-reprice-start"])
        .output()
        .map_err(|e| format!("spawn stage2-reprice-start failed: {e}"))?;
    let start_stdout = String::from_utf8_lossy(&start_out.stdout);
    let start_stderr = String::from_utf8_lossy(&start_out.stderr);
    print!("{start_stdout}");
    eprint!("{start_stderr}");
    if !start_out.status.success() {
        return Err(format!(
            "stage2-reprice-start failed status={:?}",
            start_out.status
        ));
    }
    let resume_line = start_stdout
        .lines()
        .find(|line| line.starts_with("RESUME_STATE "))
        .ok_or_else(|| "missing RESUME_STATE line from stage2-reprice-start".to_owned())?;
    let plan_id = resume_line
        .split_whitespace()
        .find_map(|tok| tok.strip_prefix("sh_plan="))
        .ok_or("missing sh_plan= in RESUME_STATE")?;
    let sh_base = resume_line
        .split_whitespace()
        .find_map(|tok| tok.strip_prefix("sh_base="))
        .ok_or("missing sh_base= in RESUME_STATE")?;

    let resume_status = std::process::Command::new(&exe)
        .args([
            "--live-investor-suite",
            "stage2-reprice-resume",
            "--plan",
            plan_id,
            "--sh-base",
            sh_base,
        ])
        .status()
        .map_err(|e| format!("spawn stage2-reprice-resume failed: {e}"))?;
    if !resume_status.success() {
        return Err(format!(
            "stage2-reprice-resume failed status={resume_status:?}"
        ));
    }

    println!("\n[ALL] === Running Stage 3 ===");
    flush_stdout();
    let harness = LiveHarness::boot().await?;
    let stage3_res = stage3::run(&harness).await;
    harness.shutdown().await;
    stage3_res
}

async fn run_sync_diag(harness: &LiveHarness) -> Result<(), String> {
    let before = to_json(
        &harness
            .host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot before failed: {err:?}"))?,
    )?;
    let obs_before = harness.cloud.transport_observation();
    println!("[SYNC_DIAG][BEFORE] sync={before} transport={obs_before:?}");
    flush_stdout();

    match harness.session.device_directory(None).await {
        Ok(dir) => match to_json(&dir) {
            Ok(json) => println!("[SYNC_DIAG][DEVICE_DIR] {json}"),
            Err(err) => println!("[SYNC_DIAG][DEVICE_DIR] serialize_err={err}"),
        },
        Err(err) => println!("[SYNC_DIAG][DEVICE_DIR] err={err:?}"),
    }
    flush_stdout();

    harness.cloud.wake();
    wait_sync_diag_settled(harness).await?;

    let after = to_json(
        &harness
            .host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot after failed: {err:?}"))?,
    )?;
    let obs_after = harness.cloud.transport_observation();
    println!("[SYNC_DIAG][AFTER] sync={after} transport={obs_after:?}");
    flush_stdout();
    assert_sync_diag_clean("after", &after, obs_after)?;

    let connected_platforms: std::collections::BTreeSet<String> = harness
        .host
        .list_provider_connections()
        .map_err(|err| format!("list_provider_connections failed: {err:?}"))?
        .into_iter()
        .filter(|record| {
            record.lifecycle_status == "active" && record.credential_use_state == "active"
        })
        .map(|record| record.platform)
        .collect();
    let mut refreshed_any = false;
    for (platform, label) in [("porkbun", "Porkbun"), ("cloudflare", "Cloudflare")] {
        if connected_platforms.contains(platform) {
            let (ms, count) = refresh_platform(harness, platform).await?;
            println!("[SYNC_DIAG][{label}] ms={ms} refreshed={count}");
            refreshed_any = true;
        } else {
            println!("[SYNC_DIAG][{label}] skipped (no active connection)");
        }
    }
    flush_stdout();
    if refreshed_any {
        harness.cloud.wake();
        tokio::time::sleep(Duration::from_secs(15)).await;
    }
    let final_snap = to_json(
        &harness
            .host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot final failed: {err:?}"))?,
    )?;
    let obs_final = harness.cloud.transport_observation();
    println!("[SYNC_DIAG][FINAL] sync={final_snap} transport={obs_final:?}");
    flush_stdout();
    assert_sync_diag_clean("final", &final_snap, obs_final)
}

async fn wait_sync_diag_settled(harness: &LiveHarness) -> Result<(), String> {
    let diag_start = Instant::now();
    let mut last_state: Option<(u64, u64, bool, String)> = None;
    let mut settled_rev: Option<u64> = None;
    let mut settled_obs_at: Option<u64> = None;
    loop {
        let snap = to_json(
            &harness
                .host
                .read_sync_snapshot()
                .map_err(|err| format!("read_sync_snapshot poll failed: {err:?}"))?,
        )?;
        let pending = snap["pendingMutationCount"].as_u64().unwrap_or(u64::MAX);
        let rev = snap["appliedThroughServerRevision"].as_u64().unwrap_or(0);
        let recovery_required = snap["recoveryRequired"].as_bool() == Some(true);
        let obs = harness.cloud.transport_observation();
        let obs_desc = format!("{obs:?}");
        if last_state.as_ref() != Some(&(pending, rev, recovery_required, obs_desc.clone())) {
            println!(
                "[SYNC_DIAG][+{:>2}s] pending={pending} rev={rev} recoveryRequired={recovery_required} transport={obs_desc}",
                diag_start.elapsed().as_secs()
            );
            flush_stdout();
            last_state = Some((pending, rev, recovery_required, obs_desc));
        }
        let settled_reachable = matches!(
            obs,
            Some(o)
                if o.state == gooddealer_local_storage::DesktopSyncTransportState::Reachable
                    && !o.syncing
                    && o.observed_at_unix_seconds.is_some()
        );
        if pending == 0 && !recovery_required && settled_reachable {
            let obs_ts = obs.and_then(|o| o.observed_at_unix_seconds);
            if settled_rev == Some(rev) && obs_ts != settled_obs_at {
                break;
            }
            settled_rev = Some(rev);
            settled_obs_at = obs_ts;
            harness.cloud.wake_sync();
        }
        if diag_start.elapsed() >= Duration::from_secs(90) {
            break;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    Ok(())
}

fn assert_sync_diag_clean(
    stage: &str,
    snap: &Value,
    obs: Option<crate::native_cloud_runtime::TransportObservation>,
) -> Result<(), String> {
    let pending = snap["pendingMutationCount"].as_u64().unwrap_or(u64::MAX);
    let rejected = snap["rejectedMutationCount"].as_u64().unwrap_or(u64::MAX);
    let conflicts = snap["openConflictCount"].as_u64().unwrap_or(u64::MAX);
    let recovery = snap["recoveryRequired"].as_bool() == Some(true);
    let reachable = matches!(
        obs,
        Some(o) if o.state == gooddealer_local_storage::DesktopSyncTransportState::Reachable
    );
    if pending != 0 || rejected != 0 || conflicts != 0 || recovery || !reachable {
        return Err(format!(
            "sync-diag {stage} state not clean: pending={pending} rejected={rejected} conflicts={conflicts} recoveryRequired={recovery} transport={obs:?}"
        ));
    }
    Ok(())
}

async fn run_drain_evidence(harness: &LiveHarness) -> Result<(), String> {
    let initial = read_drain_progress(&harness.host).await?;
    println!("[DRAIN_EVIDENCE] initial_progress={initial:?}");
    flush_stdout();
    let drained_ms = wait_execution_evidence_drained(harness, 3600).await?;
    println!("[DRAIN_EVIDENCE] drained_ms={drained_ms}");
    flush_stdout();
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "exports complete non-secret business backup snapshot prior to ADR-0036 cutover"
)]
fn run_export_backup(harness: &LiveHarness, out_dir: &str) -> Result<(), String> {
    let out_path = PathBuf::from(out_dir);
    std::fs::create_dir_all(&out_path)
        .map_err(|err| format!("create_dir_all({out_dir}) failed: {err}"))?;

    let mut library_rows = Vec::new();
    let mut start_index = 0u32;
    loop {
        let page = to_json(
            &harness
                .host
                .read_asset_library(from_json(json!({
                    "startIndex": start_index,
                    "size": 200,
                    "query": ""
                }))?)
                .map_err(|err| format!("read_asset_library failed: {err:?}"))?,
        )?;
        let rows = page["window"]["rows"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let count = rows.len();
        library_rows.extend(rows);
        if count < 200 {
            break;
        }
        start_index = start_index.saturating_add(u32::try_from(count).unwrap_or(200));
    }

    let mut details = Vec::with_capacity(library_rows.len());
    let mut portable_assets = Vec::with_capacity(library_rows.len());
    for row in &library_rows {
        let Some(domain) = row["domain"].as_str() else {
            continue;
        };
        let detail = read_detail_json(harness, domain)?;
        let asset = &detail["asset"];
        portable_assets.push(json!({
            "entityId": domain,
            "note": asset["note"],
            "portfolioId": asset["portfolioId"],
            "tags": asset["tags"],
            "targetPrice": asset["targetPrice"],
        }));
        details.push(detail);
    }

    let settings = to_json(
        &harness
            .host
            .read_settings()
            .map_err(|err| format!("read_settings failed: {err:?}"))?,
    )?;
    let sync = to_json(
        &harness
            .host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot failed: {err:?}"))?,
    )?;

    let mut sales_rows = Vec::new();
    let mut sales_index = 0u32;
    let mut sales_total = json!(0);
    loop {
        let page = to_json(
            &harness
                .host
                .read_sales(from_json(
                    json!({ "startIndex": sales_index, "size": 200 }),
                )?)
                .map_err(|err| format!("read_sales(start={sales_index}) failed: {err:?}"))?,
        )?;
        sales_total = page["totalRows"].clone();
        let rows = page["window"]["rows"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let count = rows.len();
        sales_rows.extend(rows);
        if count < 200 {
            break;
        }
        sales_index = sales_index.saturating_add(u32::try_from(count).unwrap_or(200));
    }

    let mut dns_rows = Vec::new();
    let mut dns_index = 0u32;
    let mut dns_total = json!(0);
    loop {
        let page = to_json(
            &harness
                .host
                .read_dns_health(from_json(
                    json!({ "startIndex": dns_index, "size": 200, "query": "" }),
                )?)
                .map_err(|err| format!("read_dns_health(start={dns_index}) failed: {err:?}"))?,
        )?;
        dns_total = page["totalRows"].clone();
        let rows = page["window"]["rows"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let count = rows.len();
        dns_rows.extend(rows);
        if count < 200 {
            break;
        }
        dns_index = dns_index.saturating_add(u32::try_from(count).unwrap_or(200));
    }

    let sales = json!({ "totalRows": sales_total, "rows": sales_rows });
    let dns = json!({ "totalRows": dns_total, "rows": dns_rows });

    let portable_doc = json!({
        "schemaVersion": 1,
        "kind": "gooddealer-pre-v2-nonsecret-portfolio-backup",
        "assetCount": portable_assets.len(),
        "assets": portable_assets,
        "connectionsSummary": settings["providerConnections"],
    });

    let write_json = |name: &str, value: &Value| -> Result<(), String> {
        let path = out_path.join(name);
        let bytes = serde_json::to_vec_pretty(value)
            .map_err(|err| format!("serialize {name} failed: {err}"))?;
        std::fs::write(&path, bytes)
            .map_err(|err| format!("write {} failed: {err}", path.display()))
    };

    write_json("portable-portfolio-backup.json", &portable_doc)?;
    write_json("asset-library.json", &Value::Array(library_rows))?;
    write_json("domain-details.json", &Value::Array(details))?;
    write_json("settings-nonsecret.json", &settings)?;
    write_json("sales-desk.json", &sales)?;
    write_json("dns-health.json", &dns)?;
    write_json("sync-snapshot.json", &sync)?;
    println!(
        "[EXPORT_BACKUP] dir={} assets={} sales={} dns={}",
        out_path.display(),
        portable_doc["assetCount"],
        sales["totalRows"],
        dns["totalRows"]
    );
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupTargetPrice {
    currency: String,
    amount: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupAssetEntry {
    entity_id: String,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    portfolio_id: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    target_price: Option<BackupTargetPrice>,
}

impl BackupAssetEntry {
    fn has_user_metadata(&self) -> bool {
        self.note.is_some()
            || self.portfolio_id.is_some()
            || !self.tags.is_empty()
            || self.target_price.is_some()
    }
}

fn load_backup_entries(dir: &std::path::Path) -> Result<Vec<BackupAssetEntry>, String> {
    let portable_path = dir.join("portable-portfolio-backup.json");
    if portable_path.is_file() {
        let raw = std::fs::read(&portable_path)
            .map_err(|err| format!("read {} failed: {err}", portable_path.display()))?;
        let doc: Value = serde_json::from_slice(&raw)
            .map_err(|err| format!("parse {} failed: {err}", portable_path.display()))?;
        let arr = doc["assets"]
            .as_array()
            .ok_or_else(|| format!("{} missing assets array", portable_path.display()))?;
        return arr
            .iter()
            .cloned()
            .map(from_json::<BackupAssetEntry>)
            .collect();
    }
    let details_path = dir.join("domain-details.json");
    let raw = std::fs::read(&details_path)
        .map_err(|err| format!("read {} failed: {err}", details_path.display()))?;
    let arr: Vec<Value> = serde_json::from_slice(&raw)
        .map_err(|err| format!("parse {} failed: {err}", details_path.display()))?;
    arr.into_iter()
        .map(|item| {
            let asset = &item["asset"];
            let entity_id = asset["domain"]
                .as_str()
                .ok_or("domain-details entry missing asset.domain")?
                .to_owned();
            let note = asset["note"].as_str().map(str::to_owned);
            let portfolio_id = asset["portfolioId"].as_str().map(str::to_owned);
            let tags = asset["tags"]
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let target_price = if asset["targetPrice"].is_null() {
                None
            } else {
                Some(from_json::<BackupTargetPrice>(
                    asset["targetPrice"].clone(),
                )?)
            };
            Ok(BackupAssetEntry {
                entity_id,
                note,
                portfolio_id,
                tags,
                target_price,
            })
        })
        .collect()
}

fn backup_metadata_matches(existing_asset: &Value, entry: &BackupAssetEntry) -> bool {
    let existing_note = existing_asset["note"].as_str().map(str::to_owned);
    let existing_portfolio = existing_asset["portfolioId"].as_str().map(str::to_owned);
    let existing_tags: Vec<String> = existing_asset["tags"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let existing_price = if existing_asset["targetPrice"].is_null() {
        None
    } else {
        serde_json::from_value::<BackupTargetPrice>(existing_asset["targetPrice"].clone()).ok()
    };
    existing_note == entry.note
        && existing_portfolio == entry.portfolio_id
        && existing_tags == entry.tags
        && existing_price == entry.target_price
}

fn build_asset_write_json(entry: &BackupAssetEntry, include_portfolio: bool) -> Value {
    let target_price = entry.target_price.as_ref().map(|tp| {
        json!({
            "currency": tp.currency,
            "amount": tp.amount,
        })
    });
    json!({
        "entityId": entry.entity_id,
        "note": entry.note,
        "portfolioId": if include_portfolio { entry.portfolio_id.as_deref() } else { None },
        "tags": entry.tags,
        "targetPrice": target_price,
    })
}

fn collect_existing_asset_ids(
    harness: &LiveHarness,
) -> Result<std::collections::HashSet<String>, String> {
    let mut ids = std::collections::HashSet::new();
    let mut start_index = 0u32;
    loop {
        let page = to_json(
            &harness
                .host
                .read_asset_library(from_json(json!({
                    "startIndex": start_index,
                    "size": 200,
                    "query": ""
                }))?)
                .map_err(|err| format!("read_asset_library failed: {err:?}"))?,
        )?;
        let rows = page["window"]["rows"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let count = rows.len();
        for row in rows {
            if let Some(domain) = row["domain"].as_str() {
                ids.insert(domain.to_owned());
            }
        }
        if count < 200 {
            break;
        }
        start_index = start_index.saturating_add(u32::try_from(count).unwrap_or(200));
    }
    Ok(ids)
}

fn apply_backup_create(harness: &LiveHarness, entry: &BackupAssetEntry) -> Result<(), String> {
    for include_portfolio in [true, false] {
        let read_gen = to_json(&harness.host.business_status())?["readGeneration"]
            .as_u64()
            .ok_or("missing readGeneration")?;
        let req = from_json(json!({
            "mutationId": gen_uuid_v4(),
            "expectedReadGeneration": read_gen,
            "asset": build_asset_write_json(entry, include_portfolio),
        }))?;
        match harness.host.create_domain_asset(req) {
            Ok(_) => return Ok(()),
            Err(err) if include_portfolio && entry.portfolio_id.is_some() => {
                println!(
                    "[IMPORT_BACKUP] retrying create for {} without missing portfolio_id ({err:?})",
                    entry.entity_id
                );
            }
            Err(err) => {
                return Err(format!(
                    "create_domain_asset({}) failed: {err:?}",
                    entry.entity_id
                ));
            }
        }
    }
    unreachable!("loop either returns Ok or Err")
}

fn apply_backup_edit(
    harness: &LiveHarness,
    entry: &BackupAssetEntry,
    asset_version: u64,
) -> Result<(), String> {
    for include_portfolio in [true, false] {
        let read_gen = to_json(&harness.host.business_status())?["readGeneration"]
            .as_u64()
            .ok_or("missing readGeneration")?;
        let req = from_json(json!({
            "mutationId": gen_uuid_v4(),
            "expectedReadGeneration": read_gen,
            "expectedAssetVersion": asset_version,
            "asset": build_asset_write_json(entry, include_portfolio),
        }))?;
        match harness.host.edit_domain_asset(req) {
            Ok(_) => return Ok(()),
            Err(err) if include_portfolio && entry.portfolio_id.is_some() => {
                println!(
                    "[IMPORT_BACKUP] retrying edit for {} without missing portfolio_id ({err:?})",
                    entry.entity_id
                );
            }
            Err(err) => {
                return Err(format!(
                    "edit_domain_asset({}) failed: {err:?}",
                    entry.entity_id
                ));
            }
        }
    }
    unreachable!("loop either returns Ok or Err")
}

async fn run_import_backup(harness: &LiveHarness, in_dir: &str) -> Result<(), String> {
    let entries = load_backup_entries(&PathBuf::from(in_dir))?;
    let existing = collect_existing_asset_ids(harness)?;
    let mut created = 0usize;
    let mut updated = 0usize;
    let mut unchanged = 0usize;

    for entry in &entries {
        if existing.contains(&entry.entity_id) {
            if !entry.has_user_metadata() {
                unchanged += 1;
                continue;
            }
            let detail = read_detail_json(harness, &entry.entity_id)?;
            if backup_metadata_matches(&detail["asset"], entry) {
                unchanged += 1;
                continue;
            }
            let asset_version = detail["asset"]["assetVersion"]
                .as_u64()
                .ok_or_else(|| format!("{} missing assetVersion", entry.entity_id))?;
            apply_backup_edit(harness, entry, asset_version)?;
            updated += 1;
        } else {
            apply_backup_create(harness, entry)?;
            created += 1;
        }
    }

    let sync = check_sync_postcondition(harness, "import-backup", 60).await?;
    println!(
        "[IMPORT_BACKUP] dir={in_dir} total={} created={created} updated={updated} unchanged={unchanged} pendingSync={}",
        entries.len(),
        sync["pendingMutationCount"]
    );
    Ok(())
}

pub(crate) struct LiveHarness {
    pub(crate) host: Arc<DesktopLocalHost>,
    pub(crate) cloud: Arc<NativeCloudCoordinator>,
    pub(crate) session: Arc<NativeCloudSession>,
    pub(crate) power_gate: NativePowerGate,
    power_monitor: NativePowerMonitor,
    pub(crate) workspace_updates: Arc<AtomicU64>,
}

impl LiveHarness {
    pub(crate) async fn boot() -> Result<Self, String> {
        if option_env!("GOODDEALER_DESKTOP_AUTHORIZATION_KEYS_JSON")
            .is_none_or(|value| value.trim().is_empty())
        {
            return Err(
                "binary built without GOODDEALER_DESKTOP_AUTHORIZATION_KEYS_JSON; refusing to call oauth.refresh() to protect stored OAuth refresh token"
                    .to_owned(),
            );
        }
        let boot_start = Instant::now();
        let power_monitor = NativePowerMonitor::start();
        let power_gate = power_monitor.gate();
        wait_power_ready(&power_gate).await?;
        let power_ms = boot_start.elapsed().as_millis();

        let root_path = resolve_local_host_root()?;
        let root = DesktopApplicationRoot::validate(&root_path).map_err(|err| {
            format!(
                "validate local-host root {} failed: {err:?}",
                root_path.display()
            )
        })?;
        let identity = load_or_create_desktop_device_identity().ok().map(Arc::new);
        let host = Arc::new(
            crate::execution_context_native::production_host(root, identity.clone(), &power_gate)
                .map_err(|err| format!("open local host failed: {err:?}"))?,
        );
        let oauth = Arc::new(DesktopOAuthRuntime::new(
            Some(PRODUCTION_CLOUD_ORIGIN),
            Some(PRODUCTION_ACCOUNT_ORIGIN),
            identity,
            Arc::clone(&host),
            Some(power_gate.clone()),
        ));
        let workspace_updates = Arc::new(AtomicU64::new(0));
        let update_counter = Arc::clone(&workspace_updates);
        let on_changed: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            update_counter.fetch_add(1, Ordering::Relaxed);
        });
        let session = Arc::clone(oauth.session());
        let cloud = NativeCloudCoordinator::start(
            &host,
            &session,
            &power_gate,
            &oauth,
            &on_changed,
            None,
        );
        let _ = host.attach_portable_credential_vault(Arc::new(
            crate::portable_vault::NativePortableCredentialVault::new(cloud.provider_lane()),
        ));

        let refresh_start = Instant::now();
        oauth
            .refresh()
            .await
            .map_err(|err| format!("oauth.refresh failed: {err:?}"))?;
        let refresh_ms = refresh_start.elapsed().as_millis();
        wait_lanes_recovered(&host, &cloud).await?;
        println!(
            "[BOOT] power_ms={power_ms} oauth_refresh_ms={refresh_ms} total_boot_ms={} auth_status={:?}",
            boot_start.elapsed().as_millis(),
            oauth.status()
        );
        if let Some(lease) = host.device_lease().ok().and_then(|v| to_json(&v).ok())
            && let Ok(biz) = to_json(&host.business_status())
        {
            println!(
                "[BOOT] lease={lease} businessState={} readGen={}",
                biz["state"], biz["readGeneration"]
            );
        }
        if let Some(sync) = host
            .read_sync_snapshot()
            .ok()
            .and_then(|v| to_json(&v).ok())
        {
            println!(
                "[BOOT] sync recoveryRequired={} blockedReason={} pendingMutationCount={} appliedRev={} lastReplicationAt={}",
                sync["recoveryRequired"],
                sync["blockedReason"],
                sync["pendingMutationCount"],
                sync["appliedThroughServerRevision"],
                sync["lastReplicationActivityAt"]
            );
        }
        flush_stdout();
        Ok(Self {
            host,
            cloud,
            session,
            power_gate,
            power_monitor,
            workspace_updates,
        })
    }

    pub(crate) async fn shutdown(mut self) {
        self.cloud.cancel();
        self.cloud.join().await;
        self.power_monitor.stop();
    }
}

pub(crate) fn flush_stdout() {
    use std::io::Write as _;
    let _ = std::io::stdout().flush();
}

async fn wait_power_ready(gate: &NativePowerGate) -> Result<(), String> {
    let start = Instant::now();
    while !gate.snapshot().ready {
        if start.elapsed() > Duration::from_secs(5) {
            return Err("power monitor did not become ready within 5s".to_owned());
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    Ok(())
}

async fn wait_lanes_recovered(
    host: &DesktopLocalHost,
    cloud: &NativeCloudCoordinator,
) -> Result<(), String> {
    let start = Instant::now();
    let mut next_log = Duration::from_secs(15);
    loop {
        let business = to_json(&host.business_status())?;
        let state = business["state"].as_str().unwrap_or("");
        let provider_status = cloud.provider_status();
        if state == "active" && provider_status == ProviderStatus::Ready {
            return Ok(());
        }
        let elapsed = start.elapsed();
        if elapsed >= next_log {
            println!(
                "[BOOT][+{:>3}s] waiting lane: business_state={state} provider={provider_status:?}",
                elapsed.as_secs()
            );
            flush_stdout();
            next_log += Duration::from_secs(15);
        }
        if elapsed > Duration::from_secs(180) {
            return Err(format!(
                "lanes did not recover within 180s (business={business} provider={provider_status:?})"
            ));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn resolve_local_host_root() -> Result<PathBuf, String> {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
        && !xdg.is_empty()
    {
        return Ok(PathBuf::from(xdg).join("app.gooddealer.desktop/local-host"));
    }
    let home = std::env::var("HOME").map_err(|_| "HOME is unset".to_owned())?;
    Ok(PathBuf::from(home).join(".local/share/app.gooddealer.desktop/local-host"))
}

pub(crate) fn to_json<T: Serialize>(value: &T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|err| format!("serialize failed: {err}"))
}

pub(crate) fn from_json<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|err| format!("deserialize failed: {err}"))
}

pub(crate) fn gen_uuid_v4() -> String {
    let seq = UUID_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let mask = u128::from(u64::MAX);
    let low_bits = u64::try_from(nanos & mask).unwrap_or(0);
    let high_bits = u64::try_from((nanos >> 64) & mask).unwrap_or(0);
    let rot_bits = u64::try_from(nanos.rotate_left(17) & mask).unwrap_or(0);
    let lo =
        low_bits ^ (u64::from(std::process::id()) << 32) ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let hi = high_bits ^ rot_bits ^ seq.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    let time_low = u32::try_from(hi >> 32).unwrap_or(0);
    let time_mid = u16::try_from((hi >> 16) & 0xffff).unwrap_or(0);
    let time_hi = u16::try_from(hi & 0x0fff).unwrap_or(0) | 0x4000;
    let clock_seq = u16::try_from((lo >> 48) & 0x3fff).unwrap_or(0) | 0x8000;
    let node = lo & 0xffff_ffff_ffff;
    format!("{time_low:08x}-{time_mid:04x}-{time_hi:04x}-{clock_seq:04x}-{node:012x}")
}

pub(crate) fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub(crate) fn today_utc_bounds() -> (String, String) {
    let day = now_unix_secs() / 86_400;
    let from = format_iso_utc(day * 86_400);
    let until = format_iso_utc((day + 1) * 86_400);
    (from, until)
}

fn format_iso_utc(unix_secs: u64) -> String {
    let days = i64::try_from(unix_secs / 86_400).unwrap_or(0);
    let rem = unix_secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

pub(crate) async fn refresh_platform(
    harness: &LiveHarness,
    platform: &str,
) -> Result<(u128, usize), String> {
    let start = Instant::now();
    match harness
        .cloud
        .execute_provider(ProviderOperation::Refresh {
            connection_id: None,
            platform: Some(platform.to_owned()),
        })
        .await
    {
        Ok(ProviderOperationOutcome::Refreshed { refreshed_count }) => {
            Ok((start.elapsed().as_millis(), refreshed_count))
        }
        Ok(other) => Err(format!(
            "unexpected refresh outcome for {platform}: {other:?}"
        )),
        Err(code) => Err(format!("refresh {platform} failed: {code}")),
    }
}

pub(crate) async fn observe_domain_on(
    harness: &LiveHarness,
    entity_id: &str,
    platform: Option<&str>,
) -> Result<u128, String> {
    let start = Instant::now();
    match harness
        .cloud
        .execute_provider(ProviderOperation::ObserveDomain {
            entity_id: entity_id.to_owned(),
            platform: platform.map(str::to_owned),
        })
        .await
    {
        Ok(ProviderOperationOutcome::DomainObserved) => Ok(start.elapsed().as_millis()),
        Ok(other) => Err(format!(
            "unexpected observe outcome for {entity_id}: {other:?}"
        )),
        Err(code) => Err(format!("observe {entity_id} failed: {code}")),
    }
}

pub(crate) fn preview_workflow(
    harness: &LiveHarness,
    intent: &WorkflowIntentSpec,
) -> Result<WorkflowPlanPreview, String> {
    let adm = harness
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    harness
        .host
        .preview_workflow_plan(&adm, intent, 900)
        .map_err(|e| format!("preview_workflow_plan failed: {e:?}"))
}

pub(crate) fn approve_workflow_no_wake(
    harness: &LiveHarness,
    preview: &WorkflowPlanPreview,
    high_risk_acknowledged: bool,
) -> Result<WorkflowApprovalReceipt, String> {
    let _pwr = harness
        .power_gate
        .hold_write_epoch(harness.power_gate.snapshot().epoch)
        .map_err(|e| format!("hold_write_epoch failed: {e:?}"))?;
    let adm = harness
        .host
        .begin_native_cloud_run()
        .map_err(|e| format!("begin_native_cloud_run failed: {e:?}"))?;
    harness
        .host
        .approve_workflow_plan(
            &adm,
            &preview.plan_id,
            &preview.plan_hash,
            high_risk_acknowledged,
        )
        .map_err(|e| format!("approve_workflow_plan failed: {e:?}"))
}

pub(crate) fn approve_workflow(
    harness: &LiveHarness,
    preview: &WorkflowPlanPreview,
    high_risk_acknowledged: bool,
) -> Result<WorkflowApprovalReceipt, String> {
    let receipt = approve_workflow_no_wake(harness, preview, high_risk_acknowledged)?;
    harness.cloud.wake_workflows();
    Ok(receipt)
}

pub(crate) async fn poll_workflow_settled(
    harness: &LiveHarness,
    plan_id: &str,
    timeout_secs: u64,
) -> Result<WorkflowPlanStatus, String> {
    let start = Instant::now();
    loop {
        harness.cloud.wake_workflows();
        let status = harness
            .host
            .read_workflow_plan_status(plan_id)
            .map_err(|e| format!("read_workflow_plan_status failed: {e:?}"))?
            .ok_or_else(|| format!("workflow plan {plan_id} disappeared"))?;
        if status.plan_phase == "completed" {
            if status.operation_phase.as_deref() == Some("completed")
                && status
                    .steps
                    .iter()
                    .all(|s| s.effective_status == "succeeded")
            {
                return Ok(status);
            }
            return Err(format!(
                "workflow plan {plan_id} finished with failures: {status:?}"
            ));
        }
        if matches!(
            status.plan_phase.as_str(),
            "failed" | "cancelled" | "expired"
        ) || start.elapsed() > Duration::from_secs(timeout_secs)
        {
            return Err(format!(
                "workflow plan {plan_id} did not settle cleanly: {status:?}"
            ));
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

pub(crate) async fn wait_sync_drained(
    harness: &LiveHarness,
    min_server_rev: u64,
    timeout_secs: u64,
) -> Result<(u128, Value), String> {
    let start = Instant::now();
    let mut last_wake = Instant::now();
    harness.cloud.wake_sync();
    loop {
        let view = to_json(
            &harness
                .host
                .read_sync_snapshot()
                .map_err(|err| format!("read_sync_snapshot failed: {err:?}"))?,
        )?;
        let pending = view["pendingMutationCount"].as_u64().unwrap_or(u64::MAX);
        let rejected = view["rejectedMutationCount"].as_u64().unwrap_or(u64::MAX);
        let conflicts = view["openConflictCount"].as_u64().unwrap_or(u64::MAX);
        let rev = view["appliedThroughServerRevision"].as_u64().unwrap_or(0);
        let recovery_required = view["recoveryRequired"].as_bool() == Some(true);
        if pending == 0
            && rejected == 0
            && conflicts == 0
            && !recovery_required
            && rev >= min_server_rev
        {
            return Ok((start.elapsed().as_millis(), view));
        }
        if start.elapsed() > Duration::from_secs(timeout_secs) {
            return Err(format!(
                "sync did not drain within {timeout_secs}s (pending={pending} rejected={rejected} conflicts={conflicts} rev={rev} want_rev>={min_server_rev} recovery_required={recovery_required} view={view} transport={:?})",
                harness.cloud.transport_observation()
            ));
        }
        if last_wake.elapsed() >= Duration::from_secs(5) {
            harness.cloud.wake_sync();
            last_wake = Instant::now();
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

async fn read_drain_progress(host: &Arc<DesktopLocalHost>) -> Result<DesktopDrainProgress, String> {
    let host = Arc::clone(host);
    tokio::task::spawn_blocking(move || {
        let admission = host.begin_native_cloud_run()?;
        host.native_device_switch_drain_progress(&admission)
    })
    .await
    .map_err(|err| format!("spawn_blocking native_device_switch_drain_progress failed: {err}"))?
    .map_err(|err| format!("native_device_switch_drain_progress failed: {err:?}"))
}

async fn refresh_session_with_retry(
    session: &Arc<crate::native_cloud_session::NativeCloudSession>,
) -> Result<(), String> {
    use crate::native_cloud_session::NativeOAuthError;

    for attempt in 1..=3_u8 {
        match session.refresh().await {
            Ok(()) => return Ok(()),
            Err(
                err @ (NativeOAuthError::TransportRejected
                | NativeOAuthError::Unavailable
                | NativeOAuthError::Busy),
            ) if attempt < 3 => {
                println!(
                    "[WAIT:evidence] transient OAuth refresh error={err:?} attempt={attempt}/3; retrying in 5s"
                );
                flush_stdout();
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
            Err(
                err @ (NativeOAuthError::TransportRejected
                | NativeOAuthError::Unavailable
                | NativeOAuthError::Busy),
            ) => {
                return Err(format!(
                    "session refresh during evidence drain failed after {attempt} attempts: {err:?}"
                ));
            }
            Err(
                err @ (NativeOAuthError::CredentialRejected | NativeOAuthError::CallbackRejected),
            ) => {
                return Err(format!(
                    "session refresh during evidence drain rejected: {err:?}"
                ));
            }
        }
    }
    unreachable!("loop returns across attempts 1..=3")
}

#[expect(
    clippy::too_many_lines,
    reason = "evidence drain loop coordinates proactive refresh, progress logging, and stall detection"
)]
pub(crate) async fn wait_execution_evidence_drained(
    harness: &LiveHarness,
    timeout_secs: u64,
) -> Result<u128, String> {
    let start = Instant::now();
    let mut last_wake = Instant::now();
    let mut next_log = Duration::from_secs(30);
    let initial_progress = read_drain_progress(&harness.host).await?;
    println!("[WAIT:evidence][+  0s] progress={initial_progress:?}");
    flush_stdout();
    let initial_unconfirmed = match initial_progress {
        DesktopDrainProgress::Waiting { unconfirmed } => Some(unconfirmed),
        _ => None,
    };
    let mut last_unconfirmed: Option<(u64, Instant)> =
        initial_unconfirmed.map(|unconfirmed| (unconfirmed, Instant::now()));
    harness.cloud.wake_sync();
    loop {
        let should_refresh = matches!(
            harness.session.preflight_data_plane_access(),
            Err(crate::native_cloud_session::NativeCloudRequestError::AuthorizationRequired)
        ) || harness
            .session
            .next_access_refresh_delay()
            .is_some_and(|delay| delay <= Duration::from_secs(30));
        if should_refresh {
            refresh_session_with_retry(&harness.session).await?;
            let next_refresh_s = harness
                .session
                .next_access_refresh_delay()
                .map(|delay| delay.as_secs());
            println!(
                "[WAIT:evidence] refreshed OAuth access token next_refresh_s={next_refresh_s:?}"
            );
            flush_stdout();
            if let Some((count, _)) = last_unconfirmed {
                last_unconfirmed = Some((count, Instant::now()));
            }
            harness.cloud.wake_sync();
        }
        let host = Arc::clone(&harness.host);
        let next = tokio::task::spawn_blocking(move || {
            let admission = host.begin_native_cloud_run()?;
            host.next_execution_evidence_upload(admission)
        })
        .await
        .map_err(|err| format!("spawn_blocking next_execution_evidence_upload failed: {err}"))?;
        match next {
            Ok(None) => return Ok(start.elapsed().as_millis()),
            Ok(Some(_)) => {
                let elapsed = start.elapsed();
                if elapsed >= next_log {
                    let progress = read_drain_progress(&harness.host).await?;
                    let rate_per_min = match (initial_unconfirmed, &progress) {
                        (Some(start_count), DesktopDrainProgress::Waiting { unconfirmed })
                            if elapsed.as_secs_f64() > 0.0 && start_count >= *unconfirmed =>
                        {
                            let drained = f64::from(
                                u32::try_from(start_count - *unconfirmed).unwrap_or(u32::MAX),
                            );
                            drained / (elapsed.as_secs_f64() / 60.0)
                        }
                        _ => 0.0,
                    };
                    let next_refresh_s = harness
                        .session
                        .next_access_refresh_delay()
                        .map(|delay| delay.as_secs());
                    println!(
                        "[WAIT:evidence][+{:>3}s] progress={progress:?} rate={rate_per_min:.1}/min next_refresh_s={next_refresh_s:?} transport={:?}",
                        elapsed.as_secs(),
                        harness.cloud.transport_observation()
                    );
                    flush_stdout();
                    if let DesktopDrainProgress::Waiting { unconfirmed } = progress {
                        match last_unconfirmed {
                            Some((prev, _)) if unconfirmed < prev => {
                                last_unconfirmed = Some((unconfirmed, Instant::now()));
                            }
                            Some((prev, since))
                                if unconfirmed == prev
                                    && since.elapsed() >= Duration::from_secs(90) =>
                            {
                                return Err(format!(
                                    "execution evidence stalled at unconfirmed={unconfirmed} for 90s (transport={:?})",
                                    harness.cloud.transport_observation()
                                ));
                            }
                            None => last_unconfirmed = Some((unconfirmed, Instant::now())),
                            _ => {}
                        }
                    }
                    while elapsed >= next_log {
                        next_log += Duration::from_secs(30);
                    }
                }
                if elapsed > Duration::from_secs(timeout_secs) {
                    return Err(format!(
                        "execution evidence did not drain within {timeout_secs}s (transport={:?})",
                        harness.cloud.transport_observation()
                    ));
                }
                if last_wake.elapsed() >= Duration::from_secs(5) {
                    harness.cloud.wake_sync();
                    last_wake = Instant::now();
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            Err(err) => {
                return Err(format!(
                    "next_execution_evidence_upload failed while waiting for drain: {err:?}"
                ));
            }
        }
    }
}

pub(crate) async fn check_sync_postcondition(
    harness: &LiveHarness,
    label: &str,
    timeout_secs: u64,
) -> Result<Value, String> {
    let ev_ms = wait_execution_evidence_drained(harness, 240).await?;
    let (_, after) = wait_sync_drained(harness, 0, timeout_secs).await?;
    let transport = harness.cloud.transport_observation();
    println!(
        "[SYNC:{label}] evidence_drained_ms={ev_ms} pending={} rev={} recoveryRequired={} transport={transport:?}",
        after["pendingMutationCount"],
        after["appliedThroughServerRevision"],
        after["recoveryRequired"]
    );
    Ok(after)
}

pub(crate) fn read_detail_json(harness: &LiveHarness, domain: &str) -> Result<Value, String> {
    let req = from_json(json!({ "entityId": domain }))?;
    let snap = harness
        .host
        .read_domain_detail(req)
        .map_err(|err| format!("read_domain_detail({domain}) failed: {err:?}"))?;
    to_json(&snap)
}

pub(crate) fn read_dns_health_json(
    harness: &LiveHarness,
    query: &str,
    size: u16,
) -> Result<Value, String> {
    let req = from_json(json!({ "startIndex": 0, "size": size, "query": query }))?;
    let snap = harness
        .host
        .read_dns_health(req)
        .map_err(|err| format!("read_dns_health({query}) failed: {err:?}"))?;
    to_json(&snap)
}

pub(crate) fn find_market_listing(
    detail: &Value,
    marketplace: &str,
) -> Option<(String, Option<String>)> {
    detail["marketListings"]
        .as_array()?
        .iter()
        .find_map(|item| {
            if item["marketplace"].as_str() != Some(marketplace) {
                return None;
            }
            let conn = item["connectionId"].as_str()?.to_owned();
            let amount = item["askingPrice"]["amount"].as_str().map(str::to_owned);
            Some((conn, amount))
        })
}

pub(crate) fn market_actions(detail: &Value, marketplace: &str) -> Vec<String> {
    detail["marketListings"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|item| item["marketplace"].as_str() == Some(marketplace))
        .and_then(|item| item["actions"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_entry_matching_is_idempotent() {
        let entry = BackupAssetEntry {
            entity_id: "biteyou.com".to_owned(),
            note: Some("core hold".to_owned()),
            portfolio_id: None,
            tags: vec!["ai".to_owned()],
            target_price: Some(BackupTargetPrice {
                currency: "USD".to_owned(),
                amount: "2500".to_owned(),
            }),
        };
        let matching_asset = json!({
            "domain": "biteyou.com",
            "note": "core hold",
            "portfolioId": null,
            "tags": ["ai"],
            "targetPrice": { "currency": "USD", "amount": "2500" }
        });
        assert!(backup_metadata_matches(&matching_asset, &entry));
        let different_asset = json!({
            "domain": "biteyou.com",
            "note": null,
            "portfolioId": null,
            "tags": [],
            "targetPrice": null
        });
        assert!(!backup_metadata_matches(&different_asset, &entry));
    }

    #[test]
    fn loads_portable_backup_json_from_temp_dir() {
        let unique = gen_uuid_v4();
        let dir = std::env::temp_dir().join(format!("gd-backup-test-{unique}"));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let doc = json!({
            "schemaVersion": 1,
            "kind": "gooddealer-pre-v2-nonsecret-portfolio-backup",
            "assetCount": 1,
            "assets": [{
                "entityId": "alpha.cc",
                "note": "saved",
                "portfolioId": null,
                "tags": ["brand"],
                "targetPrice": { "currency": "USD", "amount": "1999" }
            }]
        });
        std::fs::write(
            dir.join("portable-portfolio-backup.json"),
            serde_json::to_vec(&doc).expect("serialize"),
        )
        .expect("write");
        let entries = load_backup_entries(&dir).expect("load entries");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].entity_id, "alpha.cc");
        assert!(entries[0].has_user_metadata());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
