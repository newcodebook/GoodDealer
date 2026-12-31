//! Isolated, zero-IPC native `WebView` official-page login and automatic session-cookie capture for
//! 易名 (`ename`) and 22.cn (`22cn`).
//!
//! Security invariants:
//! - Window labels use `provider-login-<uuid>`, which is absent from
//!   `capabilities/local-app.json` (`webviews: ["local-app"]`), granting zero Tauri IPC access to
//!   any remote page.
//! - Uses `.incognito(true)`, `.devtools(false)`, download blocking, popup suppression, and an
//!   HTTPS-only domain allowlist.
//! - Never reads, prompts for, or persists login passwords, `opPassword`, or `anquanma`.
//! - Always destroys the ephemeral `WebView` and clears browsing data on programmatic exit.

use std::collections::BTreeMap;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use gooddealer_local_storage::{
    DesktopLocalHost, DesktopLocalHostError, DesktopNativeCloudAdmission, ProviderExecution,
    ProviderPlatform, ProviderRole,
};
use gooddealer_secure_host_core::{AdapterContext, AdapterError, AdapterRegistry, ProviderSecret};
use tauri::{
    AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    webview::NewWindowResponse,
};
use tokio::time::Instant;
use url::{Host, Url};
use zeroize::Zeroizing;

use super::{ProviderRuntimeError, make_adapter_guard, new_uuid_v4, sha256_hex};
use crate::native_cloud_runtime::NativeCloudCancelFence;

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const POLL_INTERVAL: Duration = Duration::from_millis(750);
const PROBE_RETRY_INTERVAL: Duration = Duration::from_secs(5);
const MAX_COOKIE_HEADER_BYTES: usize = 4096;

const ENAME_MANAGE_START_URL: &str = "https://www.ename.net/manage/domainlist";
const ENAME_MANAGE_COOKIE_URLS: &[&str] = &[
    "https://www.ename.net/",
    "https://www.ename.net/manage/domainlist",
    "https://www.ename.net/api/manage/domainlist",
    "https://www.ename.net/api/cloudparse/domaincloudlist",
    "https://www.ename.net/api/dns/dnseditajax",
];
const ENAME_AUCTION_START_URL: &str = "https://auction.ename.com/seller/onsale";
const ENAME_AUCTION_COOKIE_URLS: &[&str] = &[
    "https://auction.ename.com/",
    "https://auction.ename.com/seller/onsale",
    "https://auction.ename.com/api/seller/onsale",
];
const TWENTY_TWO_CN_START_URL: &str = "https://i.22.cn/Domain/My/";
const TWENTY_TWO_CN_COOKIE_URLS: &[&str] = &[
    "https://i.22.cn/",
    "https://i.22.cn/Domain/My/",
    "https://i.22.cn/ajax/domain/list",
    "https://i.22.cn/ajax/seller/list",
    "https://i.22.cn/seller/sell/Editykj",
];

const PROBE_CONNECTION_ID: &str = "webview-session-probe";

const SHARED_SSO_CAPTCHA_SUFFIXES: &[&str] = &[
    "weixin.qq.com",
    "wx.qq.com",
    "qq.com",
    "gtimg.com",
    "qlogo.cn",
    "alipay.com",
    "alipayobjects.com",
    "aliyun.com",
    "alicdn.com",
    "aliyuncs.com",
    "geetest.com",
    "yidun.com",
    "126.net",
    "163.com",
    "dingxiang-inc.com",
    "qcloud.com",
];

const ENAME_FIRST_PARTY_SUFFIXES: &[&str] = &["ename.net", "ename.com", "ename.cn"];
const TWENTY_TWO_CN_FIRST_PARTY_SUFFIXES: &[&str] = &["22.cn"];

const TRACKING_COOKIE_PREFIXES: &[&str] = &[
    "Hm_lvt_",
    "Hm_lpvt_",
    "HMACCOUNT",
    "_ga",
    "_gat",
    "CNZZDATA",
    "sensorsdata",
    "_clck",
    "_clsk",
    "_fbp",
    "QIDIAN_",
];

const TRACKING_COOKIE_EXACT_ICASE: &[&str] = &["_gid", "UM_distinctid"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CaptureStage {
    EnameManage,
    EnameAuction,
    TwentyTwoCn,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CapturedCookie {
    name: String,
    value: String,
    domain_len: usize,
    path_len: usize,
}

impl Drop for CapturedCookie {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.value);
    }
}

#[derive(Clone, Copy)]
enum ProbeResult {
    Authenticated,
    Unqualified,
    RetryLater,
    AuthorityStale,
}

enum PollSnapshot {
    NotReady,
    Ready {
        primary: Vec<CapturedCookie>,
        manage_refresh: Option<Vec<CapturedCookie>>,
    },
}

