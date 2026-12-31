//! Mocked `tokio-rustls` + `rcgen` end-to-end tests across all capability adapters and
//! `AdapterRegistry` routing (`ADR-0036`).

use std::sync::Arc;

use gooddealer_local_storage::{
    MarketplaceListingExtensionTerms, MarketplaceListingTermsSpec, ProviderAdmission,
    ProviderExecution, ProviderPlatform,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer};
use zeroize::Zeroizing;

use super::afternic::AfternicAdapter;
use super::aliyun::{AliyunAdapter, AliyunTaskStatus};
use super::atom::AtomAdapter;
use super::cloudflare::CloudflareAdapter;
use super::doh::CloudflareDohProbe;
use super::ename::EnameAdapter;
use super::godaddy::GoDaddyAdapter;
use super::namecheap::NamecheapAdapter;
use super::porkbun::PorkbunAdapter;
use super::registry::AdapterRegistry;
use super::sedo::SedoAdapter;
use super::spaceship::SpaceshipAdapter;
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, DnsImportRecord, DnsRecordReadAdapter,
    DnsVerificationTxtAdapter, DnsZoneInventoryAdapter, DnsZoneProvisionAdapter,
    MarketplaceInventoryAdapter, MarketplaceListingWriteAdapter,
    MarketplaceOwnershipChallengeAdapter, RegistrarInventoryAdapter, RegistrarNameserverAdapter,
    VerificationTxtSpec,
};
use super::twenty_two_cn::TwentyTwoCnAdapter;
use crate::credentials::ProviderSecret;

#[derive(Clone)]
struct ScriptedResponse {
    status: &'static str,
    headers: &'static str,
    body: String,
}

impl ScriptedResponse {
    fn json(status: &'static str, body: impl Into<String>) -> Self {
        Self {
            status,
            headers: "Content-Type: application/json; charset=utf-8\r\n",
            body: body.into(),
        }
    }

    fn no_content(extra_headers: &'static str) -> Self {
        Self {
            status: "204 No Content",
            headers: extra_headers,
            body: String::new(),
        }
    }
}

struct CapturedRequest {
    first_line: String,
    headers: String,
    body: String,
}

#[expect(
    deprecated,
    reason = "the loopback mock needs no post-quantum key exchange, and `ring` is already built"
)]
fn loopback_crypto_provider() -> tokio_rustls::rustls::crypto::CryptoProvider {
    tokio_rustls::rustls::crypto::ring::default_provider()
}

async fn spawn_tls_mock(
    responses: Vec<ScriptedResponse>,
) -> (
    String,
    reqwest::Certificate,
    tokio::task::JoinHandle<Vec<CapturedRequest>>,
) {
    let certified = rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_owned()]).unwrap();
    let root = reqwest::Certificate::from_der(certified.cert.der().as_ref()).unwrap();
    let cfg = ServerConfig::builder_with_provider(Arc::new(loopback_crypto_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![certified.cert.der().clone()],
            PrivatePkcs8KeyDer::from(certified.signing_key.serialize_der()).into(),
        )
        .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(cfg));

    let handle = tokio::spawn(async move {
        let mut captured = Vec::new();
        for resp in responses {
            let (socket, _) = listener.accept().await.unwrap();
            let mut stream = acceptor.accept(socket).await.unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0_u8; 4096];
            let head_end = loop {
                let n = stream.read(&mut chunk).await.unwrap();
                assert!(n > 0);
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos;
                }
            };
            let head = String::from_utf8_lossy(&buf[..head_end]).into_owned();
            let content_len = head
                .lines()
                .find_map(|line| {
                    let (k, v) = line.split_once(':')?;
                    k.trim()
                        .eq_ignore_ascii_case("content-length")
                        .then(|| v.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            while buf.len() < head_end + 4 + content_len {
                let n = stream.read(&mut chunk).await.unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            let body = String::from_utf8_lossy(&buf[head_end + 4..head_end + 4 + content_len])
                .into_owned();
            let mut lines = head.lines();
            let first_line = lines.next().unwrap_or_default().to_owned();
            let headers = lines.collect::<Vec<_>>().join("\n");
            captured.push(CapturedRequest {
                first_line,
                headers,
                body,
            });
            let wire = format!(
                "HTTP/1.1 {}\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
                resp.status,
                resp.headers,
                resp.body.len(),
                resp.body
            );
            stream.write_all(wire.as_bytes()).await.unwrap();
            stream.shutdown().await.unwrap();
        }
        captured
    });
    (format!("https://127.0.0.1:{}", addr.port()), root, handle)
}

fn admit(platform: ProviderPlatform, exec: ProviderExecution) -> ProviderAdmission {
    ProviderAdmission::for_test(platform, exec, None)
}

fn ctx(adm: &ProviderAdmission) -> AdapterContext<'_> {
    AdapterContext {
        admission: adm,
        expected_binding: None,
        connection_id: "conn-1",
        connection_digest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }
}

fn ok_guard() -> impl FnMut() -> Result<(), AdapterError> + Send {
    || Ok(())
}

fn cf_zone_json(account_id: &str, zone_id: &str, status: &str) -> String {
    serde_json::json!({
        "success": true,
        "result": {
            "id": zone_id,
            "name": "aie.cc",
            "status": status,
            "account": {"id": account_id},
            "name_servers": ["anna.ns.cloudflare.com", "bob.ns.cloudflare.com"]
        },
        "errors": []
    })
    .to_string()
}

