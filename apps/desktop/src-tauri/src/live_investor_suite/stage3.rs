//! Stage 3: Cross-platform `SellerHub` create -> unified Cloudflare DNS gate & TXT auto-verify
//! -> delist + TXT secret filtering (`aie.cc`), plus non-Cloudflare guard (`biteyou.com`).

use super::{
    LiveHarness, active_ids, assert_write_allowed, check_sync_postcondition, find_market_listing,
    flush_stdout, from_json, read_detail_json, read_dns_health_json, submit_and_wait, to_json,
};
use crate::{
    command_handlers::sellerhub_dns::DnsPreviewOperation,
    native_cloud_runtime::NativeCloudCoordinator,
    provider_lane::{ProviderOperation, ProviderStatus, ProviderSubmission},
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub(crate) async fn run(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed("aie.cc")?;
    ensure_aie_cloudflare_verified(h)?;
    verify_biteyou_not_cloudflare_bound(h)?;

    let detail = read_detail_json(h, "aie.cc")?;
    if let Some((sh_conn, _)) = find_market_listing(&detail, "spaceship") {
        println!("[STAGE3] aie.cc already listed on SellerHub (conn={sh_conn}); skipping create/delist to preserve pre-existing listing");
    } else {
        run_aie_sellerhub_create_dns_delist(h).await?;
    }

    let sync = check_sync_postcondition(h, "stage3", 30).await?;
    println!("[STAGE3] ALL CHECKS PASSED pendingMutations={}", sync["pendingMutationCount"]);
    Ok(())
}

pub(crate) async fn settle_pending_aie_plan(
    h: &LiveHarness,
    parent_plan_id: &str,
) -> Result<(), String> {
    assert_write_allowed("aie.cc")?;
    ensure_aie_cloudflare_verified(h)?;
    let sh = to_json(&h.host.read_sellerhub_status().map_err(|e| format!("{e:?}"))?)?;
    let (sh_conn, _) = active_ids(sh["connections"].as_array())
        .into_iter()
        .next()
        .ok_or("no active SellerHub connection")?;

    let pre_txt_count = read_aie_txt_count(h)?;
    let pre_digests = h
        .host
        .cloudflare_dns_verification_digests("aie.cc")
        .map_err(|e| format!("cloudflare_dns_verification_digests(pre) failed: {e:?}"))?;

    let final_create = wait_create_settled(h, parent_plan_id, 240).await?;
    println!("[STAGE3][SETTLE] sellerhub_create settled={final_create}");
    let item_state = final_create["items"][0]["state"].as_str().unwrap_or("");
    if item_state != "published" {
        return Err(format!(
            "sellerhub_create expected item state=published, got state={item_state:?} plan={final_create}"
        ));
    }

    // Immediate 0ms create projection check (before any full inventory scan).
    let immediate_after_create = read_detail_json(h, "aie.cc")?;
    let (_, immediate_amt) = find_market_listing(&immediate_after_create, "spaceship")
        .ok_or_else(|| {
            format!(
                "aie.cc missing SellerHub listing immediately after published create: {}",
                immediate_after_create["marketListings"]
            )
        })?;
    let immediate_cents = super::stage2::parse_cents(
        immediate_amt
            .as_deref()
            .ok_or("missing SellerHub price immediately after create")?,
    )?;
    if immediate_cents != 9_876_500 {
        return Err(format!(
            "aie.cc immediate create price mismatch: want=9876500 got={immediate_cents}"
        ));
    }
    println!(
        "[STAGE3][SETTLE] 0ms immediate Create projection verified (aie.cc={immediate_cents} cents)"
    );

    verify_cf_dns_excludes_txt(h, pre_txt_count, pre_digests.len(), true).await?;
    let create_scan_ms = super::stage2::wait_sellerhub_scan_idle(h, &sh_conn, 90).await?;
    println!("[STAGE3][SETTLE] SellerHub post-create follow-up scan idle ({create_scan_ms}ms)");
    delist_aie_and_verify(h, &sh_conn).await?;

    let sync = check_sync_postcondition(h, "stage3-settle", 30).await?;
    println!(
        "[STAGE3][SETTLE] ALL CHECKS PASSED pendingMutations={}",
        sync["pendingMutationCount"]
    );
    Ok(())
}

fn ensure_aie_cloudflare_verified(h: &LiveHarness) -> Result<(), String> {
    let dns = read_dns_health_json(h, "aie.cc", 10)?;
    let row = dns["window"]["rows"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["entityId"].as_str() == Some("aie.cc")))
        .ok_or("aie.cc missing from dnsHealth read")?;
    let val_status = row["zoneBinding"]["validationStatus"].as_str().unwrap_or("");
    let read_gen = dns["readGeneration"].as_u64().ok_or("missing readGen")?;
    if row["zoneBinding"].is_null() || val_status != "verified" {
        let candidate = row["zoneCandidates"]
            .as_array()
            .and_then(|cands| {
                cands
                    .iter()
                    .find(|c| c["providerKind"].as_str() == Some("cloudflare"))
            })
            .ok_or_else(|| format!("aie.cc lacks Cloudflare zone candidate: {row}"))?;
        let confirm = candidate["requiresConfirmation"].as_bool().unwrap_or(false);
        let req = from_json(json!({
            "schemaVersion": 1,
            "expectedReadGeneration": read_gen,
            "entityId": "aie.cc",
            "targetProvider": "cloudflare",
            "userConfirmed": confirm
        }))?;
        let receipt = to_json(
            &h.host
                .bind_domain_asset_provider(req)
                .map_err(|e| format!("bind_domain_asset_provider(aie.cc) failed: {e:?}"))?,
        )?;
        println!("[STAGE3] bound aie.cc to Cloudflare Zone: status={}", receipt["validationStatus"]);
    } else {
        println!("[STAGE3] aie.cc already Cloudflare verified zone={}", row["zoneBinding"]["zoneLabel"]);
    }
    Ok(())
}

