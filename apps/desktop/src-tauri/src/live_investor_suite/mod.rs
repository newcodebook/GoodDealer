//! Headless backend live verification runner for all connected providers, sync, and workflows.
#![allow(clippy::print_stdout, clippy::print_stderr)]

mod stage1;
mod stage2;
mod stage3;

use crate::{
    native_cloud_runtime::NativeCloudCoordinator,
    native_cloud_session::{NativeCloudSession, PRODUCTION_CLOUD_ORIGIN},
    oauth_runtime::{DesktopOAuthRuntime, PRODUCTION_ACCOUNT_ORIGIN},
    provider_lane::{ProviderStatus, ProviderSubmission},
};
use gooddealer_local_storage::{DesktopApplicationRoot, DesktopDrainProgress, DesktopLocalHost};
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
    let command = args
        .get(position + 1)
        .map_or("stage1", String::as_str);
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
        "sync-diag" => run_sync_diag(&harness).await,
        "drain-evidence" => run_drain_evidence(&harness).await,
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

#[expect(
    clippy::too_many_lines,
    reason = "diagnostic command inspects sync, outbox, and projection queues sequentially"
)]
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
    let diag_start = Instant::now();
    let mut last_state: Option<(u64, u64, String)> = None;
    loop {
        let snap = to_json(
            &harness
                .host
                .read_sync_snapshot()
                .map_err(|err| format!("read_sync_snapshot poll failed: {err:?}"))?,
        )?;
        let pending = snap["pendingMutationCount"].as_u64().unwrap_or(u64::MAX);
        let rev = snap["appliedThroughServerRevision"].as_u64().unwrap_or(0);
        let obs = harness.cloud.transport_observation();
        let obs_desc = format!("{obs:?}");
        if last_state.as_ref() != Some(&(pending, rev, obs_desc.clone())) {
            println!(
                "[SYNC_DIAG][+{:>2}s] pending={pending} rev={rev} transport={obs_desc}",
                diag_start.elapsed().as_secs()
            );
            flush_stdout();
            last_state = Some((pending, rev, obs_desc));
        }
        if pending == 0 || diag_start.elapsed() >= Duration::from_secs(90) {
            break;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }

    let after = to_json(
        &harness
            .host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot after failed: {err:?}"))?,
    )?;
    let obs_after = harness.cloud.transport_observation();
    println!("[SYNC_DIAG][AFTER] sync={after} transport={obs_after:?}");
    flush_stdout();
    let pending_after = after["pendingMutationCount"].as_u64().unwrap_or(u64::MAX);
    let rejected_after = after["rejectedMutationCount"].as_u64().unwrap_or(u64::MAX);
    let conflicts_after = after["openConflictCount"].as_u64().unwrap_or(u64::MAX);
    if pending_after != 0 || rejected_after != 0 || conflicts_after != 0 {
        return Err(format!(
            "sync-diag did not drain cleanly: pending={pending_after} rejected={rejected_after} conflicts={conflicts_after}"
        ));
    }

    let pb = to_json(
        &harness
            .host
            .read_porkbun_registrar_status()
            .map_err(|err| format!("porkbun status failed: {err:?}"))?,
    )?;
    let pb_active = active_ids(pb["connections"].as_array());
    let (pb_cid, pb_label) = pb_active
        .first()
        .cloned()
        .ok_or_else(|| "no active Porkbun connection found for sync-diag".to_owned())?;
    let (pb_ms, pb_out) = submit_and_wait(
        harness,
        "porkbun-diag",
        NativeCloudCoordinator::porkbun_provider_status,
        "porkbun_",
        90,
        || harness.cloud.submit_porkbun_inventory_refresh(&harness.host, &pb_cid),
    )
    .await?;
    println!("[SYNC_DIAG][Porkbun] label={pb_label} ms={pb_ms} op={pb_out}");
    flush_stdout();
    if !pb_out.ends_with(":confirmed") {
        return Err(format!("Porkbun refresh not confirmed: op={pb_out}"));
    }

    let cf = to_json(
        &harness
            .host
            .read_cloudflare_registrar_account_status()
            .map_err(|err| format!("cloudflare account status failed: {err:?}"))?,
    )?;
    let cf_dns = cf["connections"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|row| row["state"].as_str() == Some("active") && row["hasDns"].as_bool() == Some(true))
        .and_then(|row| {
            Some((
                row["connectionId"].as_str()?.to_owned(),
                row["displayLabel"].as_str().unwrap_or("?").to_owned(),
            ))
        })
        .ok_or_else(|| "no active Cloudflare unified DNS connection found for sync-diag".to_owned())?;
    let (cf_cid, cf_label) = cf_dns;
    let (cf_ms, cf_out) = submit_and_wait(
        harness,
        "cf-dns-diag",
        NativeCloudCoordinator::cloudflare_registrar_account_status,
        "cloudflare_registrar_account_",
        180,
        || harness.cloud.submit_cloudflare_account_dns_refresh(&harness.host, &cf_cid),
    )
    .await?;
    println!("[SYNC_DIAG][Cloudflare:DNS] label={cf_label} ms={cf_ms} op={cf_out}");
    flush_stdout();
    if !cf_out.ends_with(":confirmed") {
        return Err(format!("Cloudflare DNS refresh not confirmed: op={cf_out}"));
    }
    harness.cloud.wake();
    tokio::time::sleep(Duration::from_secs(15)).await;
    let final_snap = to_json(
        &harness
            .host
            .read_sync_snapshot()
            .map_err(|err| format!("read_sync_snapshot final failed: {err:?}"))?,
    )?;
    let final_pending = final_snap["pendingMutationCount"].as_u64().unwrap_or(u64::MAX);
    let final_rejected = final_snap["rejectedMutationCount"].as_u64().unwrap_or(u64::MAX);
    let final_conflicts = final_snap["openConflictCount"].as_u64().unwrap_or(u64::MAX);
    println!("[SYNC_DIAG][FINAL] sync={final_snap}");
    flush_stdout();
    if final_pending != 0 || final_rejected != 0 || final_conflicts != 0 {
        return Err(format!(
            "sync-diag final state not drained: pending={final_pending} rejected={final_rejected} conflicts={final_conflicts}"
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
        let root = DesktopApplicationRoot::validate(&root_path)
            .map_err(|err| format!("validate local-host root {} failed: {err:?}", root_path.display()))?;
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
        );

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
        if let Some(sync) = host.read_sync_snapshot().ok().and_then(|v| to_json(&v).ok()) {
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
        let statuses = [
            ("provider", cloud.provider_status()),
            ("cf_acct", cloud.cloudflare_registrar_account_status()),
            ("afternic", cloud.afternic_provider_status()),
            ("sellerhub", cloud.sellerhub_provider_status()),
            ("porkbun", cloud.porkbun_provider_status()),
            ("godaddy", cloud.godaddy_provider_status()),
            ("aliyun", cloud.aliyun_provider_status()),
        ];
        if state == "active" && statuses.iter().all(|(_, st)| *st == ProviderStatus::Ready) {
            return Ok(());
        }
        let elapsed = start.elapsed();
        if elapsed >= next_log {
            let non_ready: Vec<String> = statuses
                .iter()
                .filter(|(_, st)| *st != ProviderStatus::Ready)
                .map(|(name, st)| format!("{name}={st:?}"))
                .collect();
            println!(
                "[BOOT][+{:>3}s] waiting lanes: business_state={state} non_ready=[{}]",
                elapsed.as_secs(),
                non_ready.join(", ")
            );
            flush_stdout();
            next_log += Duration::from_secs(15);
        }
        if elapsed > Duration::from_secs(180) {
            return Err(format!(
                "lanes did not recover within 180s (business={business} cf={:?} af={:?} sh={:?} pb={:?} gd={:?} al={:?})",
                cloud.cloudflare_registrar_account_status(),
                cloud.afternic_provider_status(),
                cloud.sellerhub_provider_status(),
                cloud.porkbun_provider_status(),
                cloud.godaddy_provider_status(),
                cloud.aliyun_provider_status(),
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
    let lo = low_bits ^ (u64::from(std::process::id()) << 32) ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15);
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

pub(crate) async fn submit_and_wait(
    harness: &LiveHarness,
    label: &str,
    lane_fn: impl Fn(&NativeCloudCoordinator) -> ProviderStatus,
    prefix: &str,
    timeout_secs: u64,
    submit: impl Fn() -> ProviderSubmission,
) -> Result<(u128, String), String> {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let start = Instant::now();
    let mut next_log = Duration::from_secs(15);
    loop {
        match submit() {
            ProviderSubmission::Accepted => break,
            ProviderSubmission::Busy | ProviderSubmission::RateLimited
                if Instant::now() < deadline =>
            {
                let elapsed = start.elapsed();
                if elapsed >= next_log {
                    println!(
                        "[WAIT:{label}][+{:>3}s] queue waiting (lane={:?} provider={:?})",
                        elapsed.as_secs(),
                        lane_fn(&harness.cloud),
                        harness.cloud.provider_status()
                    );
                    flush_stdout();
                    next_log += Duration::from_secs(15);
                }
                tokio::time::sleep(Duration::from_millis(1_000)).await;
            }
            other => return Err(format!("{label} submit failed: {other:?}")),
        }
    }
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    loop {
        tokio::time::sleep(Duration::from_millis(120)).await;
        let lane_status = lane_fn(&harness.cloud);
        if lane_status == ProviderStatus::Ready {
            let outcome = harness
                .cloud
                .last_provider_operation(
                    harness.host.authority_identity().as_ref(),
                    harness.host.provider_connection_generation(),
                )
                .filter(|record| record.kind.starts_with(prefix))
                .map_or_else(|| "none".to_owned(), |record| format!("{}:{}", record.kind, record.outcome));
            return Ok((start.elapsed().as_millis(), outcome));
        }
        let elapsed = start.elapsed();
        if elapsed >= next_log {
            println!(
                "[WAIT:{label}][+{:>3}s] in-flight (lane={lane_status:?} cf={:?})",
                elapsed.as_secs(),
                harness.cloud.provider_status()
            );
            flush_stdout();
            next_log += Duration::from_secs(15);
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "{label} did not settle within {timeout_secs}s (lane={lane_status:?})"
            ));
        }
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
        if pending == 0 && rejected == 0 && conflicts == 0 && (recovery_required || rev >= min_server_rev) {
            if recovery_required {
                println!(
                    "[SYNC] pendingMutationCount=0 rejected=0 conflicts=0 (recoveryRequired=true due to retired 2026-11-19 cursor; Native production apply_rebootstrap_plan intentionally Unavailable per rebootstrap-production-policy.test.mjs & docs/CURRENT_IMPLEMENTATION.md)"
                );
            }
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
                err @ (NativeOAuthError::CredentialRejected
                | NativeOAuthError::CallbackRejected),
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
            println!("[WAIT:evidence] refreshed OAuth access token next_refresh_s={next_refresh_s:?}");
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
                        (
                            Some(start_count),
                            DesktopDrainProgress::Waiting { unconfirmed },
                        ) if elapsed.as_secs_f64() > 0.0 && start_count >= *unconfirmed => {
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

pub(crate) fn find_market_listing(detail: &Value, marketplace: &str) -> Option<(String, Option<String>)> {
    detail["marketListings"].as_array()?.iter().find_map(|item| {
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

pub(crate) fn active_ids(connections: Option<&Vec<Value>>) -> Vec<(String, String)> {
    connections
        .into_iter()
        .flatten()
        .filter(|row| row["state"].as_str() == Some("active"))
        .filter_map(|row| {
            Some((
                row["connectionId"].as_str()?.to_owned(),
                row["displayLabel"].as_str().unwrap_or("?").to_owned(),
            ))
        })
        .collect()
}