/// Returns `true` for platforms whose Desktop GUI login runs inside an isolated official-page
/// `WebView` instead of a manual credential dialog.
pub(crate) const fn supports_webview_capture(platform: ProviderPlatform) -> bool {
    matches!(
        platform,
        ProviderPlatform::Ename | ProviderPlatform::TwentyTwoCn
    )
}

fn host_matches_suffix(host: &str, suffix: &str) -> bool {
    host == suffix
        || host
            .strip_suffix(suffix)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

fn is_allowed_navigation_url(platform: ProviderPlatform, url: &Url) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if url.scheme() != "https" {
        return false;
    }
    let Some(Host::Domain(raw_host)) = url.host() else {
        return false;
    };
    let host = raw_host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host == "localhost" || host.ends_with(".localhost") {
        return false;
    }
    let platform_suffixes = match platform {
        ProviderPlatform::Ename => ENAME_FIRST_PARTY_SUFFIXES,
        ProviderPlatform::TwentyTwoCn => TWENTY_TWO_CN_FIRST_PARTY_SUFFIXES,
        _ => return false,
    };
    platform_suffixes
        .iter()
        .chain(SHARED_SSO_CAPTCHA_SUFFIXES.iter())
        .any(|suffix| host_matches_suffix(&host, suffix))
}

fn path_starts_with_any(path: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|prefix| path.starts_with(prefix))
}

fn is_authenticated_landing_url(stage: CaptureStage, url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(Host::Domain(raw_host)) = url.host() else {
        return false;
    };
    let host = raw_host.trim_end_matches('.').to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    match stage {
        CaptureStage::EnameManage => {
            host == "www.ename.net"
                && !path_starts_with_any(
                    &path,
                    &["/login", "/cas", "/register", "/logout", "/oauth"],
                )
        }
        CaptureStage::EnameAuction => {
            host == "auction.ename.com"
                && !path_starts_with_any(
                    &path,
                    &["/login", "/cas", "/register", "/logout", "/oauth"],
                )
        }
        CaptureStage::TwentyTwoCn => {
            host == "i.22.cn"
                && !path_starts_with_any(
                    &path,
                    &["/sso", "/login", "/account/login", "/reg", "/logout"],
                )
        }
    }
}

fn is_tracking_cookie(name: &str) -> bool {
    TRACKING_COOKIE_EXACT_ICASE
        .iter()
        .any(|exact| name.eq_ignore_ascii_case(exact))
        || TRACKING_COOKIE_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
}

fn is_valid_cookie_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'=' && byte != b';')
}

fn is_valid_cookie_value(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| (0x20..=0x7E).contains(&byte) && byte != b';')
}

fn format_cookie_header(cookies: &[CapturedCookie], max_bytes: usize) -> Option<Zeroizing<String>> {
    // Prefer the most specific RFC 6265 match (longest path, then longest domain) per cookie name.
    let mut ranked: Vec<&CapturedCookie> = cookies
        .iter()
        .filter(|cookie| !is_tracking_cookie(&cookie.name))
        .collect();
    if ranked
        .iter()
        .any(|cookie| !is_valid_cookie_name(&cookie.name) || !is_valid_cookie_value(&cookie.value))
    {
        return None;
    }
    ranked.sort_by(|a, b| {
        b.path_len
            .cmp(&a.path_len)
            .then_with(|| b.domain_len.cmp(&a.domain_len))
    });

    let mut selected: BTreeMap<&str, &str> = BTreeMap::new();
    for cookie in ranked {
        selected
            .entry(cookie.name.as_str())
            .or_insert(cookie.value.as_str());
    }
    if selected.is_empty() {
        return None;
    }

    let mut header = Zeroizing::new(String::new());
    for (idx, (name, value)) in selected.into_iter().enumerate() {
        if idx > 0 {
            header.push_str("; ");
        }
        header.push_str(name);
        header.push('=');
        header.push_str(value);
        if header.len() > max_bytes {
            return None;
        }
    }
    Some(header)
}

fn has_non_empty_cookie(header: &str, name: &str) -> bool {
    header.split(';').any(|part| {
        part.trim()
            .split_once('=')
            .is_some_and(|(key, value)| key.trim() == name && !value.trim().is_empty())
    })
}

fn has_required_signing_cookies(stage: CaptureStage, header: &str) -> bool {
    match stage {
        CaptureStage::EnameManage => has_non_empty_cookie(header, "EncryptSaltVar"),
        CaptureStage::EnameAuction => has_non_empty_cookie(header, "secure_key"),
        CaptureStage::TwentyTwoCn => !header.is_empty(),
    }
}

fn cookie_target_urls(stage: CaptureStage) -> &'static [&'static str] {
    match stage {
        CaptureStage::EnameManage => ENAME_MANAGE_COOKIE_URLS,
        CaptureStage::EnameAuction => ENAME_AUCTION_COOKIE_URLS,
        CaptureStage::TwentyTwoCn => TWENTY_TWO_CN_COOKIE_URLS,
    }
}

