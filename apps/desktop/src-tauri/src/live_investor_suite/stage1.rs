//! Stage 1: 6-platform live permissions & refreshes, baselines, 5-registrar renewals,
//! multi-source DNS/Porkbun ADR-0033 readback, and Cloud Sync outbox drain & revert.

use super::{
    LiveHarness, assert_write_allowed, from_json, gen_uuid_v4, observe_domain_on, preview_workflow,
    read_detail_json, read_dns_health_json, refresh_platform, to_json, today_utc_bounds,
    wait_execution_evidence_drained, wait_sync_drained,
};
use gooddealer_local_storage::{
    MarketplaceListingTermsSpec, MarketplaceTargetSpec, WorkflowIntentSpec, WorkflowPlanPreview,
};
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
        return Err(format!(
            "platform refresh failures: {}",
            refresh_failures.join(" | ")
        ));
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
    let conns = h
        .host
        .list_provider_connections()
        .map_err(|err| format!("list_provider_connections failed: {err:?}"))?;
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
        "[STAGE1] storageIntegrity={} providerConnections={} backupAuthority={} exportAdmission={}",
        settings["storageIntegrity"],
        conns.len(),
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

async fn refresh_all_six_platforms(h: &LiveHarness) -> Vec<String> {
    let mut failures = Vec::new();
    for platform in [
        "cloudflare",
        "spaceship",
        "afternic",
        "godaddy",
        "porkbun",
        "aliyun",
    ] {
        let mut res = refresh_platform(h, platform).await;
        if let Err(ref err) = res
            && (err.contains("unreachable") || err.contains("retry_later"))
        {
            tokio::time::sleep(Duration::from_secs(if platform == "afternic" {
                18
            } else {
                2
            }))
            .await;
            res = refresh_platform(h, platform).await;
        }
        match res {
            Ok((ms, count)) => {
                println!("[STAGE1][{platform}] refreshed={count} ms={ms}");
            }
            Err(err) => {
                eprintln!("[STAGE1][{platform}][ERROR] {err}");
                failures.push(format!("{platform}: {err}"));
            }
        }
    }
    failures
}

fn print_portfolio_and_sales(h: &LiveHarness) -> Result<(), String> {
    let lib = to_json(
        &h.host
            .read_asset_library(from_json(
                json!({ "startIndex": 0, "size": 50, "query": "" }),
            )?)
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
            "[STAGE1][BASELINE:{domain}] registrar={} markets={}",
            detail["asset"]["registrar"], detail["marketListings"]
        );
    }
    Ok(())
}

