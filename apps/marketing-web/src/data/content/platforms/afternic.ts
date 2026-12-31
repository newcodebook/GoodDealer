import { t, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, testing } from "./status-cells";

export const afternic: Source<PlatformPageContent> = {
  meta: {
    title: t("Afternic: Bulk Listing in Whole US Dollars", "Afternic：批量挂售与整数美元定价"),
    description: t(
      "List, reprice and delist up to 500 domains at a time on Afternic, with floor price, minimum offer and lease-to-own, in whole US dollars.",
      "在 Afternic 每批最多 500 个域名挂售、改价与下架，支持底价、最低报价与分期购买，价格须为整数美元。",
    ),
  },
  title: t("Afternic, 500 domains at a time", "Afternic，一批最多 500 个"),
  lead: t(
    "List, reprice and delist in bulk, with floor price, minimum offer and lease-to-own. Every domain in a batch reports its own result.",
    "批量挂售、改价与下架，可设底价、最低报价与分期购买；批次里的每个域名各自回报结果。",
  ),
  shot: {
    name: "connect-afternic",
    alt: t(
      "The Afternic connection window asks for a Portfolio API key and secret and a name for the connection, and notes that keys stay on this computer.",
      "Afternic 连接窗口：需要 Portfolio API Key 与 Secret、一个连接名称，并说明密钥仅保存在本机。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("List and update", "挂售与更新"), testing, t("Up to 500 domains per request, each checked on its own", "每次最多 500 个，逐个核对结果")],
      [t("Price and terms", "价格与条款"), testing, t("Buy-now, floor, minimum offer from USD 20, lease-to-own", "一口价、底价、最低报价（USD 20 起）、分期购买")],
      [t("Delist", "下架"), testing, t("Only after approval, never on its own", "须经批准，不会自动执行")],
      [t("Resubmit an ownership review", "重新提交所有权审核"), testing, t("Once per 24 hours, an Afternic limit", "24 小时一次，由 Afternic 限定")],
      [t("Fetch the verification record", "获取验证记录"), planned, t("Afternic shows it only on its website", "目前仅在 Afternic 网站上显示")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "tag", title: t("Whole dollars only", "只收整数美元"), body: t("A price with cents is refused before it is sent, never rounded.", "带美分的价格在发送前就会被拒收，不会取整。") },
      { icon: "key", title: t("Separate from GoDaddy", "与 GoDaddy 分开"), body: t("Same owner, different keys. Afternic is connected on its own.", "虽同属一家公司，密钥并不通用，需单独连接。") },
      { icon: "shield", title: t("The key opens the whole account", "密钥能操作整个账户"), body: t("Afternic has no narrower permissions, and allows two keys per account.", "Afternic 不提供更细的权限，每个账户最多两把密钥。") },
      { icon: "info", title: t("Some reviews end on the website", "有些审核只能去网站"), body: t("An unverified or non-compliant domain has to be settled at Afternic itself.", "未验证或不合规的域名，须到 Afternic 网站处理。") },
    ],
  },
  related: ["atom", "sedo"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does a GoDaddy key work for Afternic?", "GoDaddy 的密钥能用在 Afternic 吗？"), a: t("No. Afternic issues its own key and secret, in the security settings of the Afternic account.", "不能。需在 Afternic 账户的安全设置中另行创建 Key 与 Secret。") },
      { q: t("Why was a price refused?", "价格为什么被拒收？"), a: t("Either it had cents, or a minimum offer was below USD 20. The preview says which.", "要么带了美分，要么最低报价低于 USD 20，预览会写明原因。") },
    ],
  },
};
