//! Stage 2: Dual-market reprice on `biteyou.com`, negative USD validation,
//! Afternic complex terms, and real 2-process mid-flight quit/reopen reconciliation.

use super::{
    LiveHarness, assert_write_allowed, check_sync_postcondition, find_market_listing, flush_stdout,
    from_json, market_actions, read_detail_json, submit_and_wait, to_json,
};
use crate::{
    native_cloud_runtime::NativeCloudCoordinator,
    provider_lane::{ProviderOperation, ProviderStatus},
};
use serde_json::{Value, json};
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

const DOMAIN: &str = "biteyou.com";

pub(crate) async fn run(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let detail = read_detail_json(h, DOMAIN)?;
    let (sh_conn, sh_amt) = find_market_listing(&detail, "spaceship")
        .ok_or("biteyou.com has no SellerHub listing observation")?;
    let (af_conn, af_amt) = find_market_listing(&detail, "afternic")
        .ok_or("biteyou.com has no Afternic listing observation")?;
    let sh_actions = market_actions(&detail, "spaceship");
    let af_actions = market_actions(&detail, "afternic");
    println!(
        "[STAGE2] baseline sh=({sh_conn}, {sh_amt:?}, {sh_actions:?}) af=({af_conn}, {af_amt:?}, {af_actions:?})"
    );
    let sh_base_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    let af_base_cents = parse_cents(af_amt.as_deref().ok_or("missing Afternic price")?)?;
    let af_base_usd = af_base_cents / 100;

    test_fractional_afternic_rejected(h, &af_conn)?;
    let safe_usd = (sh_base_cents / 100).max(af_base_usd).max(1000) + 10;
    let mut af_baseline: Option<AfternicBaseline> = None;
    let outcome = run_concurrent_and_complex(h, &sh_conn, &af_conn, safe_usd, &mut af_baseline).await;
    println!("[STAGE2] restoring exact baselines sh_cents={sh_base_cents} af_usd={af_base_usd}...");
    let restore = restore_both(
        h,
        &sh_conn,
        sh_base_cents,
        &af_conn,
        af_base_usd,
        af_baseline.as_ref(),
    )
    .await;
    if let Err(ref err) = restore {
        eprintln!("[STAGE2][RESTORE_ERROR] {err}");
    }
    outcome?;
    restore?;
    let sync = check_sync_postcondition(h, "stage2", 30).await?;
    println!("[STAGE2] PASSED finalPendingMutations={}", sync["pendingMutationCount"]);
    Ok(())
}

