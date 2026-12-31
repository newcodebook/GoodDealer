import { t, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { none, planned, testing } from "./status-cells";

export const sedo: Source<PlatformPageContent> = {
  meta: {
    title: t("Sedo: Listings in USD, EUR and GBP", "Sedo：美元、欧元与英镑挂售"),
    description: t(
      "List, edit and delete fixed-price domains on Sedo in US dollars, euros or pounds, up to 50 at a time and with cents. Ownership checks stay on sedo.com.",
      "在 Sedo 以美元、欧元或英镑一口价挂售、编辑与删除，每批最多 50 条，支持小数；所有权验证仍在 Sedo 网站完成。",
    ),
  },
  title: t("Sedo, priced in the buyer's currency", "Sedo，用买家的币种标价"),
  lead: t(
    "Set a fixed price in dollars, euros or pounds. The figure stays exactly as entered: nothing is converted and nothing is rounded.",
    "以美元、欧元或英镑设定一口价。填多少就是多少，不换算，不取整。",
  ),
  shot: {
    name: "connect-sedo",
    alt: t(
      "The Sedo connection window asks for a partner ID, username, sign key and API password, plus an account name.",
      "Sedo 连接窗口：需要 Partner ID、用户名、签名密钥与 API 密码，以及账户名。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("Read listings", "读取挂售"), testing, t("100 at a time", "每次 100 条")],
      [t("List, edit, delete", "挂售、编辑、删除"), testing, t("50 per batch", "每批 50 条")],
      [t("Verify ownership", "验证所有权"), planned, t("Done on sedo.com for now", "目前在 Sedo 网站完成")],
      [t("Bids and purchases", "竞价与购买"), none, t("Not part of Sedo's basic interface", "Sedo 基础接口不提供")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "tag", title: t("One price, no floor", "只有一个价格，没有底价"), body: t("Sedo takes a fixed price and a for-sale mark. A floor price has no place there.", "Sedo 只有固定价格与待售标记，没有底价字段。") },
      { icon: "info", title: t("Listing may turn on parking", "挂售可能开启停放"), body: t("Sedo can start domain parking when a domain is added.", "在 Sedo 新增域名时，可能会同时开启域名停放。") },
      { icon: "key", title: t("Four credentials", "需要四项凭据"), body: t("Partner ID and sign key come from Sedo, besides the account login.", "除账户登录外，还需要由 Sedo 提供的 Partner ID 与签名密钥。") },
      { icon: "shield", title: t("They open the whole account", "凭据能操作整个账户"), body: t("Sedo offers no narrower permissions.", "Sedo 不提供更细的权限。") },
    ],
  },
  related: ["afternic", "atom"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Can the ownership code be fetched automatically?", "能自动读取所有权验证码吗？"), a: t("No. Sedo's basic interface does not offer it, so that step is done on sedo.com.", "不能。Sedo 基础接口没有提供，这一步须在 Sedo 网站完成。") },
      { q: t("Is a floor price supported?", "支持底价吗？"), a: t("No. Sedo has no such field, so the sales desk does not show one.", "不支持。Sedo 没有这个字段，销售台也不会显示。") },
    ],
  },
};
