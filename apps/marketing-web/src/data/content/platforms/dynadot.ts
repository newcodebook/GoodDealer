import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const dynadot: Source<PlatformPageContent> = {
  meta: {
    title: t("Dynadot: Launch Status and REST API Review", "Dynadot：首发状态与 API 核实"),
    description: t(
      "Dynadot is in launch scope with zero adapter written yet: REST API v1.0.0 documentation conflicts with examples pending sandbox verification.",
      "如实说明 Dynadot 进度：属于首发范围，但因 REST API v1.0.0 文档与示例字段冲突，尚待沙箱核实，暂未编写适配器。",
    ),
  },
  emblem: "platforms",
  title: t("Dynadot is planned, not written yet", "Dynadot 处于规划中，尚未实现"),
  lead: t(
    "Included in launch scope, with zero adapter code in the repository today. Implementation waits until sandbox responses resolve documentation conflicts.",
    "Dynadot 位于 12 个首发平台范围内，但仓库尚无适配器代码；待官方沙箱响应核清文档字段差异后再行开发。",
  ),
  strip: [
    { term: t("Adapter status", "适配器状态"), detail: t("Not written yet", "尚未编写") },
    { term: t("Contract version", "核查版本"), detail: v("REST v1.0.0 (not v2 beta)") },
    { term: t("Open blocker", "当前阻塞项"), detail: t("Schema vs example mismatch", "文档 Schema 与示例冲突") },
    { term: t("Auth under review", "认证核实中"), detail: v("Bearer API_KEY") },
  ],
  tiles: { title: t("Other planned-role platforms", "含规划角色的平台"), ids: ["dynadot", "atom"], columns: 2 },
  table: {
    title: t("Dynadot role status", "Dynadot 角色进度"),
    columns: [t("Role", "角色"), t("Status", "状态"), t("Current note", "当前说明")],
    rows: [
      [t("Registrar", "注册商"), { t: t("Planned", "计划中") }, t("Blocked on sandbox response verification", "待沙箱响应核实字段")],
      [v("DNS"), { t: t("Planned", "计划中") }, t("No adapter implemented yet", "尚未实现")],
      [t("Marketplace", "交易市场"), { t: t("Under review", "核实中"), tone: "warning" }, t("Public contract check still open", "公开合同核查中")],
      [t("Acquisition", "域名获取"), { t: t("Under review", "核实中"), tone: "warning" }, t("Roadmap spec only", "仅规划核查")],
    ],
  },
  inspector: {
    title: t("Documentation discrepancies blocking implementation", "阻塞实现的官方接口文档差异"),
    panes: [
      {
        title: t("REST v1.0.0 schema claims", "REST v1.0.0 文档 Schema"),
        file: "api.dynadot.com/restful/v1/domains",
        lines: [
          { k: v("Auth"), v: t("Bearer API_KEY (no X-Signature listed)", "标明 Bearer 令牌，未列签名头") },
          { k: v("Field casing"), v: v("domain_info / domain_name (snake_case)") },
          { k: v("locked type"), v: v("Boolean") },
        ],
      },
      {
        title: t("Official example & gaps", "官方示例与缺失说明"),
        file: "api-sandbox.dynadot.com",
        lines: [
          { k: v("Field casing"), v: v("domainInfo / domainName (camelCase)") },
          { k: v("locked type"), v: v('String ("Yes")') },
          { k: t("Pagination & timestamps", "分页与时间戳"), v: t("No total count or unit specified", "未写明总数与时间单位") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Sandbox contract capture", "沙箱响应取证"), status: "pending", detail: t("Requires a Dynadot sandbox API key to lock down exact field shapes.", "需沙箱 API Key 捕获真实响应以锁定解析规则。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("Adapter implementation", "适配器开发"), status: "pending", detail: t("Not started; strict parser refuses unverified shapes.", "尚未启动，避免基于矛盾文档猜测实现。"), evidence: "Architecture decision · ADR-0027" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why not implement against Dynadot REST v2.0.0?", "为何不直接对接 Dynadot REST v2.0.0？"), a: t("Dynadot marks v2.0.0 as Beta subject to unannounced breaking changes, which is unsafe for asset inventory.", "Dynadot 将 v2.0.0 标为 Beta 且声明可能无通知破坏兼容性，不适合作为资产核心依赖。") },
      { q: t("Does Dynadot appear in `/platforms` filters?", "Dynadot 是否出现在 `/platforms` 筛选中？"), a: t("Yes, clearly tagged `Planned` / `Under review` with zero fabricated capabilities.", "是的，明确标注“计划中 / 核实中”，绝不虚构已支持能力。") },
    ],
  },
};
