import { COMMERCIAL } from "../commercial";
import { t, v, type Source } from "../localize";
import type { CompareColumn, CompareGroup, FaqItem, IconCopy, PageMeta, SectionCopy } from "../types";

export interface PricingContent {
  meta: PageMeta;
  title: string;
  lead: string;
  legal: string;
  flatCompare: SectionCopy & {
    caption: string;
    columns: string[];
    rows: string[][];
  };
  continuity: SectionCopy & { items: IconCopy[] };
  matrix: SectionCopy & {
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
  flatCompare: {
    title: t("Does a bigger portfolio cost more?", "域名多了，会涨价吗？"),
    lead: t(
      "No. The price is the same for 50 domains and for 1,000, with no tiers and no charge per domain.",
      "不会。50 个域名与 1,000 个域名同价，没有分级，也不按域名收费。",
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
    title: t("What if GoodDealer ever stops?", "万一 GoodDealer 停止运营呢？"),
    lead: t(
      "It is run by one person, not a venture-backed company. Three things worth knowing before paying for ten years.",
      "GoodDealer 由个人独立运营。预付十年之前，有三件事值得先弄清。",
    ),
    items: [
      { icon: "archive", title: t("Backups open without it", "没有它也能打开备份"), body: t("An encrypted backup needs only its recovery key: no account, no server, no active plan.", "加密备份只需恢复密钥，不需要账号、服务器或有效订阅。") },
      { icon: "doc", title: t("Local data stays readable", "本地数据仍可查看"), body: t("It also does after a plan ends. Exporting the whole workspace is planned for launch and is not finished yet.", "方案到期后也一样。导出整个工作区计划随首发提供，目前尚未完成。") },
      { icon: "globe", title: t("Domains are never at stake", "域名本身不受影响"), body: t("Registrar and DNS accounts belong to their owner. Leaving GoodDealer changes no registration and no live zone.", "注册商与 DNS 账户归持有人所有，停用 GoodDealer 不影响注册，也不影响线上解析。") },
    ],
  },
  matrix: {
    title: t("So what is different?", "那差别在哪里？"),
    lead: t("Only the term and how it is paid. Features, platforms and rights are the same.", "只有期限与付款方式不同，功能、平台与权益完全一致。"),
    caption: t("Entitlements by plan", "各方案权益"),
    columns: [
      { label: t("Monthly", "月付") },
      { label: t("Annual", "年付"), highlight: true },
      { label: t("10-Year Special", "十年期特惠") },
    ],
    groups: [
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
        ],
      },
      {
        title: t("The same in every plan", "所有方案一致"),
        rows: [
          { label: t("Every feature and platform", "全部功能与平台"), cells: all() },
          {
            label: t("Bound computers", "绑定电脑数"),
            hint: t("One works, one stands by", "一台执行，一台待命"),
            cells: same(v(String(COMMERCIAL.maxBoundDevices))),
          },
          { label: t("Charge per domain", "按域名附加费"), cells: same(v(COMMERCIAL.extraSeatPrice)) },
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
            label: t("Open an existing backup offline", "离线打开既有备份"),
            cells: all(),
          },
          {
            label: t("Export workspace data", "导出工作区数据"),
            hint: t("Planned for launch, not finished yet", "计划随首发提供，尚未完成"),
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
          "No. Checkout opens with the first public release. The [download page](download) lists what is left before launch.",
          "暂不可以。结账随首个公开版本开放，剩余事项见[下载页](download)。",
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
          "The term ends and the app becomes read-only. Nothing renews or charges automatically. A new term can be purchased if desired.",
          "期限结束后应用转为只读，不会自动续费或扣款。如需继续使用，可另行购买新期限。",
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
