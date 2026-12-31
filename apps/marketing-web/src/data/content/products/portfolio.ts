import { t, v, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const portfolio: Source<ProductContent> = {
  meta: {
    title: t("Unified Portfolio & Valuation Ledger", "统一资产与目标估值台账"),
    description: t(
      "Bring domains from every registrar into one table with user-set target prices, expiry dates and listing status, and see where platforms disagree.",
      "把各注册商域名汇入同一张本地米表，统一查看目标价、到期日与挂售状态，并并列标出平台数据冲突。",
    ),
  },
  title: t("Every registrar, one table", "所有注册商，一张米表"),
  lead: t(
    "Domains, target prices, expiry dates and listings from every connected registrar, in one table that sorts and filters.",
    "各注册商的域名、目标价、到期日与挂售状态都在一张表里，可排序，可筛选，可批量定价。",
  ),
  shot: {
    name: "library",
    layout: "window",
    alt: t(
      "The asset library: 214 domains with tags, registrar, marketplaces, sync status, target price and expiry date in one table.",
      "域名管理界面：214 个域名列在一张表里，含标签、注册商、交易市场、同步状态、目标价与到期日。",
    ),
  },
  proofs: {
    title: t("What needs attention today?", "今天该处理什么？"),
    items: [
      {
        shot: "renewals",
        question: t("Which domains expire next?", "接下来哪些域名到期？"),
        answer: t(
          "Everything expiring within 60 days, soonest first, with the days left, the registrar and whether auto-renew is on. Renewing itself still happens at the registrar.",
          "60 天内到期的域名按时间先后列出，附剩余天数、注册商与自动续费状态。续费本身仍在注册商处完成。",
        ),
        alt: t(
          "Expiry table: nine domains sorted by expiry date, with days remaining, registrar and an auto-renew switch for each.",
          "到期清单：九个域名按到期日排序，列出剩余天数、注册商与自动续费开关。",
        ),
        link: { label: t("Bring registrars together", "归集各注册商域名"), route: "solutions/portfolio-consolidation" },
      },
      {
        shot: "listings",
        question: t("Is one marketplace asking a different price?", "有没有哪个市场标价不一样？"),
        answer: t(
          "Open a domain and its price on each marketplace stands in one column. In this sample, Spaceship asks more than Afternic and Sedo.",
          "打开一个域名，它在各市场的标价排成一列。图中 Spaceship 的标价高于 Afternic 与 Sedo。",
        ),
        alt: t(
          "Listings of one domain: Afternic and Sedo show the same price, Spaceship a higher one. All three are listed.",
          "单个域名的挂售列表：Afternic 与 Sedo 标价相同，Spaceship 更高，三处均在售。",
        ),
        link: { label: t("How repricing works", "了解挂售与改价"), route: "products/aftermarket" },
      },
    ],
  },
  rules: {
    title: t("How the table is kept honest", "这张表凭什么可信"),
    items: [
      { icon: "tag", title: t("Prices are typed in, not estimated", "价格自己填，不做估价"), body: t("Target prices are the owner's own figures. What each marketplace shows stands beside them.", "目标价由持有人自行设定，各市场观察到的标价并列在旁。") },
      { icon: "merge", title: t("One domain, one row", "一个域名只占一行"), body: t("A domain found on several platforms stays one row, linked to one registrar and one DNS zone.", "在多个平台出现的域名仍是一行，关联唯一注册商与唯一解析区。") },
      { icon: "diff", title: t("A conflict keeps both values", "有冲突，两边都留着"), body: t("When a platform shows something else than the table, both values stay visible until one is chosen.", "平台数据与表中不一致时，两个数值都保留，直到选定一方。") },
      { icon: "history", title: t("A refresh shows what moved", "刷新后看得到变化"), body: t("Domains that arrived, left or changed nameservers since the last refresh are marked.", "标出上次刷新后新增、离开或更换 Nameserver 的域名。") },
    ],
  },
  inspector: {
    title: t("What stays here, what syncs?", "哪些留在本机，哪些会同步？"),
    lead: t("The full record stays in an encrypted database on the computer. The cloud copy gets a short list of fields.", "完整记录保存在本机加密数据库，云端副本只收到少数几个字段。"),
    panes: [
      {
        title: t("On the computer", "本机记录"),
        file: t("Everything known about the domain", "关于这个域名的全部信息"),
        lines: [
          { k: t("Domain", "域名"), v: v("northpier.example") },
          { k: t("Registrar account", "注册商账户"), v: v("Spaceship · personal") },
          { k: t("Expires", "到期日"), v: v("2027-04-18") },
          { k: t("Target price", "目标价"), v: v("USD 4,800.00") },
          { k: t("Note", "备注"), v: t("Bought at auction, hold until Q3", "拍卖购入，持有至第三季度") },
        ],
      },
      {
        title: t("In the cloud copy", "云端副本"),
        file: t("Listed fields only", "仅限列明的字段"),
        lines: [
          { k: t("Domain", "域名"), v: v("northpier.example") },
          { k: t("Registrar account", "注册商账户"), v: t("not sent", "不发送") },
          { k: t("Expires", "到期日"), v: t("local only", "仅存本机") },
          { k: t("Target price", "目标价"), v: v("USD 4,800.00") },
          { k: t("Note", "备注"), v: t("Bought at auction, hold until Q3", "拍卖购入，持有至第三季度") },
        ],
      },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Is CSV import supported?", "支持 CSV 导入吗？"),
        a: t(
          "No. Domains arrive from connected registrars, by manual entry, or by importing a [portable backup](guides/portable-backup-recovery).",
          "不支持。域名来自已连接注册商、手动添加，或通过[便携备份](guides/portable-backup-recovery)导入。",
        ),
      },
      {
        q: t("Does GoodDealer estimate domain value?", "会估算域名价值吗？"),
        a: t(
          "No. It aggregates user-entered target prices and displays observed asks across marketplaces.",
          "不会。仅汇总自行录入的目标价，并展示各市场观察到的标价。",
        ),
      },
      {
        q: t("How many domains can it hold?", "能管理多少域名？"),
        a: t(
          "Designed around real portfolios of hundreds to thousands of domains, with no charge per domain.",
          "围绕数百至数千个域名的真实米表设计，不按域名数量加价。",
        ),
      },
      {
        q: t("What happens after a domain sells?", "售出域名如何处理？"),
        a: t(
          "The next refresh marks it as gone from the registrar. A planned review will then list where it is still for sale; until that ships, listings are taken down by hand.",
          "下次刷新会标出它已离开注册商。规划中的核查会列出仍在挂售的市场；在此之前需手动下架。",
        ),
      },
    ],
  },
};