fn cf_empty_records_json() -> String {
    serde_json::json!({
        "success": true,
        "result": [],
        "result_info": {"page": 1, "per_page": 100, "count": 0, "total_count": 0, "total_pages": 0},
        "errors": []
    })
    .to_string()
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "end-to-end TLS mock scenario covering ensure_zone, import_records, observe_zone_activation, TXT, and foreign account rejection"
)]
async fn cloudflare_zone_provision_import_txt_and_cross_account_rejection() {
    let account_id = "0123456789abcdef0123456789abcdef";
    let zone_id = "fedcba9876543210fedcba9876543210";
    let empty_zones = serde_json::json!({
        "success": true,
        "result": [],
        "result_info": {"page": 1, "per_page": 5, "count": 0, "total_count": 0, "total_pages": 0},
        "errors": []
    })
    .to_string();
    let existing_records = serde_json::json!({
        "success": true,
        "result": [{
            "id": "11111111111111111111111111111111",
            "name": "aie.cc",
            "type": "A",
            "content": "1.2.3.4",
            "ttl": 300,
            "proxied": false,
            "modified_on": "2026-12-12T00:00:00Z"
        }],
        "result_info": {"page": 1, "per_page": 100, "count": 1, "total_count": 1, "total_pages": 1},
        "errors": []
    })
    .to_string();
    let created_txt = serde_json::json!({
        "success": true,
        "result": {
            "id": "22222222222222222222222222222222",
            "name": "aie.cc",
            "type": "TXT",
            "content": "\"a\\\"b\\\\c\"",
            "ttl": 1,
            "proxied": false,
            "modified_on": "2026-12-12T00:00:01Z"
        },
        "errors": []
    })
    .to_string();
    let verify_txt_reply = serde_json::json!({
        "success": true,
        "result": {
            "id": "33333333333333333333333333333333",
            "name": "_verify.aie.cc",
            "type": "TXT",
            "content": "\"sp-token\"",
            "ttl": 1,
            "proxied": false,
            "modified_on": "2026-12-12T00:00:02Z"
        },
        "errors": []
    })
    .to_string();
    let foreign_zone_lookup = serde_json::json!({
        "success": true,
        "result": [{
            "id": zone_id,
            "name": "aie.cc",
            "status": "deleted",
            "account": {"id": "ffffffffffffffffffffffffffffffff"},
            "name_servers": []
        }],
        "result_info": {"page": 1, "per_page": 5, "count": 1, "total_count": 1, "total_pages": 1},
        "errors": []
    })
    .to_string();

    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json("200 OK", empty_zones),
        ScriptedResponse::json("200 OK", cf_zone_json(account_id, zone_id, "pending")),
        ScriptedResponse::json("200 OK", cf_zone_json(account_id, zone_id, "pending")),
        ScriptedResponse::json("200 OK", existing_records),
        ScriptedResponse::json("200 OK", created_txt),
        ScriptedResponse::json("200 OK", cf_zone_json(account_id, zone_id, "active")),
        ScriptedResponse::json("200 OK", cf_empty_records_json()),
        ScriptedResponse::json("200 OK", cf_zone_json(account_id, zone_id, "active")),
        ScriptedResponse::json("200 OK", verify_txt_reply),
        ScriptedResponse::json("200 OK", foreign_zone_lookup),
    ])
    .await;

    let adapter = CloudflareAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Cloudflare {
        account_id: Zeroizing::new(account_id.to_owned()),
        token: Zeroizing::new("cf-secret-token".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_prov = admit(
        ProviderPlatform::Cloudflare,
        ProviderExecution::DnsZoneProvision,
    );
    let provisioned = adapter
        .ensure_zone(ctx(&adm_prov), &secret, "aie.cc", guard)
        .await
        .unwrap();
    assert!(provisioned.created_new);
    assert_eq!(provisioned.zone_id, zone_id);

    let adm_import = admit(
        ProviderPlatform::Cloudflare,
        ProviderExecution::DnsRecordImport,
    );
    let import_receipt = adapter
        .import_records(
            ctx(&adm_import),
            &secret,
            "aie.cc",
            zone_id,
            &[
                DnsImportRecord {
                    owner_name_ascii: "aie.cc".to_owned(),
                    record_type: "A".to_owned(),
                    content: "1.2.3.4".to_owned(),
                    ttl_seconds: 300,
                    priority: None,
                    proxied: Some(false),
                },
                DnsImportRecord {
                    owner_name_ascii: "@".to_owned(),
                    record_type: "NS".to_owned(),
                    content: "ns1.elsewhere.net".to_owned(),
                    ttl_seconds: 300,
                    priority: None,
                    proxied: None,
                },
                DnsImportRecord {
                    owner_name_ascii: "aie.cc".to_owned(),
                    record_type: "TXT".to_owned(),
                    content: r#"a"b\c"#.to_owned(),
                    ttl_seconds: 60,
                    priority: None,
                    proxied: None,
                },
                DnsImportRecord {
                    owner_name_ascii: "@".to_owned(),
                    record_type: "TXT".to_owned(),
                    content: r#"a"b\c"#.to_owned(),
                    ttl_seconds: 60,
                    priority: None,
                    proxied: None,
                },
            ],
            guard,
        )
        .await
        .unwrap();
    assert_eq!(import_receipt.imported_count, 1);
    assert_eq!(import_receipt.skipped_count, 3);

    let adm_obs = admit(ProviderPlatform::Cloudflare, ProviderExecution::DnsObserve);
    let observed = adapter
        .observe_zone_activation(ctx(&adm_obs), &secret, "aie.cc", Some(zone_id), guard)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(observed.zone_status, "active");

    let adm_txt = admit(
        ProviderPlatform::Cloudflare,
        ProviderExecution::DnsVerificationTxtWrite,
    );
    adapter
        .create_verification_txt(
            ctx(&adm_txt),
            &secret,
            "aie.cc",
            &VerificationTxtSpec {
                owner_name_ascii: "_verify.aie.cc".to_owned(),
                txt_value: "sp-token".to_owned(),
            },
            Some(zone_id),
            guard,
        )
        .await
        .unwrap();

    let foreign_err = adapter
        .ensure_zone(ctx(&adm_prov), &secret, "aie.cc", guard)
        .await
        .unwrap_err();
    assert_eq!(foreign_err, AdapterError::ProtocolRejected);

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 10);
    let create_req: serde_json::Value = serde_json::from_str(&captured[1].body).unwrap();
    assert_eq!(create_req["jump_start"], serde_json::json!(false));
    assert_eq!(create_req["type"], serde_json::json!("full"));
    let escaped_txt_req: serde_json::Value = serde_json::from_str(&captured[4].body).unwrap();
    assert_eq!(
        escaped_txt_req["content"],
        serde_json::json!("\"a\\\"b\\\\c\"")
    );
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "end-to-end TLS mock scenario covering Spaceship nameservers and SellerHub workflows"
)]
async fn spaceship_nameserver_and_sellerhub_end_to_end() {
    let sp_listing = serde_json::json!({
        "name": "biteyou.com",
        "unicodeName": "biteyou.com",
        "status": "verifying",
        "binPriceEnabled": true,
        "binPrice": {"amount": "1500.00", "currency": "USD"},
        "minPriceEnabled": false
    })
    .to_string();
    let sp_repriced = serde_json::json!({
        "name": "biteyou.com",
        "unicodeName": "biteyou.com",
        "status": "onSale",
        "binPriceEnabled": true,
        "binPrice": {"amount": "1800.00", "currency": "USD"},
        "minPriceEnabled": false
    })
    .to_string();
    let verif_json = serde_json::json!({
        "options": [{
            "records": [{"type": "TXT", "name": "_sp", "value": "verify-123"}]
        }]
    })
    .to_string();
    let empty_scan = serde_json::json!({"total": 0, "items": []}).to_string();

    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::no_content("spaceship-async-operationid: op-sp-99\r\n"),
        ScriptedResponse::json("200 OK", verif_json),
        ScriptedResponse::json("201 Created", sp_listing),
        ScriptedResponse::json("200 OK", sp_repriced),
        ScriptedResponse::json("404 Not Found", "{}"),
        ScriptedResponse::json("200 OK", empty_scan),
    ])
    .await;

    let adapter = SpaceshipAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Spaceship {
        api_key: Zeroizing::new("sp-key".to_owned()),
        api_secret: Zeroizing::new("sp-secret".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_ns = admit(
        ProviderPlatform::Spaceship,
        ProviderExecution::RegistrarNameserverWrite,
    );
    let ns_receipt = adapter
        .update_nameservers(
            ctx(&adm_ns),
            &secret,
            "biteyou.com",
            &[
                "bob.ns.cloudflare.com".to_owned(),
                "anna.ns.cloudflare.com".to_owned(),
            ],
            guard,
        )
        .await
        .unwrap();
    assert_eq!(ns_receipt.provider_request_id.as_deref(), Some("op-sp-99"));

    let adm_challenge = admit(
        ProviderPlatform::Spaceship,
        ProviderExecution::MarketplaceOwnershipChallengeRead,
    );
    let challenge = adapter
        .read_ownership_challenge(ctx(&adm_challenge), &secret, "biteyou.com", guard)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(challenge.owner_name_ascii, "_sp.biteyou.com");
    assert_eq!(challenge.txt_value, "verify-123");

    let adm_create = admit(
        ProviderPlatform::Spaceship,
        ProviderExecution::MarketplaceListingCreate,
    );
    let terms_create = MarketplaceListingTermsSpec {
        currency: "USD".to_owned(),
        buy_now_cents: Some(150_000),
        floor_price_cents: None,
        min_offer_cents: None,
        auto_accept_cents: None,
        hidden: None,
        lease_to_own: None,
        lease_max_months: None,
        for_sale: Some(true),
        disclosure_accepted: true,
        extensions: None,
    };
    let created = adapter
        .create_listing(
            ctx(&adm_create),
            &secret,
            "biteyou.com",
            &terms_create,
            guard,
        )
        .await
        .unwrap();
    assert!(created.ownership_challenge_required);
    assert!(!created.async_reconcile_required);

    let adm_price = admit(
        ProviderPlatform::Spaceship,
        ProviderExecution::MarketplacePriceWrite,
    );
    let terms_reprice = MarketplaceListingTermsSpec {
        buy_now_cents: Some(180_000),
        ..terms_create
    };
    let repriced = adapter
        .reprice_listing(
            ctx(&adm_price),
            &secret,
            "biteyou.com",
            &terms_reprice,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(repriced.amount.as_deref(), Some("1800.00"));
    assert_eq!(repriced.listing_status, "active");
    assert!(!repriced.async_reconcile_required);

    let adm_obs = admit(
        ProviderPlatform::Spaceship,
        ProviderExecution::MarketplaceObserve,
    );
    let delist_absent = adapter
        .observe_listing(ctx(&adm_obs), &secret, "biteyou.com", guard)
        .await
        .unwrap();
    assert!(delist_absent.is_none());

    let captured = server.await.unwrap();
    let ns_body: serde_json::Value = serde_json::from_str(&captured[0].body).unwrap();
    assert_eq!(
        ns_body,
        serde_json::json!({
            "provider": "custom",
            "hosts": ["anna.ns.cloudflare.com", "bob.ns.cloudflare.com"]
        })
    );
}

#[tokio::test]
async fn porkbun_ns_and_txt_never_transmit_secrets_in_body() {
    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json(
            "200 OK",
            serde_json::json!({"status": "SUCCESS", "domains": []}).to_string(),
        ),
        ScriptedResponse::json(
            "200 OK",
            serde_json::json!({"status": "SUCCESS"}).to_string(),
        ),
        ScriptedResponse::json(
            "200 OK",
            serde_json::json!({"status": "SUCCESS", "id": "9988"}).to_string(),
        ),
    ])
    .await;

    let adapter = PorkbunAdapter::with_test_origin(&origin, root).unwrap();
    let key_val = "pk1_secret_only_header";
    let sec_val = "sk1_secret_only_header";
    let secret = ProviderSecret::Porkbun {
        api_key: Zeroizing::new(key_val.to_owned()),
        api_secret: Zeroizing::new(sec_val.to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_scan = admit(
        ProviderPlatform::Porkbun,
        ProviderExecution::RegistrarObserve,
    );
    assert_eq!(
        adapter
            .scan_registrations(ctx(&adm_scan), &secret, guard)
            .await
            .unwrap(),
        []
    );

    let adm_ns = admit(
        ProviderPlatform::Porkbun,
        ProviderExecution::RegistrarNameserverWrite,
    );
    adapter
        .update_nameservers(
            ctx(&adm_ns),
            &secret,
            "aie.cc",
            &[
                "anna.ns.cloudflare.com".to_owned(),
                "bob.ns.cloudflare.com".to_owned(),
            ],
            guard,
        )
        .await
        .unwrap();

    let adm_txt = admit(
        ProviderPlatform::Porkbun,
        ProviderExecution::DnsVerificationTxtWrite,
    );
    adapter
        .create_verification_txt(
            ctx(&adm_txt),
            &secret,
            "aie.cc",
            &VerificationTxtSpec {
                owner_name_ascii: "aie.cc".to_owned(),
                txt_value: "pb-verify".to_owned(),
            },
            None,
            guard,
        )
        .await
        .unwrap();

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 3);
    for req in &captured {
        assert!(!req.body.contains(key_val));
        assert!(!req.body.contains(sec_val));
        assert!(req.headers.contains(&format!("x-api-key: {key_val}")));
        assert!(
            req.headers
                .contains(&format!("x-secret-api-key: {sec_val}"))
        );
    }
    let txt_body: serde_json::Value = serde_json::from_str(&captured[2].body).unwrap();
    assert_eq!(txt_body["name"], serde_json::json!(""));
    assert_eq!(txt_body["type"], serde_json::json!("TXT"));
}

#[tokio::test]
async fn godaddy_nameserver_array_put_and_extra_detail_fields() {
    let detail_json = serde_json::json!({
        "domain": "biteyou.com",
        "status": "ACTIVE",
        "nameServers": ["ns2.example.net", "ns1.example.net"],
        "subaccountId": "sub-123",
        "contacts": {"registrant": {"email": "owner@example.test"}}
    })
    .to_string();
    let op_json = serde_json::json!({"operationId": "gd-op-42"}).to_string();

    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json("200 OK", detail_json),
        ScriptedResponse::json("202 Accepted", op_json),
    ])
    .await;

    let adapter = GoDaddyAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::GoDaddy {
        pat: Zeroizing::new("gd-pat-token".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_obs = admit(
        ProviderPlatform::Godaddy,
        ProviderExecution::RegistrarNameserverRead,
    );
    let ns = adapter
        .read_nameservers(ctx(&adm_obs), &secret, "biteyou.com", guard)
        .await
        .unwrap();
    assert_eq!(ns, vec!["ns1.example.net", "ns2.example.net"]);

    let adm_ns = admit(
        ProviderPlatform::Godaddy,
        ProviderExecution::RegistrarNameserverWrite,
    );
    let receipt = adapter
        .update_nameservers(
            ctx(&adm_ns),
            &secret,
            "biteyou.com",
            &[
                "anna.ns.cloudflare.com".to_owned(),
                "bob.ns.cloudflare.com".to_owned(),
            ],
            guard,
        )
        .await
        .unwrap();
    assert_eq!(receipt.provider_request_id.as_deref(), Some("gd-op-42"));

    let captured = server.await.unwrap();
    assert!(
        captured[0]
            .headers
            .contains("authorization: Bearer gd-pat-token")
    );
    let put_body: serde_json::Value = serde_json::from_str(&captured[1].body).unwrap();
    assert_eq!(
        put_body,
        serde_json::json!(["anna.ns.cloudflare.com", "bob.ns.cloudflare.com"])
    );
}

#[tokio::test]
async fn aliyun_acs3_nameserver_update_and_task_detail_status() {
    let batch_reply = serde_json::json!({
        "TaskNo": "task-ali-007",
        "RequestId": "req-1"
    })
    .to_string();
    let failed_task = serde_json::json!({
        "Data": {"TaskDetail": [{"TaskStatusCode": 3}]},
        "RequestId": "req-2"
    })
    .to_string();
    let succeeded_task = serde_json::json!({
        "Data": {"TaskDetail": [{"TaskStatusCode": 2}]},
        "RequestId": "req-3"
    })
    .to_string();

    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json("200 OK", batch_reply),
        ScriptedResponse::json("200 OK", failed_task),
        ScriptedResponse::json("200 OK", succeeded_task),
    ])
    .await;

    let adapter = AliyunAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Aliyun {
        access_key_id: Zeroizing::new("ali-ak".to_owned()),
        access_key_secret: Zeroizing::new("ali-secret".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_ns = admit(
        ProviderPlatform::Aliyun,
        ProviderExecution::RegistrarNameserverWrite,
    );
    let receipt = adapter
        .update_nameservers(
            ctx(&adm_ns),
            &secret,
            "biteyou.com",
            &[
                "bob.ns.cloudflare.com".to_owned(),
                "anna.ns.cloudflare.com".to_owned(),
            ],
            guard,
        )
        .await
        .unwrap();
    assert_eq!(receipt.provider_request_id.as_deref(), Some("task-ali-007"));

    let adm_obs = admit(
        ProviderPlatform::Aliyun,
        ProviderExecution::RegistrarNameserverRead,
    );
    let failed = adapter
        .query_dns_task_status(ctx(&adm_obs), &secret, "task-ali-007", guard)
        .await
        .unwrap();
    assert_eq!(failed, AliyunTaskStatus::Failed);

    let ok = adapter
        .query_dns_task_status(ctx(&adm_obs), &secret, "task-ali-007", guard)
        .await
        .unwrap();
    assert_eq!(ok, AliyunTaskStatus::Succeeded);

    let captured = server.await.unwrap();
    assert!(
        captured[0]
            .first_line
            .starts_with("POST /?AliyunDns=false&DomainName.1=biteyou.com&DomainNameServer.1=anna.ns.cloudflare.com&DomainNameServer.2=bob.ns.cloudflare.com ")
    );
    assert!(
        captured[0]
            .headers
            .contains("x-acs-action: SaveBatchTaskForModifyingDomainDns")
    );
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "verifies Afternic mutations, hidden unlisted projection, availability for Sold, and dollar validation"
)]
async fn afternic_write_lifecycle_and_validation() {
    let created_json = serde_json::json!({
        "name": "aie.cc",
        "listStatus": "ACTIVE",
        "createdAt": "2026-12-12T00:00:00Z",
        "updatedAt": "2026-12-12T00:00:01Z",
        "buynowPrice": 2_500_000_000_u64
    })
    .to_string();
    let hidden_json = serde_json::json!({
        "name": "aie.cc",
        "listStatus": "ACTIVE",
        "hidden": true,
        "createdAt": "2026-12-12T00:00:00Z",
        "updatedAt": "2026-12-12T00:00:02Z",
        "buynowPrice": 2_500_000_000_u64,
        "floorPrice": 1_800_000_000_u64
    })
    .to_string();
    let relist_json = serde_json::json!({"aie.cc": {"code": 200}}).to_string();
    let sold_json = serde_json::json!({
        "name": "aie.cc",
        "listStatus": "SOLD",
        "createdAt": "2026-12-12T00:00:00Z",
        "updatedAt": "2026-12-12T00:00:03Z"
    })
    .to_string();

    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json("201 Created", created_json),
        ScriptedResponse::json("200 OK", hidden_json),
        ScriptedResponse::no_content(""),
        ScriptedResponse::json("200 OK", relist_json),
        ScriptedResponse::json("200 OK", sold_json),
    ])
    .await;

    let adapter = AfternicAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Afternic {
        api_key: Zeroizing::new("af-key".to_owned()),
        api_secret: Zeroizing::new("af-secret".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    // Sub-dollar cents must be rejected offline.
    let adm_create = admit(
        ProviderPlatform::Afternic,
        ProviderExecution::MarketplaceListingCreate,
    );
    let bad_cents = MarketplaceListingTermsSpec {
        currency: "USD".to_owned(),
        buy_now_cents: Some(12_345),
        floor_price_cents: None,
        min_offer_cents: None,
        auto_accept_cents: None,
        hidden: None,
        lease_to_own: None,
        lease_max_months: None,
        for_sale: Some(true),
        disclosure_accepted: true,
        extensions: None,
    };
    assert_eq!(
        adapter
            .create_listing(ctx(&adm_create), &secret, "aie.cc", &bad_cents, guard)
            .await
            .unwrap_err(),
        AdapterError::InputRejected
    );

    // Min offer < $20 (except 0 clearing) must be rejected offline.
    let bad_min = MarketplaceListingTermsSpec {
        buy_now_cents: Some(250_000),
        min_offer_cents: Some(1_900),
        ..bad_cents.clone()
    };
    assert_eq!(
        adapter
            .create_listing(ctx(&adm_create), &secret, "aie.cc", &bad_min, guard)
            .await
            .unwrap_err(),
        AdapterError::InputRejected
    );

    let ok_terms = MarketplaceListingTermsSpec {
        buy_now_cents: Some(250_000),
        ..bad_cents
    };
    let r_create = adapter
        .create_listing(ctx(&adm_create), &secret, "aie.cc", &ok_terms, guard)
        .await
        .unwrap();
    assert_eq!(r_create.listing_status, "active");
    assert!(!r_create.async_reconcile_required);

    let adm_write = admit(
        ProviderPlatform::Afternic,
        ProviderExecution::MarketplaceListingWrite,
    );
    let hide_terms = MarketplaceListingTermsSpec {
        hidden: Some(true),
        floor_price_cents: Some(180_000),
        buy_now_cents: None,
        extensions: Some(MarketplaceListingExtensionTerms::default()),
        ..ok_terms
    };
    let r_hide = adapter
        .update_listing(ctx(&adm_write), &secret, "aie.cc", &hide_terms, guard)
        .await
        .unwrap();
    assert_eq!(r_hide.listing_status, "unlisted");
    assert!(!r_hide.async_reconcile_required);
    assert_ne!(
        r_hide.provider_version_token,
        r_create.provider_version_token
    );

    let adm_delist = admit(
        ProviderPlatform::Afternic,
        ProviderExecution::MarketplaceListingDelist,
    );
    let r_delist = adapter
        .delist_listing(ctx(&adm_delist), &secret, "aie.cc", guard)
        .await
        .unwrap();
    assert!(!r_delist.async_reconcile_required);

    let adm_rev = admit(
        ProviderPlatform::Afternic,
        ProviderExecution::MarketplaceOwnershipReview,
    );
    adapter
        .reactivate_ownership_review(ctx(&adm_rev), &secret, "aie.cc", guard)
        .await
        .unwrap();

    let adm_obs = admit(
        ProviderPlatform::Afternic,
        ProviderExecution::MarketplaceObserve,
    );
    let sold = adapter
        .observe_listing(ctx(&adm_obs), &secret, "aie.cc", guard)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sold.listing_status, "sold");
    assert_eq!(sold.availability, "available");

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 5);
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "one registry routes every platform's capabilities, so its assertions stay together"
)]
async fn adapter_registry_routes_all_capabilities_cleanly() {
    let certified = rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_owned()]).unwrap();
    let root = reqwest::Certificate::from_der(certified.cert.der().as_ref()).unwrap();
    let origin = "https://127.0.0.1:4443";
    let registry = AdapterRegistry::with_adapters(
        CloudflareAdapter::with_test_origin(origin, root.clone()).unwrap(),
        SpaceshipAdapter::with_test_origin(origin, root.clone()).unwrap(),
        PorkbunAdapter::with_test_origin(origin, root.clone()).unwrap(),
        GoDaddyAdapter::with_test_origin(origin, root.clone()).unwrap(),
        AliyunAdapter::with_test_origin(origin, root.clone()).unwrap(),
        NamecheapAdapter::with_test_origin(origin, root.clone()).unwrap(),
        EnameAdapter::with_test_origins(origin, root.clone(), origin, root.clone()).unwrap(),
        TwentyTwoCnAdapter::with_test_origin(origin, root.clone()).unwrap(),
        AfternicAdapter::with_test_origin(origin, root.clone()).unwrap(),
        SedoAdapter::with_test_origin(origin, root.clone()).unwrap(),
        AtomAdapter::with_test_origin(origin, root).unwrap(),
        CloudflareDohProbe::production().unwrap(),
    );

    assert!(
        registry
            .registrar_nameserver(ProviderPlatform::Cloudflare)
            .is_none()
    );
    for p in [
        ProviderPlatform::Spaceship,
        ProviderPlatform::Porkbun,
        ProviderPlatform::Godaddy,
        ProviderPlatform::Aliyun,
        ProviderPlatform::Namecheap,
        ProviderPlatform::Ename,
        ProviderPlatform::TwentyTwoCn,
    ] {
        assert!(registry.registrar_nameserver(p).is_some(), "{p:?}");
    }
    for p in [ProviderPlatform::Cloudflare, ProviderPlatform::Aliyun] {
        assert!(registry.dns_zone_inventory(p).is_some(), "{p:?}");
        assert!(registry.dns_zone_provision(p).is_some(), "{p:?}");
    }
    assert!(
        registry
            .dns_zone_inventory(ProviderPlatform::Ename)
            .is_some()
    );
    assert!(
        registry
            .dns_zone_provision(ProviderPlatform::Ename)
            .is_none()
    );
    assert!(
        registry
            .dns_zone_inventory(ProviderPlatform::Namecheap)
            .is_none()
    );
    assert!(
        registry
            .dns_zone_inventory(ProviderPlatform::TwentyTwoCn)
            .is_none()
    );
    assert!(
        registry
            .dns_zone_provision(ProviderPlatform::Porkbun)
            .is_none()
    );
    assert!(
        registry
            .dns_zone_provision(ProviderPlatform::Namecheap)
            .is_none()
    );
    assert!(
        registry
            .dns_zone_provision(ProviderPlatform::TwentyTwoCn)
            .is_none()
    );
    for p in [
        ProviderPlatform::Cloudflare,
        ProviderPlatform::Porkbun,
        ProviderPlatform::Godaddy,
        ProviderPlatform::Aliyun,
        ProviderPlatform::Spaceship,
        ProviderPlatform::Namecheap,
        ProviderPlatform::Ename,
        ProviderPlatform::TwentyTwoCn,
    ] {
        assert!(registry.dns_record_read(p).is_some(), "{p:?}");
        assert!(registry.dns_verification_txt(p).is_some(), "{p:?}");
    }
    assert!(
        registry
            .marketplace_inventory(ProviderPlatform::Namecheap)
            .is_none()
    );
    for p in [
        ProviderPlatform::Afternic,
        ProviderPlatform::Spaceship,
        ProviderPlatform::Sedo,
        ProviderPlatform::Atom,
        ProviderPlatform::Ename,
        ProviderPlatform::TwentyTwoCn,
    ] {
        assert!(registry.marketplace_inventory(p).is_some(), "{p:?}");
        assert!(registry.marketplace_write(p).is_some(), "{p:?}");
    }
    assert!(
        registry
            .marketplace_challenge(ProviderPlatform::Spaceship)
            .is_some()
    );
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "exercises Alidns scan, provision, import, TXT, observe, delete, and negative fences"
)]
async fn aliyun_alidns_zone_provision_import_txt_observe_and_delete() {
    let (origin, root, server) = spawn_tls_mock(vec![
        // 1. scan_zones -> DescribeDomains
        ScriptedResponse::json(
            "200 OK",
            r#"{"TotalCount":1,"PageNumber":1,"PageSize":100,"Domains":{"Domain":[{"DomainId":"dom-1","DomainName":"aie.cc","DnsServers":{"DnsServer":["dns2.hichina.com","dns1.hichina.com"]}}]}}"#,
        ),
        // 2. scan_zones -> DescribeDomainRecords
        ScriptedResponse::json(
            "200 OK",
            r#"{"TotalCount":1,"PageNumber":1,"PageSize":500,"DomainRecords":{"Record":[{"RecordId":"r1","DomainName":"aie.cc","RR":"@","Type":"A","Value":"192.0.2.1","TTL":600}]}}"#,
        ),
        // 3. ensure_zone -> DescribeDomainInfo (not found) -> AddDomain
        ScriptedResponse::json(
            "400 Bad Request",
            r#"{"Code":"InvalidDomainName.NoExist","Message":"Domain does not exist"}"#,
        ),
        ScriptedResponse::json(
            "200 OK",
            r#"{"DomainId":"dom-2","DomainName":"new.cc","DnsServers":{"DnsServer":["dns1.hichina.com","dns2.hichina.com"]}}"#,
        ),
        // 4. import_records -> DescribeDomainInfo + DescribeDomainRecords + AddDomainRecord (MX)
        ScriptedResponse::json(
            "200 OK",
            r#"{"DomainId":"dom-2","DomainName":"new.cc","DnsServers":{"DnsServer":["dns1.hichina.com","dns2.hichina.com"]}}"#,
        ),
        ScriptedResponse::json(
            "200 OK",
            r#"{"TotalCount":1,"PageNumber":1,"PageSize":500,"DomainRecords":{"Record":[{"RecordId":"r10","DomainName":"new.cc","RR":"@","Type":"A","Value":"192.0.2.5","TTL":600}]}}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"RecordId":"r11"}"#),
        // 5. create_verification_txt -> AddDomainRecord
        ScriptedResponse::json("200 OK", r#"{"RecordId":"r12"}"#),
        // 6. observe_zone_activation -> DescribeDomainInfo (not found)
        ScriptedResponse::json(
            "400 Bad Request",
            r#"{"Code":"InvalidDomainName.NoExist","Message":"missing"}"#,
        ),
        // 7. delete_zone -> DescribeDomainInfo + DeleteDomain
        ScriptedResponse::json(
            "200 OK",
            r#"{"DomainId":"dom-2","DomainName":"new.cc","DnsServers":{"DnsServer":["dns1.hichina.com"]}}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"DomainName":"new.cc"}"#),
        // 8. Negative error mappings: InvalidAccessKeyId, Forbidden, Throttling
        ScriptedResponse::json(
            "400 Bad Request",
            r#"{"Code":"InvalidAccessKeyId.NotFound","Message":"bad key"}"#,
        ),
        ScriptedResponse::json("403 Forbidden", r#"{"Code":"Forbidden"}"#),
        ScriptedResponse::json(
            "400 Bad Request",
            r#"{"Code":"Throttling.User","Message":"slow down"}"#,
        ),
    ])
    .await;

    let adapter = AliyunAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Aliyun {
        access_key_id: Zeroizing::new("ali-ak".to_owned()),
        access_key_secret: Zeroizing::new("ali-sk".to_owned()),
    };
    let wrong_secret = ProviderSecret::GoDaddy {
        pat: Zeroizing::new("wrong".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_obs = admit(ProviderPlatform::Aliyun, ProviderExecution::DnsObserve);
    assert_eq!(
        adapter
            .scan_zones(ctx(&adm_obs), &wrong_secret, guard)
            .await
            .unwrap_err(),
        AdapterError::InputRejected
    );
    let zones = adapter
        .scan_zones(ctx(&adm_obs), &secret, guard)
        .await
        .unwrap();
    assert_eq!(zones.len(), 1);
    assert_eq!(zones[0].external_zone_id.as_deref(), Some("aie.cc"));

    let adm_prov = admit(
        ProviderPlatform::Aliyun,
        ProviderExecution::DnsZoneProvision,
    );
    let ensured = adapter
        .ensure_zone(ctx(&adm_prov), &secret, "new.cc", guard)
        .await
        .unwrap();
    assert!(ensured.created_new);
    assert_eq!(ensured.zone_id, "new.cc");

    let adm_imp = admit(ProviderPlatform::Aliyun, ProviderExecution::DnsRecordImport);
    let receipt = adapter
        .import_records(
            ctx(&adm_imp),
            &secret,
            "new.cc",
            "new.cc",
            &[
                DnsImportRecord {
                    owner_name_ascii: "new.cc".to_owned(),
                    record_type: "A".to_owned(),
                    content: "192.0.2.5".to_owned(),
                    ttl_seconds: 1,
                    priority: None,
                    proxied: None,
                },
                DnsImportRecord {
                    owner_name_ascii: "new.cc".to_owned(),
                    record_type: "MX".to_owned(),
                    content: "mail.new.cc".to_owned(),
                    ttl_seconds: 120,
                    priority: Some(15),
                    proxied: None,
                },
                DnsImportRecord {
                    owner_name_ascii: "new.cc".to_owned(),
                    record_type: "SRV".to_owned(),
                    content: "ignored".to_owned(),
                    ttl_seconds: 600,
                    priority: None,
                    proxied: None,
                },
            ],
            guard,
        )
        .await
        .unwrap();
    assert_eq!(receipt.imported_count, 1);
    assert_eq!(receipt.skipped_count, 2);

    let adm_txt = admit(
        ProviderPlatform::Aliyun,
        ProviderExecution::DnsVerificationTxtWrite,
    );
    assert_eq!(
        adapter
            .create_verification_txt(
                ctx(&adm_txt),
                &secret,
                "new.cc",
                &VerificationTxtSpec {
                    owner_name_ascii: "_spaceship.new.cc".to_owned(),
                    txt_value: "bad\nval".to_owned(),
                },
                None,
                guard,
            )
            .await
            .unwrap_err(),
        AdapterError::InputRejected
    );
    adapter
        .create_verification_txt(
            ctx(&adm_txt),
            &secret,
            "new.cc",
            &VerificationTxtSpec {
                owner_name_ascii: "_spaceship.new.cc".to_owned(),
                txt_value: "v=1 a/b=c".to_owned(),
            },
            None,
            guard,
        )
        .await
        .unwrap();

    assert!(
        adapter
            .observe_zone_activation(ctx(&adm_obs), &secret, "new.cc", None, guard)
            .await
            .unwrap()
            .is_none()
    );
    let adm_del = admit(ProviderPlatform::Aliyun, ProviderExecution::DnsZoneDelete);
    adapter
        .delete_zone(ctx(&adm_del), &secret, "new.cc", guard)
        .await
        .unwrap();

    assert_eq!(
        adapter
            .read_zone_records(ctx(&adm_obs), &secret, "new.cc", None, guard)
            .await
            .unwrap_err(),
        AdapterError::AuthenticationRequired
    );
    assert_eq!(
        adapter
            .read_zone_records(ctx(&adm_obs), &secret, "new.cc", None, guard)
            .await
            .unwrap_err(),
        AdapterError::Forbidden
    );
    assert_eq!(
        adapter
            .read_zone_records(ctx(&adm_obs), &secret, "new.cc", None, guard)
            .await
            .unwrap_err(),
        AdapterError::RateLimited {
            retry_after_seconds: 60
        }
    );

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 14);
    assert!(captured[0].headers.contains("x-acs-version: 2015-01-09"));
    assert!(captured[0].headers.contains("host: alidns.aliyuncs.com"));
    assert!(captured[6].first_line.contains("TTL=600"));
    assert!(captured[6].first_line.contains("Priority=15"));
    assert!(captured[7].first_line.contains("Value=v%3D1%20a%2Fb%3Dc"));
}

#[tokio::test]
async fn spaceship_dns_record_read_and_verification_txt_lifecycle() {
    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json(
            "200 OK",
            r#"{"total":2,"items":[{"type":"A","name":"@","address":"192.0.2.8","ttl":300},{"type":"TXT","name":"_spaceship","value":"tok-ok","ttl":300}]}"#,
        ),
        ScriptedResponse::no_content(""),
        ScriptedResponse::json("403 Forbidden", r#"{"detail":"missing scope"}"#),
        ScriptedResponse {
            status: "429 Too Many Requests",
            headers: "Content-Type: application/json\r\nRetry-After: 45\r\n",
            body: "{}".to_owned(),
        },
        ScriptedResponse::json("500 Internal Server Error", "{}"),
    ])
    .await;

    let adapter = SpaceshipAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Spaceship {
        api_key: Zeroizing::new("sp-key".to_owned()),
        api_secret: Zeroizing::new("sp-secret".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_obs = admit(ProviderPlatform::Spaceship, ProviderExecution::DnsObserve);
    let txt_rows = adapter
        .read_verification_txt(
            ctx(&adm_obs),
            &secret,
            "biteyou.com",
            "_spaceship.biteyou.com",
            None,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(txt_rows.len(), 1);
    assert_eq!(txt_rows[0].txt_value, "tok-ok");

    let adm_txt = admit(
        ProviderPlatform::Spaceship,
        ProviderExecution::DnsVerificationTxtWrite,
    );
    let spec = VerificationTxtSpec {
        owner_name_ascii: "_spaceship.biteyou.com".to_owned(),
        txt_value: "new-tok".to_owned(),
    };
    adapter
        .create_verification_txt(ctx(&adm_txt), &secret, "biteyou.com", &spec, None, guard)
        .await
        .unwrap();
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "biteyou.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::Forbidden
    );
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "biteyou.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::RateLimited {
            retry_after_seconds: 45
        }
    );
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "biteyou.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::OutcomeUnknown
    );

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 5);
    assert!(
        captured[1]
            .first_line
            .starts_with("PUT /api/v1/dns/records/biteyou.com ")
    );
    let body_json: serde_json::Value = serde_json::from_str(&captured[1].body).unwrap();
    assert_eq!(body_json["force"], false);
    assert_eq!(body_json["items"][0]["name"], "_spaceship");
    assert_eq!(body_json["items"][0]["value"], "new-tok");
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "verifies GoDaddy v3 TXT read, create, owner mismatch, bounds, and HTTP error mapping"
)]
async fn godaddy_dns_verification_txt_read_and_create() {
    let (origin, root, server) = spawn_tls_mock(vec![
        ScriptedResponse::json(
            "200 OK",
            r#"{"items":[{"name":"_spaceship","type":"TXT","data":"gd-tok","ttl":600}],"totalItems":1,"totalPages":1,"links":[]}"#,
        ),
        ScriptedResponse::json(
            "201 Created",
            r#"{"recordId":"rec-1","name":"_spaceship","type":"TXT","data":"gd-new","ttl":600}"#,
        ),
        ScriptedResponse::json(
            "201 Created",
            r#"{"recordId":"rec-2","name":"other","type":"TXT","data":"gd-new","ttl":600}"#,
        ),
        ScriptedResponse::json("401 Unauthorized", "{}"),
        ScriptedResponse::json("403 Forbidden", "{}"),
        ScriptedResponse::json("409 Conflict", "{}"),
    ])
    .await;

    let adapter = GoDaddyAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::GoDaddy {
        pat: Zeroizing::new("gd-pat".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_obs = admit(ProviderPlatform::Godaddy, ProviderExecution::DnsObserve);
    let rows = adapter
        .read_verification_txt(
            ctx(&adm_obs),
            &secret,
            "example.com",
            "_spaceship.example.com",
            None,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].txt_value, "gd-tok");

    let adm_txt = admit(
        ProviderPlatform::Godaddy,
        ProviderExecution::DnsVerificationTxtWrite,
    );
    assert_eq!(
        adapter
            .create_verification_txt(
                ctx(&adm_txt),
                &secret,
                "example.com",
                &VerificationTxtSpec {
                    owner_name_ascii: "_spaceship.example.com".to_owned(),
                    txt_value: "x".repeat(513),
                },
                None,
                guard,
            )
            .await
            .unwrap_err(),
        AdapterError::InputRejected
    );
    let spec = VerificationTxtSpec {
        owner_name_ascii: "_spaceship.example.com".to_owned(),
        txt_value: "gd-new".to_owned(),
    };
    adapter
        .create_verification_txt(ctx(&adm_txt), &secret, "example.com", &spec, None, guard)
        .await
        .unwrap();
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "example.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::ProtocolRejected
    );
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "example.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::AuthenticationRequired
    );
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "example.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::Forbidden
    );
    assert_eq!(
        adapter
            .create_verification_txt(ctx(&adm_txt), &secret, "example.com", &spec, None, guard)
            .await
            .unwrap_err(),
        AdapterError::ProviderRejected
    );

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 6);
    assert!(
        captured[1]
            .first_line
            .starts_with("POST /v3/domains/zones/example.com/dns-records ")
    );
    let sent: serde_json::Value = serde_json::from_str(&captured[1].body).unwrap();
    assert_eq!(sent["name"], "_spaceship");
    assert_eq!(sent["type"], "TXT");
    assert_eq!(sent["data"], "gd-new");
    assert_eq!(sent["ttl"], 600);
}

