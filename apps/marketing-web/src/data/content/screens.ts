import { t, v, type Source } from "../localize";
import type { AppScreen } from "../types";

/**
 * Sample desktop screens, shared by the home stage and the product workbenches. Names use the reserved
 * `.example` TLD and all amounts are illustrative; valuations are user-set target prices, never an
 * appraisal. Chinese screen copy stays pronoun-free per brand/README.md.
 */
export const screens = {
  ledger: {
    title: t("Domains", "资产库"),
    nav: "domains",
    action: t("Refresh all", "全部刷新"),
    kpis: [
      { label: t("Domains", "域名"), value: v("312"), note: t("6 platforms", "6 个平台") },
      { label: t("Target value", "目标总价"), value: v("$486,200"), note: t("Set manually", "手动设定"), tone: "value" },
      { label: t("Listed", "已挂售"), value: v("184"), note: t("59% of inventory", "占资产 59%") },
      { label: t("Expiring in 30 days", "30 天内到期"), value: v("9"), note: t("2 without auto-renew", "2 个未开自动续费") },
    ],
    panel: {
      kind: "table",
      title: t("All domains", "全部域名"),
      columns: [
        { label: t("Domain", "域名") },
        { label: t("Registrar", "注册商") },
        { label: t("Expires", "到期"), optional: true },
        { label: t("Status", "状态") },
        { label: t("Target", "目标价"), align: "end" },
      ],
      rows: [
        [v("northpier.example"), v("Spaceship"), v("2027-04-18"), { t: t("Listed", "已挂售"), tone: "success", pill: true }, { t: v("$4,800"), tone: "value" }],
        [v("ledgerly.example"), v("GoDaddy"), v("2027-09-02"), { t: t("Listed", "已挂售"), tone: "success", pill: true }, { t: v("$12,500"), tone: "value" }],
        [v("mintyard.example"), t("eName", "易名"), v("2027-01-11"), { t: t("Expiring", "即将到期"), tone: "warning", pill: true }, { t: v("$2,100"), tone: "value" }],
        [v("quaybook.example"), v("Cloudflare"), v("2028-02-27"), { t: t("Held", "持有"), pill: true }, { t: v("$6,400"), tone: "value" }],
        [v("orbitdesk.example"), t("Alibaba Cloud", "阿里云"), v("2027-11-30"), { t: t("Listed", "已挂售"), tone: "success", pill: true }, { t: v("$3,250"), tone: "value" }],
      ],
    },
  },
  valuation: {
    title: t("Target value by registrar", "按注册商查看目标总价"),
    nav: "domains",
    kpis: [
      { label: t("Target value", "目标总价"), value: v("$486,200"), tone: "value", note: t("312 domains", "312 个域名") },
      { label: t("With target price", "已设目标价"), value: v("284"), note: t("91% of inventory", "占资产 91%") },
      { label: t("Median target", "目标价中位数"), value: v("$1,150") },
      { label: t("Without a price", "未定价"), value: v("28"), note: t("Needs review", "待补充") },
    ],
    panel: {
      kind: "bars",
      title: t("Target value held at each registrar", "各注册商持有的目标总价"),
      rows: [
        { label: v("Spaceship"), value: v("$168,400"), share: 100, tone: "value" },
        { label: v("GoDaddy"), value: v("$121,900"), share: 72, tone: "value" },
        { label: t("Alibaba Cloud", "阿里云"), value: v("$84,300"), share: 50, tone: "value" },
        { label: v("Cloudflare"), value: v("$66,100"), share: 39, tone: "value" },
        { label: t("eName", "易名"), value: v("$45,500"), share: 27, tone: "value" },
      ],
    },
    aside: {
      kind: "facts",
      title: t("How values are set", "估值来源"),
      rows: [
        { k: t("Target price", "目标价"), v: t("Owner-entered", "自行录入") },
        { k: t("Marketplace ask", "市场标价"), v: t("Observed", "观察所得") },
        { k: t("Appraisal", "自动评估"), v: t("Not offered", "不提供") },
      ],
    },
  },
  renewals: {
    title: t("Renewals", "续费"),
    nav: "renewals",
    kpis: [
      { label: t("Next 30 days", "未来 30 天"), value: v("9") },
      { label: t("Next 90 days", "未来 90 天"), value: v("31") },
      { label: t("Auto-renew off", "未开自动续费"), value: v("14"), note: t("At the registrar", "注册商侧设置") },
      { label: t("Listed and expiring", "已挂售且将到期"), value: v("5") },
    ],
    panel: {
      kind: "table",
      title: t("Earliest first", "按到期先后"),
      columns: [
        { label: t("Domain", "域名") },
        { label: t("Registrar", "注册商") },
        { label: t("Expires", "到期") },
        { label: t("Auto-renew", "自动续费"), align: "end" },
      ],
      rows: [
        [v("mintyard.example"), t("eName", "易名"), { t: v("2027-01-11"), tone: "warning" }, t("Off", "关闭")],
        [v("flintline.example"), v("Namecheap"), { t: v("2027-01-14"), tone: "warning" }, t("On", "开启")],
        [v("harborlane.example"), v("GoDaddy"), v("2027-01-22"), t("On", "开启")],
        [v("birchwell.example"), v("Porkbun"), v("2027-01-25"), t("Off", "关闭")],
        [v("atlasform.example"), v("Spaceship"), v("2027-02-03"), t("On", "开启")],
      ],
    },
  },
  conflicts: {
    title: t("Conflicts", "冲突中心"),
    nav: "conflicts",
    kpis: [
      { label: t("Open", "待处理"), value: v("3") },
      { label: t("Price differs", "价格不一致"), value: v("1") },
      { label: t("DNS differs", "DNS 不一致"), value: v("1") },
      { label: t("Missing at registrar", "注册商侧缺失"), value: v("1") },
    ],
    panel: {
      kind: "table",
      title: t("Local setting against observed value", "本地设定与实际观察"),
      columns: [
        { label: t("Domain", "域名") },
        { label: t("Field", "字段") },
        { label: t("Local", "设定值") },
        { label: t("Observed", "观察值"), align: "end" },
      ],
      rows: [
        [v("northpier.example"), t("Sedo price", "Sedo 价格"), v("EUR 4,450"), { t: v("EUR 3,900"), tone: "warning" }],
        [v("quaybook.example"), t("DNS zone", "解析区"), v("Cloudflare"), { t: v("Spaceship"), tone: "warning" }],
        [v("orbitdesk.example"), t("Inventory", "资产归属"), t("Held", "持有"), { t: t("Not found", "未找到"), tone: "danger" }],
      ],
      foot: t("Nothing is overwritten until one side is selected.", "选定一方前，不会覆盖任何记录。"),
    },
  },
  sales: {
    title: t("Sales", "销售管理"),
    nav: "sales",
    action: t("Edit prices", "批量改价"),
    kpis: [
      { label: t("Active listings", "在售挂售"), value: v("421"), note: t("184 domains", "184 个域名") },
      { label: t("In review", "审核中"), value: v("17"), tone: "system" },
      { label: t("Price drift", "价格偏离"), value: v("6"), note: t("Differs from target", "与目标价不同") },
      { label: t("Review delist", "待核查下架"), value: v("3") },
    ],
    panel: {
      kind: "table",
      title: t("Listings by domain", "按域名查看挂售"),
      columns: [
        { label: t("Domain", "域名") },
        { label: v("Afternic"), align: "end" },
        { label: v("SellerHub"), align: "end" },
        { label: v("Sedo"), align: "end", optional: true },
        { label: t("eName", "易名"), align: "end", optional: true },
      ],
      rows: [
        [v("northpier.example"), { t: v("$4,800"), tone: "value" }, { t: v("$4,799"), tone: "value" }, { t: v("€4,450"), tone: "value" }, v("·")],
        [v("ledgerly.example"), { t: v("$12,500"), tone: "value" }, { t: t("Review", "审核中"), tone: "system" }, v("·"), v("·")],
        [v("mintyard.example"), { t: v("$2,100"), tone: "value" }, v("·"), { t: v("€1,950"), tone: "value" }, { t: v("¥14,800"), tone: "value" }],
        [v("orbitdesk.example"), { t: v("$3,250"), tone: "value" }, { t: v("$3,249"), tone: "value" }, v("·"), v("·")],
        [v("harborlane.example"), { t: t("Review", "审核中"), tone: "system" }, { t: v("$899"), tone: "value" }, { t: v("€840"), tone: "value" }, v("·")],
      ],
    },
  },
  reprice: {
    title: t("Reprice preview", "改价预览"),
    nav: "sales",
    action: t("Submit 38 changes", "提交 38 项修改"),
    kpis: [
      { label: t("Price changes", "价格变更"), value: v("38") },
      { label: t("Venues", "市场"), value: v("4") },
      { label: t("Currencies", "币种"), value: v("3") },
      { label: t("Rejected", "已拒绝"), value: v("2"), note: t("Cents not allowed", "不支持小数") },
    ],
    panel: {
      kind: "diff",
      title: t("Every write, before it happens", "写入前逐项预览"),
      rows: [
        { target: v("northpier.example"), field: v("Afternic BIN"), before: v("$4,500"), after: v("$4,800"), risk: "routine" },
        { target: v("northpier.example"), field: v("Sedo"), before: v("€4,200"), after: v("€4,450"), risk: "routine" },
        { target: v("mintyard.example"), field: t("eName", "易名"), before: v("¥12,800"), after: v("¥14,800"), risk: "routine" },
        { target: v("ledgerly.example"), field: t("Afternic floor", "Afternic 底价"), before: v("$9,000"), after: v("$6,000"), risk: "attention" },
      ],
    },
  },
  ownership: {
    title: t("Ownership checks", "所有权验证"),
    nav: "dns",
    action: t("Write 17 records", "写入 17 条记录"),
    kpis: [
      { label: t("Waiting for TXT", "等待 TXT"), value: v("17") },
      { label: t("Visible in DNS", "DNS 已可见"), value: v("12"), tone: "system" },
      { label: t("Accepted by venue", "市场已通过"), value: v("9") },
      { label: t("Manual action", "待人工处理"), value: v("1") },
    ],
    panel: {
      kind: "steps",
      title: v("harborlane.example · Spaceship SellerHub"),
      rows: [
        { label: t("Read verification records from SellerHub API", "通过 SellerHub API 读取验证记录"), meta: v("spaceship-verify=8f3c21"), state: "done" },
        { label: t("Add one TXT record", "追加一条 TXT 记录"), meta: t("MX, SPF, DKIM and DMARC unchanged", "保留 MX、SPF、DKIM 与 DMARC"), state: "done" },
        { label: t("See it in public DNS", "在公共 DNS 中可见"), meta: v("DoH 2 / 2"), state: "active" },
        { label: t("Read account verification state", "读取账户侧验证状态"), meta: t("Account view, not a public page", "以账户视图为准"), state: "waiting" },
      ],
    },
  },
  delist: {
    title: t("Delist review queue", "待核查下架清单"),
    nav: "sales",
    action: t("Preview 2 delistings", "预览 2 条下架"),
    kpis: [
      { label: t("To review", "待核查"), value: v("3") },
      { label: t("Left inventory", "已离开资产库"), value: v("1") },
      { label: t("Duplicates", "重复挂售"), value: v("1") },
      { label: t("Removed this month", "本月已下架"), value: v("11") },
    ],
    panel: {
      kind: "table",
      title: t("Target workflow: manual review, never auto-delisted", "目标流程：人工核查，绝不自动下架"),
      columns: [
        { label: t("Domain", "域名") },
        { label: t("Reason", "原因") },
        { label: t("Still listed at", "仍在售市场"), align: "end" },
      ],
      rows: [
        [v("orbitdesk.example"), t("Not in inventory", "不在资产库"), v("Sedo")],
        [v("orbitdesk.example"), t("Not in inventory", "不在资产库"), v("SellerHub")],
        [v("ledgerly.example"), t("Listed twice", "重复挂售"), v("Afternic")],
      ],
    },
  },
  dns: {
    title: t("DNS providers", "DNS 服务商"),
    nav: "dns",
    action: t("Switch 12 domains", "切换 12 个域名"),
    kpis: [
      { label: t("Zones verified", "已验证解析区"), value: v("287"), tone: "system" },
      { label: t("Former zones kept", "保留的历史区"), value: v("23") },
      { label: t("In conflict", "存在冲突"), value: v("1") },
      { label: t("Switches running", "切换进行中"), value: v("12") },
    ],
    panel: {
      kind: "steps",
      title: v("quaybook.example · Spaceship → Cloudflare"),
      rows: [
        { label: t("Create the target zone", "创建目标解析区"), meta: v("Cloudflare"), state: "done" },
        { label: t("Import observed records", "导入已观察记录"), meta: t("14 records, NS and SOA skipped", "14 条记录，跳过 NS 与 SOA"), state: "done" },
        { label: t("Change nameservers at the registrar", "在注册商变更 Nameserver"), meta: t("Confirmed 13:41", "13:41 已确认"), state: "done" },
        { label: t("Confirm delegation in public DNS", "公共 DNS 确认委派"), meta: t("Checked every 65 s", "每 65 秒核查一次"), state: "active" },
      ],
    },
    aside: {
      kind: "facts",
      title: t("Email records", "邮件记录"),
      rows: [
        { k: v("MX"), v: { t: t("Copied", "已复制"), tone: "success" } },
        { k: v("SPF"), v: { t: t("Copied", "已复制"), tone: "success" } },
        { k: v("DKIM"), v: { t: t("Copied", "已复制"), tone: "success" } },
        { k: v("DMARC"), v: { t: t("Copied", "已复制"), tone: "success" } },
      ],
    },
  },
  batch: {
    title: t("Batch preview", "批量预览"),
    nav: "batch",
    action: t("Submit 829, skip 3", "提交 829 项，跳过 3 项"),
    kpis: [
      { label: t("Changes", "变更"), value: v("832") },
      { label: t("Routine", "常规"), value: v("812") },
      { label: t("Attention", "需留意"), value: v("17") },
      { label: t("High risk", "高风险"), value: v("3"), tone: "danger" },
    ],
    panel: {
      kind: "diff",
      title: t("Grouped by risk, highest first", "按风险分组，高风险在前"),
      rows: [
        { target: v("quaybook.example"), field: v("Nameserver"), before: v("ns1.spaceship"), after: v("ns.cloudflare"), risk: "high" },
        { target: v("harborlane.example"), field: v("TXT"), before: v("-"), after: v("spaceship-verify"), risk: "attention" },
        { target: v("northpier.example"), field: v("Afternic BIN"), before: v("$4,500"), after: v("$4,800"), risk: "routine" },
        { target: v("mintyard.example"), field: t("eName", "易名"), before: v("¥12,800"), after: v("¥14,800"), risk: "routine" },
      ],
    },
  },
  running: {
    title: t("Batch 2027-0314", "批次 2027-0314"),
    nav: "batch",
    kpis: [
      { label: t("Done", "完成"), value: v("806"), tone: "system" },
      { label: t("Running", "执行中"), value: v("21") },
      { label: t("Can retry", "可重试"), value: v("1") },
      { label: t("Manual action", "待人工处理"), value: v("1") },
    ],
    panel: {
      kind: "steps",
      title: t("Steps for harborlane.example", "harborlane.example 的步骤"),
      rows: [
        { label: t("Publish to SellerHub", "上架到 SellerHub"), meta: t("Read back and matched", "回读一致"), state: "done" },
        { label: t("Add TXT record", "新增 TXT 记录"), meta: t("Read back and matched", "回读一致"), state: "done" },
        { label: t("Change nameservers", "变更 Nameserver"), meta: t("No API at this registrar", "该注册商无 API"), state: "manual" },
        { label: t("Check ownership status", "核查所有权状态"), meta: t("Unlocks after the step above", "上一步完成后解锁"), state: "waiting" },
      ],
    },
    aside: {
      kind: "facts",
      title: t("If the app closes", "关闭应用时"),
      rows: [
        { k: t("Progress", "进度"), v: t("Kept locally", "保存在本机") },
        { k: t("On reopen", "重新打开"), v: t("Read, then resume", "先核对再续跑") },
      ],
    },
  },
  manualTasks: {
    title: t("Manual tasks", "人工任务"),
    nav: "tasks",
    kpis: [
      { label: t("Waiting", "待处理"), value: v("4") },
      { label: t("Ready to recheck", "可重新检查"), value: v("1") },
      { label: t("Steps blocked", "受阻塞步骤"), value: v("6") },
      { label: t("Closed this week", "本周完成"), value: v("13") },
    ],
    panel: {
      kind: "table",
      title: t("Each task names what it unlocks", "每项任务标明解锁条件"),
      columns: [
        { label: t("Task", "任务") },
        { label: t("Where", "位置") },
        { label: t("Unlocks", "解锁"), align: "end" },
      ],
      rows: [
        [t("Change nameservers", "变更 Nameserver"), v("Cloudflare"), t("DNS switch", "DNS 切换")],
        [t("Accept seller terms", "接受卖家条款"), v("Afternic"), t("3 listings", "3 条挂售")],
        [t("Renew sign-in session", "重新登录会话"), t("eName", "易名"), t("2 price changes", "2 项改价")],
      ],
    },
  },
  history: {
    title: t("History", "操作历史"),
    nav: "history",
    kpis: [
      { label: t("Operations today", "今日操作"), value: v("836") },
      { label: t("Confirmed by read-back", "回读已确认"), value: v("831"), tone: "system" },
      { label: t("Reconciled", "对账后确认"), value: v("4"), note: t("Result was unknown", "曾结果未知") },
      { label: t("Failed", "失败"), value: v("1") },
    ],
    panel: {
      kind: "table",
      title: t("Latest operations", "最近操作"),
      columns: [
        { label: t("Operation", "操作") },
        { label: t("Domain", "域名"), optional: true },
        { label: t("Venue", "平台") },
        { label: t("Result", "结果"), align: "end" },
      ],
      rows: [
        [t("Reprice", "改价"), v("northpier.example"), v("Afternic"), { t: t("Confirmed", "已确认"), tone: "success" }],
        [t("Add TXT", "新增 TXT"), v("harborlane.example"), v("GoDaddy"), { t: t("Confirmed", "已确认"), tone: "success" }],
        [t("Publish", "上架"), v("ledgerly.example"), v("SellerHub"), { t: t("Reconciled", "对账后确认"), tone: "system" }],
        [t("Delist", "下架"), v("orbitdesk.example"), v("Sedo"), { t: t("Failed, can retry", "失败，可重试"), tone: "danger" }],
      ],
    },
  },
} as const satisfies Record<string, Source<AppScreen>>;