fn verify_biteyou_not_cloudflare_bound(h: &LiveHarness) -> Result<(), String> {
    let dns = read_dns_health_json(h, "biteyou.com", 10)?;
    let row = dns["window"]["rows"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["entityId"].as_str() == Some("biteyou.com")))
        .ok_or("biteyou.com missing from dnsHealth read")?;
    let is_cf_verified = row["zoneBinding"]["providerKind"].as_str() == Some("cloudflare")
        && row["zoneBinding"]["validationStatus"].as_str() == Some("verified");
    if is_cf_verified {
        return Err(format!("biteyou.com (non-Cloudflare NS) must not be cloudflare-verified: {row}"));
    }
    println!("[STAGE3] biteyou.com non-Cloudflare guard PASS row={row}");
    Ok(())
}

async fn run_aie_sellerhub_create_dns_delist(h: &LiveHarness) -> Result<(), String> {
    let sh = to_json(&h.host.read_sellerhub_status().map_err(|e| format!("{e:?}"))?)?;
    let (sh_conn, _) = active_ids(sh["connections"].as_array())
        .into_iter()
        .next()
        .ok_or("no active SellerHub connection")?;

    let pre_txt_count = read_aie_txt_count(h)?;
    let pre_digests = h
        .host
        .cloudflare_dns_verification_digests("aie.cc")
        .map_err(|e| format!("cloudflare_dns_verification_digests(pre) failed: {e:?}"))?;

    let preview_req = from_json(json!({
        "schemaVersion": 1,
        "connectionId": sh_conn,
        "items": [{ "domain": "aie.cc", "priceCents": 9_876_500u64 }]
    }))?;
    let adm1 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    let preview = to_json(
        &h.host
            .preview_sellerhub_create(&adm1, &preview_req)
            .map_err(|e| format!("preview_sellerhub_create failed: {e:?}"))?,
    )?;
    let parent_plan_id = preview["planId"].as_str().ok_or("missing create planId")?.to_owned();
    let plan_hash = preview["planHash"].as_str().ok_or("missing create planHash")?.to_owned();

    {
        let _pwr = h.power_gate.hold_write_epoch(h.power_gate.snapshot().epoch).map_err(|e| format!("{e:?}"))?;
        let adm2 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
        let app_req = from_json(json!({
            "schemaVersion": 1,
            "planId": parent_plan_id,
            "planHash": plan_hash
        }))?;
        h.host
            .approve_sellerhub_create(&adm2, &app_req)
            .map_err(|e| format!("approve_sellerhub_create failed: {e:?}"))?;
    }
    h.cloud.wake_sellerhub_operations();

    let create_st = read_create_status(h, &parent_plan_id)?;
    let phase = create_st["plan"]["phase"].as_str().unwrap_or("");
    let dns_verified_ran = phase == "awaiting_dns_scope";
    println!("[STAGE3] sellerhub_create approved plan={parent_plan_id} initialPhase={phase}");
    if dns_verified_ran {
        drive_dns_verification(h, &parent_plan_id).await?;
    }

    let final_create = wait_create_settled(h, &parent_plan_id, 240).await?;
    println!("[STAGE3] sellerhub_create settled={final_create}");
    let item_state = final_create["items"][0]["state"].as_str().unwrap_or("");
    if item_state != "published" {
        return Err(format!(
            "sellerhub_create expected item state=published, got state={item_state:?} plan={final_create}"
        ));
    }

    // Immediate 0ms create projection check (before any full inventory scan).
    let immediate_after_create = read_detail_json(h, "aie.cc")?;
    let (_, immediate_amt) = find_market_listing(&immediate_after_create, "spaceship")
        .ok_or_else(|| {
            format!(
                "aie.cc missing SellerHub listing immediately after published create: {}",
                immediate_after_create["marketListings"]
            )
        })?;
    let immediate_cents = super::stage2::parse_cents(
        immediate_amt
            .as_deref()
            .ok_or("missing SellerHub price immediately after create")?,
    )?;
    if immediate_cents != 9_876_500 {
        return Err(format!(
            "aie.cc immediate create price mismatch: want=9876500 got={immediate_cents}"
        ));
    }
    println!("[STAGE3] 0ms immediate Create projection verified (aie.cc={immediate_cents} cents)");

    verify_cf_dns_excludes_txt(h, pre_txt_count, pre_digests.len(), dns_verified_ran).await?;
    let create_scan_ms = super::stage2::wait_sellerhub_scan_idle(h, &sh_conn, 90).await?;
    println!("[STAGE3] SellerHub post-create follow-up scan idle ({create_scan_ms}ms)");
    delist_aie_and_verify(h, &sh_conn).await?;
    Ok(())
}