fn map_captured_cookies(raw: Vec<tauri::webview::Cookie<'static>>) -> Vec<CapturedCookie> {
    raw.into_iter()
        .map(|cookie| {
            let domain_len = cookie.domain().map_or(0, str::len);
            let path_len = cookie.path().map_or(0, str::len);
            CapturedCookie {
                name: cookie.name().to_owned(),
                value: cookie.value().to_owned(),
                domain_len,
                path_len,
            }
        })
        .collect()
}

fn classify_probe_error(err: AdapterError) -> ProbeResult {
    match err {
        AdapterError::AuthorityStale => ProbeResult::AuthorityStale,
        // Only Ok(_) proves the same scan used by connect_with_secret -> probe_secret will pass;
        // Forbidden can come from a WAF or incomplete session gate and must not close the window.
        AdapterError::Forbidden
        | AdapterError::AuthenticationRequired
        | AdapterError::InputRejected
        | AdapterError::NotFound
        | AdapterError::RateLimited { .. }
        | AdapterError::ProviderRejected
        | AdapterError::ProtocolRejected
        | AdapterError::OutcomeUnknown
        | AdapterError::Unavailable
        | AdapterError::OfficialApiAbsent
        | AdapterError::CaptureCancelled => ProbeResult::RetryLater,
    }
}

fn check_fence(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    cancel: &NativeCloudCancelFence,
) -> Result<(), ProviderRuntimeError> {
    if cancel.is_cancelled() || host.recheck_native_cloud(admission).is_err() {
        return Err(ProviderRuntimeError::AuthorityStale);
    }
    Ok(())
}

