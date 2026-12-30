import type { ArticleSection } from "../article";
import { COMMERCIAL } from "../commercial";
import { t, v, type Source } from "../localize";
import type { PageMeta } from "../types";

export type LegalKey = "privacy" | "terms" | "refund-policy";
export const legalKeys: readonly LegalKey[] = ["privacy", "terms", "refund-policy"];

export interface LegalContent {
  meta: PageMeta;
  title: string;
  lead: string;
  sections: ArticleSection[];
}

export const LEGAL_LAST_CHANGED = "2026-12-26";

export const legalChrome: Source<{ label: string; facts: string[] }> = {
  label: t("Legal documents", "法律文件"),
  facts: [t("Pre-release version", "预发布版本"), t(`Last changed ${LEGAL_LAST_CHANGED}`, `最近修改 ${LEGAL_LAST_CHANGED}`)],
};

// Legal pages intentionally retain formal "您" / "用户" in Simplified Chinese.
const seller = t(
  "GoodDealer is run by an individual. The legal name, country and contact address of that person will be published on this page before checkout opens. Until then nothing can be bought and no contract is formed.",
  "GoodDealer 由个人运营。该运营者的法定姓名、所在国家与联系方式会在开放结账之前公布在本页。在此之前无法购买，不构成任何合同关系。",
);

const { monthly, annual, "ten-year": tenYear } = COMMERCIAL.plans;

