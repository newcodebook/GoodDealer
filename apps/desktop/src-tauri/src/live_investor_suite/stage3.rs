//! Stage 3: Cross-platform causal DAG publish (`SellerHub` create + Cloudflare DNS TXT verification)
//! -> 0ms immediate projection -> delist + non-Cloudflare guard (`biteyou.com`).

use super::{
    LiveHarness, approve_workflow, assert_write_allowed, check_sync_postcondition,
    find_market_listing, from_json, poll_workflow_settled, preview_workflow, read_detail_json,
    read_dns_health_json, refresh_platform, to_json,
};
use gooddealer_local_storage::{
    MarketplaceListingTermsSpec, MarketplaceTargetSpec, WorkflowIntentSpec,
};
use serde_json::json;

fn create_terms(price_cents: Option<u64>) -> MarketplaceListingTermsSpec {
    MarketplaceListingTermsSpec {
        currency: "USD".to_owned(),
        buy_now_cents: price_cents,
        floor_price_cents: None,
        min_offer_cents: None,
        auto_accept_cents: None,
        hidden: None,
        lease_to_own: None,
        lease_max_months: None,
        for_sale: price_cents.map(|_| true),
        disclosure_accepted: true,
        extensions: None,
    }
}

pub(crate) async fn run(h: &LiveHarness) -> Result<(), String> {
    assert_write_allowed("aie.cc")?;
    ensure_aie_cloudflare_verified(h)?;
    verify_biteyou_not_cloudflare_bound(h)?;

    let detail = read_detail_json(h, "aie.cc")?;
    if let Some((sh_conn, _)) = find_market_listing(&detail, "spaceship") {
        println!(
            "[STAGE3] aie.cc already listed on SellerHub (conn={sh_conn}); skipping create/delist"
        );
    } else {
        run_aie_sellerhub_create_dns_delist(h).await?;
    }

    let sync = check_sync_postcondition(h, "stage3", 30).await?;
    println!(
        "[STAGE3] ALL CHECKS PASSED pendingMutations={}",
        sync["pendingMutationCount"]
    );
    Ok(())
}

pub(crate) async fn settle_pending_aie_plan(
    h: &LiveHarness,
    parent_plan_id: &str,
) -> Result<(), String> {
    assert_write_allowed("aie.cc")?;
    ensure_aie_cloudflare_verified(h)?;
    let _ = poll_workflow_settled(h, parent_plan_id, 240).await?;
    verify_aie_immediate_create(h)?;
    let _ = refresh_platform(h, "cloudflare").await?;
    delist_aie_and_verify(h).await?;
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
        .and_then(|rows| {
            rows.iter()
                .find(|r| r["entityId"].as_str() == Some("aie.cc"))
        })
        .ok_or("aie.cc missing from dnsHealth read")?;
    let val_status = row["zoneBinding"]["validationStatus"]
        .as_str()
        .unwrap_or("");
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
        println!(
            "[STAGE3] bound aie.cc to Cloudflare Zone: status={}",
            receipt["validationStatus"]
        );
    }
    Ok(())
}

fn verify_biteyou_not_cloudflare_bound(h: &LiveHarness) -> Result<(), String> {
    let dns = read_dns_health_json(h, "biteyou.com", 10)?;
    let row = dns["window"]["rows"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find(|r| r["entityId"].as_str() == Some("biteyou.com"))
        })
        .ok_or("biteyou.com missing from dnsHealth read")?;
    let is_cf_verified = row["zoneBinding"]["providerKind"].as_str() == Some("cloudflare")
        && row["zoneBinding"]["validationStatus"].as_str() == Some("verified");
    if is_cf_verified {
        return Err(format!(
            "biteyou.com (non-Cloudflare NS) must not be cloudflare-verified: {row}"
        ));
    }
    Ok(())
}

async fn run_aie_sellerhub_create_dns_delist(h: &LiveHarness) -> Result<(), String> {
    let pre_txt_count = read_aie_txt_count(h)?;
    let intent = WorkflowIntentSpec::PublishListings {
        targets: vec![MarketplaceTargetSpec {
            entity_id: "aie.cc".to_owned(),
            target_platforms: vec!["spaceship".to_owned()],
            terms: create_terms(Some(9_876_500)),
        }],
    };
    let preview = preview_workflow(h, &intent)?;
    approve_workflow(h, &preview, false)?;
    let _ = poll_workflow_settled(h, &preview.plan_id, 240).await?;

    verify_aie_immediate_create(h)?;
    let _ = refresh_platform(h, "cloudflare").await?;
    let post_txt_count = read_aie_txt_count(h)?;
    if post_txt_count != pre_txt_count && post_txt_count != pre_txt_count + 1 {
        return Err(format!(
            "aie.cc TXT count changed unexpectedly: pre={pre_txt_count} post={post_txt_count}"
        ));
    }
    let _ = refresh_platform(h, "spaceship").await?;
    delist_aie_and_verify(h).await
}

fn verify_aie_immediate_create(h: &LiveHarness) -> Result<(), String> {
    let immediate = read_detail_json(h, "aie.cc")?;
    let (_, amt) = find_market_listing(&immediate, "spaceship").ok_or_else(|| {
        format!(
            "aie.cc missing SellerHub listing immediately after create: {}",
            immediate["marketListings"]
        )
    })?;
    let cents = super::stage2::parse_cents(amt.as_deref().ok_or("missing price")?)?;
    if cents != 9_876_500 {
        return Err(format!("aie.cc create price mismatch: got={cents}"));
    }
    println!("[STAGE3] 0ms immediate Create projection verified (aie.cc={cents} cents)");
    Ok(())
}

fn read_aie_txt_count(h: &LiveHarness) -> Result<u64, String> {
    let dns = read_dns_health_json(h, "aie.cc", 10)?;
    dns["window"]["rows"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find(|r| r["entityId"].as_str() == Some("aie.cc"))
        })
        .and_then(|row| row["observation"]["recordCounts"]["txt"].as_u64())
        .ok_or_else(|| format!("aie.cc missing DNS observation TXT count: {dns}"))
}

async fn delist_aie_and_verify(h: &LiveHarness) -> Result<(), String> {
    let delist_intent = WorkflowIntentSpec::DelistListings {
        targets: vec![MarketplaceTargetSpec {
            entity_id: "aie.cc".to_owned(),
            target_platforms: vec!["spaceship".to_owned()],
            terms: create_terms(None),
        }],
    };
    let preview = preview_workflow(h, &delist_intent)?;
    approve_workflow(h, &preview, false)?;
    let _ = poll_workflow_settled(h, &preview.plan_id, 120).await?;

    let immediate_after_delist = read_detail_json(h, "aie.cc")?;
    if find_market_listing(&immediate_after_delist, "spaceship").is_some() {
        return Err(format!(
            "aie.cc still appears immediately after delist: {}",
            immediate_after_delist["marketListings"]
        ));
    }
    let _ = refresh_platform(h, "spaceship").await?;
    let after = read_detail_json(h, "aie.cc")?;
    if find_market_listing(&after, "spaceship").is_some() {
        return Err(format!(
            "aie.cc still appears after background scan: {}",
            after["marketListings"]
        ));
    }
    Ok(())
}