async fn probe_registrar_authenticated(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    secret: &ProviderSecret,
) -> ProbeResult {
    let Some(adapter) = registry.registrar_inventory(platform) else {
        return ProbeResult::Unqualified;
    };
    let adm = match host.admit_provider_execution(
        admission,
        platform,
        ProviderExecution::RegistrarObserve,
        &[ProviderRole::Registrar],
        None,
    ) {
        Ok(adm) => adm,
        Err(DesktopLocalHostError::CapabilityUnqualified) => return ProbeResult::Unqualified,
        Err(DesktopLocalHostError::AuthorityRejected | DesktopLocalHostError::Unavailable) => {
            return ProbeResult::AuthorityStale;
        }
        Err(_) => return ProbeResult::RetryLater,
    };
    let conn_digest = sha256_hex(PROBE_CONNECTION_ID.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: None,
        connection_id: PROBE_CONNECTION_ID,
        connection_digest: &conn_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match adapter.scan_registrations(ctx, secret, &mut *guard).await {
        Ok(_) => ProbeResult::Authenticated,
        Err(err) => classify_probe_error(err),
    }
}

async fn probe_dns_zones_authenticated(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    secret: &ProviderSecret,
) -> ProbeResult {
    let Some(adapter) = registry.dns_zone_inventory(platform) else {
        return ProbeResult::Unqualified;
    };
    let adm = match host.admit_provider_execution(
        admission,
        platform,
        ProviderExecution::DnsObserve,
        &[ProviderRole::Dns],
        None,
    ) {
        Ok(adm) => adm,
        Err(DesktopLocalHostError::CapabilityUnqualified) => return ProbeResult::Unqualified,
        Err(DesktopLocalHostError::AuthorityRejected | DesktopLocalHostError::Unavailable) => {
            return ProbeResult::AuthorityStale;
        }
        Err(_) => return ProbeResult::RetryLater,
    };
    let conn_digest = sha256_hex(PROBE_CONNECTION_ID.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: None,
        connection_id: PROBE_CONNECTION_ID,
        connection_digest: &conn_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match adapter.scan_zones(ctx, secret, &mut *guard).await {
        Ok(_) => ProbeResult::Authenticated,
        Err(err) => classify_probe_error(err),
    }
}

async fn probe_marketplace_authenticated(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    platform: ProviderPlatform,
    secret: &ProviderSecret,
) -> ProbeResult {
    let Some(adapter) = registry.marketplace_inventory(platform) else {
        return ProbeResult::Unqualified;
    };
    let adm = match host.admit_provider_execution(
        admission,
        platform,
        ProviderExecution::MarketplaceObserve,
        &[ProviderRole::Marketplace],
        None,
    ) {
        Ok(adm) => adm,
        Err(DesktopLocalHostError::CapabilityUnqualified) => return ProbeResult::Unqualified,
        Err(DesktopLocalHostError::AuthorityRejected | DesktopLocalHostError::Unavailable) => {
            return ProbeResult::AuthorityStale;
        }
        Err(_) => return ProbeResult::RetryLater,
    };
    let conn_digest = sha256_hex(PROBE_CONNECTION_ID.as_bytes());
    let ctx = AdapterContext {
        admission: &adm,
        expected_binding: None,
        connection_id: PROBE_CONNECTION_ID,
        connection_digest: &conn_digest,
    };
    let mut guard = make_adapter_guard(host, admission, cancel);
    match adapter.scan_listings(ctx, secret, &mut *guard).await {
        Ok(_) => ProbeResult::Authenticated,
        Err(err) => classify_probe_error(err),
    }
}

async fn probe_stage_authenticated(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    stage: CaptureStage,
    secret: &ProviderSecret,
) -> ProbeResult {
    match stage {
        CaptureStage::TwentyTwoCn => {
            match probe_registrar_authenticated(
                host,
                admission,
                registry,
                cancel,
                ProviderPlatform::TwentyTwoCn,
                secret,
            )
            .await
            {
                ProbeResult::Unqualified => {
                    probe_marketplace_authenticated(
                        host,
                        admission,
                        registry,
                        cancel,
                        ProviderPlatform::TwentyTwoCn,
                        secret,
                    )
                    .await
                }
                other => other,
            }
        }
        CaptureStage::EnameManage => {
            match probe_registrar_authenticated(
                host,
                admission,
                registry,
                cancel,
                ProviderPlatform::Ename,
                secret,
            )
            .await
            {
                ProbeResult::Unqualified => {
                    probe_dns_zones_authenticated(
                        host,
                        admission,
                        registry,
                        cancel,
                        ProviderPlatform::Ename,
                        secret,
                    )
                    .await
                }
                other => other,
            }
        }
        CaptureStage::EnameAuction => {
            probe_marketplace_authenticated(
                host,
                admission,
                registry,
                cancel,
                ProviderPlatform::Ename,
                secret,
            )
            .await
        }
    }
}

async fn cleanup_login_window(window: WebviewWindow, closed: Arc<AtomicBool>) {
    let _ = tokio::task::spawn_blocking(move || {
        // Avoid invoking WebKitGTK APIs once CloseRequested/Destroyed has already begun teardown.
        if !closed.swap(true, Ordering::AcqRel) {
            let _ = window.clear_all_browsing_data();
            let _ = window.destroy();
        }
    })
    .await;
}

async fn build_login_window(
    app_handle: &AppHandle,
    platform: ProviderPlatform,
    closed: Arc<AtomicBool>,
    pending_nav: Arc<Mutex<Option<Url>>>,
) -> Result<WebviewWindow, ProviderRuntimeError> {
    let (initial_url_raw, initial_title) = match platform {
        ProviderPlatform::Ename => (
            ENAME_MANAGE_START_URL,
            "GoodDealer — Sign in to eName (1/2)",
        ),
        ProviderPlatform::TwentyTwoCn => (TWENTY_TWO_CN_START_URL, "GoodDealer — Sign in to 22.cn"),
        _ => return Err(ProviderRuntimeError::InputRejected),
    };
    let initial_url =
        Url::parse(initial_url_raw).map_err(|_| ProviderRuntimeError::InputRejected)?;
    let app = app_handle.clone();
    let label = format!("provider-login-{}", new_uuid_v4());
    let closed_cb = closed;
    let pending_nav_cb = pending_nav;

    tokio::task::spawn_blocking(move || {
        let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(initial_url))
            .title(initial_title)
            .inner_size(1060.0, 760.0)
            .resizable(true)
            .center()
            .focused(true)
            .incognito(true)
            .devtools(false)
            .on_navigation(move |url| is_allowed_navigation_url(platform, url))
            .on_new_window(move |url, _features| {
                if is_allowed_navigation_url(platform, &url)
                    && url.scheme() == "https"
                    && let Ok(mut slot) = pending_nav_cb.lock()
                {
                    *slot = Some(url);
                }
                NewWindowResponse::Deny
            })
            .on_download(|_webview, _event| false)
            .build()
            .map_err(|_| ProviderRuntimeError::CaptureCancelled)?;

        window.on_window_event(move |event| {
            if matches!(
                event,
                WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
            ) {
                closed_cb.store(true, Ordering::Release);
            }
        });
        Ok(window)
    })
    .await
    .map_err(|_| ProviderRuntimeError::CaptureCancelled)?
}

fn collect_stage_cookies(
    window: &WebviewWindow,
    closed: &AtomicBool,
    stage: CaptureStage,
) -> Option<Vec<CapturedCookie>> {
    // Query every path the adapter calls so RFC 6265 subpath cookies (e.g. /seller) are never lost.
    let mut merged = Vec::new();
    let mut any_ok = false;
    for raw_url in cookie_target_urls(stage) {
        if closed.load(Ordering::Acquire) {
            return None;
        }
        let Ok(url) = Url::parse(raw_url) else {
            continue;
        };
        if let Ok(raw_cookies) = window.cookies_for_url(url) {
            any_ok = true;
            merged.extend(map_captured_cookies(raw_cookies));
        }
    }
    any_ok.then_some(merged)
}

async fn poll_window_snapshot(
    window: &WebviewWindow,
    closed: &Arc<AtomicBool>,
    stage: CaptureStage,
) -> Result<PollSnapshot, ProviderRuntimeError> {
    let window = window.clone();
    let closed = Arc::clone(closed);
    tokio::task::spawn_blocking(move || {
        if closed.load(Ordering::Acquire) {
            return Err(ProviderRuntimeError::CaptureCancelled);
        }
        let Ok(current_url) = window.url() else {
            return Ok(PollSnapshot::NotReady);
        };
        if !is_authenticated_landing_url(stage, &current_url) {
            return Ok(PollSnapshot::NotReady);
        }
        let Some(primary) = collect_stage_cookies(&window, &closed, stage) else {
            return if closed.load(Ordering::Acquire) {
                Err(ProviderRuntimeError::CaptureCancelled)
            } else {
                Ok(PollSnapshot::NotReady)
            };
        };
        let manage_refresh =
            if stage == CaptureStage::EnameAuction && !closed.load(Ordering::Acquire) {
                collect_stage_cookies(&window, &closed, CaptureStage::EnameManage)
            } else {
                None
            };
        Ok(PollSnapshot::Ready {
            primary,
            manage_refresh,
        })
    })
    .await
    .map_err(|_| ProviderRuntimeError::CaptureCancelled)?
}

async fn navigate_window(
    window: &WebviewWindow,
    closed: &Arc<AtomicBool>,
    target_url: Url,
    new_title: Option<&'static str>,
) {
    let window = window.clone();
    let closed = Arc::clone(closed);
    let _ = tokio::task::spawn_blocking(move || {
        if closed.load(Ordering::Acquire) {
            return;
        }
        if let Some(title) = new_title {
            let _ = window.set_title(title);
        }
        let _ = window.navigate(target_url);
    })
    .await;
}

/// Opens an isolated, zero-IPC native login window for `platform` and returns validated session
/// cookies after confirming authentication against the platform adapter.
pub(crate) async fn capture_session_via_webview(
    app_handle: &AppHandle,
    host: &Arc<DesktopLocalHost>,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    platform: ProviderPlatform,
) -> Result<ProviderSecret, ProviderRuntimeError> {
    check_fence(host, admission, cancel)?;
    if !supports_webview_capture(platform) {
        return Err(ProviderRuntimeError::InputRejected);
    }

    let closed = Arc::new(AtomicBool::new(false));
    let pending_nav = Arc::new(Mutex::new(None::<Url>));
    let window = build_login_window(
        app_handle,
        platform,
        Arc::clone(&closed),
        Arc::clone(&pending_nav),
    )
    .await?;

    let result = run_capture_loop(
        &window,
        &closed,
        &pending_nav,
        host,
        admission,
        registry,
        cancel,
        platform,
    )
    .await;
    cleanup_login_window(window, closed).await;
    result
}

enum StageStepOutcome {
    Continue,
    AdvanceToAuction(Zeroizing<String>),
    Complete(ProviderSecret),
}

fn stage_outcome_from_probe(
    stage: CaptureStage,
    cookie_header: Zeroizing<String>,
    secret: ProviderSecret,
    probe: ProbeResult,
) -> Result<StageStepOutcome, ProviderRuntimeError> {
    match probe {
        ProbeResult::Authenticated => match stage {
            CaptureStage::EnameManage => Ok(StageStepOutcome::AdvanceToAuction(cookie_header)),
            CaptureStage::TwentyTwoCn | CaptureStage::EnameAuction => {
                Ok(StageStepOutcome::Complete(secret))
            }
        },
        ProbeResult::AuthorityStale => Err(ProviderRuntimeError::AuthorityStale),
        // Fail closed immediately instead of hanging until LOGIN_TIMEOUT or accepting unverified cookies.
        ProbeResult::Unqualified => Err(ProviderRuntimeError::Unqualified),
        ProbeResult::RetryLater => Ok(StageStepOutcome::Continue),
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "evaluates one polled login stage against the matching platform adapter"
)]
async fn evaluate_capture_stage(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &NativeCloudCancelFence,
    stage: CaptureStage,
    cookie_header: Zeroizing<String>,
    manage_refresh: Option<&[CapturedCookie]>,
    verified_manage_cookie: Option<&Zeroizing<String>>,
) -> Result<StageStepOutcome, ProviderRuntimeError> {
    let secret = match stage {
        CaptureStage::TwentyTwoCn => ProviderSecret::TwentyTwoCn {
            session_cookie: cookie_header.clone(),
        },
        CaptureStage::EnameManage => ProviderSecret::Ename {
            manage_cookie: cookie_header.clone(),
            auction_cookie: Zeroizing::new("pending=1".to_owned()),
        },
        CaptureStage::EnameAuction => {
            let refreshed_manage = manage_refresh
                .and_then(|cookies| format_cookie_header(cookies, MAX_COOKIE_HEADER_BYTES))
                .filter(|header| has_non_empty_cookie(header, "EncryptSaltVar"));
            let Some(manage_cookie) = refreshed_manage.or_else(|| verified_manage_cookie.cloned())
            else {
                return Err(ProviderRuntimeError::CaptureCancelled);
            };
            ProviderSecret::Ename {
                manage_cookie,
                auction_cookie: cookie_header.clone(),
            }
        }
    }
    .validated()
    .map_err(ProviderRuntimeError::from_custody)?;

    let probe = probe_stage_authenticated(host, admission, registry, cancel, stage, &secret).await;
    stage_outcome_from_probe(stage, cookie_header, secret, probe)
}

#[expect(
    clippy::too_many_arguments,
    reason = "coordinates login window state, authority fence, and adapter probes"
)]
async fn run_capture_loop(
    window: &WebviewWindow,
    closed: &Arc<AtomicBool>,
    pending_nav: &Arc<Mutex<Option<Url>>>,
    host: &Arc<DesktopLocalHost>,
    admission: &DesktopNativeCloudAdmission,
    registry: &AdapterRegistry,
    cancel: &Arc<NativeCloudCancelFence>,
    platform: ProviderPlatform,
) -> Result<ProviderSecret, ProviderRuntimeError> {
    let deadline = Instant::now() + LOGIN_TIMEOUT;
    let mut stage = match platform {
        ProviderPlatform::Ename => CaptureStage::EnameManage,
        ProviderPlatform::TwentyTwoCn => CaptureStage::TwentyTwoCn,
        _ => return Err(ProviderRuntimeError::InputRejected),
    };
    let mut verified_manage_cookie: Option<Zeroizing<String>> = None;
    let mut last_probed: Option<(CaptureStage, String, Instant)> = None;

    loop {
        check_fence(host, admission, cancel)?;
        if closed.load(Ordering::Acquire) || Instant::now() >= deadline {
            return Err(ProviderRuntimeError::CaptureCancelled);
        }

        let queued_url = pending_nav.lock().ok().and_then(|mut slot| slot.take());
        if let Some(target_url) = queued_url {
            navigate_window(window, closed, target_url, None).await;
            tokio::time::sleep(POLL_INTERVAL).await;
            continue;
        }

        let PollSnapshot::Ready {
            primary,
            manage_refresh,
        } = poll_window_snapshot(window, closed, stage).await?
        else {
            tokio::time::sleep(POLL_INTERVAL).await;
            continue;
        };

        let Some(cookie_header) = format_cookie_header(&primary, MAX_COOKIE_HEADER_BYTES) else {
            tokio::time::sleep(POLL_INTERVAL).await;
            continue;
        };
        if !has_required_signing_cookies(stage, &cookie_header) {
            tokio::time::sleep(POLL_INTERVAL).await;
            continue;
        }

        let digest = sha256_hex(cookie_header.as_bytes());
        if let Some((prev_stage, prev_digest, probed_at)) = &last_probed
            && *prev_stage == stage
            && *prev_digest == digest
            && probed_at.elapsed() < PROBE_RETRY_INTERVAL
        {
            tokio::time::sleep(POLL_INTERVAL).await;
            continue;
        }
        last_probed = Some((stage, digest, Instant::now()));

        match evaluate_capture_stage(
            host,
            admission,
            registry,
            cancel,
            stage,
            cookie_header,
            manage_refresh.as_deref(),
            verified_manage_cookie.as_ref(),
        )
        .await?
        {
            StageStepOutcome::Complete(secret) => return Ok(secret),
            StageStepOutcome::AdvanceToAuction(manage_cookie) => {
                verified_manage_cookie = Some(manage_cookie);
                stage = CaptureStage::EnameAuction;
                last_probed = None;
                let auction_url = Url::parse(ENAME_AUCTION_START_URL)
                    .expect("constant eName auction URL must be valid");
                navigate_window(
                    window,
                    closed,
                    auction_url,
                    Some("GoodDealer — Completing eName Auction Sign-In (2/2)"),
                )
                .await;
            }
            StageStepOutcome::Continue => {}
        }

        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(name: &str, value: &str, domain: &str, path: &str) -> CapturedCookie {
        CapturedCookie {
            name: name.to_owned(),
            value: value.to_owned(),
            domain_len: domain.len(),
            path_len: path.len(),
        }
    }

    #[test]
    fn supports_only_ename_and_twenty_two_cn() {
        assert!(supports_webview_capture(ProviderPlatform::Ename));
        assert!(supports_webview_capture(ProviderPlatform::TwentyTwoCn));
        assert!(!supports_webview_capture(ProviderPlatform::Cloudflare));
        assert!(!supports_webview_capture(ProviderPlatform::Spaceship));
        assert!(!supports_webview_capture(ProviderPlatform::Afternic));
        assert!(!supports_webview_capture(ProviderPlatform::Godaddy));
        assert!(!supports_webview_capture(ProviderPlatform::Porkbun));
        assert!(!supports_webview_capture(ProviderPlatform::Aliyun));
        assert!(!supports_webview_capture(ProviderPlatform::Namecheap));
        assert!(!supports_webview_capture(ProviderPlatform::Atom));
        assert!(!supports_webview_capture(ProviderPlatform::Sedo));
        assert!(!supports_webview_capture(ProviderPlatform::Dynadot));
    }

    #[test]
    fn navigation_allowlist_blocks_non_https_local_and_off_domain_urls() {
        let blocked_ename = [
            "http://www.ename.net/manage/domainlist",
            "file:///etc/passwd",
            "tauri://localhost",
            "ipc://localhost/provider_connection_connect",
            "javascript:alert(1)",
            "data:text/html,hi",
            "blob:https://www.ename.net/1234",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://localhost/",
            "https://app.localhost/",
            "https://evil.example.com/",
            "https://ename.net.evil.com/",
            "https://fake-ename.net/",
            "https://i.22.cn/Domain/My/",
        ];
        for raw in blocked_ename {
            let url = Url::parse(raw).unwrap();
            assert!(
                !is_allowed_navigation_url(ProviderPlatform::Ename, &url),
                "expected blocked for eName: {raw}"
            );
        }

        let allowed_ename = [
            "about:blank",
            "https://www.ename.net/manage/domainlist",
            "https://my.ename.net/cas/login",
            "https://auction.ename.com/seller/onsale",
            "https://help.ename.cn/",
            "https://gcaptcha4.geetest.com/load",
            "https://open.weixin.qq.com/connect/qrconnect",
        ];
        for raw in allowed_ename {
            let url = Url::parse(raw).unwrap();
            assert!(
                is_allowed_navigation_url(ProviderPlatform::Ename, &url),
                "expected allowed for eName: {raw}"
            );
        }

        assert!(!is_allowed_navigation_url(
            ProviderPlatform::TwentyTwoCn,
            &Url::parse("https://www.ename.net/manage/domainlist").unwrap()
        ));
        assert!(is_allowed_navigation_url(
            ProviderPlatform::TwentyTwoCn,
            &Url::parse("https://i.22.cn/Domain/My/").unwrap()
        ));
        assert!(is_allowed_navigation_url(
            ProviderPlatform::TwentyTwoCn,
            &Url::parse("https://my.22.cn/sso/login.aspx").unwrap()
        ));
        assert!(is_allowed_navigation_url(
            ProviderPlatform::TwentyTwoCn,
            &Url::parse("https://gcaptcha4.geetest.com/load").unwrap()
        ));
    }

    #[test]
    fn authenticated_landing_urls_exclude_login_and_sso_paths() {
        assert!(!is_authenticated_landing_url(
            CaptureStage::EnameManage,
            &Url::parse("https://www.ename.net/login").unwrap()
        ));
        assert!(!is_authenticated_landing_url(
            CaptureStage::EnameManage,
            &Url::parse("https://my.ename.net/cas/login").unwrap()
        ));
        assert!(!is_authenticated_landing_url(
            CaptureStage::EnameManage,
            &Url::parse("http://www.ename.net/manage/domainlist").unwrap()
        ));
        assert!(is_authenticated_landing_url(
            CaptureStage::EnameManage,
            &Url::parse("https://www.ename.net/manage/domainlist").unwrap()
        ));

        assert!(!is_authenticated_landing_url(
            CaptureStage::EnameAuction,
            &Url::parse("https://auction.ename.com/oauth/callback").unwrap()
        ));
        assert!(is_authenticated_landing_url(
            CaptureStage::EnameAuction,
            &Url::parse("https://auction.ename.com/seller/onsale").unwrap()
        ));

        assert!(!is_authenticated_landing_url(
            CaptureStage::TwentyTwoCn,
            &Url::parse("https://i.22.cn/SSO?ReturnUrl=/Domain/My/").unwrap()
        ));
        assert!(!is_authenticated_landing_url(
            CaptureStage::TwentyTwoCn,
            &Url::parse("https://i.22.cn/account/login").unwrap()
        ));
        assert!(is_authenticated_landing_url(
            CaptureStage::TwentyTwoCn,
            &Url::parse("https://i.22.cn/Domain/My/").unwrap()
        ));
    }

    #[test]
    fn format_cookie_header_deduplicates_strips_tracking_and_enforces_bounds() {
        let input = vec![
            cookie("Hm_lvt_12345", "111", ".ename.net", "/"),
            cookie("_ga", "GA1.2.3", ".ename.net", "/"),
            cookie("_gid", "GID1", ".ename.net", "/"),
            cookie("um_distinctid", "abc", ".ename.net", "/"),
            cookie("sensorsdata2015jssdkcross", "xyz", ".ename.net", "/"),
            cookie("sid", "root", ".ename.net", "/"),
            cookie("sid", "specific", "www.ename.net", "/manage"),
            cookie("EncryptSaltVar", "salt1", ".ename.net", "/"),
        ];
        let header = format_cookie_header(&input, MAX_COOKIE_HEADER_BYTES).unwrap();
        assert_eq!(header.as_str(), "EncryptSaltVar=salt1; sid=specific");

        let crlf = vec![cookie("sid", "ok\r\nevil", ".ename.net", "/")];
        assert!(format_cookie_header(&crlf, MAX_COOKIE_HEADER_BYTES).is_none());

        let bad_name = vec![cookie("bad=name", "val", ".ename.net", "/")];
        assert!(format_cookie_header(&bad_name, MAX_COOKIE_HEADER_BYTES).is_none());

        let huge = vec![cookie(
            "sid",
            &"a".repeat(MAX_COOKIE_HEADER_BYTES),
            ".22.cn",
            "/",
        )];
        assert!(format_cookie_header(&huge, MAX_COOKIE_HEADER_BYTES).is_none());
    }

    #[test]
    fn required_signing_cookie_detection() {
        assert!(!has_required_signing_cookies(
            CaptureStage::EnameManage,
            "sid=abc"
        ));
        assert!(!has_required_signing_cookies(
            CaptureStage::EnameManage,
            "EncryptSaltVar=; sid=abc"
        ));
        assert!(has_required_signing_cookies(
            CaptureStage::EnameManage,
            "EncryptSaltVar=salt123; sid=abc"
        ));

        assert!(!has_required_signing_cookies(
            CaptureStage::EnameAuction,
            "aid=xyz"
        ));
        assert!(!has_required_signing_cookies(
            CaptureStage::EnameAuction,
            "secure_key=   ; aid=xyz"
        ));
        assert!(has_required_signing_cookies(
            CaptureStage::EnameAuction,
            "secure_key=k999; aid=xyz"
        ));

        assert!(!has_required_signing_cookies(CaptureStage::TwentyTwoCn, ""));
        assert!(has_required_signing_cookies(
            CaptureStage::TwentyTwoCn,
            "ASP.NET_SessionId=sess123"
        ));
    }

    #[test]
    fn classify_probe_error_never_treats_forbidden_as_authenticated() {
        assert!(matches!(
            classify_probe_error(AdapterError::Forbidden),
            ProbeResult::RetryLater
        ));
        assert!(matches!(
            classify_probe_error(AdapterError::AuthenticationRequired),
            ProbeResult::RetryLater
        ));
        assert!(matches!(
            classify_probe_error(AdapterError::AuthorityStale),
            ProbeResult::AuthorityStale
        ));
    }

    #[test]
    fn unqualified_stage_outcome_fails_closed_immediately() {
        for stage in [
            CaptureStage::EnameManage,
            CaptureStage::EnameAuction,
            CaptureStage::TwentyTwoCn,
        ] {
            let cookie_header = Zeroizing::new("ASP.NET_SessionId=sess123".to_owned());
            let secret = match stage {
                CaptureStage::TwentyTwoCn => ProviderSecret::TwentyTwoCn {
                    session_cookie: cookie_header.clone(),
                },
                CaptureStage::EnameManage | CaptureStage::EnameAuction => ProviderSecret::Ename {
                    manage_cookie: Zeroizing::new("EncryptSaltVar=salt1".to_owned()),
                    auction_cookie: Zeroizing::new("secure_key=k1".to_owned()),
                },
            };
            assert!(matches!(
                stage_outcome_from_probe(stage, cookie_header, secret, ProbeResult::Unqualified),
                Err(ProviderRuntimeError::Unqualified)
            ));
        }
    }

    #[test]
    fn cookie_target_urls_cover_all_adapter_paths() {
        assert_eq!(
            cookie_target_urls(CaptureStage::TwentyTwoCn),
            &[
                "https://i.22.cn/",
                "https://i.22.cn/Domain/My/",
                "https://i.22.cn/ajax/domain/list",
                "https://i.22.cn/ajax/seller/list",
                "https://i.22.cn/seller/sell/Editykj",
            ]
        );
        assert!(cookie_target_urls(CaptureStage::EnameManage).contains(&"https://www.ename.net/"));
        assert!(
            cookie_target_urls(CaptureStage::EnameManage)
                .contains(&"https://www.ename.net/api/manage/domainlist")
        );
        assert!(
            cookie_target_urls(CaptureStage::EnameAuction).contains(&"https://auction.ename.com/")
        );
        assert!(
            cookie_target_urls(CaptureStage::EnameAuction)
                .contains(&"https://auction.ename.com/api/seller/onsale")
        );
    }

    #[test]
    fn merge_cookies_across_paths_preserves_subpath_and_root_cookies() {
        let merged = vec![
            cookie("root_sid", "r1", ".22.cn", "/"),
            cookie("shared", "root_val", ".22.cn", "/"),
            cookie("seller_token", "s1", "i.22.cn", "/seller"),
            cookie("shared", "seller_val", "i.22.cn", "/seller"),
        ];
        let header = format_cookie_header(&merged, MAX_COOKIE_HEADER_BYTES).unwrap();
        assert_eq!(
            header.as_str(),
            "root_sid=r1; seller_token=s1; shared=seller_val"
        );
    }
}
