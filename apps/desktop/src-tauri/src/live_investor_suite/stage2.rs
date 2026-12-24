//! Stage 2: Dual-market reprice on `biteyou.com`, negative USD validation,
//! Afternic complex terms, and real 2-process mid-flight quit/reopen reconciliation.

use super::{
    LiveHarness, approve_workflow, approve_workflow_no_wake, assert_write_allowed,
    check_sync_postcondition, find_market_listing, flush_stdout, market_actions,
    poll_workflow_settled, preview_workflow, read_detail_json, refresh_platform,
};
use gooddealer_local_storage::{
    MarketplaceListingTermsSpec, MarketplaceTargetSpec, WorkflowIntentSpec,
};
use serde_json::Value;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

const DOMAIN: &str = "biteyou.com";

fn make_terms(
    buy_now_cents: Option<u64>,
    floor_price_cents: Option<u64>,
    min_offer_cents: Option<u64>,
) -> MarketplaceListingTermsSpec {
    MarketplaceListingTermsSpec {
        currency: "USD".to_owned(),
        buy_now_cents,
        floor_price_cents,
        min_offer_cents,
        auto_accept_cents: None,
        hidden: None,
        lease_to_own: None,
        lease_max_months: None,
        for_sale: None,
        disclosure_accepted: true,
        extensions: None,
    }
}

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

    test_fractional_afternic_rejected(h)?;
    let safe_usd = (sh_base_cents / 100).max(af_base_usd).max(1000) + 10;
    let outcome = run_concurrent_and_complex(h, safe_usd).await;
    println!("[STAGE2] restoring exact baselines sh_cents={sh_base_cents} af_usd={af_base_usd}...");
    let restore = restore_both(h, sh_base_cents, af_base_usd).await;
    if let Err(ref err) = restore {
        eprintln!("[STAGE2][RESTORE_ERROR] {err}");
    }
    outcome?;
    restore?;
    let sync = check_sync_postcondition(h, "stage2", 30).await?;
    println!(
        "[STAGE2] PASSED finalPendingMutations={}",
        sync["pendingMutationCount"]
    );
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

    let (sh_ref_ms, _) = refresh_platform(h, "spaceship").await?;
    let (af_ref_ms, _) = refresh_afternic_with_retry(h).await?;
    let detail = read_detail_json(h, DOMAIN)?;
    let (_, sh_amt) = find_market_listing(&detail, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing after refresh")?;
    let cur_sh_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    println!(
        "[STAGE2][RESTORE] refreshed sh_ms={sh_ref_ms} af_ms={af_ref_ms} current_sh_cents={cur_sh_cents} target_sh_cents={sh_cents} target_af=({af_usd}, floor={af_floor_usd}, minbid={af_minbid_usd})"
    );
    flush_stdout();

    if cur_sh_cents != sh_cents {
        let sh_plan = preview_and_approve_reprice(h, "spaceship", sh_cents)?;
        poll_workflow_settled(h, &sh_plan, 180).await?;
    }

    let af_intent = WorkflowIntentSpec::UpdateListingTerms {
        targets: vec![MarketplaceTargetSpec {
            entity_id: DOMAIN.to_owned(),
            target_platforms: vec!["afternic".to_owned()],
            terms: make_terms(
                Some(af_usd * 100),
                Some(af_floor_usd * 100),
                Some(af_minbid_usd * 100),
            ),
        }],
    };
    let af_pv = preview_workflow(h, &af_intent)?;
    approve_workflow(h, &af_pv, false)?;
    poll_workflow_settled(h, &af_pv.plan_id, 180).await?;
    let (af_post_ms, _) = refresh_afternic_with_retry(h).await?;

    let after = read_detail_json(h, DOMAIN)?;
    verify_market_prices(&after, sh_cents, af_usd * 100)?;
    let sync = check_sync_postcondition(h, "stage2-restore", 30).await?;
    println!(
        "[STAGE2][RESTORE] VERIFIED af_post_ms={af_post_ms} markets={} pendingMutations={}",
        after["marketListings"], sync["pendingMutationCount"]
    );
    Ok(())
}

