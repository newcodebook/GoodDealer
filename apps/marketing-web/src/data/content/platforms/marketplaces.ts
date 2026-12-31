import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned } from "./status-cells";

export const marketplaces: Source<PlatformPageContent> = {
  meta: {
    title: t("7 Domain Marketplaces & Venue Rules", "7 个域名交易市场：币种、价格粒度与批量上限"),
    description: t(
      "Currency, smallest price step and batch size for Afternic, Atom, Spaceship SellerHub, Sedo, eName, 22.cn and Alibaba Cloud, side by side.",
      "并列对照 Afternic、Atom、Spaceship SellerHub、Sedo、易名、爱名网（22.cn）与阿里云的币种、价格粒度与批量上限。",
    ),
  },
  title: t("Seven marketplaces, seven sets of rules", "七个交易市场，七套规则"),
  lead: t(
    "Each one has its own currency, its own smallest step and its own batch size. They are checked on the computer before anything is sent.",
    "币种、最小价格单位与批量上限各不相同；发送之前，先在本机逐条核对。",
  ),
  facts: {
    title: t("At a glance", "概览"),
    rows: [
      { term: t("In testing", "测试中"), detail: t("6 marketplaces", "6 个") },
      { term: t("Planned", "计划中"), detail: t("Alibaba Cloud", "阿里云") },
      { term: t("Currencies", "币种"), detail: v("USD, EUR, GBP, CNY") },
      { term: t("GoodDealer's commission", "GoodDealer 佣金"), detail: t("None", "无") },
    ],
  },
  table: {
    title: t("Which rule applies where?", "各市场有什么规则？"),
    columns: [t("Marketplace", "市场"), t("Currency", "币种"), t("Smallest step", "最小单位"), t("At a time", "每次数量"), t("In testing", "测试中的操作")],
    rows: [
      [t("[Afternic](platforms/afternic)", "[Afternic](platforms/afternic)"), v("USD"), t("Whole dollars", "整数美元"), v("500"), t("List, reprice, set terms, delist", "挂售、改价、设条款、下架")],
      [t("[Atom](platforms/atom)", "[Atom](platforms/atom)"), v("USD"), t("Whole dollars", "整数美元"), t("Depends on the account", "视账户而定"), t("List and delist (Standard)", "挂售与下架（Standard）")],
      [t("[Spaceship SellerHub](platforms/spaceship)", "[Spaceship SellerHub](platforms/spaceship)"), v("USD"), t("Cents, from USD 1", "美分，最低 USD 1"), v("1"), t("List, reprice, delist", "挂售、改价、下架")],
      [t("[Sedo](platforms/sedo)", "[Sedo](platforms/sedo)"), v("USD, EUR, GBP"), t("Cents", "分"), v("50"), t("List, edit, delete", "挂售、编辑、删除")],
      [t("[eName](platforms/ename)", "[易名（eName）](platforms/ename)"), v("CNY"), t("Whole yuan", "整数人民币"), t("Depends on the account", "视账户而定"), t("Reprice, delist", "改价、下架")],
      [t("[22.cn](platforms/22-cn)", "[爱名网（22.cn）](platforms/22-cn)"), v("CNY"), t("Whole yuan", "整数人民币"), t("Depends on the account", "视账户而定"), t("Reprice", "改价")],
      [t("[Alibaba Cloud](platforms/alibaba-cloud)", "[阿里云（万网）](platforms/alibaba-cloud)"), v("CNY"), t("To be confirmed", "待确认"), t("To be confirmed", "待确认"), planned],
    ],
  },
  inspector: {
    title: t("Can one domain sell in two places?", "同一个域名能在两处出售吗？"),
    lead: t("Yes, with its own price and terms in each. Fields a marketplace does not have are left out.", "可以，两处各有自己的价格与条款；市场没有的字段不会出现。"),
    panes: [
      {
        title: v("Afternic"),
        file: "northpier.example",
        lines: [
          { k: t("Buy now", "一口价"), v: v("USD 4,800") },
          { k: t("Floor", "底价"), v: v("USD 3,600") },
          { k: t("Minimum offer", "最低报价"), v: v("USD 500") },
          { k: t("Lease to own", "分期购买"), v: t("Allowed", "允许") },
        ],
      },
      {
        title: v("Sedo"),
        file: "northpier.example",
        lines: [
          { k: t("Fixed price", "固定价"), v: v("EUR 4,450.00") },
          { k: t("For sale", "待售"), v: t("Yes", "是") },
          { k: t("Floor", "底价"), v: t("Sedo has none", "Sedo 无此字段") },
          { k: t("Lease to own", "分期购买"), v: t("Not offered here", "此处不提供") },
        ],
      },
    ],
  },
  notes: {
    title: t("How marketplaces are handled", "市场这一侧怎么处理"),
    items: [
      { icon: "tag", title: t("Refused, not rounded", "拒收，不取整"), body: t("A price that breaks a rule is stopped, and the preview names the rule.", "违反规则的价格会被拦下，预览写明是哪一条。") },
      { icon: "search", title: t("Read from the account", "读取账户内的数据"), body: t("Listings come from the seller's own account, not from public pages that lag behind.", "挂售状态取自卖家账户，而不是更新滞后的公开页面。") },
      { icon: "minus", title: t("Nothing is delisted automatically", "不会自动下架"), body: t("Every removal waits for approval, also after a sale.", "每次下架都须批准，售出之后也一样。") },
      { icon: "info", title: t("Two places set conditions", "有两处另有门槛"), body: t("[Atom](platforms/atom) approves accounts first. New listings on [eName](platforms/ename) stay on its website.", "[Atom](platforms/atom) 要先审批账户；[易名](platforms/ename)的新上架须在其网站操作。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Is an account needed at every marketplace?", "每个市场都要有账户吗？"), a: t("No. Connect only the ones used for selling.", "不需要，只连接实际用来出售的市场即可。") },
      { q: t("Why was a price refused?", "价格为什么被拒收？"), a: t("The marketplace takes whole amounts only, or the amount is below its minimum.", "该市场只收整数，或价格低于它的最低限额。") },
    ],
  },
};
