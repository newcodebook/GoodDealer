import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const atom: Source<PlatformPageContent> = {
  meta: {
    title: t("Atom: Standard Listings & API Beta", "Atom：Standard 挂售与准入"),
    description: t(
      "Atom Seller API is Limited Beta (500 listings to apply). See what is in testing, token redaction, and Standard vs Premium removals.",
      "Atom Seller API 为有限测试审批制（500 条挂售起申）。说明当前测试范围、查询参数令牌隔离及 Standard/Premium 下架差异。",
    ),
  },
  emblem: "venues",
  title: t("Atom, with admission limits stated upfront", "Atom，准入门槛如实说明"),
  lead: t(
    "Every Atom API is a Limited Beta granted by Atom. GoodDealer checks admission honestly and keeps query-parameter tokens strictly out of logs.",
    "Atom 全部 API 均为审批制有限测试；应用如实展示准入状态，并将令牌严格隔离在原生层。",
  ),
  strip: [
    { term: t("Seller API gate", "Seller API 门槛"), detail: t("500+ listings to apply", "约 500 条挂售方可申请") },
    { term: t("Registrar API gate", "Registrar API 门槛"), detail: t("100+ domains to apply", "约 100 个域名方可申请") },
    { term: t("Standard listings", "Standard 挂售"), detail: t("Create, observe & remove in testing", "创建、读取与下架测试中") },
    { term: t("No token logging", "令牌零日志"), detail: t("Query token built inside native code", "原生层注入，不写日志") },
  ],
  tiles: { title: t("Primary global marketplaces", "优先对接海外交易市场"), ids: ["atom", "afternic"], columns: 2 },
  table: {
    title: t("Atom capabilities and limits", "Atom 能力与限制"),
    columns: [t("Capability", "能力"), t("Status", "状态"), t("Important rule", "关键约束")],
    rows: [
      [t("Standard listing create", "Standard 挂售创建"), { t: t("In testing", "测试中"), tone: "system" }, t("Whole USD only; GET with side effects, no retry/cache", "仅整数美元；官方为有副作用 GET，禁止缓存与重试")],
      [t("Standard listing observe", "Standard 挂售读取"), { t: t("In testing", "测试中"), tone: "system" }, t("Dual full scan confirms listing type", "全量双读确认挂售类别")],
      [t("Standard listing delist", "Standard 挂售下架"), { t: t("In testing", "测试中"), tone: "system" }, t("API uses GET with side effects; no caching/prefetch", "官方为有副作用 GET，禁止缓存与预取")],
      [t("Standard listing edit / reprice", "Standard 挂售改价编辑"), { t: t("Not offered", "不提供") }, t("No official API endpoint in current review", "当前接口文档未提供改价端点")],
      [t("Premium listing removal", "Premium 挂售下架"), { t: t("Planned", "计划中") }, t("Requires 30-day notice on Atom", "需提前 30 天通知平台")],
      [t("AtomRegistrar & DNS", "Atom 注册商与 DNS"), { t: t("Planned", "计划中") }, t("Separate beta grant (Bearer token)", "独立审批与 Bearer 令牌")],
      [t("Partnership purchase", "合作方购买"), { t: t("Planned", "计划中") }, t("Partner admission terms unconfirmed", "合作方计费与准入待核实")],
    ],
  },
  inspector: {
    title: t("Admission thresholds & token isolation", "准入门槛与令牌隔离"),
    panes: [
      {
        title: t("Limited Beta admission", "有限测试准入"),
        file: "atom.com/help/article/atom-seller-api-access",
        lines: [
          { k: v("Seller API"), v: t("500 listings minimum", "建议至少 500 条挂售") },
          { k: v("Registrar API"), v: t("100 domains / active seller", "至少 100 域名或活跃卖家") },
          { k: t("Decision made by", "审批方"), v: v("Atom") },
        ],
      },
      {
        title: t("Native token safety", "原生层令牌安全"),
        file: "www.atom.com/api/marketplace",
        lines: [
          { k: v("Transport"), v: t("api_token + user_id query params", "查询参数传递令牌与用户 ID") },
          { k: t("Log redaction", "日志脱敏"), v: t("Full URL never logged", "完整请求 URL 不进日志") },
          { k: t("GET safety", "GET 安全限制"), v: t("Excluded from retries/probes", "禁止通用重试与探活") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Atom API admission", "Atom API 准入"), status: "pending", detail: t("Portfolios under 500 listings may be declined by Atom.", "不足 500 条挂售的账户可能被拒审。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Standard list/remove require verified live account evidence.", "仍需获批真实账户验收。"), evidence: "Architecture decision · ADR-0027" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("What if an account holds fewer than 500 domains?", "域名不足 500 个怎么办？"), a: t("Selling continues on Atom's website; other marketplaces connected in GoodDealer operate unaffected.", "仍可正常在 Atom 官网出售；GoodDealer 中的其他市场不受影响。") },
      { q: t("Why are Atom GET calls treated specially?", "为何特殊对待 Atom 的 GET 接口？"), a: t("Atom's docs declare `add-domain` and `remove-domain` as HTTP GET. GoodDealer isolates them from caches, prefetching and blind retries.", "Atom 文档将新增/移除挂售定义为 GET；应用严格禁止对其缓存、预取或盲重试。") },
    ],
  },
};
