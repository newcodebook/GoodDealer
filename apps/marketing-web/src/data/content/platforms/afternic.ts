import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const afternic: Source<PlatformPageContent> = {
  meta: {
    title: t("Afternic: 500-Domain Bulk & Whole USD", "Afternic：500 条挂售与整数美元"),
    description: t(
      "Aftermarket Portfolio API v3 integration details for Afternic: 500-domain upsert batches, microunit whole-USD pricing, terms, and ownership review limits.",
      "Afternic Portfolio API v3 集成规格：500 条批量 upsert、微单位整数美元定价、条款设置与所有权审核重提限制。",
    ),
  },
  emblem: "venues",
  title: t("Afternic built for 500-item batches", "Afternic，面向 500 条批量挂售"),
  lead: t(
    "Uses the official Aftermarket Portfolio API v3 with strict whole-dollar validation and per-domain response code checks.",
    "基于官方 Portfolio API v3，严格校验整数美元价格并逐域名核对批量响应状态码。",
  ),
  strip: [
    { term: t("500 per upsert", "每批上限 500 条"), detail: v("POST .../domains/$each/upsert") },
    { term: t("Whole USD only", "仅支持整数美元"), detail: t("Sent as integer microunits", "接口以微单位整数传输") },
    { term: t("USD 20 min offer", "最低报价 ≥ USD 20"), detail: t("Enforced before submit", "提交前本地校验") },
    { term: t("No API scopes", "无细粒度权限"), detail: t("Separate from GoDaddy key", "与 GoDaddy 密钥独立") },
  ],
  tiles: { title: t("Primary global marketplaces", "优先对接海外交易市场"), ids: ["afternic", "atom"], columns: 2 },
  table: {
    title: t("Afternic v3 capabilities", "Afternic v3 能力覆盖"),
    columns: [t("Operation", "操作"), t("Status", "状态"), t("Contract rule", "接口规则")],
    rows: [
      [t("List & upsert listings", "挂售与更新"), { t: t("In testing", "测试中"), tone: "system" }, t("Up to 500 domains/call; check each row code", "单次最多 500 条；须逐行检查返回码")],
      [t("BIN, Floor, Min Offer & Lease", "一口价、底价、最低报价与分期"), { t: t("In testing", "测试中"), tone: "system" }, t("Whole USD microunits; min offer ≥ USD 20", "整数美元微单位；最低报价不低于 $20")],
      [t("Delist / remove", "下架删除"), { t: t("In testing", "测试中"), tone: "system" }, t("Requires approval; never auto-delisted", "须经批准，不自动下架")],
      [t("`OWNERSHIP_REVIEW` resubmit", "审核重提"), { t: t("In testing", "测试中"), tone: "system" }, t("`relist` `mode=REACTIVATE`, max once per 24h", "24 小时内最多重提一次")],
      [t("`OWNERSHIP_UNVERIFIED` challenge", "获取验证记录"), { t: t("Planned", "计划中") }, t("Website Resolution Center only (no official API)", "无官方 API，位于网页审核中心")],
    ],
  },
  inspector: {
    title: t("API contract vs website-only boundary", "官方 API 合同与网页端边界"),
    panes: [
      {
        title: t("Portfolio API v3", "Portfolio API v3"),
        file: "api.afternic.com",
        lines: [
          { k: v("Auth header"), v: v("Authorization: sso-key …") },
          { k: v("Price encoding"), v: t("USD × 1,000,000 (whole dollars)", "美元 × 1,000,000（整数）") },
          { k: v("Max batch size"), v: v("500 domains") },
          { k: v("Scopes"), v: t("None (max 2 keys/account)", "无权限划分（每账户最多 2 把）") },
        ],
      },
      {
        title: t("Unverified / conflict states", "未验证与冲突状态"),
        file: "afternic.com/domains/resolution-center",
        lines: [
          { k: v("OWNERSHIP_REVIEW"), v: t("API reactivate once / 24h", "支持 API 重提（24h 一次）") },
          { k: v("OWNERSHIP_UNVERIFIED"), v: t("No public API endpoint", "无公开 API 端点") },
          { k: v("FAILED_COMPLIANCE"), v: t("Cannot reactivate via API", "不可通过 API 重提") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Transport tested behind Host admission; full listing management stays pending in manifest.", "底层传输已受控测试；完整挂售能力在 manifest 中仍待验收。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("Ownership verification endpoint", "所有权验证端点"), status: "pending", detail: t("Challenge retrieval/triggering stays on the private-adapter list.", "无官方端点，列入私有适配器待办。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does Afternic reuse a GoDaddy token?", "Afternic 会复用 GoDaddy 令牌吗？"), a: t("No. Despite common ownership, Afternic requires its own `sso-key` pair as a separate connection.", "不会；两者凭据体系完全独立，须单独配置连接。") },
      { q: t("Why are decimal prices refused?", "为何拒收小数美元价格？"), a: t("Afternic accepts whole dollars only. GoodDealer rejects cents rather than silently rounding.", "Afternic 仅接受整数美元；GoodDealer 会拒绝小数而非悄悄取整。") },
    ],
  },
};
