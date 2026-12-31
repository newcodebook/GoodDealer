import { t, v, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const acquisition: Source<ProductContent> = {
  meta: {
    title: t("Domain Acquisition & Bid Guard (Planned)", "域名获取与逐次报价确认（规划中）"),
    description: t(
      "Planned feature for purchasing domains: every bid confirms one auction, one amount, one currency and one closing time, with zero proxy bidding.",
      "域名获取功能（规划中）：每次出价仅绑定一场拍卖、一个金额、一种币种与一个截止时间，不提供代理出价。",
    ),
  },
  title: t("Buy domains one clear decision at a time", "买域名，一笔一笔地决定"),
  lead: t(
    "Search, purchase and bidding are planned and not in the current build. This page states the rules they will have to follow.",
    "搜索、购买与竞价属于规划功能，当前版本尚未实现。本页先公开它们必须遵守的规则。",
  ),
  facts: {
    title: t("Where it stands", "目前进展"),
    rows: [
      { term: t("Search, purchase, bidding", "搜索、购买、竞价"), detail: t("Planned, not built", "规划中，尚未实现") },
      { term: t("Likely first", "可能最先提供"), detail: t("Fixed-price purchase", "一口价购买") },
      { term: t("Automatic bidding", "自动出价"), detail: t("Will not be offered", "不会提供") },
      { term: t("Who holds the money", "资金由谁保管"), detail: t("The marketplace, never GoodDealer", "交易市场，GoodDealer 从不经手") },
    ],
  },
  rules: {
    title: t("The rules every purchase will follow", "每一笔购买都要守的规矩"),
    items: [
      { icon: "gavel", title: t("The quote is fixed first", "先锁定报价"), body: t("Amount, currency, fees and closing time are read from the marketplace and shown as one quote.", "金额、币种、费用与截止时间从市场读取，合为一份报价展示。") },
      { icon: "check", title: t("A changed quote needs a new yes", "报价变了，重新确认"), body: t("If the price or the closing time moves, the approval no longer counts.", "价格或截止时间一旦变动，之前的确认随即作废。") },
      { icon: "minus", title: t("Outbid means told, not raised", "被超出只提醒，不加价"), body: t("There is no hidden maximum and no automatic raise. A higher bid is a new decision.", "没有隐藏的最高价，也不会自动追价；再出价就是一次新的决定。") },
      { icon: "building", title: t("Bought is not yet owned", "成交不等于到手"), body: t("A domain joins the table only once it shows up in the registrar account.", "域名在注册商账户中出现之后，才计入名下。") },
    ],
  },
  table: {
    title: t("What do the platforms allow?", "各平台开放到哪一步？"),
    lead: t("None of the official interfaces reviewed so far accepts a bid, so fixed-price purchase may come first.", "已核查的官方接口均不接受竞价，因此一口价购买可能先行落地。"),
    columns: [t("Platform", "平台"), t("Buy", "购买"), t("Bid", "竞价")],
    rows: [
      [v("Spaceship"), t("Through escrow (SafePay)", "通过托管交易（SafePay）"), t("No", "无")],
      [v("Porkbun"), t("Closeout at a fixed price", "一口价清仓"), t("No", "无")],
      [t("Alibaba Cloud", "阿里云"), t("Fixed price", "一口价严选"), t("No", "无")],
      [v("Atom"), t("For partners", "面向合作方"), t("No", "无")],
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Is bidding available today?", "现在可以通过 GoodDealer 竞价吗？"),
        a: t(
          "No. Acquisition is planned and is not implemented in the current build. Updates appear in the [changelog](changelog).",
          "不可以。域名获取属于规划功能，当前版本尚未实现。进展将发布在[更新日志](changelog)。",
        ),
      },
      {
        q: t("Will automatic bidding be added later?", "后续会加入自动竞价吗？"),
        a: t(
          "No. A bid commits real money, so each one is confirmed by a person.",
          "不会。每次出价都是真金白银，必须由人逐笔确认。",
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