fn test_fractional_afternic_rejected(h: &LiveHarness) -> Result<(), String> {
    let intent = WorkflowIntentSpec::RepriceListings {
        targets: vec![MarketplaceTargetSpec {
            entity_id: DOMAIN.to_owned(),
            target_platforms: vec!["afternic".to_owned()],
            terms: make_terms(Some(12_345), None, None),
        }],
    };
    if preview_workflow(h, &intent).is_ok() {
        return Err("expected fractional USD cents on Afternic to fail closed".to_owned());
    }
    println!("[STAGE2][2A] fractional USD rejected by Host (PASS)");
    Ok(())
}

async fn run_concurrent_and_complex(h: &LiveHarness, safe_usd: u64) -> Result<(), String> {
    let updates_before = h.workspace_updates.load(Ordering::Relaxed);
    let sh_plan = preview_and_approve_reprice(h, "spaceship", safe_usd * 100)?;
    let af_plan = preview_and_approve_reprice(h, "afternic", safe_usd * 100)?;
    let start = Instant::now();
    let (sh_res, af_res) = tokio::join!(
        poll_workflow_settled(h, &sh_plan, 180),
        poll_workflow_settled(h, &af_plan, 180),
    );
    let _ = sh_res?;
    let _ = af_res?;
    let ms = start.elapsed().as_millis();
    let updates_delta = h.workspace_updates.load(Ordering::Relaxed) - updates_before;

    let detail_immediately_after = read_detail_json(h, DOMAIN)?;
    verify_market_prices(&detail_immediately_after, safe_usd * 100, safe_usd * 100)?;
    println!(
        "[STAGE2][2B] 0ms dual-market projection settle_ms={ms} targetUsd={safe_usd} updates={updates_delta}"
    );

    let _ = refresh_platform(h, "spaceship").await?;
    let _ = refresh_afternic_with_retry(h).await?;

    let complex_buynow_usd = safe_usd + 5;
    let next_minbid_usd = 25u64;
    let next_floor_usd = 50u64.min(complex_buynow_usd - 1);
    let complex_intent = WorkflowIntentSpec::UpdateListingTerms {
        targets: vec![MarketplaceTargetSpec {
            entity_id: DOMAIN.to_owned(),
            target_platforms: vec!["afternic".to_owned()],
            terms: make_terms(
                Some(complex_buynow_usd * 100),
                Some(next_floor_usd * 100),
                Some(next_minbid_usd * 100),
            ),
        }],
    };
    let pv = preview_workflow(h, &complex_intent)?;
    approve_workflow(h, &pv, false)?;
    let _ = poll_workflow_settled(h, &pv.plan_id, 180).await?;
    let (af_post_2c_ms, _) = refresh_afternic_with_retry(h).await?;
    println!("[STAGE2][2C] Afternic complex terms settled; post_refresh_ms={af_post_2c_ms}");
    Ok(())
}

async fn restore_both(h: &LiveHarness, sh_base_cents: u64, af_base_usd: u64) -> Result<(), String> {
    let sh_plan = preview_and_approve_reprice(h, "spaceship", sh_base_cents)?;
    let af_plan = preview_and_approve_reprice(h, "afternic", af_base_usd * 100)?;
    let (sh_res, af_res) = tokio::join!(
        poll_workflow_settled(h, &sh_plan, 180),
        poll_workflow_settled(h, &af_plan, 180),
    );
    sh_res?;
    af_res?;
    let _ = refresh_platform(h, "spaceship").await?;
    let _ = refresh_afternic_with_retry(h).await?;
    let final_detail = read_detail_json(h, DOMAIN)?;
    verify_market_prices(&final_detail, sh_base_cents, af_base_usd * 100)?;
    println!(
        "[STAGE2][RESTORE] verified markets={}",
        final_detail["marketListings"]
    );
    Ok(())
}

pub(crate) async fn run_reprice_start(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let detail = read_detail_json(h, DOMAIN)?;
    let (_, sh_amt) =
        find_market_listing(&detail, "spaceship").ok_or("biteyou.com missing SellerHub listing")?;
    let sh_base_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    let intent = WorkflowIntentSpec::RepriceListings {
        targets: vec![MarketplaceTargetSpec {
            entity_id: DOMAIN.to_owned(),
            target_platforms: vec!["spaceship".to_owned()],
            terms: make_terms(Some(sh_base_cents + 200), None, None),
        }],
    };
    let preview = preview_workflow(h, &intent)?;
    approve_workflow_no_wake(h, &preview, false)?;
    tokio::task::yield_now().await;
    let status = h
        .host
        .read_workflow_plan_status(&preview.plan_id)
        .map_err(|e| format!("{e:?}"))?
        .ok_or("missing plan status after approve")?;
    let step_state = status
        .steps
        .first()
        .map_or("", |s| s.effective_status.as_str());
    println!(
        "RESUME_STATE sh_plan={} sh_base={} state={} item_state={}",
        preview.plan_id, sh_base_cents, status.plan_phase, step_state
    );
    flush_stdout();
    std::process::exit(0);
}