pub(crate) async fn run_restore(h: &LiveHarness, extra: &[String]) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let sh_cents: u64 = parse_arg(extra, "--sh-cents")?
        .parse()
        .map_err(|_| "invalid --sh-cents")?;
    let af_usd: u64 = parse_arg(extra, "--af-usd")?
        .parse()
        .map_err(|_| "invalid --af-usd")?;
    let af_floor_usd: u64 = parse_arg(extra, "--af-floor-usd")?
        .parse()
        .map_err(|_| "invalid --af-floor-usd")?;
    let af_minbid_usd: u64 = parse_arg(extra, "--af-minbid-usd")?
        .parse()
        .map_err(|_| "invalid --af-minbid-usd")?;

    let initial = read_detail_json(h, DOMAIN)?;
    let (sh_conn, _) = find_market_listing(&initial, "spaceship")
        .ok_or("biteyou.com has no SellerHub listing observation")?;
    let (af_conn, _) = find_market_listing(&initial, "afternic")
        .ok_or("biteyou.com has no Afternic listing observation")?;

    let sh_ref_ms = refresh_sellerhub(h, &sh_conn).await?;
    let af_ref_ms = refresh_afternic(h, &af_conn).await?;
    let detail = read_detail_json(h, DOMAIN)?;
    let (_, sh_amt) = find_market_listing(&detail, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing after refresh")?;
    let (_, af_amt) = find_market_listing(&detail, "afternic")
        .ok_or("biteyou.com missing Afternic listing after refresh")?;
    let cur_sh_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    println!(
        "[STAGE2][RESTORE] refreshed sh_ms={sh_ref_ms} af_ms={af_ref_ms} current_sh_cents={cur_sh_cents} target_sh_cents={sh_cents} current_af={af_amt:?} target_af=({af_usd}, floor={af_floor_usd}, minbid={af_minbid_usd})"
    );
    flush_stdout();

    if cur_sh_cents == sh_cents {
        println!("[STAGE2][RESTORE] SellerHub already at target {sh_cents} cents");
    } else {
        let sh_plan = preview_and_approve_sh(h, &sh_conn, sh_cents)?;
        let sh_res = poll_sh_plan(h, &sh_plan, 180).await?;
        println!("[STAGE2][RESTORE] SellerHub plan settled items={}", sh_res["items"]);
        flush_stdout();
        let sh_scan_ms = wait_sellerhub_scan_idle(h, &sh_conn, 90).await?;
        println!("[STAGE2][RESTORE] SellerHub follow-up scan idle in {sh_scan_ms}ms");
    }

    let af_patch = json!({
        "buynowPriceMicroUsd": af_usd * 1_000_000,
        "floorPriceMicroUsd": af_floor_usd * 1_000_000,
        "minbidPriceMicroUsd": af_minbid_usd * 1_000_000,
    });
    let (af_plan, af_before) = preview_and_approve_af_update(h, &af_conn, &af_patch)?;
    println!(
        "[STAGE2][RESTORE] Afternic before floor={:?} minbid={:?} hidden={:?}",
        af_before.floor_micro, af_before.minbid_micro, af_before.hidden
    );
    flush_stdout();
    let af_res = poll_af_plan(h, &af_plan, 180).await?;
    println!(
        "[STAGE2][RESTORE] Afternic settled state={} latest={}",
        af_res["state"], af_res["items"][0]["latest"]
    );
    flush_stdout();
    let af_post_ms = refresh_afternic(h, &af_conn).await?;

    let after = read_detail_json(h, DOMAIN)?;
    verify_market_prices(&after, sh_cents, af_usd * 100)?;
    let sync = check_sync_postcondition(h, "stage2-restore", 30).await?;
    println!(
        "[STAGE2][RESTORE] VERIFIED af_post_ms={af_post_ms} markets={} pendingMutations={}",
        after["marketListings"], sync["pendingMutationCount"]
    );
    Ok(())
}

fn test_fractional_afternic_rejected(h: &LiveHarness, af_conn: &str) -> Result<(), String> {
    let admission = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    let req = from_json(json!({
        "action": "update",
        "schemaVersion": 1,
        "connectionId": af_conn,
        "items": [{ "domain": DOMAIN, "patch": { "buynowPriceMicroUsd": 12_500_500u64 } }]
    }))?;
    if h.host.preview_afternic_listing_write(admission, req).is_ok() {
        return Err("expected fractional USD micro-USD on Afternic to fail closed".to_owned());
    }
    println!("[STAGE2][2A] fractional USD rejected by Host (PASS)");
    Ok(())
}

#[derive(Clone)]
struct AfternicBaseline {
    floor_micro: Option<u64>,
    minbid_micro: Option<u64>,
    hidden: Option<bool>,
}

