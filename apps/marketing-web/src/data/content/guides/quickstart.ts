import { COMMERCIAL } from "../../commercial";
import { t, v, type Source } from "../../localize";
import type { GuideContent } from "./index";

const pre = t(
  "This guide describes the first public release, which is not out yet. Screens may still change. See the [download page](download) for current status.",
  "本指南描述尚未发布的首个公开版本，界面仍可能微调。当前进度见[下载页](download)。",
);

export const quickstart: Source<GuideContent> = {
  meta: {
    title: t("10-minute quickstart: sign-in to first sync", "十分钟快速开始：账号、活动设备与首次同步"),
    description: t(
      "Sign in via browser PKCE, make the desktop Active, connect one registrar and run the first inventory sync.",
      "通过浏览器 PKCE 安全登录，激活本机 24 小时签名租约，连接首家注册商并完成首次域名资产同步。",
    ),
  },
  title: t("From install to the first synced domain", "从安装到完成首次域名同步"),
  lead: t("Plan roughly ten minutes plus the time required for a registrar to issue an API key.", "预计约十分钟，另加注册商签发 API 密钥的时间。"),
  facts: [t("About 10 minutes", "约 10 分钟"), t("One computer", "一台电脑"), t("One registrar account", "一个注册商账户")],
  sections: [
    { id: "before", title: t("Before starting", "开始之前"), blocks: [
      { kind: "note", text: pre },
      { kind: "list", items: [t("A Mac or Windows computer for daily use.", "一台日常使用的 Mac 或 Windows 电脑。"), t("An account at any registrar from the [platform list](platforms/registrars).", "[平台列表](platforms/registrars)中任一注册商的账户。"), t("An active plan once v1.0 opens; otherwise the app starts read-only.", "开放发布后的有效方案；否则应用以只读模式打开。")] },
    ] },
    { id: "sign-in", title: t("1. Sign in via system browser", "1. 在系统浏览器中登录"), blocks: [
      { kind: "text", text: t("Choose **Sign in** in the app. The system browser opens the account site (`app.gooddealer.com` at launch) and passes a one-time code back over loopback.", "在应用中选择**登录**。系统浏览器将打开账号站点（正式发布时为 `app.gooddealer.com`），并通过本机回环地址传回一次性授权码。") },
      { kind: "text", text: t("PKCE ensures no other local process can intercept the code. The desktop app never handles the account password.", "PKCE 确保其他进程无法冒用授权码，桌面端全程不接触账号密码。") },
      { kind: "panel", panel: { kind: "steps", title: t("Sign-in", "登录"), rows: [{ label: t("Browser opened", "已打开浏览器"), meta: v("app.gooddealer.com"), state: "done" }, { label: t("Code received", "已收到授权码"), meta: v("127.0.0.1"), state: "done" }, { label: t("Session stored", "会话已保存"), meta: t("OS secret store", "系统密钥库"), state: "done" }] } },
    ] },
    { id: "active-device", title: t("2. Activate the device lease", "2. 激活主控设备租约"), blocks: [
      { kind: "text", text: t(`The first bound computer becomes Active with a signed lease lasting ${COMMERCIAL.activeLeaseHours} hours per grant, renewed automatically while online.`, `首台绑定设备成为 Active 主控设备，持有单次有效期 ${COMMERCIAL.activeLeaseHours} 小时的签名租约，在线自动续期。`) },
      { kind: "text", text: t("A second bound computer starts on Standby and displays synced data read-only after bootstrap. See [device continuity](solutions/device-continuity).", "第二台绑定设备以 Standby 待命只读启动，完成初始引导后可查看副本。详见[双机交接与容灾](solutions/device-continuity)。") },
    ] },
    { id: "connect", title: t("3. Connect one registrar", "3. 连接一家注册商"), blocks: [
      { kind: "steps", items: [
        { title: t("Create a read-only key", "创建只读密钥"), body: t("Grant read access first. See the [credential guide](guides/least-privilege-credentials) for exact scopes.", "先仅授予读取权限，各平台最小权限见[凭据指南](guides/least-privilege-credentials)。") },
        { title: t("Open Connections", "打开连接中心"), body: t("Select the platform to see which roles it supports.", "选择平台即可查看支持的注册商、DNS 或交易市场角色。") },
        { title: t("Paste into the native window", "在原生窗口中录入密钥"), body: t("Credentials write directly into the OS secret store; the web layer only sees status.", "密钥直写系统密钥库，网页层仅获知保存状态。") },
        { title: t("Wait for preflight", "等待权限预检"), body: t("Each supported role is checked independently via a read request.", "原生层通过只读请求独立校验每个角色的可用权限。") },
      ] },
    ] },
    { id: "first-sync", title: t("4. Run the first sync", "4. 执行首次同步"), blocks: [
      { kind: "text", text: t("Select **Refresh**. Domains, expiry dates and nameservers save to the local SQLCipher database, and an allowlisted replica syncs to the cloud.", "点击**刷新**。域名、到期日与 Nameserver 写入本地 SQLCipher 数据库，白名单脱敏副本同步至云端。") },
      { kind: "panel", panel: { kind: "facts", title: t("First sync finished", "首次同步完成"), rows: [{ k: t("Domains found", "发现域名"), v: v("96") }, { k: t("Conflicts", "冲突"), v: v("0") }, { k: t("Unsynced changes", "未同步修改"), v: v("0") }, { k: t("Last sync", "最后同步"), v: v("14:02") }] } },
    ] },
    { id: "next", title: t("Next steps", "后续步骤"), blocks: [
      { kind: "list", items: [t("Enter target prices for domains intended for sale.", "为计划出售的域名设定目标价。"), t("Connect a DNS provider and marketplace.", "连接 DNS 服务商与交易市场。"), t("Create a [GDBK v3 backup](guides/portable-backup-recovery) before the first large batch.", "执行首个大批次前先创建 [GDBK v3 便携备份](guides/portable-backup-recovery)。")] },
    ] },
  ],
};