async fn drive_dns_verification(h: &LiveHarness, parent_plan_id: &str) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let rx = loop {
        while h.cloud.sellerhub_provider_status() != ProviderStatus::Ready {
            if Instant::now() >= deadline {
                return Err(format!(
                    "sellerhub lane did not become Ready within 30s before SellerHubDnsPreview (status={:?})",
                    h.cloud.sellerhub_provider_status()
                ));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let req = from_json(json!({
            "schemaVersion": 1,
            "parentPlanId": parent_plan_id,
            "domain": "aie.cc"
        }))?;
        let (op, rx) = DnsPreviewOperation::new(req);
        let submit = h.cloud.submit_provider(&ProviderOperation::SellerHubDnsPreview(op));
        match submit {
            ProviderSubmission::Accepted => break rx,
            ProviderSubmission::Busy if Instant::now() < deadline => {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            other => return Err(format!("SellerHubDnsPreview rejected: {other:?}")),
        }
    };
    let dns_preview = tokio::time::timeout(Duration::from_secs(40), rx)
        .await
        .map_err(|_| "SellerHubDnsPreview timeout".to_owned())?
        .map_err(|_| "SellerHubDnsPreview channel closed".to_owned())?
        .map_err(|code| format!("SellerHubDnsPreview error={code}"))?;
    let preview_json = to_json(&dns_preview)?;
    println!(
        "[STAGE3] sellerhub_dns preview dnsLabel={} owners={}",
        preview_json["dnsConnectionLabel"], preview_json["owners"]
    );
    let dns_plan_id = preview_json["planId"].as_str().ok_or("missing dns planId")?;
    let dns_plan_hash = preview_json["planHash"].as_str().ok_or("missing dns planHash")?;
    let _pwr = h.power_gate.hold_write_epoch(h.power_gate.snapshot().epoch).map_err(|e| format!("{e:?}"))?;
    let adm = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    let approve_req = from_json(json!({
        "schemaVersion": 1,
        "planId": dns_plan_id,
        "planHash": dns_plan_hash
    }))?;
    h.host
        .approve_sellerhub_dns(&adm, &approve_req)
        .map_err(|e| format!("approve_sellerhub_dns failed: {e:?}"))?;
    h.cloud.wake_sellerhub_operations();
    Ok(())
}

async fn wait_create_settled(
    h: &LiveHarness,
    parent_plan_id: &str,
    timeout_secs: u64,
) -> Result<Value, String> {
    let start = Instant::now();
    let mut last_snapshot = String::new();
    loop {
        h.cloud.wake_sellerhub_operations();
        let st = read_create_status(h, parent_plan_id)?;
        let dns = read_dns_status(h, parent_plan_id)?;
        let phase = st["plan"]["phase"].as_str().unwrap_or("");
        let item_state = st["plan"]["items"][0]["state"].as_str().unwrap_or("");
        let dns_phase = dns["progress"]["phase"].as_str().unwrap_or("");
        let snap = format!("create=({phase},{item_state}) dns=({dns_phase},{})", dns["progress"]["records"]);
        if snap != last_snapshot {
            println!("[STAGE3][+{:>3}s] {snap}", start.elapsed().as_secs());
            flush_stdout();
            last_snapshot = snap;
        }
        if phase == "completed" {
            return Ok(st["plan"].clone());
        }
        if start.elapsed() > Duration::from_secs(timeout_secs) {
            return Err(format!(
                "sellerhub_create did not settle within {timeout_secs}s: {}",
                st["plan"]
            ));
        }
        tokio::time::sleep(Duration::from_millis(2_000)).await;
    }
}

fn read_aie_txt_count(h: &LiveHarness) -> Result<u64, String> {
    let dns = read_dns_health_json(h, "aie.cc", 10)?;
    dns["window"]["rows"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["entityId"].as_str() == Some("aie.cc")))
        .and_then(|row| row["observation"]["recordCounts"]["txt"].as_u64())
        .ok_or_else(|| format!("aie.cc missing DNS observation TXT count: {dns}"))
}

async fn verify_cf_dns_excludes_txt(
    h: &LiveHarness,
    pre_txt_count: u64,
    pre_digest_count: usize,
    dns_verified_ran: bool,
) -> Result<(), String> {
    let digests = h
        .host
        .cloudflare_dns_verification_digests("aie.cc")
        .map_err(|e| format!("cloudflare_dns_verification_digests failed: {e:?}"))?;
    let cf = to_json(&h.host.read_cloudflare_registrar_account_status().map_err(|e| format!("{e:?}"))?)?;
    let (cid, _) = active_ids(cf["connections"].as_array())
        .into_iter()
        .next()
        .ok_or("no active Cloudflare unified account connection for post-TXT verification")?;
    let (ms, out) = submit_and_wait(
        h,
        "cf-dns-post-txt-refresh",
        NativeCloudCoordinator::cloudflare_registrar_account_status,
        "cloudflare_registrar_account_",
        180,
        || h.cloud.submit_cloudflare_account_dns_refresh(&h.host, &cid),
    )
    .await?;
    println!(
        "[STAGE3] Cloudflare DNS post-TXT refresh ms={ms} op={out} storedDigests={} preDigests={pre_digest_count}",
        digests.len()
    );
    if !out.ends_with(":confirmed") {
        return Err(format!(
            "Cloudflare DNS post-TXT refresh failed: op={out} after {ms}ms"
        ));
    }
    if dns_verified_ran && (digests.is_empty() || digests.len() < pre_digest_count) {
        return Err(format!(
            "expected SellerHub DNS verification digest recorded for aie.cc (pre={pre_digest_count}, post={})",
            digests.len()
        ));
    }
    let post_txt_count = read_aie_txt_count(h)?;
    if post_txt_count != pre_txt_count {
        return Err(format!(
            "aie.cc TXT record count changed after verification (expected verification TXT excluded): pre={pre_txt_count} post={post_txt_count}"
        ));
    }
    let dns = read_dns_health_json(h, "aie.cc", 10)?;
    println!("[STAGE3] aie.cc post-TXT dnsHealth (txt={post_txt_count})={}", dns["window"]["rows"]);
    Ok(())
}

async fn delist_aie_and_verify(h: &LiveHarness, sh_conn: &str) -> Result<(), String> {
    let detail_pre = read_detail_json(h, "aie.cc")?;
    println!(
        "[STAGE3] pre-delist aie.cc marketListings={}",
        detail_pre["marketListings"]
    );
    if find_market_listing(&detail_pre, "spaceship").is_none() {
        return Err(format!(
            "aie.cc missing from SellerHub listings before delist: {}",
            detail_pre["marketListings"]
        ));
    }
    let adm1 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
    let pre_req = from_json(json!({
        "schemaVersion": 1,
        "connectionId": sh_conn,
        "domains": ["aie.cc"]
    }))?;
    let pre = to_json(
        &h.host
            .preview_sellerhub_delist(&adm1, &pre_req)
            .map_err(|e| format!("preview_sellerhub_delist failed: {e:?}"))?,
    )?;
    let plan_id = pre["planId"].as_str().ok_or("missing delist planId")?.to_owned();
    let plan_hash = pre["planHash"].as_str().ok_or("missing delist planHash")?.to_owned();
    {
        let _pwr = h.power_gate.hold_write_epoch(h.power_gate.snapshot().epoch).map_err(|e| format!("{e:?}"))?;
        let adm2 = h.host.begin_native_cloud_run().map_err(|e| format!("{e:?}"))?;
        let app_req = from_json(json!({
            "schemaVersion": 1,
            "planId": plan_id,
            "planHash": plan_hash
        }))?;
        h.host
            .approve_sellerhub_delist(&adm2, &app_req)
            .map_err(|e| format!("approve_sellerhub_delist failed: {e:?}"))?;
    }
    h.cloud.wake_sellerhub_delist();
    let start = Instant::now();
    loop {
        h.cloud.wake_sellerhub_delist();
        let req = from_json(json!({ "schemaVersion": 1, "planId": plan_id }))?;
        let st = to_json(
            &h.host
                .read_sellerhub_delist_status(&req)
                .map_err(|e| format!("read_sellerhub_delist_status failed: {e:?}"))?,
        )?;
        let state = st["plan"]["state"].as_str().unwrap_or("");
        if state == "completed" {
            println!("[STAGE3] sellerhub_delist completed plan={plan_id} items={}", st["plan"]["items"]);
            break;
        }
        if state == "partially_failed" || state == "expired" || start.elapsed() > Duration::from_secs(120) {
            return Err(format!("sellerhub_delist failed/timeout: {}", st["plan"]));
        }
        tokio::time::sleep(Duration::from_millis(1_500)).await;
    }

    // Immediate 0ms delist projection check (before queued SellerHub inventory scan completes).
    let immediate_after_delist = read_detail_json(h, "aie.cc")?;
    if find_market_listing(&immediate_after_delist, "spaceship").is_some() {
        return Err(format!(
            "aie.cc still appears on SellerHub immediately after delist (0ms projection expected): {}",
            immediate_after_delist["marketListings"]
        ));
    }
    println!("[STAGE3] 0ms immediate Delist projection verified (aie.cc absent before follow-up scan)");

    let scan_ms = super::stage2::wait_sellerhub_scan_idle(h, sh_conn, 90).await?;
    let after = read_detail_json(h, "aie.cc")?;
    if find_market_listing(&after, "spaceship").is_some() {
        return Err(format!("aie.cc still appears on SellerHub after follow-up scan: {}", after["marketListings"]));
    }
    println!("[STAGE3] aie.cc SellerHub delist verified absent after background scan ({scan_ms}ms)");
    Ok(())
}

fn read_create_status(h: &LiveHarness, plan_id: &str) -> Result<Value, String> {
    let req = from_json(json!({ "schemaVersion": 1, "planId": plan_id }))?;
    to_json(
        &h.host
            .read_sellerhub_create_status(&req)
            .map_err(|e| format!("read_sellerhub_create_status failed: {e:?}"))?,
    )
}

fn read_dns_status(h: &LiveHarness, parent_plan_id: &str) -> Result<Value, String> {
    let req = from_json(json!({
        "schemaVersion": 1,
        "parentPlanId": parent_plan_id,
        "domain": "aie.cc"
    }))?;
    to_json(
        &h.host
            .read_sellerhub_dns_status(&req)
            .map_err(|e| format!("read_sellerhub_dns_status failed: {e:?}"))?,
    )
}
