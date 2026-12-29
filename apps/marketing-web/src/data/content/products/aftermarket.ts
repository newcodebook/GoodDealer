import { t, v, type Source } from "../../localize";
import { screens } from "../screens";
import type { ProductContent } from "./index";

export const aftermarket: Source<ProductContent> = {
  meta: {
    title: t("Cross-Marketplace Sales and CNY/USD Repricing", "跨市场挂售与多币种批量改价"),
    description: t(
      "List domains across Afternic, Atom, SellerHub, Sedo, eName and 22.cn, reprice in USD, EUR, GBP or CNY, and review stale listings after a sale.",
      "在 Afternic、Atom、SellerHub、Sedo、易名与爱名网（22.cn）跨市场挂售，保留美元、欧元、英镑与人民币独立定价，并人工核查售出后遗留挂售。",
    ),
  },
  emblem: "venues",
  title: t("Sell across marketplaces from one row", "一行管理多市场挂售"),
  lead: t(
    "Publish, reprice and delist across venues in one batch. Each venue's currency, price step and admission rules are checked before sending.",
    "单批次完成跨市场挂售、改价与下架；发送前逐一校验各市场币种、价格粒度与准入规则。",
  ),
  strip: [
    { term: t("Seven venues in scope", "七个首发市场"), detail: v("Afternic, Atom, SellerHub, Sedo…") },
    { term: t("Four currencies", "四种币种"), detail: v("USD, EUR, GBP, CNY") },
    { term: t("Venue-native batch limits", "遵循平台批量上限"), detail: t("Afternic 500 · Sedo 50 · SellerHub 1/req", "Afternic 500 · Sedo 50 · SellerHub 单域名接口") },
    { term: t("Read back after write", "写入后回读"), detail: t("A sent price is not yet live", "已发送不等于已生效") },
  ],
  tour: {
    title: t("From inventory to live listing", "从库存到在售挂售"),
    items: [
      {
        icon: "store",
        title: t("Choose venues per domain", "按域名选择挂售市场"),
        body: t("Select marketplaces in bulk, then adjust individual rows. Unconnected venues stay clearly marked.", "整批选择市场后再逐行微调；未连接的市场会清晰标识。"),
        panel: {
          kind: "table",
          title: t("Publish 24 domains", "挂售 24 个域名"),
          columns: [{ label: t("Venue", "市场") }, { label: t("Domains", "域名") }, { label: t("State", "状态"), align: "end" }],
          rows: [
            [v("Afternic"), v("24"), { t: t("Ready", "就绪"), tone: "success" }],
            [v("SellerHub"), v("24"), { t: t("Needs TXT", "需 TXT 验证"), tone: "warning" }],
            [v("Sedo"), v("18"), { t: t("Ready", "就绪"), tone: "success" }],
            [v("Atom"), v("0"), { t: t("Not connected", "未连接"), tone: "muted" }],
          ],
        },
      },
      {
        icon: "tag",
        title: t("Enforce venue price rules", "严格校验价格粒度"),
        body: t("Afternic and Atom accept whole USD; eName and 22.cn accept whole CNY. Decimal amounts are rejected instead of silently rounded.", "Afternic 与 Atom 仅收整数美元，易名与爱名网（22.cn）仅收整数人民币；带小数金额直接拒收，不会自动取整。"),
        panel: {
          kind: "table",
          title: t("Price check", "价格检查"),
          columns: [{ label: t("Venue", "市场") }, { label: t("Price", "价格") }, { label: t("Result", "结果"), align: "end" }],
          rows: [
            [v("Afternic"), v("USD 4,799.50"), { t: t("Rejected", "已拒绝"), tone: "danger" }],
            [v("SellerHub"), v("USD 4,799.50"), { t: t("Accepted", "通过"), tone: "success" }],
            [v("Sedo"), v("EUR 4,450.00"), { t: t("Accepted", "通过"), tone: "success" }],
            [t("22.cn", "爱名网（22.cn）"), v("CNY 34,000"), { t: t("Accepted", "通过"), tone: "success" }],
          ],
        },
      },
      {
        icon: "layers",
        title: t("Set supported venue terms", "按市场支持项设置条款"),
        body: t("Floor price, minimum offer and lease-to-own appear only on venues whose API supports them.", "底价、最低报价与分期购买仅在支持对应字段的市场中显示。"),
        panel: {
          kind: "facts",
          title: v("Afternic · northpier.example"),
          rows: [
            { k: v("BIN"), v: { t: v("USD 4,800"), tone: "value" } },
            { k: t("Floor price", "底价"), v: { t: v("USD 3,600"), tone: "value" } },
            { k: t("Minimum offer", "最低报价"), v: { t: v("USD 500"), tone: "value" } },
            { k: t("Lease to own", "分期购买"), v: t("Allowed", "允许") },
          ],
        },
      },
      {
        icon: "shield",
        title: t("Track ownership verification", "跟进所有权验证"),
        body: t("When SellerHub requests proof, verification TXT records are prepared and read back from the account view.", "当 SellerHub 要求验证时，自动准备 TXT 记录并以账户视图结果作为已验证依据。"),
        panel: {
          kind: "steps",
          title: v("harborlane.example · SellerHub"),
          rows: [
            { label: t("Challenge read from API", "从 API 读取验证记录"), meta: v("14:06"), state: "done" },
            { label: t("TXT visible in public DNS", "TXT 已在公共 DNS 可见"), meta: v("14:11"), state: "done" },
            { label: t("Verified in account view", "账户视图确认通过"), meta: t("Waiting for venue", "等待平台确认"), state: "active" },
          ],
        },
      },
      {
        icon: "history",
        title: t("Review stale listings after a sale", "售出防漏下架核查"),
        body: t("Target review workflow surfaces listings missing from inventory; delisting always waits for manual approval.", "目标流程会标出已离开资产库但仍在售的挂售；下架始终需人工确认。"),
        panel: screens.delist.panel,
      },
    ],
  },
  workbench: {
    title: t("The sales desk", "销售工作台"),
    tabs: [
      { icon: "store", title: t("Listings", "挂售"), body: t("Every venue, side by side", "各市场并列"), screen: screens.sales },
      { icon: "tag", title: t("Repricing", "改价"), body: t("Before and after, per venue", "逐市场前后对照"), screen: screens.reprice },
      { icon: "shield", title: t("Ownership", "所有权"), body: t("TXT checks still open", "未完成的 TXT 验证"), screen: screens.ownership },
      { icon: "minus", title: t("Delisting", "下架"), body: t("Review stale offers", "核查遗留挂售"), screen: screens.delist },
    ],
  },
  diagram: {
    title: t("One intent, several venues", "一个意图，多个市场"),
    lead: t("Approve the batch once; each marketplace executes, reads back and records independently.", "整批批准一次，各市场独立写入、回读并记录结果。"),
    nodes: {
      left: {
        title: t("Batch approval", "批次批准"),
        caption: t("One approval for the batch", "整批一次批准"),
        rows: [
          { k: t("Domains", "域名"), v: v("24") },
          { k: t("Venues", "市场"), v: v("3") },
          { k: t("Writes", "写入"), v: v("66") },
          { k: t("Skipped", "已跳过"), v: { t: v("6"), tone: "warning" } },
        ],
      },
      center: { title: t("Local engine", "本机引擎"), caption: t("Runs on the Active device", "运行于 Active 设备") },
      right: {
        title: t("Marketplaces", "交易市场"),
        caption: t("Reported independently", "逐一回报结果"),
        rows: [
          { k: v("Afternic"), v: { t: v("24 / 24"), tone: "success" } },
          { k: v("SellerHub"), v: { t: v("23 / 24"), tone: "warning" } },
          { k: v("Sedo"), v: { t: v("18 / 18"), tone: "success" } },
        ],
      },
      forward: t("Writes at each venue's rate limit", "按各市场限速写入"),
      back: t("Reads back live listing state", "回读在售状态"),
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
          "No. Prices stay in each venue's own currency so exchange-rate swings never rewrite an ask.",
          "不会。每个币种单独定价，汇率波动不会自动修改标价。",
        ),
      },
      {
        q: t("Can one failed venue block the rest?", "单个市场失败会阻塞其他市场吗？"),
        a: t(
          "No. Each venue runs as an independent step; retryable failures stay isolated.",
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
