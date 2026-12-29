import { t, v, type Source } from "../../localize";
import type { GuideContent } from "./index";

const pre = t(
  "This guide describes the first public release, which is not out yet. Screens may still change. See the [download page](download) for current status.",
  "本指南描述尚未发布的首个公开版本，界面仍可能微调。当前进度见[下载页](download)。",
);

export const leastPrivilegeCredentials: Source<GuideContent> = {
  meta: {
    title: t("Least-privilege API keys by domain platform", "各域名平台最小权限 API 密钥配置"),
    description: t(
      "Exact scopes required for Spaceship, Cloudflare (including User API Token for Registrar), GoDaddy, Porkbun, Namecheap, Alibaba Cloud, Afternic, Atom and Sedo.",
      "列出 Spaceship、Cloudflare（注册商 User Token）、GoDaddy、Porkbun、Namecheap、阿里云及交易市场的最小权限。",
    ),
  },
  title: t("Grant each key only what it needs", "每把密钥，只给必要权限"),
  lead: t("Narrow scopes reduce blast radius if a credential ever leaks. Tick only the rows listed below.", "缩小权限范围可显著降低密钥泄露影响；仅勾选下表所需项。"),
  facts: [t("9 platforms with keys", "9 个使用密钥"), t("2 with sign-in sessions", "2 个使用隔离登录会话"), t("1 not built yet", "1 个尚未实现")],
  sections: [
    { id: "rules", title: t("Three baseline rules", "三条通用规则"), blocks: [
      { kind: "note", text: pre },
      { kind: "list", items: [t("Create a dedicated key for GoodDealer so revoking it affects nothing else.", "为 GoodDealer 单独创建密钥，撤销时不影响其他业务。"), t("Start with read-only access; add write scopes only when running batches.", "先授予只读权限，执行批量变更时再按需放开写权限。"), t("Enable IP or domain restrictions wherever a platform supports them.", "若平台支持 IP 或域名白名单限制，建议开启。")] },
    ] },
    { id: "scopes", title: t("Permissions by platform", "各平台权限明细"), blocks: [
      { kind: "table", caption: t("Permissions by platform", "各平台权限"), minWidth: 720, columns: [t("Platform", "平台"), t("To read", "读取"), t("To make changes", "执行变更")], rows: [
        [v("Spaceship"), v("`domains:read` `dnsrecords:read` `sellerhub:read`"), v("`domains:write` `dnsrecords:write` `sellerhub:write`")],
        [v("Cloudflare"), t("User API Token: `Zone:Read` `DNS:Read` `Registrar Domains:Read`", "用户 API 令牌：`Zone:Read` `DNS:Read` `Registrar Domains:Read`"), v("`DNS:Edit` `Zone:Edit`")],
        [v("GoDaddy"), v("`domains.domain:read`"), v("`domains.dns:update` `domains.nameserver:update`")],
        [v("Porkbun"), v("`read`"), v("`dns` `domains`")],
        [v("Namecheap"), t("API access plus one allowed IPv4", "开启 API 并配置白名单 IPv4"), t("Same key (no scopes)", "同一把密钥（不分权限）")],
        [t("Alibaba Cloud", "阿里云（万网）"), t("RAM user read access to Domain & Alidns", "RAM 子账号域名与云解析只读权限"), t("Write access to the same two services", "同一两项服务的写权限")],
        [v("Afternic"), t("Account-level key", "账号级密钥"), t("Same key (no scopes)", "同一把密钥（不分权限）")],
        [v("Atom"), t("Approved beta API token", "审批通过后的 API 令牌"), t("Same token", "同一枚令牌")],
        [v("Sedo"), t("Partner ID, sign key and login", "Partner ID、签名密钥与账号登录"), t("Same credential set", "同一组凭据")],
      ] },
      { kind: "note", text: t("Cloudflare explicitly marks **Account-owned API tokens** incompatible with Registrar endpoints. Use a **User API Token** when reading Cloudflare Registrar inventory.", "Cloudflare 官方明确标注**账户级令牌（Account-owned）**不兼容注册商接口；读取注册商资产须使用 **User API Token（用户令牌）**。") },
      { kind: "text", text: t("Afternic, Atom, Namecheap and Sedo do not offer granular scopes; treat their keys like full account passwords.", "Afternic、Atom、Namecheap 与 Sedo 不提供细粒度权限，请视同整个账户密码保管。") },
    ] },
    { id: "never", title: t("Leave these unticked", "不要勾选的权限"), blocks: [
      { kind: "list", items: [t("Billing, payment methods and account balances.", "账单、付款方式与账户余额。"), t("User and team administration.", "用户与团队管理。"), t("Domain transfer-out and EPP authorization codes.", "域名转出与 EPP 转移码。"), t("Cloudflare's Global API Key (explicitly rejected).", "Cloudflare 全局 API Key（应用明确拒收）。")] },
    ] },
    { id: "sign-in-platforms", title: t("eName and 22.cn", "易名与爱名网（22.cn）"), blocks: [
      { kind: "text", text: t("Neither provides individual API keys. GoodDealer opens the official login page in an incognito, zero-IPC window restricted to HTTPS allowlists.", "两家均无个人用户 API。应用在无痕、零 IPC、HTTPS 白名单隔离窗口中打开官方登录页。") },
      { kind: "text", text: t("Only the captured session goes to the OS secret store. Login and trading passwords never enter GoodDealer.", "采集后仅将登录会话写入系统密钥库；登录密码与交易密码不经过应用。") },
    ] },
    { id: "rotate", title: t("Rotate a key in place", "原位轮换密钥"), blocks: [
      { kind: "steps", items: [
        { title: t("Create the replacement key", "创建新密钥"), body: t("Leave the old key active temporarily.", "旧密钥暂不删除。") },
        { title: t("Select Rotate on the connection", "执行原位轮换"), body: t("The native host verifies the key belongs to the same account before swapping.", "原生层确认新密钥属于同一账户后才完成替换。") },
        { title: t("Revoke the old key", "删除旧密钥"), body: t("Domains, listings and running tasks remain attached.", "域名、挂售与任务关联保持不变。") },
      ] },
      { kind: "note", text: t("If a leak is suspected, revoke the key at the platform first. Removing it locally does not block external use.", "怀疑泄露时须先在平台侧撤销密钥；仅在本地移除无法阻止外部调用。") },
    ] },
  ],
};