pub(crate) async fn run_reprice_resume(h: &LiveHarness, extra: &[String]) -> Result<(), String> {
    assert_write_allowed(DOMAIN)?;
    let plan_id = parse_arg(extra, "--plan")?;
    let base_cents: u64 = parse_arg(extra, "--sh-base")?
        .parse()
        .map_err(|_| "invalid --sh-base")?;
    let settled = poll_workflow_settled(h, &plan_id, 180).await?;
    println!(
        "[STAGE2][2D] cold-start resumed plan={plan_id} settled_phase={}",
        settled.plan_phase
    );
    let rollback = preview_and_approve_reprice(h, "spaceship", base_cents)?;
    poll_workflow_settled(h, &rollback, 180).await?;
    let sync = check_sync_postcondition(h, "stage2-2d", 30).await?;
    let detail_final = read_detail_json(h, DOMAIN)?;
    let (_, final_sh_amt) = find_market_listing(&detail_final, "spaceship")
        .ok_or("biteyou.com missing SellerHub listing at 2D end")?;
    let final_sh_cents = parse_cents(final_sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    if final_sh_cents != base_cents {
        return Err(format!(
            "2D rollback mismatch: expected sh_cents={base_cents}, got {final_sh_cents}"
        ));
    }
    println!(
        "[STAGE2][2D] restored sh_cents={base_cents} pendingSync={}",
        sync["pendingMutationCount"]
    );
    Ok(())
}

async fn refresh_afternic_with_retry(h: &LiveHarness) -> Result<(u128, usize), String> {
    match refresh_platform(h, "afternic").await {
        Ok(res) => Ok(res),
        Err(err) if err.contains("retry_later") => {
            tokio::time::sleep(Duration::from_secs(18)).await;
            refresh_platform(h, "afternic").await
        }
        Err(err) => Err(err),
    }
}

fn preview_and_approve_reprice(
    h: &LiveHarness,
    platform: &str,
    price_cents: u64,
) -> Result<String, String> {
    let intent = WorkflowIntentSpec::RepriceListings {
        targets: vec![MarketplaceTargetSpec {
            entity_id: DOMAIN.to_owned(),
            target_platforms: vec![platform.to_owned()],
            terms: make_terms(Some(price_cents), None, None),
        }],
    };
    let preview = preview_workflow(h, &intent)?;
    approve_workflow(h, &preview, false)?;
    Ok(preview.plan_id)
}

fn verify_market_prices(
    detail: &Value,
    expected_sh_cents: u64,
    expected_af_cents: u64,
) -> Result<(), String> {
    let (_, sh_amt) =
        find_market_listing(detail, "spaceship").ok_or("biteyou.com missing SellerHub listing")?;
    let (_, af_amt) =
        find_market_listing(detail, "afternic").ok_or("biteyou.com missing Afternic listing")?;
    let sh_cents = parse_cents(sh_amt.as_deref().ok_or("missing SellerHub price")?)?;
    let af_cents = parse_cents(af_amt.as_deref().ok_or("missing Afternic price")?)?;
    if sh_cents != expected_sh_cents || af_cents != expected_af_cents {
        return Err(format!(
            "price mismatch: expected sh={expected_sh_cents} af={expected_af_cents}, got sh={sh_cents} af={af_cents}"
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

pub(crate) fn parse_cents(amount: &str) -> Result<u64, String> {
    let trimmed = amount.trim();
    let (whole, frac) = trimmed.split_once('.').unwrap_or((trimmed, ""));
    let whole_u: u64 = whole
        .parse()
        .map_err(|_| format!("invalid price {amount}"))?;
    let frac_padded = format!("{frac}00");
    let frac_u: u64 = frac_padded[..2]
        .parse()
        .map_err(|_| format!("invalid price fraction {amount}"))?;
    Ok(whole_u * 100 + frac_u)
}