fn nc_xml_ok(body: impl Into<String>) -> ScriptedResponse {
    ScriptedResponse {
        status: "200 OK",
        headers: "Content-Type: text/xml; charset=utf-8\r\n",
        body: body.into(),
    }
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "end-to-end TLS mock covering Namecheap POST-only auth, pagination, multi-label SLD/TLD, lossless setHosts, fail-closed guards, and XML error mapping"
)]
async fn namecheap_registrar_ns_and_dns_txt_end_to_end() {
    let hosts_ok = r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.getHosts"><DomainDNSGetHostsResult Domain="shop.co.uk" EmailType="MX" IsUsingOurDNS="true"><host HostId="1" Name="@" Type="A" Address="192.0.2.9" MXPref="10" TTL="1800" IsActive="true" /><host HostId="2" Name="@" Type="MX" Address="mail.shop.co.uk." MXPref="15" TTL="1800" IsActive="true" /><host HostId="3" Name="_existing" Type="TXT" Address="tok-same" MXPref="10" TTL="1800" IsActive="true" /></DomainDNSGetHostsResult></CommandResponse></ApiResponse>"#;
    let err_xml = |code: &str| {
        format!(
            r#"<ApiResponse Status="ERROR"><Errors><Error Number="{code}">err</Error></Errors></ApiResponse>"#
        )
    };
    let (origin, root, server) = spawn_tls_mock(vec![
        // 1-2. scan_registrations (2 pages)
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.getList"><DomainGetListResult><Domain ID="10" Name="shop.co.uk" Created="01/05/2024" Expires="01/05/2028" IsExpired="false" IsLocked="true" AutoRenew="true" /></DomainGetListResult><Paging><TotalItems>2</TotalItems><CurrentPage>1</CurrentPage><PageSize>1</PageSize></Paging></CommandResponse></ApiResponse>"#),
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.getList"><DomainGetListResult><Domain ID="11" Name="alpha.com" Created="02/06/2024" Expires="02/06/2027" IsExpired="false" IsLocked="false" AutoRenew="false" /></DomainGetListResult><Paging><TotalItems>2</TotalItems><CurrentPage>2</CurrentPage><PageSize>1</PageSize></Paging></CommandResponse></ApiResponse>"#),
        // 3. read_nameservers on shop.co.uk
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.getList"><DomainDNSGetListResult Domain="shop.co.uk" IsUsingOurDNS="true"><Nameserver>dns2.registrar-servers.com</Nameserver><Nameserver>dns1.registrar-servers.com</Nameserver></DomainDNSGetListResult></CommandResponse></ApiResponse>"#),
        // 4. update_nameservers on shop.co.uk
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.setCustom"><DomainDNSSetCustomResult Domain="shop.co.uk" Updated="true" /></CommandResponse></ApiResponse>"#),
        // 5. read_zone_records
        nc_xml_ok(hosts_ok),
        // 6. read_verification_txt
        nc_xml_ok(hosts_ok),
        // 7. create_verification_txt (idempotent existing -> no setHosts call)
        nc_xml_ok(hosts_ok),
        // 8-9. create_verification_txt (append -> getHosts + setHosts)
        nc_xml_ok(hosts_ok),
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.setHosts"><DomainDNSSetHostsResult Domain="shop.co.uk" IsSuccess="true" /></CommandResponse></ApiResponse>"#),
        // 10. fail-closed: IsUsingOurDNS=false
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.getHosts"><DomainDNSGetHostsResult Domain="shop.co.uk" IsUsingOurDNS="false" /></CommandResponse></ApiResponse>"#),
        // 11. fail-closed: inactive host
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.getHosts"><DomainDNSGetHostsResult Domain="shop.co.uk" IsUsingOurDNS="true"><host HostId="1" Name="@" Type="A" Address="192.0.2.9" TTL="1800" IsActive="false" /></DomainDNSGetHostsResult></CommandResponse></ApiResponse>"#),
        // 12. fail-closed: SRV host
        nc_xml_ok(r#"<ApiResponse Status="OK"><CommandResponse Type="namecheap.domains.dns.getHosts"><DomainDNSGetHostsResult Domain="shop.co.uk" IsUsingOurDNS="true"><host HostId="1" Name="_sip._tcp" Type="SRV" Address="sip.shop.co.uk" TTL="1800" IsActive="true" /></DomainDNSGetHostsResult></CommandResponse></ApiResponse>"#),
        // 13-17. XML error mappings
        nc_xml_ok(err_xml("1011102")),
        nc_xml_ok(err_xml("1011150")),
        nc_xml_ok(err_xml("2019166")),
        nc_xml_ok(err_xml("2030288")),
        nc_xml_ok(err_xml("500000")),
    ])
    .await;

    let adapter = NamecheapAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::Namecheap {
        api_user: Zeroizing::new("ncuser".to_owned()),
        api_key: Zeroizing::new("nc-top-secret-key".to_owned()),
        client_ip: Zeroizing::new("203.0.113.5".to_owned()),
    };
    let wrong_secret = ProviderSecret::GoDaddy {
        pat: Zeroizing::new("wrong".to_owned()),
    };
    let mut g = ok_guard();
    let guard: &mut AdapterGuard<'_> = &mut g;

    let adm_reg = admit(
        ProviderPlatform::Namecheap,
        ProviderExecution::RegistrarObserve,
    );
    assert_eq!(
        adapter
            .scan_registrations(ctx(&adm_reg), &wrong_secret, guard)
            .await
            .unwrap_err(),
        AdapterError::InputRejected
    );
    let domains = adapter
        .scan_registrations(ctx(&adm_reg), &secret, guard)
        .await
        .unwrap();
    assert_eq!(domains.len(), 2);
    assert_eq!(domains[0].domain, "alpha.com");
    assert_eq!(domains[1].domain, "shop.co.uk");

    let adm_ns_r = admit(
        ProviderPlatform::Namecheap,
        ProviderExecution::RegistrarNameserverRead,
    );
    assert_eq!(
        adapter
            .read_nameservers(ctx(&adm_ns_r), &secret, "shop.co.uk", guard)
            .await
            .unwrap(),
        vec!["dns1.registrar-servers.com", "dns2.registrar-servers.com"]
    );
    let adm_ns_w = admit(
        ProviderPlatform::Namecheap,
        ProviderExecution::RegistrarNameserverWrite,
    );
    let ns_receipt = adapter
        .update_nameservers(
            ctx(&adm_ns_w),
            &secret,
            "shop.co.uk",
            &[
                "anna.ns.cloudflare.com".to_owned(),
                "bob.ns.cloudflare.com".to_owned(),
            ],
            guard,
        )
        .await
        .unwrap();
    assert!(ns_receipt.reconcile_required);

    let adm_dns_observe = admit(ProviderPlatform::Namecheap, ProviderExecution::DnsObserve);
    let recs = adapter
        .read_zone_records(ctx(&adm_dns_observe), &secret, "shop.co.uk", None, guard)
        .await
        .unwrap();
    assert_eq!(recs.len(), 3);
    let txts = adapter
        .read_verification_txt(
            ctx(&adm_dns_observe),
            &secret,
            "shop.co.uk",
            "_existing.shop.co.uk",
            None,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(txts[0].txt_value, "tok-same");

    let adm_txt = admit(
        ProviderPlatform::Namecheap,
        ProviderExecution::DnsVerificationTxtWrite,
    );
    adapter
        .create_verification_txt(
            ctx(&adm_txt),
            &secret,
            "shop.co.uk",
            &VerificationTxtSpec {
                owner_name_ascii: "_existing.shop.co.uk".to_owned(),
                txt_value: "tok-same".to_owned(),
            },
            None,
            guard,
        )
        .await
        .unwrap();
    let new_spec = VerificationTxtSpec {
        owner_name_ascii: "_spaceship.shop.co.uk".to_owned(),
        txt_value: "tok-new".to_owned(),
    };
    adapter
        .create_verification_txt(ctx(&adm_txt), &secret, "shop.co.uk", &new_spec, None, guard)
        .await
        .unwrap();

    for _ in 0..3 {
        assert_eq!(
            adapter
                .create_verification_txt(
                    ctx(&adm_txt),
                    &secret,
                    "shop.co.uk",
                    &new_spec,
                    None,
                    guard
                )
                .await
                .unwrap_err(),
            AdapterError::ProviderRejected
        );
    }
    for expected in [
        AdapterError::AuthenticationRequired,
        AdapterError::Forbidden,
        AdapterError::NotFound,
        AdapterError::ProviderRejected,
        AdapterError::RateLimited {
            retry_after_seconds: 60,
        },
    ] {
        assert_eq!(
            adapter
                .read_nameservers(ctx(&adm_ns_r), &secret, "shop.co.uk", guard)
                .await
                .unwrap_err(),
            expected
        );
    }

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 17);
    for req in &captured {
        assert_eq!(req.first_line, "POST /xml.response HTTP/1.1");
        assert!(!req.first_line.contains("ApiKey"));
        assert!(!req.first_line.contains("nc-top-secret-key"));
    }
    assert!(captured[2].body.contains("SLD=shop&TLD=co.uk"));
    assert!(captured[8].body.contains("EmailType=MX"));
    assert!(captured[8].body.contains("MXPref2=15"));
    assert!(captured[8].body.contains("HostName4=_spaceship"));
    assert!(captured[8].body.contains("Address4=tok-new"));
}

fn make_test_ctx<'a>(
    admission: &'a ProviderAdmission,
    connection_id: &'a str,
    connection_digest: &'a str,
) -> AdapterContext<'a> {
    AdapterContext {
        admission,
        expected_binding: None,
        connection_id,
        connection_digest,
    }
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "exercises eName manage + auction mock origins, signing, OperateProtection, and CNY flows"
)]
async fn ename_private_protocol_end_to_end_signing_protection_and_cny_marketplace() {
    let html_json = |body: &str| ScriptedResponse {
        status: "200 OK",
        headers: "Content-Type: text/html; charset=utf-8\r\n",
        body: body.to_owned(),
    };
    let (manage_origin, manage_root, manage_server) = spawn_tls_mock(vec![
        // 1. scan_registrations page 1 (JSON served as text/html)
        html_json(
            r#"{"code":1000,"data":{"page":1,"pageSize":1,"totalCount":2,"dataList":[{"DomainName":"b.com","RegDate":"2020-01-02","ExpDate":"2028-01-02","DNS":["ns2.ename.net","ns1.ename.net"],"DnMyStatus":7}]}}"#,
        ),
        // 2. scan_registrations page 2 -> sorts a.com before b.com
        html_json(
            r#"{"code":1000,"data":{"page":2,"pageSize":1,"totalCount":2,"dataList":[{"DomainName":"a.com","RegDate":"2021-01-01","ExpDate":"2029-01-01","DNS":["ns1.ename.net"],"DnMyStatus":1}]}}"#,
        ),
        // 3. read_nameservers
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":1000,"data":{"domainInfo":{"DomainName":"b.com"},"domainDnsOther":["NS2.ENAME.NET","ns1.ename.net"]}}"#,
        ),
        // 4. update_nameservers
        ScriptedResponse::json("200 OK", r#"{"code":1000,"data":{}}"#),
        // 5. scan_zones (JSON served as text/html)
        html_json(
            r#"{"code":1000,"data":{"list":[{"id":42,"domain":"b.com","cloudParseType":1}],"page":1,"pageSize":20,"maxPage":1,"total":1}}"#,
        ),
        // 6. read_zone_records -> OperateProtection 1111 fails closed
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":1111,"msg":"operate protection required","data":{"OperateProtection":{}}}"#,
        ),
        // 7. create_verification_txt -> read existing (already present, idempotent)
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":1000,"data":{"list":[{"Id":1,"Name":"_verify","Type":"TXT","Value":"tok-ok","TTL":600}]}}"#,
        ),
        // 8. create_verification_txt -> read existing (missing) + 9. POST dnseditajax
        ScriptedResponse::json("200 OK", r#"{"code":1000,"data":{"list":[]}}"#),
        ScriptedResponse::json("200 OK", r#"{"code":1000,"data":{}}"#),
        // 10. auth failure code err10000
        ScriptedResponse::json("200 OK", r#"{"code":"err10000","msg":"not logged in"}"#),
    ])
    .await;

    let (auction_origin, auction_root, auction_server) = spawn_tls_mock(vec![
        // 1. scan_listings
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":100000,"msg":"success","data":{"data":{"1":{"count":1,"data":[{"id":"101","tid":"202","domain":"b.com","startPrice":"50,000元","typeNum":1,"disable":false}]}}}}"#,
        ),
        // 2. reprice_listing -> find onsale, 3. GET updatebuynow, 4. POST doupdatebuynow
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":100000,"msg":"success","data":{"data":{"1":{"count":1,"data":[{"id":"101","tid":"202","domain":"b.com","startPrice":"50,000元","typeNum":1,"disable":false}]}}}}"#,
        ),
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":100000,"msg":"success","data":{"domain":[{"id":"202","time":"0","date":"2027-01-01","desc":"hi"}],"moneyType":1,"sellerShow":1,"isMobile":0}}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"code":100000,"msg":"success","data":{}}"#),
        // 5. delist_listing -> find onsale, 6. GET canceltrans, 7. POST docanceltrans
        ScriptedResponse::json(
            "200 OK",
            r#"{"code":100000,"msg":"success","data":{"data":{"1":{"count":1,"data":[{"id":"101","tid":"202","domain":"b.com","startPrice":"60,000元","typeNum":1,"disable":false}]}}}}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"code":100000,"msg":"success","data":{}}"#),
        ScriptedResponse::json("200 OK", r#"{"code":100000,"msg":"success","data":{}}"#),
    ])
    .await;

    let adapter =
        EnameAdapter::with_test_origins(&manage_origin, manage_root, &auction_origin, auction_root)
            .unwrap();
    let secret = ProviderSecret::Ename {
        manage_cookie: Zeroizing::new("EncryptSaltVar=salt_test_1; sid=manage_tok".to_owned()),
        auction_cookie: Zeroizing::new("secure_key=sec_test_1; sid=auction_tok".to_owned()),
    };
    let digest = "e".repeat(64);
    let adm_reg_r = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::RegistrarObserve,
        None,
    );
    let adm_reg_ns_read = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::RegistrarNameserverRead,
        None,
    );
    let adm_reg_ns_write = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::RegistrarNameserverWrite,
        None,
    );
    let adm_zone_read =
        ProviderAdmission::for_test(ProviderPlatform::Ename, ProviderExecution::DnsObserve, None);
    let adm_txt_write = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::DnsVerificationTxtWrite,
        None,
    );
    let adm_mkt_r = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::MarketplaceObserve,
        None,
    );
    let adm_mkt_p = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::MarketplacePriceWrite,
        None,
    );
    let adm_mkt_d = ProviderAdmission::for_test(
        ProviderPlatform::Ename,
        ProviderExecution::MarketplaceListingDelist,
        None,
    );

    let mut noop = || Ok(());
    let guard: &mut AdapterGuard<'_> = &mut noop;

    let regs = adapter
        .scan_registrations(
            make_test_ctx(&adm_reg_r, "ename-conn-1", &digest),
            &secret,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(regs.len(), 2);
    assert_eq!(regs[0].domain, "a.com");
    assert_eq!(regs[1].domain, "b.com");
    assert_eq!(regs[1].registrar_lock, Some(true));
    assert_eq!(
        regs[1].authoritative_nameservers,
        vec!["ns1.ename.net", "ns2.ename.net"]
    );

    let ns = adapter
        .read_nameservers(
            make_test_ctx(&adm_reg_ns_read, "ename-conn-1", &digest),
            &secret,
            "b.com",
            guard,
        )
        .await
        .unwrap();
    assert_eq!(ns, vec!["ns1.ename.net", "ns2.ename.net"]);
    let ns_receipt = adapter
        .update_nameservers(
            make_test_ctx(&adm_reg_ns_write, "ename-conn-1", &digest),
            &secret,
            "b.com",
            &["ns1.aliyun.com".to_owned(), "ns2.aliyun.com".to_owned()],
            guard,
        )
        .await
        .unwrap();
    assert!(ns_receipt.reconcile_required);

    let zones = adapter
        .scan_zones(
            make_test_ctx(&adm_zone_read, "ename-conn-1", &digest),
            &secret,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(zones.len(), 1);
    assert_eq!(zones[0].external_zone_id.as_deref(), Some("42"));

    assert_eq!(
        adapter
            .read_zone_records(
                make_test_ctx(&adm_zone_read, "ename-conn-1", &digest),
                &secret,
                "b.com",
                None,
                guard
            )
            .await
            .unwrap_err(),
        AdapterError::Forbidden
    );
    let dup = VerificationTxtSpec {
        owner_name_ascii: "_verify.b.com".to_owned(),
        txt_value: "tok-ok".to_owned(),
    };
    adapter
        .create_verification_txt(
            make_test_ctx(&adm_txt_write, "ename-conn-1", &digest),
            &secret,
            "b.com",
            &dup,
            None,
            guard,
        )
        .await
        .unwrap();
    let new_txt = VerificationTxtSpec {
        owner_name_ascii: "_verify.b.com".to_owned(),
        txt_value: "tok-new".to_owned(),
    };
    adapter
        .create_verification_txt(
            make_test_ctx(&adm_txt_write, "ename-conn-1", &digest),
            &secret,
            "b.com",
            &new_txt,
            None,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(
        adapter
            .read_zone_records(
                make_test_ctx(&adm_zone_read, "ename-conn-1", &digest),
                &secret,
                "b.com",
                None,
                guard
            )
            .await
            .unwrap_err(),
        AdapterError::AuthenticationRequired
    );

    let listings = adapter
        .scan_listings(
            make_test_ctx(&adm_mkt_r, "ename-conn-1", &digest),
            &secret,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(listings.len(), 1);
    assert_eq!(listings[0].asking_price_currency.as_deref(), Some("CNY"));
    assert_eq!(listings[0].asking_price_amount.as_deref(), Some("50000.00"));

    let cny_terms = MarketplaceListingTermsSpec {
        currency: "CNY".to_owned(),
        buy_now_cents: Some(6_000_000),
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
    let repriced = adapter
        .reprice_listing(
            make_test_ctx(&adm_mkt_p, "ename-conn-1", &digest),
            &secret,
            "b.com",
            &cny_terms,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(repriced.currency.as_deref(), Some("CNY"));
    assert_eq!(repriced.amount.as_deref(), Some("60000.00"));

    let delisted = adapter
        .delist_listing(
            make_test_ctx(&adm_mkt_d, "ename-conn-1", &digest),
            &secret,
            "b.com",
            guard,
        )
        .await
        .unwrap();
    assert_eq!(delisted.listing_status, "unlisted");
    assert_eq!(delisted.for_sale, Some(false));

    assert_eq!(
        adapter
            .create_listing(
                make_test_ctx(&adm_mkt_p, "ename-conn-1", &digest),
                &secret,
                "b.com",
                &cny_terms,
                guard
            )
            .await
            .unwrap_err(),
        AdapterError::OfficialApiAbsent
    );

    let manage_reqs = manage_server.await.unwrap();
    assert_eq!(manage_reqs.len(), 10);
    for req in &manage_reqs {
        assert!(!req.first_line.contains("salt_test_1"));
        assert!(!req.first_line.contains("manage_tok"));
        assert!(req.first_line.contains("sign=") || req.body.contains("sign="));
    }
    let auction_reqs = auction_server.await.unwrap();
    assert_eq!(auction_reqs.len(), 7);
    for req in &auction_reqs {
        assert!(!req.first_line.contains("sec_test_1"));
        assert!(!req.first_line.contains("auction_tok"));
        let lower_headers = req.headers.to_ascii_lowercase();
        assert!(lower_headers.contains("sign:"));
        assert!(lower_headers.contains("timestr:"));
    }
    assert!(auction_reqs[3].body.contains("\"price\":60000"));
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "exercises 22.cn 302 /SSO, anquanma challenge, DNS TXT, and CNY reprice flows"
)]
async fn twenty_two_cn_private_protocol_end_to_end_sso_security_code_and_cny_reprice() {
    let redirect_sso = ScriptedResponse {
        status: "302 Found",
        headers: "Location: /SSO\r\nContent-Type: text/html; charset=utf-8\r\n",
        body: String::new(),
    };
    let (origin, root, server) = spawn_tls_mock(vec![
        // 1. scan_registrations
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"id":77,"domain":"demo.cn","dns":"ns2.22.cn,ns1.22.cn","regdate":"2021-03-04","expdate":"2027-03-04","AutoRenew":"1","lockmemo":"locked"}]}"#,
        ),
        // 2. read_nameservers -> lookup domain
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"id":77,"domain":"demo.cn","dns":"ns2.22.cn,ns1.22.cn"}]}"#,
        ),
        // 3. update_nameservers -> lookup domain, 4. POST modifydomaindns -> anquanma fails closed
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"id":77,"domain":"demo.cn","dns":"ns1.22.cn"}]}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"success":false,"msg":"请输入安全码 anquanma"}"#),
        // 5. create_verification_txt -> lookup domain, 6. list analysis, 7. POST Add
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"id":77,"domain":"demo.cn","dns":"ns1.22.cn"}]}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"totalCount":0,"data":[]}"#),
        ScriptedResponse::json("200 OK", r#"{"success":true}"#),
        // 8. scan_listings -> active, 9. Myaudit
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"Id":501,"Domains":"demo.cn","OCurPrice":150000,"CurPrice":"150,000","TradeType":2}]}"#,
        ),
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"Id":502,"Strdomain":"audit.cn","CurPrice":"8,800","TradeType":2}]}"#,
        ),
        // 10. reprice_listing -> active lookup, 11. POST Editykj
        ScriptedResponse::json(
            "200 OK",
            r#"{"totalCount":1,"data":[{"Id":501,"Domains":"demo.cn","OCurPrice":150000,"TradeType":2}]}"#,
        ),
        ScriptedResponse::json("200 OK", r#"{"success":true}"#),
        // 12. 302 redirect to /SSO maps to AuthenticationRequired
        redirect_sso,
    ])
    .await;

    let adapter = TwentyTwoCnAdapter::with_test_origin(&origin, root).unwrap();
    let secret = ProviderSecret::TwentyTwoCn {
        session_cookie: Zeroizing::new("ASP.NET_SessionId=sess_22_canary; auth=1".to_owned()),
    };
    let digest = "2".repeat(64);
    let adm_reg_r = ProviderAdmission::for_test(
        ProviderPlatform::TwentyTwoCn,
        ProviderExecution::RegistrarObserve,
        None,
    );
    let adm_reg_ns_read = ProviderAdmission::for_test(
        ProviderPlatform::TwentyTwoCn,
        ProviderExecution::RegistrarNameserverRead,
        None,
    );
    let adm_reg_ns_write = ProviderAdmission::for_test(
        ProviderPlatform::TwentyTwoCn,
        ProviderExecution::RegistrarNameserverWrite,
        None,
    );
    let adm_txt_write = ProviderAdmission::for_test(
        ProviderPlatform::TwentyTwoCn,
        ProviderExecution::DnsVerificationTxtWrite,
        None,
    );
    let adm_mkt_r = ProviderAdmission::for_test(
        ProviderPlatform::TwentyTwoCn,
        ProviderExecution::MarketplaceObserve,
        None,
    );
    let adm_mkt_p = ProviderAdmission::for_test(
        ProviderPlatform::TwentyTwoCn,
        ProviderExecution::MarketplacePriceWrite,
        None,
    );

    let mut noop = || Ok(());
    let guard: &mut AdapterGuard<'_> = &mut noop;

    let regs = adapter
        .scan_registrations(
            make_test_ctx(&adm_reg_r, "cn22-conn-1", &digest),
            &secret,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(regs.len(), 1);
    assert_eq!(regs[0].domain, "demo.cn");
    assert_eq!(regs[0].auto_renew, Some(true));
    assert_eq!(regs[0].registrar_lock, Some(true));

    let ns = adapter
        .read_nameservers(
            make_test_ctx(&adm_reg_ns_read, "cn22-conn-1", &digest),
            &secret,
            "demo.cn",
            guard,
        )
        .await
        .unwrap();
    assert_eq!(ns, vec!["ns1.22.cn", "ns2.22.cn"]);

    assert_eq!(
        adapter
            .update_nameservers(
                make_test_ctx(&adm_reg_ns_write, "cn22-conn-1", &digest),
                &secret,
                "demo.cn",
                &["ns1.aliyun.com".to_owned(), "ns2.aliyun.com".to_owned()],
                guard,
            )
            .await
            .unwrap_err(),
        AdapterError::Forbidden
    );

    let spec = VerificationTxtSpec {
        owner_name_ascii: "_spaceship.demo.cn".to_owned(),
        txt_value: "verify-22".to_owned(),
    };
    adapter
        .create_verification_txt(
            make_test_ctx(&adm_txt_write, "cn22-conn-1", &digest),
            &secret,
            "demo.cn",
            &spec,
            None,
            guard,
        )
        .await
        .unwrap();

    let listings = adapter
        .scan_listings(
            make_test_ctx(&adm_mkt_r, "cn22-conn-1", &digest),
            &secret,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(listings.len(), 2);
    assert_eq!(listings[0].domain, "audit.cn");
    assert_eq!(listings[0].listing_status, "pending_review");
    assert_eq!(listings[0].asking_price_amount.as_deref(), Some("8800.00"));
    assert_eq!(listings[1].domain, "demo.cn");
    assert_eq!(listings[1].asking_price_currency.as_deref(), Some("CNY"));
    assert_eq!(
        listings[1].asking_price_amount.as_deref(),
        Some("150000.00")
    );

    let cny_terms = MarketplaceListingTermsSpec {
        currency: "CNY".to_owned(),
        buy_now_cents: Some(18_000_000),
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
    let receipt = adapter
        .reprice_listing(
            make_test_ctx(&adm_mkt_p, "cn22-conn-1", &digest),
            &secret,
            "demo.cn",
            &cny_terms,
            guard,
        )
        .await
        .unwrap();
    assert_eq!(receipt.currency.as_deref(), Some("CNY"));
    assert_eq!(receipt.amount.as_deref(), Some("180000.00"));

    assert_eq!(
        adapter
            .create_listing(
                make_test_ctx(&adm_mkt_p, "cn22-conn-1", &digest),
                &secret,
                "demo.cn",
                &cny_terms,
                guard
            )
            .await
            .unwrap_err(),
        AdapterError::OfficialApiAbsent
    );
    assert_eq!(
        adapter
            .delist_listing(
                make_test_ctx(&adm_mkt_p, "cn22-conn-1", &digest),
                &secret,
                "demo.cn",
                guard
            )
            .await
            .unwrap_err(),
        AdapterError::OfficialApiAbsent
    );
    assert_eq!(
        adapter
            .scan_registrations(
                make_test_ctx(&adm_reg_r, "cn22-conn-1", &digest),
                &secret,
                guard
            )
            .await
            .unwrap_err(),
        AdapterError::AuthenticationRequired
    );

    let captured = server.await.unwrap();
    assert_eq!(captured.len(), 12);
    for req in &captured {
        assert!(!req.first_line.contains("sess_22_canary"));
        assert!(req.first_line.starts_with("POST "));
    }
    assert!(captured[6].body.contains("Type=TXT"));
    assert!(captured[6].body.contains("Name=_spaceship"));
    assert!(captured[10].body.contains("act=posteditdomain"));
    assert!(captured[10].body.contains("price=180000"));
}
