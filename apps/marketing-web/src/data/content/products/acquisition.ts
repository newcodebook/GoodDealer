import { t, v, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const acquisition: Source<ProductContent> = {
  meta: {
    title: t("Domain Acquisition & Bid Guard (Spec)", "域名获取与逐次报价确认（规划规格）"),
    description: t(
      "Roadmap specification for purchasing domains: every bid confirms one auction, one amount, one currency and one closing time, with zero proxy bidding.",
      "域名获取功能规划规格：每次出价仅绑定一场拍卖、一个金额、一种币种与一个截止时间，不提供代理出价。",
    ),
  },
  emblem: "bid",
  title: t("Buy domains one clear decision at a time", "域名获取，逐笔独立决策"),
  lead: t(
    "Search, purchase and bidding are roadmap specs — not in the current build. This page states the safety rules they must follow.",
    "搜索、购买与竞价属于规划规格，当前构建尚未实现。本页提前公开其资金安全约束。",
  ),
  strip: [
    { term: t("Roadmap spec", "规划规格"), detail: t("0% implemented in current build", "当前版本尚未实现") },
    { term: t("One bid, one approval", "一笔出价一次确认"), detail: t("Never bundled into a batch", "绝不并入批量操作") },
    { term: t("No proxy bidding", "无代理出价"), detail: t("Outbids never raise automatically", "被超出后绝不自动加价") },
    { term: t("Arrival checked", "核实过户到账"), detail: t("Owned once registrar shows it", "注册商可见后才计入库存") },
  ],
  tour: {
    title: t("Rules, step by step", "核心安全规则"),
    items: [
      {
        icon: "gavel",
        title: t("Quote frozen before approval", "确认前冻结报价"),
        body: t("Amount, currency, platform fees and closing time are read from the venue and bound to one digest.", "金额、币种、平台费用与截止时间读取后冻结为单份报价摘要。"),
        panel: {
          kind: "facts",
          title: v("harborline.example"),
          rows: [
            { k: t("This bid", "本次出价"), v: { t: v("USD 1,200"), tone: "value" } },
            { k: t("Platform fees", "平台费用"), v: v("USD 0") },
            { k: t("Auction closes", "拍卖截止"), v: v("14:30 UTC") },
            { k: t("Quote valid until", "报价有效至"), v: v("14:12:40 UTC") },
          ],
        },
      },
      {
        icon: "check",
        title: t("Confirm the exact quote", "确认精确报价内容"),
        body: t("If price or closing time shifts, the quote expires and requires a fresh confirmation.", "金额或截止时间任一变动，旧报价立即失效，须重新确认。"),
        panel: {
          kind: "steps",
          title: t("Quote guard", "报价保护"),
          rows: [
            { label: t("Amount matches", "金额一致"), meta: v("USD 1,200"), state: "done" },
            { label: t("Closing time matches", "截止时间一致"), meta: v("14:30 UTC"), state: "done" },
            { label: t("Quote still valid", "报价仍在有效期内"), meta: t("Expired, ask again", "已过期，需重签"), state: "manual" },
          ],
        },
      },
      {
        icon: "minus",
        title: t("Outbid is notice only", "被超出仅作提醒"),
        body: t("No automatic raise and no background ceiling. Placing a higher bid is a brand-new decision.", "不设后台最高价或自动追价；再次出价为独立新决策。"),
        panel: {
          kind: "table",
          title: t("Bids on harborline.example", "harborline.example 出价记录"),
          columns: [{ label: t("Time", "时间") }, { label: t("Amount", "金额") }, { label: t("State", "状态"), align: "end" }],
          rows: [
            [v("14:05"), { t: v("USD 1,200"), tone: "value" }, { t: t("Outbid", "已被超出"), tone: "warning" }],
            [v("14:09"), v("USD 1,250"), { t: t("Another bidder", "其他买家"), tone: "muted" }],
          ],
        },
      },
      {
        icon: "building",
        title: t("Bought is not yet owned", "成交不等于已入账"),
        body: t("Won auctions stay in arrival reconciliation until the domain appears in the registrar inventory.", "成交后停留于待到账状态，直至在注册商账户中读取到域名。"),
        panel: {
          kind: "steps",
          title: t("Arrival", "到账核实"),
          rows: [
            { label: t("Purchase confirmed by platform", "平台确认成交"), meta: v("2027-03-14"), state: "done" },
            { label: t("Payment settled", "付款已结算"), meta: t("On platform", "平台侧完成"), state: "done" },
            { label: t("Seen at registrar", "注册商账户可见"), meta: t("Checked on refresh", "刷新时核对"), state: "waiting" },
          ],
        },
      },
    ],
  },
  mosaic: {
    title: t("Guards applying to every purchase", "适用于每笔购买的护栏"),
    cards: [
      {
        panel: {
          kind: "facts",
          title: t("Frozen quote digest", "冻结报价摘要"),
          rows: [
            { k: t("Bound fields", "摘要绑定字段"), v: t("Amount, currency, fee, close", "金额、币种、费用、截止") },
            { k: t("Digest format", "摘要算法"), v: v("SHA-256") },
            { k: t("On price shift", "价格变动时"), v: { t: t("Invalidated immediately", "立即失效"), tone: "warning" } },
            { k: t("Batch inclusion", "允许并入批次"), v: { t: t("Forbidden", "禁止"), tone: "danger" } },
          ],
        },
        title: t("The quote is the contract", "报价摘要即约定"),
        body: t("Approval binds to one quote digest. Any different price requires a fresh approval.", "批准严格绑定单份报价摘要，金额变动必须重新批准。"),
      },
      {
        panel: {
          kind: "table",
          title: t("Official API capabilities reviewed", "已核查官方 API 能力"),
          columns: [{ label: t("Platform", "平台") }, { label: t("Buy", "购买") }, { label: t("Bid", "竞价"), align: "end" }],
          rows: [
            [v("Spaceship"), t("Escrow (SafePay)", "托管交易"), { t: t("No", "无"), tone: "muted" }],
            [v("Porkbun"), t("Closeout fixed price", "一口价清仓"), { t: t("No", "无"), tone: "muted" }],
            [t("Alibaba Cloud", "阿里云"), t("Fixed price", "一口价严选"), { t: t("No", "无"), tone: "muted" }],
            [v("Atom"), t("Partner", "合作方"), { t: t("No", "无"), tone: "muted" }],
          ],
        },
        title: t("Bidding is the hardest gap", "竞价接口普遍缺失"),
        body: t("None of the reviewed official APIs accepts bids; fixed-price purchase comes first.", "目前核查的官方 API 均不提供竞价接口，一口价购买可能先行落地。"),
      },
      {
        panel: {
          kind: "facts",
          title: t("Never done automatically", "不会代为执行的操作"),
          rows: [
            { k: t("Automatic raise", "自动加价"), v: { t: t("Not offered", "不提供"), tone: "muted" } },
            { k: t("Proxy maximum", "代理最高价"), v: { t: t("Not offered", "不提供"), tone: "muted" } },
            { k: t("Account top-up", "账户充值"), v: { t: t("Not offered", "不提供"), tone: "muted" } },
            { k: t("Payment settings", "付款设置"), v: { t: t("Not touched", "不改动"), tone: "muted" } },
          ],
        },
        title: t("Balances stay manual", "资金余额由用户自管"),
        body: t("GoodDealer never tops up platform accounts or alters payment settings.", "不会自动充值平台账户，也不会更改付款方式。"),
      },
    ],
  },
  diagram: {
    title: t("How a purchase travels", "一次购买的安全路径"),
    nodes: {
      left: {
        title: t("Buyer", "买方"),
        caption: t("One confirmation per quote", "每份报价确认一次"),
        rows: [
          { k: t("Amount", "金额"), v: { t: v("USD 1,200"), tone: "value" } },
          { k: t("Closes", "截止"), v: v("14:30 UTC") },
        ],
      },
      center: { title: t("Quote guard", "报价保护"), caption: t("Rejects any mutation", "参数变动即拒收") },
      right: {
        title: t("Marketplace", "交易市场"),
        caption: t("Charges the user's own account", "从对应平台账户扣款"),
        rows: [
          { k: t("Result", "结果"), v: t("Accepted or refused", "受理或拒绝") },
          { k: t("Arrival", "到账"), v: t("Verified at registrar", "注册商侧复核") },
        ],
      },
      forward: t("Sends confirmed quote", "发送已确认报价"),
      back: t("Returns venue outcome", "返回平台结果"),
    },
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Is bidding available today?", "现在可以通过 GoodDealer 竞价吗？"),
        a: t(
          "No. Acquisition is a roadmap spec and is not implemented in the current build. Updates appear in the [changelog](changelog).",
          "不可以。域名获取属于规划规格，当前版本尚未实现。进展将发布在[更新日志](changelog)。",
        ),
      },
      {
        q: t("Will automatic bidding be added later?", "后续会加入自动竞价吗？"),
        a: t(
          "Excluded from V1. Every bid commits real funds and requires individual confirmation.",
          "V1 明确排除。每次出价均为真实资金承诺，必须逐笔确认。",
        ),
      },
      {
        q: t("Who holds the funds?", "资金由谁保管？"),
        a: t(
          "The marketplace. Purchases settle from the buyer's own account on that platform; GoodDealer never holds funds.",
          "交易市场。付款直接发生在买方于该平台的自有账户中，GoodDealer 从不触碰资金。",
        ),
      },
    ],
  },
};
