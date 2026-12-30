import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const namecheap: Source<PlatformPageContent> = {
  meta: {
    title: t("Namecheap: IPv4 Allowlist & DNS Guards", "Namecheap：白名单与 DNS 保护"),
    description: t(
      "Namecheap XML API details: zero URL-query secrets, IPv4 allowlist requirement, rate limits, and fail-closed setHosts guards preventing record loss.",
      "Namecheap XML API 集成细节：凭据仅置 POST 表单体、公网 IPv4 白名单要求、限速以及防止静默丢记录的 setHosts 保护机制。",
    ),
  },
  emblem: "zones",
  title: t("Namecheap, with whole-zone write protection", "Namecheap，整区覆写强制保护"),
  lead: t(
    "Credentials travel exclusively inside POST form bodies — never URL query strings — and DNS TXT writes abort fail-closed if any existing record cannot round-trip cleanly.",
    "凭据严格置于 POST 表单体（绝不放 URL），并在整区写入前校验每条现有记录能否无损往返。",
  ),
  strip: [
    { term: t("IPv4 allowlist", "IPv4 白名单"), detail: t("Required by Namecheap API", "须在控制台登记公网 IP") },
    { term: t("POST body auth", "POST 表单体认证"), detail: t("Never in URL query strings", "严禁置入 URL 查询串") },
    { term: t("800-record cap", "800 条记录上限"), detail: t("Aborts at ≥799 records", "≥799 条立即拒写") },
    { term: t("Strict XML parser", "严格 XML 解析"), detail: t("Rejects DTD and `DOCTYPE` entities", "拒收 DTD 与未知实体") },
  ],
  tiles: { title: t("Peer API registrars", "同类官方 API 注册商"), ids: ["namecheap", "porkbun", "godaddy"], columns: 3 },
  table: {
    title: t("Namecheap capabilities", "Namecheap 能力覆盖"),
    columns: [t("Capability", "能力"), t("Status", "状态"), t("Guardrail", "安全保护")],
    rows: [
      [t("Inventory & expiry", "资产与到期日"), { t: t("In testing", "测试中"), tone: "system" }, t("`PageSize=100`, `MM/DD/YYYY` parsing", "每页 100 条，严格日期解析")],
      [t("Nameserver updates", "Nameserver 变更"), { t: t("In testing", "测试中"), tone: "system" }, t("High risk with dedicated confirmation", "高风险，需单独勾选确认")],
      [t("DNS record reads", "DNS 记录读取"), { t: t("In testing", "测试中"), tone: "system" }, t("Requires `IsUsingOurDNS=true`", "仅适用于官方 DNS 域名")],
      [t("Additive TXT verification", "追加 TXT 验证"), { t: t("In testing", "测试中"), tone: "system" }, t("Preserves `EmailType` & `MXPref`; idempotent skip", "保留邮件类型与优先级；已存在则跳过")],
    ],
  },
  inspector: {
    title: t("Fail-closed `setHosts` round-trip guard", "`setHosts` 失败关闭校验规则"),
    panes: [
      {
        title: t("Refused before writing", "写前立即拒绝的场景"),
        file: "api.namecheap.com/xml.response",
        lines: [
          { k: v("IsActive=false"), v: t("Abort (would drop inactive host)", "拒写，避免丢失停用记录") },
          { k: t("Unsupported type (e.g. SRV)", "不支持类型（如 SRV）"), v: t("Abort (cannot round-trip)", "拒写，无法无损回写") },
          { k: v("Record count >= 799"), v: t("Abort (800-record API ceiling)", "拒写，逼近 800 条上限") },
          { k: v("DTD / DOCTYPE / entity"), v: t("Abort (XML safety)", "拒写，防 XML 实体注入") },
        ],
      },
      {
        title: t("Rate limits & allowlist", "限速与白名单"),
        file: t("Namecheap API settings", "Namecheap API 设置"),
        lines: [
          { k: v("Per minute / hour / day"), v: v("50 / 700 / 8,000") },
          { k: v("Credential fields"), v: t("Zeroizing POST body only", "仅置入可清零 POST 表单体") },
          { k: v("Error 1010104 / 1011150"), v: t("IPv4 not allowlisted", "IPv4 未加入白名单") },
          { k: v("Error 500000"), v: t("Rate limited (60s backoff)", "触发限速（退避 60 秒）") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Requires verified live account with allowlisted IPv4.", "需配置白名单 IPv4 后完成真实账户验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Dynamic IP warning", "动态公网 IP 提示"), status: "enforced", detail: t("Switching networks requires updating the IPv4 allowlist at Namecheap.", "切换网络后须在 Namecheap 更新白名单 IP。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why does Namecheap refuse a TXT write on a zone with SRV records?", "含 SRV 记录时为何拒写 TXT？"), a: t("Namecheap's `setHosts` replaces the entire zone. Rather than silently deleting records the API cannot round-trip, GoodDealer aborts safely and hands the step back as a manual task.", "`setHosts` 会覆盖整区；为避免静默删除无法无损往返的记录，应用主动拒写并提示改为手动添加。") },
      { q: t("Does Namecheap offer scoped API keys?", "Namecheap 是否支持细分权限密钥？"), a: t("No. Its API key grants broad access restricted primarily by the IPv4 allowlist.", "不支持，权限边界主要依赖 IPv4 白名单。") },
    ],
  },
};
