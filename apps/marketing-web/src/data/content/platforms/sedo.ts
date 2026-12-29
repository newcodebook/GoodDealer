import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const sedo: Source<PlatformPageContent> = {
  meta: {
    title: t("Sedo: Multi-Currency Listings (50/Batch)", "Sedo：多币种挂售与每批 50 条上限"),
    description: t(
      "Sedo Basic API v1 SOAP specs: USD, EUR or GBP fixed prices with cents, 50-domain batch cap, and ownership challenge limits.",
      "Sedo Basic API v1 对接规格：支持 USD/EUR/GBP 含分定价、每批上限 50 条，以及无公开所有权验证端点的说明。",
    ),
  },
  emblem: "venues",
  title: t("Sedo in USD, EUR and GBP", "Sedo，多币种独立挂售"),
  lead: t(
    "Integrates with Sedo Basic API v1 for fixed-price listing reads and batch mutations up to 50 domains, while keeping currency values native.",
    "对接 Sedo Basic API v1，支持一口价挂售读取与每批最多 50 条变更，全程保留原始币种。",
  ),
  strip: [
    { term: t("3 currencies", "三种币种"), detail: v("USD, EUR, GBP") },
    { term: t("50 per batch", "每批上限 50 条"), detail: v("DomainInsert / Edit / Delete") },
    { term: t("Cents allowed", "支持小数分"), detail: t("No rounding loss", "保留精确小数价格") },
    { term: t("No TXT verify API", "无验证记录 API"), detail: t("Handled on Sedo website", "需在官方网页处理") },
  ],
  tiles: { title: t("Global marketplaces", "海外交易市场"), ids: ["sedo", "afternic", "atom"], columns: 3 },
  table: {
    title: t("Sedo Basic API v1 coverage", "Sedo Basic API v1 能力覆盖"),
    columns: [t("Operation", "操作"), t("Status", "状态"), t("Contract rule", "接口规则")],
    rows: [
      [t("List & read extended portfolio", "读取挂售资产"), { t: t("In testing", "测试中"), tone: "system" }, t("`DomainListExtended`, max 100 / SOAP request", "每请求最多返回 100 条")],
      [t("Insert, edit & delete listings", "挂售、编辑与删除"), { t: t("In testing", "测试中"), tone: "system" }, t("Max 50 / batch; Insert may enable parking", "每批上限 50；Insert 可能启用停放")],
      [t("Ownership TXT challenge", "所有权验证记录获取"), { t: t("Planned", "计划中") }, t("Absent from Basic API v1; planned for private adapter", "无公开 API，列入私有适配器待办")],
      [t("Bidding / purchases", "竞价与购买"), { t: t("Not offered", "不提供") }, t("Not exposed in Basic API v1", "Basic API v1 未提供")],
    ],
  },
  inspector: {
    title: t("SOAP 1.1 contract & credential set", "SOAP 1.1 协议与凭据边界"),
    panes: [
      {
        title: t("Basic API v1", "Basic API v1"),
        file: "api.sedo.com/api/v1/?wsdl",
        lines: [
          { k: v("Auth set"), v: v("partnerid, signkey, username, password") },
          { k: v("Username / password caps"), v: v("25 / 16 chars (no scopes)") },
          { k: v("Batch cap"), v: v("50 domains") },
        ],
      },
      {
        title: t("API gaps stated plainly", "如实标出的接口缺口"),
        file: "PROVIDER_API_REVIEW.md",
        lines: [
          { k: v("DomainStatus"), v: t("Cannot prove account ownership", "不能证明域名归属当前账户") },
          { k: t("Ownership challenge", "所有权验证"), v: t("No endpoint in Basic API v1", "无公开端点") },
          { k: t("Sales records", "成交记录"), v: t("Not exposed in Basic API v1", "无公开端点") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Requires verified live Sedo partner credentials.", "需真实账号及 Partner 凭据完成验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Ownership challenge retrieval", "所有权验证记录获取"), status: "pending", detail: t("No official API endpoint; never fabricated in UI previews.", "无官方端点，不在示意界面伪造自动读取。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Can GoodDealer fetch Sedo TXT verification codes automatically?", "能自动读取 Sedo 验证 TXT 记录吗？"), a: t("No. Sedo Basic API v1 has no ownership-challenge endpoint, so verification remains manual until a private contract is confirmed.", "不能；Sedo Basic API v1 未提供该端点，目前须在网页侧完成。") },
      { q: t("Is Sedo Floor Price supported?", "Sedo 支持底价字段吗？"), a: t("No. Sedo Basic API uses fixed prices and for-sale flags without Afternic's floor field.", "不支持；Sedo 使用固定价格与待售标记。") },
    ],
  },
};
