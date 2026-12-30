import { t, v, type Source } from "../../localize";
import { screens } from "../screens";
import type { ProductContent } from "./index";

export const portfolio: Source<ProductContent> = {
  meta: {
    title: t("Unified Portfolio & Valuation Ledger", "统一资产与目标估值台账"),
    description: t(
      "Bring domains from every registrar into one ledger with user-set target prices, expiry dates and listing status, and surface conflicts between platforms.",
      "把各注册商域名汇入同一本本地米表，统一查看目标估值、到期日与挂售状态，并并列标出平台数据冲突。",
    ),
  },
  emblem: "ledger",
  title: t("One ledger for every domain held", "名下域名，一本台账"),
  lead: t(
    "Domains, target prices, expiry dates and listings across registrars in one sortable, filterable table.",
    "各注册商域名、目标价、到期日与挂售集中在一张表内，支持排序、筛选与批量定价。",
  ),
  strip: [
    { term: t("Owner-entered prices", "自行设定目标价"), detail: t("No automated appraisals", "不提供自动估价") },
    { term: t("Three expiry windows", "三档到期窗口"), detail: t("30, 60 and 90 days across registrars", "跨注册商汇总 30/60/90 天") },
    { term: t("Conflicts kept visible", "冲突并列保留"), detail: t("Both values shown until resolved", "选定一方前不覆盖记录") },
    { term: t("Stored locally", "本地加密存储"), detail: t("Encrypted SQLCipher database", "本机 SQLCipher 数据库") },
  ],
  tour: {
    title: t("What the ledger tracks", "台账覆盖的核心信息"),
    lead: t("Expand an item to inspect the matching view.", "展开任一项，查看对应界面。"),
    items: [
      {
        icon: "merge",
        title: t("Where every domain is held", "域名归属分布"),
        body: t("Each asset links to one registrar and one DNS zone so overlapping records stay one row, not two.", "每项资产关联唯一注册商与唯一解析区，跨处出现的域名仅占一行。"),
        panel: {
          kind: "bars",
          title: t("Domains by registrar", "按注册商统计域名"),
          rows: [
            { label: v("Spaceship"), value: v("96"), share: 100, tone: "system" },
            { label: v("GoDaddy"), value: v("71"), share: 74, tone: "system" },
            { label: t("Alibaba Cloud", "阿里云"), value: v("58"), share: 60, tone: "system" },
            { label: t("eName", "易名"), value: v("47"), share: 49, tone: "system" },
            { label: v("Cloudflare"), value: v("40"), share: 42, tone: "system" },
          ],
        },
      },
      {
        icon: "tag",
        title: t("Target pricing beside venue asks", "目标价与市场标价并列"),
        body: t("Gold marks user-entered target valuations; observed marketplace asks appear beside them.", "金色标识自定目标估值，并与各市场观察到的标价并列展示。"),
        panel: {
          kind: "facts",
          title: v("ledgerly.example"),
          rows: [
            { k: t("Target price", "目标价"), v: { t: v("USD 12,500"), tone: "value" } },
            { k: v("Afternic"), v: v("USD 12,500") },
            { k: v("SellerHub"), v: { t: t("In review", "审核中"), tone: "system" } },
            { k: t("Tags", "标签"), v: t("brandable, .com", "品牌词, .com") },
            { k: t("Last changed", "最近修改"), v: v("2027-03-09") },
          ],
        },
      },
      {
        icon: "clock",
        title: t("Upcoming expiries", "即将到期的域名"),
        body: t("Expiry dates and auto-renew flags come straight from the registrar so listed domains never slip past renewal.", "到期日与自动续费状态直接取自注册商，已挂售且临近到期的域名一目了然。"),
        panel: {
          kind: "table",
          title: t("Expiring in 30 days", "30 天内到期"),
          columns: [{ label: t("Domain", "域名") }, { label: t("Expires", "到期") }, { label: t("Auto-renew", "自动续费"), align: "end" }],
          rows: [
            [v("mintyard.example"), { t: v("2027-01-11"), tone: "warning" }, { t: t("Off", "关闭"), tone: "danger" }],
            [v("flintline.example"), { t: v("2027-01-14"), tone: "warning" }, t("On", "开启")],
            [v("harborlane.example"), v("2027-01-22"), t("On", "开启")],
            [v("birchwell.example"), v("2027-01-25"), { t: t("Off", "关闭"), tone: "danger" }],
          ],
        },
      },
      {
        icon: "diff",
        title: t("Where two sources disagree", "来源冲突并列展示"),
        body: t("If a price or zone changes directly on a platform website, both values remain visible until one side is selected.", "若在平台网页直接修改了价格或解析区，两侧数值均会保留直至人工裁定。"),
        panel: {
          kind: "facts",
          title: t("Conflict on northpier.example", "northpier.example 的冲突"),
          rows: [
            { k: t("Field", "字段"), v: t("Sedo price", "Sedo 价格") },
            { k: t("Local value", "本地设定值"), v: { t: v("EUR 4,450"), tone: "value" } },
            { k: t("Observed", "观察值"), v: { t: v("EUR 3,900"), tone: "warning" } },
            { k: t("Observed at", "观察时间"), v: v("14:02") },
          ],
          foot: t("Keep local value or accept observed value.", "保留本地设定值，或接受观察值。"),
        },
      },
      {
        icon: "history",
        title: t("Changes since the last refresh", "上次刷新后的变化"),
        body: t("Refreshing re-reads every connected account and flags domains that arrived, departed or changed nameservers.", "刷新重新拉取全部已连接账户，标出新增、消失或变更 Nameserver 的域名。"),
        panel: {
          kind: "table",
          title: t("Last refresh, 14:02", "上次刷新 14:02"),
          columns: [{ label: t("Domain", "域名") }, { label: t("Change", "变化"), align: "end" }],
          rows: [
            [v("atlasform.example"), { t: t("New at Spaceship", "Spaceship 新增"), tone: "success" }],
            [v("orbitdesk.example"), { t: t("Left inventory", "已离开资产库"), tone: "danger" }],
            [v("quaybook.example"), { t: t("Nameservers changed", "Nameserver 已变更"), tone: "system" }],
          ],
        },
      },
    ],
  },
  workbench: {
    title: t("Four views of the same inventory", "同一份资产的四种视图"),
    tabs: [
      { icon: "ledger", title: t("Ledger", "台账"), body: t("Every domain, one row each", "每个域名一行"), screen: screens.ledger },
      { icon: "tag", title: t("Valuation", "目标总价"), body: t("Target prices by registrar", "按注册商汇总目标价"), screen: screens.valuation },
      { icon: "clock", title: t("Renewals", "续费"), body: t("Expiry across every account", "跨账户查看到期"), screen: screens.renewals },
      { icon: "diff", title: t("Conflicts", "冲突"), body: t("Local value against platform", "设定值与平台值对照"), screen: screens.conflicts },
    ],
  },
  inspector: {
    title: t("What a record holds, and what syncs", "本地记录与云端副本对照"),
    lead: t("Full records stay in the local encrypted database; the cloud receives an allowlisted subset.", "完整记录保存在本机加密数据库，云端仅接收白名单精简字段。"),
    panes: [
      {
        title: t("Local record", "本机记录"),
        file: "SQLCipher · domain_assets",
        lines: [
          { k: v("domain"), v: v("northpier.example") },
          { k: v("registrar_connection"), v: v("spaceship / personal") },
          { k: v("expires_at"), v: v("2027-04-18") },
          { k: v("target_price"), v: v("USD 4,800.00") },
          { k: v("notes"), v: t("Bought at auction, hold until Q3", "拍卖购入，持有至第三季度") },
        ],
      },
      {
        title: t("Cloud replica", "云端副本"),
        file: t("Allowlisted fields only", "仅白名单字段"),
        lines: [
          { k: v("domain"), v: v("northpier.example") },
          { k: v("target_price"), v: v("USD 4,800.00") },
          { k: v("notes"), v: t("Bought at auction, hold until Q3", "拍卖购入，持有至第三季度") },
          { k: v("expires_at"), v: t("local only (not sent)", "仅存本机（不发送）") },
          { k: v("credential"), v: t("not sent", "不发送") },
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
          "No. CSV import is excluded from V1. Domains arrive from connected registrars, by manual entry, or by importing a [portable backup](guides/portable-backup-recovery).",
          "不支持。V1 不包含 CSV 导入；域名来自已连接注册商、手动添加，或通过[便携备份](guides/portable-backup-recovery)导入。",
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
        q: t("How many domains fit in the ledger?", "台账可管理多少域名？"),
        a: t(
          "Designed around real portfolios of hundreds to thousands of domains, with zero per-domain surcharge.",
          "围绕数百至数千个域名的真实米表设计，不按域名数量加价。",
        ),
      },
      {
        q: t("What happens after a domain sells?", "售出域名如何处理？"),
        a: t(
          "After refresh flags the domain as missing from inventory, target review workflows surface active listings for manual delist approval.",
          "刷新标出域名离开资产库后，目标核查流程会将仍在售挂售列入清单，待人工批准后再下架。",
        ),
      },
    ],
  },
};
