import { t, v, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const aftermarket: Source<ProductContent> = {
  meta: {
    title: t("Cross-Marketplace Sales and CNY/USD Repricing", "跨市场挂售与多币种批量改价"),
    description: t(
      "List domains across Afternic, Atom, SellerHub, Sedo, eName and 22.cn, reprice in USD, EUR, GBP or CNY, and review stale listings after a sale.",
      "在 Afternic、Atom、SellerHub、Sedo、易名与爱名网（22.cn）跨市场挂售，保留美元、欧元、英镑与人民币独立定价，并人工核查售出后遗留挂售。",
    ),
  },
  title: t("Every marketplace, one sales desk", "多个市场，一张销售台"),
  lead: t(
    "List, reprice and delist across marketplaces from one table. Currency, price step and entry rules are checked before anything is sent.",
    "在一张表里完成跨市场挂售、改价与下架。发送之前，先核对各市场的币种、价格粒度与准入规则。",
  ),
  shot: {
    name: "sales",
    layout: "window",
    alt: t(
      "The sales page: 186 active listings, each row with its marketplaces, buy-now price, status, and reprice and delist actions.",
      "销售管理界面：186 条在售挂售，每行列出所在市场、一口价、状态，以及改价与下架操作。",
    ),
  },
  proofs: {
    title: t("What happens to a price change?", "一次改价会经过什么？"),
    items: [
      {
        shot: "reprice",
        question: t("Which prices move, and from what?", "哪些价格会动，原来是多少？"),
        answer: t(
          "The new price is set against the current one on every marketplace that lists the domain. Each marketplace then reports its own result.",
          "在挂售该域名的每个市场上，新价格都与当前价对照列出；提交后由各市场分别回报结果。",
        ),
        steps: [
          { mark: "current", label: t("Read the current price on each marketplace", "看各市场的当前价") },
          { mark: "next", label: t("Compare it with the new price", "对照新价格") },
          { mark: "confirm", label: t("Confirm, and only then is it sent", "确认后才提交") },
        ],
        alt: t(
          "Price change dialog for one domain: Afternic, Sedo and Spaceship each show a current price, a new price and the status Awaiting confirmation.",
          "单个域名的改价窗口：Afternic、Sedo 与 Spaceship 各列出当前价格、新价格与“待确认”状态。",
        ),
        link: { label: t("List in bulk, step by step", "查看批量挂售流程"), route: "solutions/bulk-listing" },
      },
    ],
  },
  rules: {
    title: t("What it refuses to do quietly", "不会悄悄替人做的事"),
    items: [
      { icon: "tag", title: t("Round a price", "擅自取整"), body: t("Afternic and Atom take whole dollars, eName and 22.cn whole yuan. Anything finer is refused, not rounded.", "Afternic 与 Atom 只收整数美元，易名与爱名网（22.cn）只收整数人民币；带小数的价格直接拒收，不取整。") },
      { icon: "globe", title: t("Convert a currency", "自动换汇"), body: t("Dollars, euros, pounds and yuan are priced separately, in the currency each marketplace uses.", "美元、欧元、英镑与人民币分别定价，沿用各市场自己的币种。") },
      { icon: "layers", title: t("Offer terms that do not exist", "套用不支持的条款"), body: t("Floor price, minimum offer and lease-to-own appear only where the marketplace accepts them.", "底价、最低报价与分期购买只在市场支持时出现。") },
      { icon: "minus", title: t("Delist after a sale", "售出后自动下架"), body: t("A planned review will point out listings that look stale. Each removal will still need approval.", "规划中的核查会标出疑似遗留的挂售，每次下架仍须人工批准。") },
    ],
  },
  diagram: {
    title: t("What if one marketplace fails?", "有一个市场失败了怎么办？"),
    lead: t("The batch is approved once. Each marketplace runs, reads back and reports on its own.", "整批只批准一次；各市场各自执行、回读并回报结果。"),
    nodes: {
      left: {
        title: t("Batch approval", "批次批准"),
        caption: t("One approval for the batch", "整批一次批准"),
        rows: [
          { k: t("Domains", "域名"), v: v("24") },
          { k: t("Marketplaces", "市场"), v: v("3") },
          { k: t("Changes", "改动"), v: v("66") },
          { k: t("Skipped", "已跳过"), v: { t: v("6"), tone: "warning" } },
        ],
      },
      center: { title: t("Desktop app", "桌面应用"), caption: t("Runs on the active computer", "运行于主控电脑") },
      right: {
        title: t("Marketplaces", "交易市场"),
        caption: t("Reported independently", "逐一回报结果"),
        rows: [
          { k: v("Afternic"), v: { t: v("24 / 24"), tone: "success" } },
          { k: v("SellerHub"), v: { t: v("23 / 24"), tone: "warning" } },
          { k: v("Sedo"), v: { t: v("18 / 18"), tone: "success" } },
        ],
      },
      forward: t("Sends at each marketplace's own pace", "按各市场限速发送"),
      back: t("Reads each listing back", "逐条回读在售状态"),
    },
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Which marketplaces are in launch scope?", "首发交易市场有哪些？"),
        a: t(
          "Afternic, Atom, Spaceship SellerHub, Sedo, eName, Alibaba Cloud and 22.cn. Current status is listed on [marketplaces](platforms/marketplaces).",
          "包括 Afternic、Atom、Spaceship SellerHub、Sedo、易名（eName）、阿里云（万网）与爱名网（22.cn）。进展见[交易市场页面](platforms/marketplaces)。",
        ),
      },
      {
        q: t("Are currencies converted automatically?", "会自动换算币种吗？"),
        a: t(
          "No. Prices stay in each marketplace's own currency, so an exchange-rate swing never rewrites an ask.",
          "不会。每个币种单独定价，汇率波动不会自动修改标价。",
        ),
      },
      {
        q: t("Can one failed marketplace block the rest?", "单个市场失败会阻塞其他市场吗？"),
        a: t(
          "No. Each marketplace runs on its own. A failed one stays on the list and can be retried by itself.",
          "不会。各市场为独立步骤，失败项保留在清单中以便单独重试。",
        ),
      },
      {
        q: t("Does GoodDealer charge commission?", "会抽取销售佣金吗？"),
        a: t(
          "No. Marketplaces charge their own fees. GoodDealer charges only the flat [subscription term](pricing).",
          "不会。交易佣金归各市场所有，GoodDealer 仅收取[订阅费用](pricing)。",
        ),
      },
    ],
  },
};
