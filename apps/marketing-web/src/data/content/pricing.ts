import { COMMERCIAL } from "../commercial";
import { t, v, type Source } from "../localize";
import type { CompareColumn, CompareGroup, FaqItem, IconName, LinkTarget, PageMeta } from "../types";

export interface PricingContent {
  meta: PageMeta;
  title: string;
  lead: string;
  legal: string;
  engines: {
    title: string;
    lead: string;
    price: string;
    items: { icon: IconName; title: string; body: string; link: LinkTarget }[];
  };
  flatCompare: {
    title: string;
    lead: string;
    caption: string;
    columns: string[];
    rows: string[][];
  };
  continuity: {
    eyebrow: string;
    title: string;
    body: string;
    points: string[];
  };
  matrix: {
    eyebrow: string;
    title: string;
    caption: string;
    columns: CompareColumn[];
    groups: CompareGroup[];
  };
  faq: { title: string; items: FaqItem[] };
}

const same = (text: Source<string>) => {
  const cell = { state: "text", t: text } as const;
  return [cell, cell, cell];
};
const all = () => {
  const cell = { state: "yes", t: v("") } as const;
  return [cell, cell, cell];
};

const { monthly, annual, "ten-year": tenYear } = COMMERCIAL.plans;

export const pricing: Source<PricingContent> = {
  meta: {
    title: t("Pricing: one feature set, three terms", "价格：一套功能，三种期限"),
    description: t(
      `GoodDealer costs ${monthly.display} a month, ${annual.display} a year or ${tenYear.display} for a fixed ten-year term. Every plan has the same features. Planned launch prices, tax excluded.`,
      `GoodDealer 每月 ${monthly.display}、每年 ${annual.display}，或以 ${tenYear.display} 预付固定十年期。所有方案功能相同，均为计划首发价，不含税。`,
    ),
  },
  title: t("Same features, choose the term", "功能相同，只选期限"),
  lead: t(
    "One price covers the whole portfolio and every connected platform. A longer term lowers the monthly cost and nothing else.",
    "单一价格覆盖全部域名与所有已连接平台。期限越长，月均越低，其余权益完全一致。",
  ),
  legal: t(
    "Before purchasing, read the [refund policy](refund-policy), the [terms](terms) and the [privacy policy](privacy).",
    "购买前可查阅[退款政策](refund-policy)、[使用条款](terms)与[隐私政策](privacy)。",
  ),
  engines: {
    title: t(`Included core engines, ${COMMERCIAL.extraSeatPrice} add-ons`, `核心引擎全量包含，附加费 ${COMMERCIAL.extraSeatPrice}`),
    lead: t("Nothing here is sold separately.", "以下模块均不单独收费。"),
    price: v(COMMERCIAL.extraSeatPrice),
    items: [
      {
        icon: "ledger",
        title: t("Ledger and sales desk", "资产台账与销售工作台"),
        body: t("Every registrar in one list, with listings and prices across marketplaces.", "全部注册商汇入同一米表，并管理各市场挂售与价格。"),
        link: { label: t("See the ledger", "查看台账"), route: "products/portfolio" },
      },
      {
        icon: "workflow",
        title: t("Batch and DNS engine", "批量与 DNS 引擎"),
        body: t("Preview, approve and resume changes, including DNS provider switches.", "变更可预览、批准与续作，包含 DNS 服务商切换。"),
        link: { label: t("See batch workflows", "查看批量工作流"), route: "products/workflows" },
      },
      {
        icon: "vault",
        title: t("Custody and recovery", "托管与恢复"),
        body: t("Local encrypted storage, a second computer and portable GDBK v3 backups.", "本机加密存储、双设备绑定与便携 GDBK v3 备份。"),
        link: { label: t("See custody", "查看托管"), route: "products/custody" },
      },
    ],
  },
  flatCompare: {
    title: t("Flat rate vs per-domain pricing", "固定费率 vs 按域名计费"),
    lead: t(
      "Growing a portfolio from 50 domains to 1,000 never triggers a tier jump or surprise bill.",
      "域名从 50 个增长至 1,000 个，费用不随数量膨胀。",
    ),
    caption: t("Effective monthly cost by portfolio size", "不同域名规模下的月均成本"),
    columns: [
      t("Portfolio size", "域名规模"),
      t("GoodDealer Annual", "GoodDealer 年付"),
      t("GoodDealer 10-Year", "GoodDealer 十年期"),
      t("Cost per domain / mo (Annual)", "年付单域名月均"),
    ],
    rows: [
      [t("50 domains", "50 个域名"), v(`${annual.monthlyEquivalent}/mo`), v(`${tenYear.monthlyEquivalent}/mo`), v("$0.16")],
      [t("300 domains", "300 个域名"), v(`${annual.monthlyEquivalent}/mo`), v(`${tenYear.monthlyEquivalent}/mo`), v("$0.03")],
      [t("1,000 domains", "1,000 个域名"), v(`${annual.monthlyEquivalent}/mo`), v(`${tenYear.monthlyEquivalent}/mo`), v("$0.01")],
    ],
  },
  continuity: {
    eyebrow: t("Solo-operator continuity guarantee", "个人运营连续性保障"),
    title: t("Prepaid terms stay readable even without GoodDealer Cloud", "即使没有云端，数据与备份仍可独立读取"),
    body: t(
      "GoodDealer is operated by an individual, not a venture-backed company. Before committing to a ten-year term, review the three architectural guarantees that prevent vendor lock-in.",
      "GoodDealer 由个人独立运营。选择十年期方案前，可核对以下三项防锁定架构保障：",
    ),
    points: [
      t("Offline GDBK v3 backups open with the local `.gdkey` file — no account, server or active plan required.", "便携 GDBK v3 备份仅凭本地 `.gdkey` 离线打开，无需账号、服务器或有效订阅。"),
      t("`Commercial Read-Only` preserves local browsing and planned workspace export (`local:export`, pending release qualification) when any plan ends.", "方案到期后进入商业只读状态，保留本地浏览与计划中的工作区导出（`local:export` 待发布验收）。"),
      t("Registrars and DNS providers stay under direct local custody; cancelling GoodDealer never touches a domain registration or live zone.", "注册商与 DNS 解析始终直连本机保管，停用 GoodDealer 不影响任何域名所有权或线上解析。"),
    ],
  },
  matrix: {
    eyebrow: t("Full entitlement breakdown", "完整权益明细"),
    title: t("What each plan includes", "各方案包含的内容"),
    caption: t("Entitlements by plan", "各方案权益"),
    columns: [
      { label: t("Monthly", "月付") },
      { label: t("Annual", "年付"), highlight: true },
      { label: t("10-Year Special", "十年期特惠") },
    ],
    groups: [
      {
        title: t("Capabilities", "功能范围"),
        rows: [
          { label: t("Ledger, valuation and renewals", "台账、估值与续费提醒"), cells: all() },
          { label: t("Marketplace listing and repricing", "交易市场挂售与改价"), cells: all() },
          { label: t("DNS verification and provider switch", "DNS 验证与服务商切换"), cells: all() },
          { label: t("Batch engine with risk levels", "带风险分级的批量引擎"), cells: all() },
          { label: t("Portable encrypted backup (GDBK v3)", "便携加密备份（GDBK v3）"), cells: all() },
          {
            label: t("Bound computers", "绑定电脑数"),
            hint: t("One Active, one Standby", "一台 Active，一台 Standby"),
            cells: same(v(String(COMMERCIAL.maxBoundDevices))),
          },
          { label: t("Charge per domain", "按域名附加费"), cells: same(v(COMMERCIAL.extraSeatPrice)) },
        ],
      },
      {
        title: t("Price and term", "价格与期限"),
        rows: [
          {
            label: t("Total billed", "支付金额"),
            hint: t("US dollars, tax excluded", "美元，不含税"),
            cells: [
              { state: "text", t: v(monthly.display) },
              { state: "text", t: v(annual.display) },
              { state: "text", t: v(tenYear.display) },
            ],
          },
          {
            label: t("Equivalent per month", "折合月均"),
            cells: [
              { state: "text", t: v(monthly.monthlyEquivalent) },
              { state: "text", t: v(annual.monthlyEquivalent) },
              { state: "text", t: v(tenYear.monthlyEquivalent) },
            ],
          },
          {
            label: t("Renews automatically", "自动续费"),
            cells: [
              { state: "yes", t: t("Every month", "每月") },
              { state: "yes", t: t("Every year", "每年") },
              { state: "no", t: t("Never", "不续费") },
            ],
          },
          {
            label: t("Cancel at any time", "随时取消"),
            cells: [
              { state: "yes", t: t("Runs to month end", "可用至当月结束") },
              { state: "yes", t: t("Runs to year end", "可用至当年结束") },
              { state: "text", t: t("Nothing to cancel", "无需取消") },
            ],
          },
          {
            label: t("First-purchase refund", "首次购买退款"),
            hint: t("Once per account", "每个账号一次"),
            cells: same(t(`Full, within ${COMMERCIAL.refundWindowDays} days`, `${COMMERCIAL.refundWindowDays} 天内全额`)),
          },
          { label: t("Card details handled by", "银行卡信息处理方"), cells: same(v("Stripe")) },
        ],
      },
      {
        title: t("When a plan ends", "方案到期之后"),
        rows: [
          { label: t("View local data", "查看本地数据"), cells: all() },
          {
            label: t("Open existing offline GDBK backup", "离线打开既有 GDBK 备份"),
            cells: all(),
          },
          {
            label: t("Export workspace data", "导出工作区数据"),
            hint: t("`local:export` pending release qualification", "`local:export` 待发布资格验收"),
            cells: [
              { state: "partial", t: t("At launch", "首发包含") },
              { state: "partial", t: t("At launch", "首发包含") },
              { state: "partial", t: t("At launch", "首发包含") },
            ],
          },
          {
            label: t("Edit, sync and run platform actions", "编辑、同步与平台操作"),
            cells: [{ state: "no", t: v("") }, { state: "no", t: v("") }, { state: "no", t: v("") }],
          },
        ],
      },
    ],
  },
  faq: {
    title: t("Questions about billing", "付费相关问题"),
    items: [
      {
        q: t("Can payment be made today?", "现在可以付款吗？"),
        a: t(
          "No. Checkout opens with the first public release. The [download page](download) tracks every remaining gate.",
          "暂不可以。结账随首个公开版本开放，剩余门槛见[下载页](download)。",
        ),
      },
      {
        q: t("Is there a free evaluation period?", "付费前有免费体验期吗？"),
        a: t(
          `No. A first purchase can be refunded in full within ${COMMERCIAL.refundWindowDays} days (${COMMERCIAL.refundWindowHours} hours) instead. See the [refund policy](refund-policy).`,
          `没有。首次购买支持 ${COMMERCIAL.refundWindowDays} 天（${COMMERCIAL.refundWindowHours} 小时）内无理由全额退款，详见[退款政策](refund-policy)。`,
        ),
      },
      {
        q: t("What happens after ten years?", "十年期结束之后会怎样？"),
        a: t(
          "The term ends and the app enters Commercial Read-Only. Nothing renews or charges automatically. A new term can be purchased if desired.",
          "期限结束后应用进入商业只读状态，不会自动续费或扣款。如需继续使用，可另行购买新期限。",
        ),
      },
      {
        q: t("Can plans be switched?", "可以更换方案吗？"),
        a: t(
          "Yes, once the current paid term ends. An account holds one plan at a time, so two plans are never billed concurrently.",
          "可以，在当前已付周期结束后切换。每个账号同一时间仅持有一个方案，不会重复扣费。",
        ),
      },
      {
        q: t("Is tax included?", "价格含税吗？"),
        a: t(
          "No. Checkout adds applicable tax for the billing country, and opens only where payment and tax handling are ready.",
          "不含税。结账时按账单所在地计税，且仅在支付与税务准备就绪的地区开放。",
        ),
      },
      {
        q: t("Do discount codes stack?", "优惠码可以叠加吗？"),
        a: t("No. One code applies to one purchase.", "不可以，每次购买仅限使用一个优惠码。"),
      },
    ],
  },
};