async fn run_concurrent_and_complex(
    h: &LiveHarness,
    sh_conn: &str,
    af_conn: &str,
    safe_usd: u64,
    af_baseline: &mut Option<AfternicBaseline>,
) -> Result<(), String> {
    let updates_before = h.workspace_updates.load(Ordering::Relaxed);
    let sh_plan = preview_and_approve_sh(h, sh_conn, safe_usd * 100)?;
    let (af_plan, baseline) = preview_and_approve_af_update(
        h,
        af_conn,
        &json!({ "buynowPriceMicroUsd": safe_usd * 1_000_000 }),
    )?;
    *af_baseline = Some(baseline.clone());
    let start = Instant::now();
    let (sh_res, af_res) = tokio::join!(
        poll_sh_plan(h, &sh_plan, 180),
        poll_af_plan(h, &af_plan, 180),
    );
    let sh_plan_res = sh_res?;
    let af_plan_res = af_res?;
    let ms = start.elapsed().as_millis();
    let updates_delta = h.workspace_updates.load(Ordering::Relaxed) - updates_before;
    if sh_plan_res["items"][0]["state"].as_str() != Some("changed") {
        return Err(format!(
            "expected SellerHub item state=changed, got {}",
            sh_plan_res["items"]
        ));
    }
    let detail_immediately_after = read_detail_json(h, DOMAIN)?;
    let (_, sh_immediate_amt) = find_market_listing(&detail_immediately_after, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing immediately after BIN settle")?;
    let sh_immediate_cents =
        parse_cents(sh_immediate_amt.as_deref().ok_or("missing immediate SellerHub price")?)?;
    if sh_immediate_cents != safe_usd * 100 {
        return Err(format!(
            "SellerHub immediate BIN projection mismatch (without follow-up scan): want={} got={sh_immediate_cents} markets={}",
            safe_usd * 100,
            detail_immediately_after["marketListings"]
        ));
    }
    println!(
        "[STAGE2][2B] concurrent dual-market settle_ms={ms} targetUsd={safe_usd} workspaceUpdates={updates_delta} immediateShCents={sh_immediate_cents} shItems={} afItems={} marketsImmediatelyAfter={}",
        sh_plan_res["items"],
        af_plan_res["items"],
        detail_immediately_after["marketListings"]
    );

    let sh_followup_ms = wait_sellerhub_scan_idle(h, sh_conn, 90).await?;
    let af_refresh_ms = refresh_afternic(h, af_conn).await?;
    let detail_after_scan = read_detail_json(h, DOMAIN)?;
    verify_market_prices(&detail_after_scan, safe_usd * 100, safe_usd * 100)?;
    println!(
        "[STAGE2][2B] after_scan sh_followup_ms={sh_followup_ms} af_refresh_ms={af_refresh_ms} markets={}",
        detail_after_scan["marketListings"]
    );

    println!(
        "[STAGE2][2C] afternic before floor={:?} minbid={:?} hidden={:?}",
        baseline.floor_micro, baseline.minbid_micro, baseline.hidden
    );
    let complex_buynow_usd = safe_usd + 5;
    let minbid_base_usd = baseline.minbid_micro.unwrap_or(20_000_000) / 1_000_000;
    let next_minbid_usd = minbid_base_usd.max(20) + 5;
    let floor_base_usd = baseline.floor_micro.unwrap_or(0) / 1_000_000;
    let next_floor_usd = floor_base_usd
        .max(next_minbid_usd)
        .saturating_add(25)
        .min(complex_buynow_usd - 1);
    if next_minbid_usd > next_floor_usd || next_floor_usd >= complex_buynow_usd {
        return Err(format!(
            "invalid computed 2C Afternic terms minbid={next_minbid_usd} floor={next_floor_usd} buynow={complex_buynow_usd}"
        ));
    }
    let complex_patch = json!({
        "buynowPriceMicroUsd": complex_buynow_usd * 1_000_000,
        "floorPriceMicroUsd": next_floor_usd * 1_000_000,
        "minbidPriceMicroUsd": next_minbid_usd * 1_000_000,
    });
    let (af_complex_plan, _) = preview_and_approve_af_update(h, af_conn, &complex_patch)?;
    let complex_res = poll_af_plan(h, &af_complex_plan, 180).await?;
    if complex_res["state"].as_str() != Some("completed") {
        return Err(format!("expected 2C completed, got {complex_res}"));
    }
    println!(
        "[STAGE2][2C] Afternic complex terms settled state={} latest={}",
        complex_res["state"], complex_res["items"][0]["latest"]
    );
    let af_post_2c_ms = refresh_afternic(h, af_conn).await?;
    println!("[STAGE2][2C] post-2C afternic_refresh ms={af_post_2c_ms}");
    Ok(())
}

async fn restore_both(
    h: &LiveHarness,
    sh_conn: &str,
    sh_base_cents: u64,
    af_conn: &str,
    af_base_usd: u64,
    af_baseline: Option<&AfternicBaseline>,
) -> Result<(), String> {
    let sh_idle_ms = wait_sellerhub_scan_idle(h, sh_conn, 90).await?;
    let af_ref_ms = refresh_afternic(h, af_conn).await?;
    println!("[STAGE2][RESTORE] ready sh_idle_ms={sh_idle_ms} af_refresh_ms={af_ref_ms}");

    let cur_detail = read_detail_json(h, DOMAIN)?;
    let (_, cur_sh_amt) = find_market_listing(&cur_detail, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing before restore")?;
    let cur_sh_cents = parse_cents(cur_sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    let sh_plan = if cur_sh_cents == sh_base_cents {
        println!("[STAGE2][RESTORE] SellerHub already matches baseline {sh_base_cents} cents");
        None
    } else {
        Some(preview_and_approve_sh(h, sh_conn, sh_base_cents)?)
    };

    let mut patch = json!({ "buynowPriceMicroUsd": af_base_usd * 1_000_000 });
    if let Some(base) = af_baseline {
        if let Some(f) = base.floor_micro {
            patch["floorPriceMicroUsd"] = json!(f);
        }
        if let Some(m) = base.minbid_micro {
            patch["minbidPriceMicroUsd"] = json!(m);
        }
    }
    let (af_plan, _) = preview_and_approve_af_update(h, af_conn, &patch)?;

    match sh_plan {
        Some(sh_id) => {
            let (sh_res, af_res) = tokio::join!(
                poll_sh_plan(h, &sh_id, 180),
                poll_af_plan(h, &af_plan, 180),
            );
            sh_res?;
            af_res?;
        }
        None => {
            poll_af_plan(h, &af_plan, 180).await?;
        }
    }

    let sh_post_ms = wait_sellerhub_scan_idle(h, sh_conn, 90).await?;
    let af_post_ms = refresh_afternic(h, af_conn).await?;
    let final_detail = read_detail_json(h, DOMAIN)?;
    verify_market_prices(&final_detail, sh_base_cents, af_base_usd * 100)?;
    println!(
        "[STAGE2][RESTORE] verified sh_post_ms={sh_post_ms} af_post_ms={af_post_ms} markets={}",
        final_detail["marketListings"]
    );
    Ok(())
}

pub(crate) async fn run_reprice_start(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let detail = read_detail_json(h, DOMAIN)?;
    let (sh_conn, sh_amt) = find_market_listing(&detail, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing")?;
    let sh_base_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    let next_cents = sh_base_cents + 200;
    let plan_id = preview_and_approve_sh_no_wake(h, &sh_conn, next_cents)?;
    tokio::task::yield_now().await;
    let status_req = from_json(json!({ "schemaVersion": 1, "planId": plan_id }))?;
    let status = to_json(
        &h.host
            .read_sellerhub_bin_status(&status_req)
            .map_err(|e| format!("{e:?}"))?,
    )?;
    let state = status["plan"]["state"].as_str().unwrap_or("");
    let item_state = status["plan"]["items"][0]["state"].as_str().unwrap_or("");
    if state != "executing" || item_state != "queued" {
        return Err(format!(
            "unexpected sh plan state on start: state={state} item_state={item_state}"
        ));
    }
    println!(
        "RESUME_STATE sh_plan={plan_id} sh_base={sh_base_cents} state={state} item_state={item_state}"
    );
    super::flush_stdout();
    std::process::exit(0);
}

pub(crate) async fn run_reprice_resume(h: &LiveHarness, extra: &[String]) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let plan_id = parse_arg(extra, "--plan")?;
    let base_cents: u64 = parse_arg(extra, "--sh-base")?
        .parse()
        .map_err(|_| "invalid --sh-base")?;
    let detail_before = read_detail_json(h, DOMAIN)?;
    let (sh_conn, _) = find_market_listing(&detail_before, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing")?;

    let settled = poll_sh_plan(h, &plan_id, 180).await?;
    println!(
        "[STAGE2][2D] cold-start resumed plan={plan_id} settled_state={} items={}",
        settled["state"], settled["items"]
    );
    let resume_scan_ms = wait_sellerhub_scan_idle(h, &sh_conn, 90).await?;
    println!("[STAGE2][2D] post-resume SellerHub follow-up scan idle in {resume_scan_ms}ms");

    let detail_before_rollback = read_detail_json(h, DOMAIN)?;
    let (_, cur_sh_amt) = find_market_listing(&detail_before_rollback, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing before 2D rollback")?;
    let cur_sh_cents = parse_cents(cur_sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    if cur_sh_cents != base_cents {
        let rollback_plan = preview_and_approve_sh(h, &sh_conn, base_cents)?;
        poll_sh_plan(h, &rollback_plan, 180).await?;
        let rollback_scan_ms = wait_sellerhub_scan_idle(h, &sh_conn, 90).await?;
        println!("[STAGE2][2D] rollback follow-up scan idle in {rollback_scan_ms}ms");
    }

    let sync = check_sync_postcondition(h, "stage2-2d", 30).await?;
    let detail_final = read_detail_json(h, DOMAIN)?;
    let (_, final_sh_amt) = find_market_listing(&detail_final, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing at 2D end")?;
    let final_sh_cents = parse_cents(final_sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    if final_sh_cents != base_cents {
        return Err(format!(
            "2D rollback mismatch: expected sh_cents={base_cents}, got {final_sh_cents} markets={}",
            detail_final["marketListings"]
        ));
    }
    println!(
        "[STAGE2][2D] restored sh_cents={base_cents} finalMarkets={} pendingSync={}",
        detail_final["marketListings"], sync["pendingMutationCount"]
    );
    Ok(())
}

pub(crate) async fn wait_sellerhub_scan_idle(
    h: &LiveHarness,
    sh_conn: &str,
    timeout_secs: u64,
) -> Result<u128, String> {
    let start = Instant::now();
    h.cloud.wake_sellerhub_operations();
    let mut last_state = None;
    loop {
        let sh = to_json(
            &h.host
                .read_sellerhub_status()
                .map_err(|e| format!("read_sellerhub_status failed: {e:?}"))?,
        )?;
        let scan_pending = sh["connections"]
            .as_array()
            .and_then(|rows| {
                rows.iter()
                    .find(|row| row["connectionId"].as_str() == Some(sh_conn))
            })
            .and_then(|row| row["scanPending"].as_bool())
            .unwrap_or(true);
        let lane = h.cloud.sellerhub_provider_status();
        let lane_ready = lane == ProviderStatus::Ready;
        if last_state != Some((scan_pending, lane)) {
            println!(
                "[STAGE2][SH_SCAN][+{:>2}s] scanPending={scan_pending} lane={lane:?}",
                start.elapsed().as_secs()
            );
            flush_stdout();
            last_state = Some((scan_pending, lane));
        }
        if !scan_pending && lane_ready {
            return Ok(start.elapsed().as_millis());
        }
        if start.elapsed() > Duration::from_secs(timeout_secs) {
            return Err(format!(
                "SellerHub scanPending remained true after {timeout_secs}s (scan_pending={scan_pending} lane={lane:?})"
            ));
        }
        tokio::time::sleep(Duration::from_millis(1_000)).await;
    }
}

async fn refresh_sellerhub(h: &LiveHarness, sh_conn: &str) -> Result<u128, String> {
    let (ms, out) = submit_and_wait(
        h,
        "sellerhub-refresh",
        NativeCloudCoordinator::sellerhub_provider_status,
        "sellerhub_",
        90,
        || h.cloud.submit_sellerhub_inventory_refresh(&h.host, sh_conn),
    )
    .await?;
    if !out.ends_with(":confirmed") {
        return Err(format!(
            "sellerhub-refresh returned non-confirmed outcome {out} after {ms}ms"
        ));
    }
    Ok(ms)
}

async fn refresh_afternic(h: &LiveHarness, af_conn: &str) -> Result<u128, String> {
    let cid = af_conn.to_owned();
    let mut attempt = 0u8;
    loop {
        attempt += 1;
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
        if out.ends_with(":confirmed") {
            return Ok(ms);
        }
        if out == "afternic_refresh:retry_later" && attempt < 2 {
            println!(
                "[STAGE2][afternic-refresh] attempt={attempt} hit retry_later; cooling down 18s before retry"
            );
            flush_stdout();
            tokio::time::sleep(Duration::from_secs(18)).await;
            continue;
        }
        return Err(format!(
            "afternic-refresh returned non-confirmed outcome {out} after {ms}ms (attempt={attempt})"
        ));
    }
}

fn verify_market_prices(
    detail: &Value,
    expected_sh_cents: u64,
    expected_af_cents: u64,
) -> Result<(), String> {
    let (_, sh_amt) = find_market_listing(detail, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing in verification")?;
    let (_, af_amt) = find_market_listing(detail, "afternic")
        .ok_or("biteyou.com missing Afternic listing in verification")?;
    let sh_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    let af_cents = parse_cents(af_amt.as_deref().ok_or("missing Afternic price")?)?;
    if sh_cents != expected_sh_cents || af_cents != expected_af_cents {
        return Err(format!(
            "price mismatch: expected sh={expected_sh_cents} af={expected_af_cents}, got sh={sh_cents} af={af_cents} markets={}",
            detail["marketListings"]
        ));
    }
    Ok(())
}

fn parse_arg(extra: &[String], flag: &str) -> Result<String, String> {
    extra
        .windows(2)
        .find_map(|w| (w[0] == flag).then(|| w[1].clone()))
        .ok_or_else(|| format!("missing argument {flag}"))
}

fn preview_and_approve_sh_no_wake(
    h: &LiveHarness,
    conn_id: &str,
    price_cents: u64,
) -> Result<String, String> {
    let preview_req = from_json(json!({
        "schemaVersion": 1,
        "connectionId": conn_id,
        "items": [{ "domain": DOMAIN, "priceCents": price_cents }]
    }))?;
    let adm1 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    let plan = to_json(
        &h.host
            .preview_sellerhub_bin_price(&adm1, &preview_req)
            .map_err(|e| format!("preview_sellerhub_bin_price failed: {e:?}"))?,
    )?;
    let plan_id = plan["planId"].as_str().ok_or("missing sh planId")?.to_owned();
    let plan_hash = plan["planHash"].as_str().ok_or("missing sh planHash")?.to_owned();
    let app_req = from_json(json!({
        "schemaVersion": 1,
        "planId": plan_id,
        "planHash": plan_hash
    }))?;
    let _pwr = h
        .power_gate
        .hold_write_epoch(h.power_gate.snapshot().epoch)
        .map_err(|e| format!("hold_write_epoch failed: {e:?}"))?;
    let adm2 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    h.host
        .approve_sellerhub_bin_price(&adm2, &app_req)
        .map_err(|e| format!("approve_sellerhub_bin_price failed: {e:?}"))?;
    Ok(plan_id)
}

fn preview_and_approve_sh(
    h: &LiveHarness,
    conn_id: &str,
    price_cents: u64,
) -> Result<String, String> {
    let plan_id = preview_and_approve_sh_no_wake(h, conn_id, price_cents)?;
    h.cloud.wake_sellerhub_operations();
    Ok(plan_id)
}

fn preview_and_approve_af_update(
    h: &LiveHarness,
    conn_id: &str,
    patch: &Value,
) -> Result<(String, AfternicBaseline), String> {
    let adm1 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    let preview_req = from_json(json!({
        "action": "update",
        "schemaVersion": 1,
        "connectionId": conn_id,
        "items": [{ "domain": DOMAIN, "patch": patch }]
    }))?;
    let plan = to_json(
        &h.host
            .preview_afternic_listing_write(adm1, preview_req)
            .map_err(|e| format!("preview_afternic_listing_write failed: {e:?}"))?,
    )?;
    let before = &plan["items"][0]["before"];
    let baseline = AfternicBaseline {
        floor_micro: before["floorPriceMicroUsd"].as_u64(),
        minbid_micro: before["minbidPriceMicroUsd"].as_u64(),
        hidden: before["hidden"].as_bool(),
    };
    let plan_ref = plan["planRef"].as_str().ok_or("missing af planRef")?.to_owned();
    let plan_hash = plan["planHash"].as_str().ok_or("missing af planHash")?.to_owned();
    let app_req = from_json(json!({
        "schemaVersion": 1,
        "planRef": plan_ref,
        "planHash": plan_hash
    }))?;
    let _pwr = h
        .power_gate
        .hold_write_epoch(h.power_gate.snapshot().epoch)
        .map_err(|e| format!("hold_write_epoch failed: {e:?}"))?;
    let adm2 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    h.host
        .approve_afternic_listing_write(adm2, app_req)
        .map_err(|e| format!("approve_afternic_listing_write failed: {e:?}"))?;
    h.cloud.wake_afternic_listing_write();
    Ok((plan_ref, baseline))
}

async fn poll_sh_plan(h: &LiveHarness, plan_id: &str, timeout_secs: u64) -> Result<Value, String> {
    let start = Instant::now();
    loop {
        h.cloud.wake_sellerhub_operations();
        let req = from_json(json!({ "schemaVersion": 1, "planId": plan_id }))?;
        let st = to_json(
            &h.host
                .read_sellerhub_bin_status(&req)
                .map_err(|e| format!("read_sellerhub_bin_status failed: {e:?}"))?,
        )?;
        let plan = st["plan"].clone();
        let state = plan["state"].as_str().unwrap_or("");
        if state == "completed" {
            return Ok(plan);
        }
        if state == "partially_failed" || state == "expired" {
            return Err(format!("sellerhub bin plan failed state={state} plan={plan}"));
        }
        if start.elapsed() > Duration::from_secs(timeout_secs) {
            return Err(format!("sellerhub bin plan timeout state={state} plan={plan}"));
        }
        tokio::time::sleep(Duration::from_millis(1_000)).await;
    }
}

async fn poll_af_plan(h: &LiveHarness, plan_ref: &str, timeout_secs: u64) -> Result<Value, String> {
    let start = Instant::now();
    loop {
        h.cloud.wake_afternic_listing_write();
        let st = to_json(
            &h.host
                .read_afternic_listing_write_status(from_json(json!({ "schemaVersion": 1, "planRef": plan_ref }))?)
                .map_err(|e| format!("read_afternic_listing_write_status failed: {e:?}"))?,
        )?;
        let detail = st["detail"].clone();
        let state = detail["state"].as_str().unwrap_or("");
        if state == "completed" {
            return Ok(detail);
        }
        if state == "partially_failed" || state == "expired" {
            return Err(format!("afternic write plan failed state={state} detail={detail}"));
        }
        if start.elapsed() > Duration::from_secs(timeout_secs) {
            return Err(format!("afternic write plan timeout state={state} detail={detail}"));
        }
        tokio::time::sleep(Duration::from_millis(1_000)).await;
    }
}

pub(crate) fn parse_cents(amount: &str) -> Result<u64, String> {
    let trimmed = amount.trim();
    let (whole, frac) = trimmed.split_once('.').unwrap_or((trimmed, ""));
    let whole_u: u64 = whole.parse().map_err(|_| format!("invalid price {amount}"))?;
    let frac_padded = format!("{frac}00");
    let frac_u: u64 = frac_padded[..2]
        .parse()
        .map_err(|_| format!("invalid price fraction {amount}"))?;
    Ok(whole_u * 100 + frac_u)
}
