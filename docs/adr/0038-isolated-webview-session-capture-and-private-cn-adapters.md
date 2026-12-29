# ADR-0038：隔离登录 WebView 会话采集与易名/22.cn 私有协议适配器

状态：Accepted，2026-12-25。

## 背景

[ADR-0027](0027-multi-platform-domain-providers-and-marketplaces.md) 与 [ADR-0036](0036-domain-capability-adapters-and-unified-execution.md) 确立了统一的多角色平台适配器与 OS Keychain 凭据托管模型，优先使用各平台官方 API 与掩码弹窗录入。对于没有普通卖家公开 API 的两家中文平台——**易名（`ename`）**与 **22.cn（`22cn`）**——若仅依赖手工复制 Cookie 既易遗漏 `HttpOnly` 或子路径 Cookie，也无法顺畅处理验证码、短信/邮箱二次验证与跨根域 SSO；同时两家平台的交易发布或写操作存在独立交易密码（`opPassword` / `anquanma`）风控门禁。

本 ADR 正式记录两项受限的架构例外及其强制安全不变量。

## 核心决策

### 1. 私有会话 Cookie 协议适配器（`ename` 与 `22cn`）

- **易名（`ProviderPlatform::Ename`）**：在 `crates/secure-host-core/src/adapters/ename/` 实现针对 `https://www.ename.net`（注册商、云解析与 DNS TXT）与 `https://auction.ename.com`（市场库存、CNY 整元改价与下架）的私有协议适配器，使用 `ring::digest::SHA1_FOR_LEGACY_USE_ONLY` 匹配遗留请求签名（管理端使用 `EncryptSaltVar`，交易端使用 `secure_key`）；敏感 Cookie 仅放入 `sensitive` 请求头，绝不进入查询串。
- **22.cn（`ProviderPlatform::TwentyTwoCn`）**：在 `crates/secure-host-core/src/adapters/twenty_two_cn/` 实现针对 `https://i.22.cn` 的私有协议适配器（注册商、改 NS、DNS 读取/TXT 追加、在售+待审市场库存去重与 CNY 整元改价）；在标准状态分类前拦截 HTTP `3xx` 跳转（如 `302 Location: /SSO`）并映射为 `AdapterError::AuthenticationRequired`。
- **交易密码永久零托管**：`OperateProtection`（`code: 1111`）、安全码（`anquanma`）、短信/邮箱二次验证一律失败关闭返回 `AdapterError::Forbidden`；涉及 `opPassword` 的发布操作直接返回 `AdapterError::OfficialApiAbsent`。登录密码与资金交易密码永不采集、不传入 IPC、不落盘或同步。
- **资格门禁不变**：全部已实现能力仍须经 `capability_qualification.rs` 与签发的 `DesktopAuthorizationGrant` 准入；`development-qualification` 仅限于 Linux/桌面 debug 开发构建。

### 2. 隔离无 IPC 官方页登录 `WebView`

- **唯一用途与零 IPC 边界**：桌面端 `connect` 与 `rotate` 针对 `ename` / `22cn` 且存在 `AppHandle` 时，打开独立 `WebviewWindow`，窗口标签强制使用 `provider-login-<uuid>`；`apps/desktop/src-tauri/capabilities/local-app.json` 严格仅授权 `webviews: ["local-app"]`，不得包含 `windows`、`*` 或任何 `provider-login` 选择器，远端官方页面拥有**零 Tauri IPC 权限**。
- **临时隔离与最小攻击面**：登录窗口强制启用 `.incognito(true)`（内存临时 `WebContext`）、`.devtools(false)`、禁用下载、拦截弹窗并将允许的 HTTPS 目标路由回单窗口；`on_navigation` 仅放行 `about:blank` 及受审 `https://` 白名单（平台自有根域 + 常见登录验证码/扫码 SSO 域），拒绝 `http://`、`file://`、`tauri://`、`ipc://`、`javascript:`、`data:`、`blob:`、IP 字面量、`localhost` 与越界域名。
- **多路径 Cookie 采集与严格探测**：按阶段跨适配器实际请求的全部路径读取并合并 Cookie（`22cn` 覆盖 `/`、`/Domain/My/`、`/ajax/domain/list`、`/ajax/seller/list`、`/seller/sell/Editykj`；`ename` 管理端覆盖 `www.ename.net` 根与管理/云解析/DNS API 路径；交易端覆盖 `auction.ename.com` 根与 `/seller/onsale`、`/api/seller/onsale`），经 RFC 6265 最特异匹配去重、过滤统计追踪 Cookie 并校验 `<= 4096` 字节后置入 `Zeroizing<String>`。
- **失败关闭状态机**：
  - 仅在适配器实际探测返回 `Ok(_)` 时认定阶段已认证；`AdapterError::Forbidden` 视为未通过（继续等待），绝不提前关闭窗口导致后续 `connect_with_secret -> probe_secret` 失败。
  - 当阶段候选角色全部返回 `Unqualified`（未获资格或授权）时，立即失败关闭返回 `ProviderRuntimeError::Unqualified` 并销毁临时窗口，绝不放行未认证会话或挂起 300 秒等待超时。
- **退出清理与无头回退**：成功、取消、关闭、超时或 authority 失效时均清理临时浏览数据（`clear_all_browsing_data()`）并销毁窗口；无 `AppHandle` 的无头测试/CLI 及其他平台继续使用 OS 原生掩码窗口。

## 自动化守卫与验证

- `scripts/tauri-command-policy.mjs` 的 `isolatedLoginCapabilityErrors` 针对 `apps/desktop/src-tauri/capabilities/` 下所有 JSON 文件显式拒绝 `*`、`provider-login` 或非 `local-app` 的 `webviews`/`windows` 授权，并由 `scripts/tauri-command-policy.test.mjs` 的负向测试覆盖。
- `apps/desktop/src-tauri/src/provider_runtime/webview_session_capture.rs` 单测覆盖导航白名单、登录/SSO 路径排除、多路径 Cookie 合并与去重、追踪 Cookie 过滤、`Forbidden` 非认证判定与 `Unqualified` 立即失败关闭。
