import { COMMERCIAL } from "../commercial";
import { t, v, type Source } from "../localize";
import type { CompareColumn, CompareGroup, FaqItem, PageMeta } from "../types";

export interface CompareContent {
  meta: PageMeta;
  title: string;
  lead: string;
  caption: string;
  columns: CompareColumn[];
  groups: CompareGroup[];
  fit: { title: string; items: { title: string; body: string }[] };
  faq: { title: string; items: FaqItem[] };
  cta: { title: string; body: string };
}

const yes = (text: Source<string> = v("")) => ({ state: "yes", t: text }) as const;
const no = (text: Source<string> = v("")) => ({ state: "no", t: text }) as const;
const partial = (text: Source<string>) => ({ state: "partial", t: text }) as const;

export const compare: Source<CompareContent> = {
  meta: {
    title: t("Local-first vs SaaS, spreadsheets and scripts", "本地优先、云端托管、表格还是脚本"),
    description: t(
      "Four ways to manage many domains, compared on where keys live, how changes are verified and what each costs.",
      "对比管理大量域名的四种方案：平台密钥存放在哪里、批量变更如何核实，以及各自的时间与资金成本。",
    ),
  },
  title: t("Four ways to run many domains", "管理大量域名的四种方式"),
  lead: t(
    "Each of these works for someone. The table compares approaches, not named products, and includes what GoodDealer does not do.",
    "每种方式各有适用场景。本表对比方式而非点名竞品，并如实列出 GoodDealer 不做的事。",
  ),
  caption: t("Comparison of four ways to manage domains", "四种域名管理方式对比"),
  columns: [
    { label: v("GoodDealer"), sub: t("Local-first terminal", "本地优先终端"), highlight: true },
    { label: t("Cloud-custody tools", "云端托管工具"), sub: t("Keys held by a service", "密钥由服务方保管") },
    { label: t("Spreadsheets and tabs", "表格与浏览器标签页"), sub: t("Everything by hand", "全部手动") },
    { label: t("Unverified scripts", "未经核实的脚本"), sub: t("Self-written or downloaded", "自写或下载") },
  ],
  groups: [
    {
      title: t("Keys and data", "密钥与数据"),
      rows: [
        { label: t("Where platform keys live", "平台密钥存放位置"), cells: [yes(t("OS secret store (+ encrypted backup)", "系统密钥库（可加密写入备份）")), partial(t("The provider's servers", "服务方服务器")), yes(t("Browser logins only", "仅限浏览器登录")), partial(t("Often a plain text file", "常为明文文件"))] },
        { label: t("Keys survive a vendor breach", "服务方被入侵时密钥仍安全"), cells: [yes(t("Cloud holds none", "云端无任何密钥")), no(t("May be exposed", "可能随之泄露")), yes(t("No vendor involved", "不涉及服务方")), yes(t("No vendor involved", "不涉及服务方"))] },
        { label: t("Works from any browser", "任意浏览器可用"), cells: [no(t("Desktop app only", "仅桌面应用")), yes(), yes(), no()] },
      ],
    },
    {
      title: t("Making changes", "执行变更"),
      rows: [
        { label: t("Preview before writing", "写入前预览"), cells: [yes(t("Every batch, field by field", "每个批次逐字段列出")), partial(t("Varies", "视产品而定")), no(), partial(t("If scripted", "视脚本而定"))] },
        { label: t("Reads the result back", "回读核实结果"), cells: [yes(), partial(t("Varies", "视产品而定")), partial(t("Manual check", "需手动检查")), no(t("Rarely", "很少"))] },
        { label: t("Resumes after interruption", "中断后续作"), cells: [yes(t("Reconciles each platform first", "先核对各平台状态")), yes(), no(), no(t("Starts over", "重新开始"))] },
        { label: t("Runs while computer is off", "电脑关机时运行"), hint: t("Local-first trade-off", "本地优先的取舍"), cells: [no(t("Pauses until reopened", "暂停至重新打开")), yes(), no(), partial(t("Requires a server", "需自备服务器"))] },
      ],
    },
    {
      title: t("DNS and email", "DNS 与邮件"),
      rows: [
        { label: t("Preserves SPF, DKIM and DMARC", "保留 SPF、DKIM 与 DMARC"), cells: [yes(t("Adds records, replaces none", "只追加，不替换")), partial(t("Varies", "视产品而定")), partial(t("Manual accuracy", "取决于是否手误")), partial(t("Depends on API call", "取决于调用方式"))] },
        { label: t("Moves DNS in safe order", "按安全顺序迁移 DNS"), cells: [yes(t("Nameservers go last", "Nameserver 最后变更")), partial(t("Varies", "视产品而定")), partial(t("Manual sequence", "靠人工记忆顺序")), no()] },
      ],
    },
    {
      title: t("Cost and commitment", "费用与投入"),
      rows: [
        { label: t("Price", "价格"), cells: [{ state: "text", t: t(`${COMMERCIAL.plans.monthly.display}/mo, ${COMMERCIAL.plans.annual.display}/yr, or ${COMMERCIAL.plans["ten-year"].display}/10 yrs (planned)`, `计划价 ${COMMERCIAL.plans.monthly.display}/月、${COMMERCIAL.plans.annual.display}/年或 ${COMMERCIAL.plans["ten-year"].display}/10 年`) }, { state: "text", t: t("Often per domain", "多按域名数量计费") }, { state: "text", t: t("Hours spent", "人力时间成本") }, { state: "text", t: t("Hours and upkeep", "时间与维护成本") }] },
        { label: t("Available today", "立即可用"), cells: [no(t("Pre-release", "预发布阶段")), yes(), yes(), yes()] },
      ],
    },
  ],
  fit: {
    title: t("When another approach fits better", "哪些情况更适合其他方案"),
    items: [
      { title: t("A handful of domains", "域名数量较少"), body: t("A spreadsheet is enough. Batch tools pay off when the same edit repeats dozens of times.", "表格即可胜任；重复操作达到几十次时，批量工具优势才明显。") },
      { title: t("Team access required", "需要多人协作"), body: t(`GoodDealer is built for one investor with up to ${COMMERCIAL.maxBoundDevices} computers. V1 has no seats, roles or invitations.`, `GoodDealer 面向单人使用，最多绑定 ${COMMERCIAL.maxBoundDevices} 台电脑；首个版本不含席位、角色或邀请。`) },
      { title: t("Overnight server execution", "需要全天托管运行"), body: t("Local jobs pause on sleep. Hosted tools run continuously, in exchange for holding account keys.", "本地任务随休眠暂停；托管工具可持续运行，代价是由服务方保管密钥。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why not name competing products?", "为什么不点名竞品？"), a: t("Features change quickly and static tables drift. Architectural trade-offs stay durable.", "竞品功能变化快，静态对比容易失真；不同架构之间的取舍则相对稳定。") },
      { q: t("Can data move from a spreadsheet?", "能从表格迁移吗？"), a: t("Connect registrars and the list populates automatically. CSV import is excluded from V1, so notes and target prices are entered in-app.", "连接注册商后清单会自动生成。V1 不包含 CSV 导入，备注与目标价在应用内录入。") },
    ],
  },
  cta: {
    title: t("See where the launch stands", "了解目前的上线进度"),
    body: t("The download page lists what is finished and what is left before launch.", "下载页列出了已完成的工作与上线前的剩余事项。"),
  },
};