export const legal: Record<LegalKey, Source<LegalContent>> = {
  privacy: {
    meta: {
      title: t("Privacy policy", "隐私政策"),
      description: t(
        "What GoodDealer stores on your computer, in user-held GDBK v3 backups, and in its cloud, plus what it never receives.",
        "说明 GoodDealer 在您的电脑、自持 GDBK v3 备份与云端保存哪些数据、从不接收哪些数据，以及导出与删除权利。",
      ),
    },
    title: t("Privacy policy", "隐私政策"),
    lead: t(
      "Most of your data stays on your computer. This page lists the part that does not.",
      "您的大部分数据保存在自己的电脑上，本页说明例外的部分。",
    ),
    sections: [
      {
        id: "in-short",
        title: t("In short", "概要"),
        blocks: [
          {
            kind: "list",
            items: [
              t("Platform keys, passwords and sessions are never uploaded to GoodDealer Cloud.", "平台密钥、密码与会话从不上传至 GoodDealer 云端。"),
              t("Our cloud stores your account, a sanitized copy of allowlisted business fields, and signed audit evidence.", "云端仅保存您的账号、白名单业务字段的脱敏副本及签名审计证据。"),
              t("Card payments are handled by Stripe. We do not see card numbers.", "银行卡付款由 Stripe 处理，我们不接触卡号。"),
              t("This website sets no cookies and loads no analytics.", "本网站不设置 Cookie，也不加载统计分析工具。"),
            ],
          },
        ],
      },
      { id: "who", title: t("Who is responsible", "数据责任方"), blocks: [{ kind: "text", text: seller }] },
      {
        id: "custody",
        title: t("What is stored, and where", "存储内容与位置"),
        blocks: [
          {
            kind: "table",
            caption: t("Data classes and where they are kept", "数据类别与存放位置"),
            minWidth: 680,
            columns: [t("Data", "数据"), t("Kept in", "存放位置"), t("Why", "用途")],
            rows: [
              [t("Email address, password hash, passkeys, devices", "邮箱、密码哈希、通行密钥、设备"), t("Our cloud", "我们的云端"), t("To sign you in and manage your two computers", "用于登录及管理两台绑定电脑")],
              [t("Plan, payment status, refund requests", "方案、付款状态、退款申请"), t("Our cloud and Stripe", "我们的云端与 Stripe"), t("To provide what you paid for", "用于提供您购买的服务")],
              [
                t("Domains, notes, tags, portfolio groups, target prices, Cloudflare DNS summary counts & signed audit evidence", "域名、备注、标签、分组、目标价、Cloudflare DNS 摘要计数与签名审计证据"),
                t("Your computer, with a sanitized allowlisted copy in our cloud", "您的电脑，云端保存脱敏白名单副本"),
                t("To keep your second computer synced and verify device handoffs (no credentials, listing observations, or live task queues)", "用于双设备同步与交接校验（不含凭据、市场挂售观察或运行任务队列）"),
              ],
              [t("Platform account names and IDs", "平台账户名与 ID"), t("Your computer only", "仅在您的电脑"), t("To tell your connections apart", "用于区分不同连接")],
              [
                t("Platform keys and sessions", "平台密钥与会话"),
                t(
                  "Your system's secret store — and, if you keep the credential vault enabled (default on), encrypted inside your own `.gdbk` (GDBK v3) backup file under your `.gdkey`; never in GoodDealer Cloud",
                  "保存在系统密钥库；若在导出 GDBK v3 备份时保留默认开启的凭据保险库选项，亦以 `.gdkey` 加密保存在您自行持有的 `.gdbk` 文件中（从不进入 GoodDealer 云端）",
                ),
                t("To call the platforms you connect and optionally restore them on a new computer", "用于直连您授权的平台，并可选在新电脑上恢复"),
              ],
            ],
          },
        ],
      },
      {
        id: "platforms",
        title: t("When the app contacts your platforms", "应用访问平台时"),
        blocks: [
          {
            kind: "text",
            text: t(
              "Requests go from your computer straight to the registrar, DNS provider or marketplace you connected. Each handles your data under its own privacy policy. GoodDealer does not receive a copy of these requests.",
              "请求从您的电脑直接发送到您连接的注册商、DNS 服务商或交易市场。各平台按其隐私政策处理数据，GoodDealer 不会收到请求副本。",
            ),
          },
          {
            kind: "text",
            text: t(
              "When restoring a GDBK v3 credential vault on a new computer, the native host runs read-only liveness probes directly against each included platform to verify whether keys or sessions are still valid. Short-lived web sessions (such as eName or 22.cn) or IP-bound keys (such as Namecheap) may fail on a new network and require fresh sign-in.",
              "在新电脑恢复 GDBK v3 凭据保险库时，原生层会直接向所含平台发起只读连通性探针以核验凭据有效性。易名、爱名网（22.cn）等短期网页会话或绑定 IPv4 的 Namecheap 密钥可能在新网络下失效，届时需重新授权。",
            ),
          },
          {
            kind: "text",
            text: t(
              "To verify DNS from outside, the app also queries public DNS over HTTPS resolvers for your domain names.",
              "为从外部核实解析结果，应用还会向公共 DNS over HTTPS 解析器查询您的域名。",
            ),
          },
        ],
      },
      {
        id: "providers",
        title: t("Services we rely on", "依赖的第三方服务"),
        blocks: [
          {
            kind: "list",
            items: [
              t("**Stripe** processes payments and refunds.", "**Stripe** 负责处理付款与退款。"),
              t("**Cloudflare** delivers this website. Like any host, it processes your IP address and browser details to answer requests.", "**Cloudflare** 负责分发本网站。与任何托管服务一样，它会处理您的 IP 地址与浏览器信息以响应请求。"),
            ],
          },
          {
            kind: "text",
            text: t(
              "The hosting and email providers of the production service will be added here before sign-up opens.",
              "生产服务所用的托管与邮件服务商会在开放注册之前补充到此处。",
            ),
          },
        ],
      },
      {
        id: "retention",
        title: t("How long we keep it", "保存期限"),
        blocks: [
          {
            kind: "text",
            text: t(
              "Signing out, ending a plan or losing a lease does not delete anything on your computer. You decide when to remove local data.",
              "退出登录、方案到期或失去租约，都不会删除您电脑上的数据。何时删除由您决定。",
            ),
          },
          {
            kind: "text",
            text: t(
              "Exact periods for cloud data, billing records and logs will be stated here before sign-up opens. Tax law may require retaining billing records longer than other records.",
              "云端数据、账单记录与日志的具体保存期限会在开放注册之前公布于此。税法可能要求账单记录保存更久。",
            ),
          },
        ],
      },
      {
        id: "rights",
        title: t("Your choices and rights", "您的选择与权利"),
        blocks: [
          {
            kind: "list",
            items: [
              t(
                "Open existing offline GDBK backups at any time without an account or active plan. Controlled workspace export (`local:export`) under Commercial Read-Only is scheduled to ship with v1.0 once qualified. See the [backup guide](guides/portable-backup-recovery).",
                "可随时离线打开已创建的 GDBK 备份，无需账号或有效方案。商业只读下的受控工作区导出（`local:export`）计划随首个公开版本完成资格验收后交付。方法见[备份指南](guides/portable-backup-recovery)。",
              ),
              t("Ask us for a copy of your cloud data, or to correct or delete it.", "要求我们提供、更正或删除您的云端数据。"),
              t("Complain to the data protection authority where you live.", "向您所在地的数据保护机构投诉。"),
            ],
          },
          {
            kind: "text",
            text: t(
              "Send privacy, access, correction or deletion requests to [hello@gooddealer.com](mailto:hello@gooddealer.com). Full legal entity details will be published here before sign-up opens.",
              "隐私、查阅、更正或删除请求请发送至 [hello@gooddealer.com](mailto:hello@gooddealer.com)。完整运营主体信息会在开放注册前公布于此。",
            ),
          },
        ],
      },
      {
        id: "changes",
        title: t("Changes to this policy", "政策变更"),
        blocks: [
          {
            kind: "text",
            text: t(
              "We will update the date at the top when this text changes. If a change affects how your data is used, account holders will be notified by email before it applies.",
              "内容变更时会更新页首日期。如果变更影响数据用途，会在生效前通过邮件通知账号持有人。",
            ),
          },
        ],
      },
    ],
  },
  terms: {
    meta: {
      title: t("Terms of use", "使用条款"),
      description: t(
        "The rules for GoodDealer plans, devices and platform accounts, what happens when a plan ends, and what you remain responsible for.",
        "GoodDealer 方案、设备与平台账户的规则、方案到期后的处理方式，以及由您承担的责任。",
      ),
    },
    title: t("Terms of use", "使用条款"),
    lead: t(
      "These terms apply to the first public release. We publish them early so you can read them without time pressure.",
      "本条款适用于首个公开版本。提前公布，便于您从容阅读。",
    ),
    sections: [
      { id: "seller", title: t("Who you contract with", "合同对方"), blocks: [{ kind: "text", text: seller }] },
      {
        id: "plans",
        title: t("Plans and payment", "方案与付款"),
        blocks: [
          {
            kind: "table",
            caption: t("Plans", "方案"),
            columns: [t("Plan", "方案"), t("Price", "价格"), t("Renewal", "续费")],
            rows: [
              [t("Monthly", "月付"), v(monthly.display), t("Every month until cancelled", "每月续费，直至取消")],
              [t("Annual", "年付"), v(annual.display), t("Every year until cancelled", "每年续费，直至取消")],
              [t("10-Year Special", "十年期特惠"), v(tenYear.display), t("Never. Fixed ten-year term.", "不续费。期限固定，十年后结束。")],
            ],
          },
          {
            kind: "list",
            items: [
              t("Prices are in US dollars and exclude tax, which is added at checkout.", "价格以美元计，不含税，税费在结账时加收。"),
              t("All plans include the same features.", "所有方案包含相同功能。"),
              t("Payments are processed by Stripe.", "付款由 Stripe 处理。"),
              t("After you cancel, the plan runs to the end of the period you paid for.", "取消后，方案会持续到已付周期结束。"),
              t("The ten-year plan is prepaid. It is not a permanent license.", "十年期方案为预付，并非永久授权。"),
              t("Refunds follow the [refund policy](refund-policy).", "退款适用[退款政策](refund-policy)。"),
            ],
          },
        ],
      },
      {
        id: "devices",
        title: t("Account and devices", "账号与设备"),
        blocks: [
          {
            kind: "text",
            text: t(
              `An account is for one person. You can bind ${COMMERCIAL.maxBoundDevices} computers at a time, and one of them can run actions at any moment. Do not share your account or its recovery files.`,
              `每个账号供一人使用，最多同时绑定 ${COMMERCIAL.maxBoundDevices} 台电脑，任一时刻只有一台可以执行操作。请勿共享账号或恢复文件。`,
            ),
          },
        ],
      },
      {
        id: "after-plan",
        title: t("When a plan ends or an account is locked", "方案到期或账号锁定时"),
        blocks: [
          {
            kind: "table",
            caption: t("Two different states", "两种不同的状态"),
            minWidth: 640,
            columns: [t("State", "状态"), t("Cause", "原因"), t("What you can do", "您可以做什么")],
            rows: [
              [v("Commercial Read-Only"), t("The plan ended, is unpaid, or a refund was accepted", "方案到期、未付款，或退款已受理"), t("View local data, open existing GDBK backups, and use launch-qualified export. No edits, sync or platform actions.", "查看本地数据、打开既有 GDBK 备份并使用发布验收后的导出功能。不能编辑、同步或执行平台操作。")],
              [v("Security Lock"), t("A device was revoked, the account is being recovered, or a check failed", "设备被撤销、账号正在恢复，或检查失败"), t("Sign in again to unlock. Data stays encrypted and is not deleted.", "重新登录后解锁。数据保持加密，不会删除。")],
            ],
          },
        ],
      },
      {
        id: "platform-accounts",
        title: t("Your platform accounts", "您的平台账户"),
        blocks: [
          {
            kind: "list",
            items: [
              t("You must be allowed to use every account and domain you connect.", "您必须有权使用所连接的每个账户与域名。"),
              t("You remain bound by each platform's own terms, fees and limits.", "各平台自身的条款、费用与限制仍对您适用。"),
              t("Platforms can change or withdraw their interfaces. A feature that depends on one may then stop working.", "平台可能更改或停用其接口，依赖该接口的功能可能因此无法使用。"),
              t("GoodDealer is not a registrar, broker, escrow agent or marketplace.", "GoodDealer 不是注册商、经纪人、托管代理或交易市场。"),
            ],
          },
        ],
      },
      {
        id: "responsibility",
        title: t("What you are responsible for", "由您负责的事项"),
        blocks: [
          {
            kind: "list",
            items: [
              t("Check the preview before you approve a batch. An approved change is sent as shown.", "批准批次前请核对预览，已批准的变更会按显示内容发送。"),
              t("Keep your recovery key safe. We cannot replace it.", "妥善保管恢复密钥，我们无法补发。"),
              t("Renew your domains on time. Expiry dates in the app are a reminder, not a renewal service.", "按时续费域名。应用中的到期日仅作提醒，不是续费服务。"),
            ],
          },
        ],
      },
      {
        id: "warranty",
        title: t("Warranty and liability", "保证与责任"),
        blocks: [
          {
            kind: "text",
            text: t(
              "The full warranty and liability terms and the governing law depend on where the seller is based. They will be added with the seller's details before checkout opens. Rights that consumer law gives you will apply in any case.",
              "完整的保证与责任条款以及适用法律取决于销售方所在地，会在开放结账前与销售方信息一同补充。消费者法赋予您的权利在任何情况下均适用。",
            ),
          },
        ],
      },
      {
        id: "terms-changes",
        title: t("Changes to these terms", "条款变更"),
        blocks: [
          {
            kind: "text",
            text: t(
              "We will update the date at the top when this text changes. Account holders will be notified by email before a change that affects them applies.",
              "内容变更时会更新页首日期。影响账号持有人的变更会在生效前通过邮件通知。",
            ),
          },
        ],
      },
    ],
  },
  "refund-policy": {
    meta: {
      title: t(`Refund policy: ${COMMERCIAL.refundWindowDays} days on your first purchase`, `退款政策：首次购买 ${COMMERCIAL.refundWindowDays} 天内可退`),
      description: t(
        `Your first paid GoodDealer plan can be refunded in full within ${COMMERCIAL.refundWindowDays} days (${COMMERCIAL.refundWindowHours} hours), once per account, with no reason required.`,
        `首次购买 GoodDealer 月付、年付或十年期付费方案，均可在 ${COMMERCIAL.refundWindowDays} 天（${COMMERCIAL.refundWindowHours} 小时）内全额退款，无需理由，每账号限一次。`,
      ),
    },
    title: t("Refund policy", "退款政策"),
    lead: t(
      `Your first purchase can be refunded in full within ${COMMERCIAL.refundWindowDays} days. You do not have to give a reason.`,
      `首次购买可在 ${COMMERCIAL.refundWindowDays} 天内全额退款，无需说明理由。`,
    ),
    sections: [
      {
        id: "eligible",
        title: t("What can be refunded", "可退款的范围"),
        blocks: [
          {
            kind: "table",
            caption: t("Refund eligibility", "退款资格"),
            columns: [t("Payment", "付款"), t("Refund", "退款")],
            rows: [
              [t("Your first paid plan, monthly, annual or ten-year", "首个付费方案，月付、年付或十年期均可"), { t: t(`In full, within ${COMMERCIAL.refundWindowDays} days`, `${COMMERCIAL.refundWindowDays} 天内全额`), tone: "success" }],
              [t("Any renewal", "任何续费"), t("Not refundable under this policy", "不适用本政策")],
              [t("A second plan on the same account", "同一账号的第二个方案"), t("Not refundable under this policy", "不适用本政策")],
              [t("A second request after a refund", "已退款后再次申请"), t("Not available. One refund per account.", "不可用，每个账号仅限一次。")],
            ],
          },
        ],
      },
      {
        id: "window",
        title: t(`When the ${COMMERCIAL.refundWindowDays} days start and end`, `${COMMERCIAL.refundWindowDays} 天如何计算`),
        blocks: [
          {
            kind: "text",
            text: t(
              `The window is exactly ${COMMERCIAL.refundWindowHours} hours. It starts at the moment Stripe records your first payment as settled, not when you open checkout or install the app. The account site shows the closing time.`,
              `期限为整整 ${COMMERCIAL.refundWindowHours} 小时，从 Stripe 将您的首次付款记录为已结算时开始，而非打开结账页或安装应用时。账号网站会显示截止时间。`,
            ),
          },
          { kind: "text", text: t("A renewal does not start a new window.", "续费不会重新开始计算。") },
        ],
      },
      {
        id: "request",
        title: t("How to ask for a refund", "如何申请退款"),
        blocks: [
          {
            kind: "steps",
            items: [
              { title: t("Export anything you need", "导出需要的内容"), body: t("Existing GDBK backups remain readable offline; planned workspace export (`local:export`) awaits launch qualification.", "之后仍可离线打开既有 GDBK 备份，受控导出功能（`local:export`）待发布验收。") },
              { title: t("Open Billing on the account site", "打开账号网站的付费页面"), body: t("Choose **Request refund** and confirm.", "选择**申请退款**并确认。") },
              { title: t("Get your answer immediately", "立即得到结果"), body: t("The system checks the time and your purchase history and accepts or declines the request on the spot.", "系统会核对时间与购买记录，并当场受理或拒绝申请。") },
            ],
          },
        ],
      },
      {
        id: "after-refund",
        title: t("What happens next", "受理之后"),
        blocks: [
          {
            kind: "list",
            items: [
              t("The app becomes read-only as soon as the request is accepted, even before the money arrives.", "申请一经受理，应用立即进入只读状态，即使款项尚未到账。"),
              t("You can still view local data and open existing backups. Editing, sync and platform actions stop.", "仍可查看本地数据与打开既有备份，编辑、同步与平台操作会停止。"),
              t("A recurring plan is ended first, so it cannot charge you again.", "周期方案会先终止，确保不会再次扣款。"),
              t("Stripe returns the full amount to the card you paid with. Your bank decides how long that takes.", "Stripe 会将全额退回原付款卡，到账时间由银行决定。"),
            ],
          },
          {
            kind: "note",
            text: t(
              "A refund is different from a security lock. After a refund your data stays open for viewing. A [security lock](glossary#security-lock) asks you to sign in again first.",
              "退款与安全锁定不同。退款后仍可查看数据，而[安全锁定](glossary#security-lock)需要先重新登录。",
            ),
          },
        ],
      },
      {
        id: "ten-year-plan",
        title: t("The ten-year plan", "十年期方案"),
        blocks: [
          {
            kind: "text",
            text: t(
              `If it is your first purchase, the same ${COMMERCIAL.refundWindowDays} days apply and the full ${tenYear.display} is returned. After that the term is fixed. It does not renew and there is no partial refund for unused years under this policy.`,
              `如果是首次购买，同样适用 ${COMMERCIAL.refundWindowDays} 天期限，${tenYear.display} 会全额退回。此后期限固定，不会续费，本政策也不就未使用的年份提供部分退款。`,
            ),
          },
        ],
      },
      {
        id: "law",
        title: t("Your legal rights", "您的法定权利"),
        blocks: [
          {
            kind: "text",
            text: t(
              "Consumer law where you live may give you more than this policy does. If so, those rights apply. Questions about who the seller is are answered in the [terms](terms#seller).",
              "您所在地的消费者法可能提供比本政策更多的权利，如有，以其为准。销售方信息见[条款](terms#seller)。",
            ),
          },
        ],
      },
    ],
  },
};
