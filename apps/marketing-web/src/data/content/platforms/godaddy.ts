import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const godaddy: Source<PlatformPageContent> = {
  meta: {
    title: t("GoDaddy: Domains v3.1.0 & Scoped PAT", "GoDaddy：v3 令牌与 TXT 验证"),
    description: t(
      "How GoodDealer connects to GoDaddy Domains v3.1.0 using Bearer Personal Access Tokens, cursor pagination, DNS record reads, and scoped permissions.",
      "说明 GoDaddy Domains v3.1.0 接入规范：Bearer 个人访问令牌、200 条游标分页、DNS 记录读取与最小权限配置。",
    ),
  },
  emblem: "ledger",
  title: t("GoDaddy via Domains v3.1.0", "GoDaddy，基于 Domains v3.1.0"),
  lead: t(
    "Reads portfolio inventory, nameservers and DNS records directly from the authenticated account using scoped Personal Access Tokens.",
    "通过限定权限的 PAT 访问令牌直接读取当前认证账户的资产清单、Nameserver 与 DNS 记录。",
  ),
  strip: [
    { term: v("Domains v3.1.0"), detail: t("Official OpenAPI contract", "官方 OpenAPI 合同") },
    { term: t("200 / page", "每页 200 条"), detail: t("Bounded `pageToken` cursor", "受限 `pageToken` 游标") },
    { term: t("Scoped PAT", "限定权限令牌"), detail: t("No `X-Shopper-Id` override", "固定读取当前认证账户") },
    { term: t("Separate from Afternic", "独立于 Afternic"), detail: t("Different credentials & APIs", "两套独立凭据与接口") },
  ],
  tiles: { title: t("Peer API registrars", "同类官方 API 注册商"), ids: ["godaddy", "spaceship", "namecheap"], columns: 3 },
  table: {
    title: t("GoDaddy scopes and status", "GoDaddy 权限与状态"),
    columns: [t("Scope", "权限"), t("Used for", "用途"), t("Status", "状态")],
    rows: [
      [v("`domains.domain:read`"), t("Inventory, status & expiry", "资产、状态与到期日"), { t: t("In testing", "测试中"), tone: "system" }],
      [v("`domains.dns:update`"), t("DNS record reads & TXT writes", "DNS 读取与 TXT 写入"), { t: t("In testing", "测试中"), tone: "system" }],
      [v("`domains.nameserver:update`"), t("Authoritative nameserver updates", "权威 Nameserver 变更"), { t: t("In testing", "测试中"), tone: "system" }],
      [t("Billing / purchase scopes", "账单与购买权限"), t("Excluded — leave unticked", "不需要，请勿勾选"), { t: t("Not used", "不使用") }],
    ],
  },
  inspector: {
    title: t("Domains v3.1.0 request boundary", "Domains v3.1.0 请求边界"),
    panes: [
      {
        title: t("Inventory endpoint", "资产列表端点"),
        file: "api.godaddy.com/v3/domains/domain-names",
        lines: [
          { k: v("Auth"), v: v("Authorization: Bearer <PAT>") },
          { k: v("X-Shopper-Id"), v: t("Never sent (account-pinned)", "不发送，锁定当前账户") },
          { k: v("Max page size"), v: v("200") },
          { k: v("DNS page size"), v: v("1–100 records") },
        ],
      },
      {
        title: t("Account prerequisites", "账户前置条件"),
        file: "developer.godaddy.com/docs/api-users/auth",
        lines: [
          { k: t("Minimum domains", "最少域名数"), v: t("At least 1 domain or plan (else 403)", "须持有至少 1 个域名或套餐") },
          { k: t("Read-only DNS scope", "只读 DNS 权限"), v: t("Not offered by GoDaddy", "官方暂未拆分独立只读 DNS scope") },
          { k: v("TTL bounds"), v: v("600–86,400 s") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Live production connectivity and scope mapping await verification.", "生产环境实测连通性与 scope 映射仍待验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Afternic linkage", "与 Afternic 关系"), status: "enforced", detail: t("Managed as a separate connection with its own `sso-key`.", "作为独立连接管理，使用单独密钥。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why does GoDaddy list a write scope for DNS reads?", "为何读取 DNS 也涉及写 scope？"), a: t("GoDaddy's Domains v3 auth model currently provides no separate read-only DNS scope; write scopes cover reading the same resource.", "GoDaddy 当前权限模型未提供独立只读 DNS scope，需以对应写 scope 读取。") },
      { q: t("Can Afternic listings be updated with a GoDaddy PAT?", "能用 GoDaddy PAT 管理 Afternic 挂售吗？"), a: t("No. Configure Afternic separately using its own API key and secret.", "不能；请在连接中心单独配置 Afternic 连接。") },
    ],
  },
};
