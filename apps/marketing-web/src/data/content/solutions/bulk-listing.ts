import { t, v, type Source } from "../../localize";
import { screens } from "../screens";
import type { SolutionContent } from "./index";

export const bulkListing: Source<SolutionContent> = {
  meta: {
    title: t("Playbook: Bulk List Domains Across Venues", "实战流程：百个域名跨市场批量挂售"),
    description: t(
      "Investor workflow to filter inventory, check venue price steps, list on Afternic, SellerHub and Sedo, verify TXT ownership, and review stale offers.",
      "面向域名投资人的跨市场批量挂售流程：筛选库存、校验价格粒度、同步挂售至 Afternic/SellerHub/Sedo、追加 TXT 验证与售出防漏下架核查。",
    ),
  },
  emblem: "venues",
  title: t("Batch-list a hundred domains in one review", "百个域名跨平台批量挂售"),
  lead: t(
    "A repeatable playbook for moving newly acquired domains onto multiple venues while keeping currencies, price rules and verification records aligned.",
    "面向新收域名的标准化挂售流程：一次选择、分市场核对币种与价格粒度，并在同一批次完成验证记录追加。",
  ),
  strip: [
    { term: t("One selection", "一次选择"), detail: t("Many domains, several venues", "多域名并行多市场") },
    { term: t("Prices validated", "价格先行校验"), detail: t("Against each venue's step rule", "按各市场粒度拒收小数") },
    { term: t("Ownership included", "包含所有权验证"), detail: t("SellerHub TXT queued in batch", "SellerHub TXT 同批写入") },
    { term: t("Stale offers flagged", "防漏下架核查"), detail: t("Manual approval before removal", "目标流程经人工批准再下架") },
  ],
  steps: {
    title: t("How the playbook runs", "批量挂售实战步骤"),
    items: [
      { icon: "ledger", title: t("Filter inventory ready to sell", "筛选待挂售资产"), body: t("Filter by registrar, tag or missing listings, then pick the batch.", "按注册商、标签或未挂售状态筛选，选定目标批次。"), panel: screens.ledger.panel },
      { icon: "tag", title: t("Assign prices per venue currency", "按市场币种设定价格"), body: t("Reuse target prices in USD, or set dedicated EUR and CNY prices per venue.", "沿用美元目标价，或为欧元、人民币市场单独定价。"), panel: screens.reprice.panel },
      { icon: "check", title: t("Approve once with exact counts", "看清精确数量后批准"), body: t("The preview counts listings, TXT additions and any rejected decimals before sending.", "预览列出挂售数、TXT 新增数与被拒收的小数价格。"), panel: { kind: "facts", title: t("Ready to submit", "准备提交"), rows: [{ k: t("Listings", "挂售"), v: v("248") }, { k: t("TXT records", "TXT 记录"), v: { t: v("17"), tone: "warning" } }, { k: t("Rejected prices", "拒收价格"), v: { t: v("2"), tone: "danger" } }, { k: t("Venues", "市场"), v: v("3") }] } },
      { icon: "shield", title: t("Track venue ownership checks", "跟进各市场审核状态"), body: t("Each listing keeps its own state: published, pending TXT, or in review.", "每条挂售独立追踪状态：已上线、待 TXT 验证或审核中。"), panel: screens.ownership.panel },
      { icon: "minus", title: t("Review leftovers after a sale", "售出后核查遗留挂售"), body: t("Target workflow surfaces remaining offers for domains missing from inventory.", "目标流程在刷新后列出已离开库存但仍在售的挂售供人工确认。"), panel: screens.delist.panel },
    ],
  },
  diagram: {
    title: t("What gets written, and where", "写入去向与确认机制"),
    nodes: {
      left: { title: t("Selected batch", "选定批次"), caption: t("100 domains, 3 venues", "100 个域名，3 个市场"), rows: [{ k: t("Listings", "挂售"), v: v("248") }, { k: t("Skipped", "跳过"), v: v("52") }] },
      center: { title: t("Local engine", "本机引擎"), caption: t("One step per listing", "每条挂售独立成步") },
      right: { title: t("Marketplaces and DNS", "市场与 DNS"), caption: t("Confirmed separately", "各自回读确认"), rows: [{ k: t("Listed", "已挂售"), v: { t: v("231"), tone: "success" } }, { k: t("In review", "审核中"), v: { t: v("17"), tone: "system" } }] },
      forward: t("Listings and additive TXT records", "挂售与追加 TXT 记录"),
      back: t("Live state from accounts", "来自各账户视图的状态"),
    },
  },
  cards: {
    title: t("Details preventing double work", "避免返工的关键细节"),
    items: [
      { visual: "sync", title: t("Currencies stay apart", "币种互不影响"), body: t("A euro price at Sedo never drifts with a dollar edit at Afternic.", "Sedo 欧元定价不会因 Afternic 美元改价而变动。") },
      { visual: "venues", title: t("Reviews stay visible", "审核状态一目了然"), body: t("Listed, in review and draft appear as distinct states in the same table.", "已挂售、审核中与草稿在同一张表分别展示。") },
      { visual: "delist", title: t("Manual approval on removal", "人工确认后再下架"), body: t("Target workflows never delete listings without explicit consent.", "目标流程不会未经确认自动删除任何挂售。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Do all marketplaces verify ownership the same way?", "各市场所有权验证方式相同吗？"), a: t("No. SellerHub exposes verification TXT records via API; Afternic uses website/relist review. See [venue rules](platforms/marketplaces).", "不同。SellerHub 支持 API 读取验证 TXT；Afternic 依赖审核中心。详见[市场规则](platforms/marketplaces)。") },
      { q: t("Can the same domain be listed on every venue?", "同一域名可以同时挂售多个市场吗？"), a: t("Only where marketplace agreements allow non-exclusive listings. GoodDealer cannot detect exclusive contracts.", "取决于各市场非独家条款；GoodDealer 无法识别外部独家协议。") },
    ],
  },
  next: { label: t("Aftermarket sales architecture", "了解交易市场挂售架构"), route: "products/aftermarket" },
};
