import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
const planned = { t: t("Planned", "计划中") } as const;

export const marketplaces: Source<PlatformPageContent> = {
  meta: {
    title: t("7 Domain Marketplaces & Venue Rules", "7 个域名交易市场：币种、价格粒度与批量上限"),
    description: t(
      "Venue rules enforced before listing on Afternic, Atom, Spaceship SellerHub, Sedo, eName (易名), 22.cn (爱名网) and Alibaba Cloud (阿里云).",
      "列出 Afternic、Atom、Spaceship SellerHub、Sedo、易名、爱名网（22.cn）与阿里云的币种、价格粒度、批量上限与测试中操作。",
    ),
  },
  emblem: "venues",
  title: t("Seven marketplaces, seven rule sets", "七个交易市场，七套独立规则"),
  lead: t(
    "Every venue sets its own currency, minimum step and batch cap. GoodDealer enforces them before sending any request.",
    "每个市场都有独立的币种、价格粒度与批量限制；发送前先在本地逐条校验。",
  ),
  strip: [
    { term: t("Six in testing", "六个测试中"), detail: t("Alibaba Cloud selling is planned", "阿里云卖家侧在计划中") },
    { term: t("Rejected, never rounded", "拒收小数，绝不取整"), detail: t("Prices are never modified silently", "不会擅自修改标价") },
    { term: t("One listing, one owner", "一条挂售对应唯一归属"), detail: t("Bound to one asset and account", "绑定唯一资产与账户") },
    { term: t("Read back from account", "从账户视图回读"), detail: t("Not from public pages", "不采信公开缓存页") },
  ],
  tiles: {
    title: t("Marketplaces in launch scope", "首发范围交易市场"),
    lead: t("In priority order.", "按优先级排列。"),
    ids: ["afternic", "atom", "spaceship", "sedo", "ename", "alibaba-cloud", "22-cn"],
    columns: 4,
  },
  table: {
    title: t("Venue rules at a glance", "各市场规则一览"),
    columns: [t("Marketplace", "市场"), t("Currency", "币种"), t("Price step", "价格粒度"), t("Per request / batch", "单批 / 接口上限"), t("Actions in testing", "测试中操作")],
    rows: [
      [v("Afternic"), v("USD"), t("Whole dollars", "整数美元"), v("500"), t("List, reprice, terms, delist, review resubmit", "挂售、改价、条款、下架、审核重提")],
      [v("Atom"), v("USD"), t("Whole dollars", "整数美元"), t("By account", "视账户而定"), t("Create, observe, Standard delist", "创建、读取、Standard 下架")],
      [v("Spaceship SellerHub"), v("USD"), t("Cents, from $1", "美分，最低 $1"), t("Single-domain API (300 req / 300s)", "单域名 API（300 次 / 300 秒）"), t("List, reprice, delist, TXT verify", "挂售、改价、下架、TXT 验证")],
      [v("Sedo"), v("USD, EUR, GBP"), t("Cents", "分"), v("50"), t("List, edit, delete", "挂售、编辑、删除")],
      [t("eName", "易名（eName）"), v("CNY"), t("Whole yuan", "整数人民币"), t("By account", "视账户而定"), t("Observe, reprice, delist", "读取、改价、下架")],
      [t("22.cn", "爱名网（22.cn）"), v("CNY"), t("Whole yuan", "整数人民币"), t("By account", "视账户而定"), t("Observe, reprice", "读取、改价")],
      [t("Alibaba Cloud", "阿里云（万网）"), v("CNY"), t("To be confirmed", "待确认"), t("To be confirmed", "待确认"), planned],
    ],
  },
  inspector: {
    title: t("Same domain at two venues", "同一域名在两个市场"),
    panes: [
      {
        title: v("Afternic"),
        file: "northpier.example",
        lines: [
          { k: t("Buy now", "一口价"), v: v("USD 4,800") },
          { k: t("Floor", "底价"), v: v("USD 3,600") },
          { k: t("Minimum offer", "最低报价"), v: v("USD 500"), note: t("Minimum USD 20 at Afternic", "Afternic 最低 USD 20") },
          { k: t("Lease to own", "分期购买"), v: t("Allowed", "允许") },
        ],
      },
      {
        title: v("Sedo"),
        file: "northpier.example",
        lines: [
          { k: t("Fixed price", "固定价"), v: v("EUR 4,450.00") },
          { k: t("For sale", "待售"), v: t("Yes", "是") },
          { k: t("Language", "域名语言"), v: v("en") },
          { k: t("Floor", "底价"), v: t("Not a Sedo field", "Sedo 无此字段") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("No marketplace has passed production qualification yet.", "尚无市场通过生产资格验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Atom Seller API admission", "Atom Seller API 准入"), status: "pending", detail: t("Limited beta requiring 500+ listings for consideration.", "有限测试审批制，卖家侧参考门槛为 500 条挂售。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("Publishing on eName", "易名网页上架"), status: "pending", detail: t("Not in current build: requires an RSA trading password (`opPassword`), which GoodDealer refuses to store. Remains on the ADR-0027 roadmap.", "当前版本不支持：上架需 RSA 交易密码，应用拒绝采集存储，保留在私有适配器待办中。"), evidence: "Architecture decision · ADR-0038" },
      { control: t("Automatic delisting", "自动下架"), status: "excluded", detail: t("Excluded from V1. Delisting always requires explicit approval.", "V1 明确禁止；下架始终需人工确认。"), evidence: "Product requirements · PRODUCT_REQUIREMENTS.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Are accounts required at every marketplace?", "需要在每个市场都注册账户吗？"), a: t("No. Connect only the venues actually used for selling.", "不需要；仅连接实际用于挂售的市场即可。") },
      { q: t("Why was a price rejected?", "为什么价格被拒收？"), a: t("Either the venue accepts whole units only or the amount falls below its minimum. The preview names the violated rule.", "通常是市场仅收整数或低于最低价；预览会明确指出具体规则。") },
    ],
  },
};