fn find_porkbun_sample(
    h: &LiveHarness,
) -> Result<(BTreeMap<String, usize>, Option<String>), String> {
    let mut lib_by_registrar: BTreeMap<String, usize> = BTreeMap::new();
    let mut porkbun_sample: Option<String> = None;
    let mut lib_idx = 0u32;
    loop {
        let lib = to_json(
            &h.host
                .read_asset_library(from_json(
                    json!({ "startIndex": lib_idx, "size": 200, "query": "" }),
                )?)
                .map_err(|err| format!("read_asset_library failed: {err:?}"))?,
        )?;
        let rows = lib["window"]["rows"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let count = rows.len();
        for row in &rows {
            let reg = row["registrar"].as_str().unwrap_or("unknown").to_owned();
            if reg.eq_ignore_ascii_case("porkbun") && porkbun_sample.is_none() {
                porkbun_sample = row["domain"].as_str().map(str::to_owned);
            }
            *lib_by_registrar.entry(reg).or_insert(0) += 1;
        }
        lib_idx += u32::try_from(count).unwrap_or(0);
        if u64::from(lib_idx) >= lib["totalRows"].as_u64().unwrap_or(0) || count == 0 {
            break;
        }
    }
    Ok((lib_by_registrar, porkbun_sample))
}

async fn verify_renewals_and_dns(h: &LiveHarness) -> Result<(), String> {
    let (lib_by_registrar, porkbun_sample) = find_porkbun_sample(h)?;
    println!(
        "[STAGE1] library_by_registrar={lib_by_registrar:?} porkbun_sample={porkbun_sample:?}"
    );
    let dns_all = read_dns_health_json(h, "", 50)?;
    println!(
        "[STAGE1] dnsHealth assets={} observed={} warnings={}",
        dns_all["assetCount"], dns_all["observedCount"], dns_all["warningCount"]
    );
    let pb_domain = porkbun_sample
        .or_else(|| {
            read_detail_json(h, "brandingsavvy.com")
                .ok()
                .map(|_| "brandingsavvy.com".to_owned())
        })
        .ok_or("no Porkbun domain or brandingsavvy.com found in asset library")?;
    let ms = observe_domain_on(h, &pb_domain, Some("porkbun")).await?;
    println!("[STAGE1][Porkbun:ObserveDomain:{pb_domain}] ms={ms}");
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
    let is_active_bound = dir["devices"].as_array().into_iter().flatten().any(|d| {
        d["currentDevice"].as_bool() == Some(true)
            && d["role"].as_str() == Some("active")
            && d["status"].as_str() == Some("bound")
    });
    if !is_active_bound {
        return Err(format!("device_directory not active+bound: {dir}"));
    }
    let _ = wait_execution_evidence_drained(h, 240).await?;
    let (_, baseline_sync) = wait_sync_drained(h, 0, 120).await?;
    let rev_before = baseline_sync["appliedThroughServerRevision"]
        .as_u64()
        .unwrap_or(0);

    let detail = read_detail_json(h, "aie.cc")?;
    let orig_tags = extract_tags(&detail["asset"]);
    let mut new_tags = orig_tags.clone();
    if !new_tags.iter().any(|t| t == "live-qa-sync") {
        new_tags.push("live-qa-sync".to_owned());
    }
    let _ = edit_aie_tags(h, &detail, &new_tags)?;
    let post_edit_outcome = wait_sync_drained(h, rev_before + 1, 60).await;
    let found = history_contains_aie(h)?;
    let detail2 = read_detail_json(h, "aie.cc")?;
    edit_aie_tags(h, &detail2, &orig_tags)?;
    post_edit_outcome?;
    if !found {
        return Err("read_history did not contain aie.cc sync edit".to_owned());
    }
    wait_sync_drained(h, rev_before + 2, 60).await?;
    Ok(())
}

fn verify_batch_pricing_rule_preview(h: &LiveHarness) -> Result<(), String> {
    let sales = to_json(
        &h.host
            .read_sales(from_json(json!({ "startIndex": 0, "size": 200 }))?)
            .map_err(|err| format!("read_sales failed: {err:?}"))?,
    )?;
    let rows = sales["window"]["rows"]
        .as_array()
        .ok_or("missing sales window.rows")?;
    let mut sample: Vec<(String, u64)> = Vec::new();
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
        if let Some((_, Some(amount))) = super::find_market_listing(&detail, "spaceship")
            && let Ok(cents) = super::stage2::parse_cents(&amount)
            && cents > 0
        {
            sample.push((domain.to_owned(), cents));
            if sample.len() >= 3 {
                break;
            }
        }
    }
    if sample.len() < 2 {
        return Err("expected >= 2 active SellerHub listings for batch rule preview".to_owned());
    }
    let uniform_cents = 250_000u64;
    let mk_terms = |cents: u64| MarketplaceListingTermsSpec {
        currency: "USD".to_owned(),
        buy_now_cents: Some(cents),
        floor_price_cents: None,
        min_offer_cents: None,
        auto_accept_cents: None,
        hidden: None,
        lease_to_own: None,
        lease_max_months: None,
        for_sale: None,
        disclosure_accepted: true,
        extensions: None,
    };
    let uniform_intent = WorkflowIntentSpec::RepriceListings {
        targets: sample
            .iter()
            .map(|(domain, _)| MarketplaceTargetSpec {
                entity_id: domain.clone(),
                target_platforms: vec!["spaceship".to_owned()],
                terms: mk_terms(uniform_cents),
            })
            .collect(),
    };
    let uniform_pv = preview_workflow(h, &uniform_intent)?;
    assert_preview_valid(&uniform_pv, &sample, "uniform")?;

    let pct_intent = WorkflowIntentSpec::RepriceListings {
        targets: sample
            .iter()
            .map(|(domain, cents)| MarketplaceTargetSpec {
                entity_id: domain.clone(),
                target_platforms: vec!["spaceship".to_owned()],
                terms: mk_terms(cents + cents / 10),
            })
            .collect(),
    };
    let pct_pv = preview_workflow(h, &pct_intent)?;
    assert_preview_valid(&pct_pv, &sample, "pct+10%")?;
    println!("[STAGE1][BATCH_RULE_PREVIEW] PASS domains={}", sample.len());
    Ok(())
}

fn assert_preview_valid(
    pv: &WorkflowPlanPreview,
    sample: &[(String, u64)],
    label: &str,
) -> Result<(), String> {
    if pv.plan_id.is_empty() || pv.plan_hash.is_empty() || pv.steps.len() != sample.len() {
        return Err(format!("{label} invalid workflow preview: {pv:?}"));
    }
    Ok(())
}
