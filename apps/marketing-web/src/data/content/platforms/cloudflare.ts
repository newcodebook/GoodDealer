import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const cloudflare: Source<PlatformPageContent> = {
  meta: {
    title: t("Cloudflare: DNS Zones, Registrar and Token", "Cloudflare：解析区、注册商与令牌"),
    description: t(
      "Move DNS to Cloudflare, add TXT records and read registrar domains with a limited User API Token. Nameserver changes at Cloudflare Registrar stay manual.",
      "用限定权限的用户 API 令牌把 DNS 迁入 Cloudflare、追加 TXT 并读取注册商域名；Cloudflare 注册商侧的 NS 变更保留人工操作。",
    ),
  },
  title: t("Cloudflare, as DNS host and registrar", "Cloudflare，既管解析也管注册"),
  lead: t(
    "Create a zone, copy the records and take over DNS for a domain registered anywhere. Domains held at Cloudflare Registrar join the same table.",
    "为在任何地方注册的域名建立解析区、复制记录并接管解析；放在 Cloudflare 注册商的域名也汇入同一张表。",
  ),
  shot: {
    name: "connect-cloudflare",
    alt: t(
      "The Cloudflare connection window lists five token permissions to grant, a field for the account name, and a note that the token stays on this computer.",
      "Cloudflare 连接窗口：列出需要授予的五项令牌权限、账户名输入框，以及令牌仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What is each permission for?", "每项权限用来做什么？"),
    columns: [t("Permission", "权限"), t("Used for", "用途"), t("Needed when", "何时需要")],
    rows: [
      [v("`Zone:Read`"), t("Listing zones and their status", "列出解析区及其状态"), t("Always", "始终需要")],
      [v("`DNS:Read`"), t("Reading records before a change", "改动前读取记录"), t("Always", "始终需要")],
      [v("`DNS:Edit`"), t("Adding TXT and copied records", "写入 TXT 与复制来的记录"), t("Verifying or moving a domain", "验证或迁移域名")],
      [v("`Zone:Edit`"), t("Creating a zone", "创建解析区"), t("Moving DNS to Cloudflare", "把 DNS 迁入 Cloudflare")],
      [v("`Registrar Domains:Read`"), t("Reading domains and expiry dates", "读取域名与到期日"), t("Domains are registered at Cloudflare", "域名注册在 Cloudflare")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "key", title: t("Make a User API Token", "要用“用户 API 令牌”"), body: t("Cloudflare's account-owned tokens cannot read registrar domains.", "账户级令牌读不到注册商域名，这是 Cloudflare 的限制。") },
      { icon: "minus", title: t("The Global API Key is refused", "拒收全局 API Key"), body: t("It opens the entire account, far more than this work needs.", "它能打开整个账户，远超所需。") },
      { icon: "info", title: t("Leaving Cloudflare Registrar is manual", "在 Cloudflare 改 NS 要手动"), body: t("Cloudflare offers no way to change those nameservers from outside, so the step becomes a guided task.", "Cloudflare 没有开放相应接口，这一步会转为引导任务。") },
      { icon: "cloud", title: t("Copied records are not proxied", "复制的记录不开代理"), body: t("They answer exactly as before. Turning the proxy on is a separate choice in Cloudflare.", "解析结果与原来一致；是否开启代理，由 Cloudflare 后台另行决定。") },
    ],
  },
  related: ["alibaba-cloud", "spaceship"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why does an account-owned token fail?", "账户级令牌为什么不行？"), a: t("Cloudflare's own documentation lists it as incompatible with its registrar interface. A User API Token with registrar read access works.", "Cloudflare 官方文档标明它与注册商接口不兼容。请使用带注册商读取权限的用户 API 令牌。") },
      { q: t("Can DNS be moved for a domain registered elsewhere?", "在别处注册的域名也能迁进来吗？"), a: t("Yes. The zone is created and filled at Cloudflare first, and nameservers change at the registrar last. See [DNS switching](products/dns).", "可以。先在 Cloudflare 建区并填好记录，最后才在注册商处切换 Nameserver，详见 [DNS 切换](products/dns)。") },
    ],
  },
};
