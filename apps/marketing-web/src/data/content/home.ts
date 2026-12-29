import { t, v, type Source } from "../localize";
import type { AppScreen, BentoCard, FaqItem, IconCopy, IconName, LinkTarget, PageMeta, SectionCopy } from "../types";
import { screens } from "./screens";

export interface HomeContent {
  meta: PageMeta;
  hero: {
    lines: [string, string];
    lead: string;
    primary: LinkTarget;
    secondary: LinkTarget;
    note: string;
    facts: { value: string; label: string }[];
    stageLabel: string;
    tabs: { label: string; icon: IconName; screen: AppScreen }[];
  };
  mosaic: { heading: SectionCopy; cards: BentoCard[]; pair: [BentoCard, BentoCard] };
  custody: { heading: SectionCopy; left: BentoCard; center: [BentoCard, BentoCard]; right: BentoCard };
  spectrum: { heading: SectionCopy; rows: string[][]; trio: IconCopy[] };
  platforms: { heading: SectionCopy; more: LinkTarget };
  pricing: { heading: SectionCopy; more: LinkTarget };
  faq: { title: string; lead: string; items: FaqItem[] };
}

export const home: Source<HomeContent> = {
  meta: {
    title: t(
      "GoodDealer | The local-first terminal for domain investors",
      "GoodDealer | 面向域名投资人的本地优先管理终端",
    ),
    description: t(
      "Track domains across registrars, list and reprice on marketplaces, and switch DNS from one desktop app. Platform keys never upload to our cloud.",
      "在一个桌面应用中归集中美注册商域名、跨市场挂售改价并批量切换 DNS。平台凭据不上传至 GoodDealer 云端。",
    ),
  },
  hero: {
    lines: [
      t("Every domain you own,", "名下全部域名"),
      t("run from one desk", "一张工作台管理"),
    ],
    lead: t(
      "GoodDealer is a desktop app for domain investors. It brings registrars, marketplaces and DNS providers into one table, and shows every change before it runs.",
      "面向域名投资人的桌面终端。把注册商、交易市场与 DNS 服务商汇入同一张米表，并在执行前逐项展示变更差异。",
    ),
    primary: { label: t("See release status", "查看发布进度"), route: "download" },
    secondary: { label: t("See pricing", "查看价格"), route: "pricing" },
    note: t(
      "Pre-release for macOS and Windows. Signed installers are not published yet.",
      "macOS 与 Windows 预发布阶段，尚未发布已签名的安装包。",
    ),
    facts: [
      { value: v("12"), label: t("Platforms in launch scope", "首发范围内的平台") },
      { value: v("0"), label: t("Cloud secrets: keys stay out of our cloud", "云端密钥：凭据不进入云端") },
    ],
    stageLabel: t("Product screens", "产品界面"),
    tabs: [
      { label: t("Portfolio & Valuation", "资产与估值"), icon: "ledger", screen: screens.ledger },
      { label: t("Aftermarket Sales", "交易市场挂售"), icon: "store", screen: screens.sales },
      { label: t("DNS & Provider Switch", "DNS 与服务商切换"), icon: "globe", screen: screens.dns },
      { label: t("Batch Diff & Risk Ritual", "批量差异与风险确认"), icon: "workflow", screen: screens.batch },
    ],
  },
  mosaic: {
    heading: {
      eyebrow: t("Operations", "日常操作"),
      title: t("The daily work, without the tabs", "日常管理，告别多标签切换"),
      lead: t(
        "Six jobs that usually mean six logins. Each one reads the platform back after it writes.",
        "六件原本需要反复登录的工作。每次写入后，都会回读平台状态核实。",
      ),
    },
    cards: [
      {
        visual: "aggregate",
        title: t("Import whole accounts", "整账户批量归集"),
        body: t(
          "Connect a registrar and domains arrive as a batch, with expiry dates and nameservers.",
          "连接注册商后，域名连同到期日与 Nameserver 整批导入。",
        ),
        link: { label: t("Portfolio ledger", "资产台账"), route: "products/portfolio" },
      },
      {
        visual: "spf",
        title: t("Verify without breaking email", "验证所有权，不伤邮件"),
        body: t(
          "Ownership records are added next to MX, SPF, DKIM and DMARC. Existing mail records stay untouched.",
          "验证记录追加在 MX、SPF、DKIM 与 DMARC 旁边，不替换已有邮件记录。",
        ),
        link: { label: t("DNS and verification", "DNS 与验证"), route: "products/dns" },
      },
      {
        visual: "switch",
        title: t("Move DNS in one guided run", "一次引导完成 DNS 迁移"),
        body: t(
          "Guided DNS switching builds the new zone first and changes nameservers last.",
          "引导式 DNS 迁移先建好新解析区，最后才变更 Nameserver。",
        ),
        link: { label: t("DNS migration", "DNS 迁移方案"), route: "solutions/dns-migration" },
      },
      {
        visual: "sync",
        title: t("Price in each venue's currency", "保留各市场独立币种"),
        body: t(
          "Dollars, euros and yuan stay separate. A price a venue would round is rejected instead.",
          "美元、欧元与人民币各自独立。不支持小数的市场会直接拒收，绝不悄悄取整。",
        ),
        link: { label: t("Venue rules", "市场规则"), route: "platforms/marketplaces" },
      },
      {
        visual: "venues",
        title: t("See every venue at once", "一眼看清所有市场"),
        body: t(
          "One row per domain, one column per marketplace, including listings still in review.",
          "每个域名一行，每个市场一列，审核中的挂售一并显示。",
        ),
        link: { label: t("Aftermarket sales", "交易市场挂售"), route: "products/aftermarket" },
      },
      {
        visual: "delist",
        title: t("Spot stale listings after a sale", "售出防漏下架核查"),
        body: t(
          "Target workflow flags listings missing from inventory for manual review; nothing is auto-delisted.",
          "目标流程在刷新后标出已不在库存中的挂售供人工核查，不会自动下架。",
        ),
        link: { label: t("Bulk listing", "批量挂售方案"), route: "solutions/bulk-listing" },
      },
    ],
    pair: [
      {
        visual: "risk",
        title: t("Three levels of risk, three ways to confirm", "三级风险，三种确认方式"),
        body: t(
          "Routine price edits take one click. Nameserver changes require checking the target first.",
          "常规改价一次确认，变更 Nameserver 前须单独核对目标解析区。",
        ),
      },
      {
        visual: "bid",
        title: t("A bid is always one decision", "每次出价都是独立决定"),
        body: t(
          "Roadmap spec: each bid confirms one auction, one amount and one closing time.",
          "规划规格：每次出价仅绑定一场拍卖、一个金额与一个截止时间。",
        ),
        link: { label: t("Acquisition", "域名获取"), route: "products/acquisition" },
      },
    ],
  },
  custody: {
    heading: {
      eyebrow: t("Custody", "本地托管"),
      title: t("Keys stay under local control", "密钥始终留在本地"),
      lead: t(
        "The app talks to each platform directly from the desktop. Our cloud syncs an allowlisted copy and never sees a platform credential.",
        "桌面端直连各平台接口。云端仅同步白名单脱敏副本，不接触任何平台凭据。",
      ),
    },
    left: {
      visual: "keyhole",
      title: t("Native OS secret custody", "操作系统密钥库托管"),
      body: t(
        "Platform keys are held in macOS Keychain or Windows Credential Manager. The interface layer cannot read them.",
        "平台密钥存于 macOS 钥匙串或 Windows 凭据管理器，界面层无法读取。",
      ),
      link: { label: t("Custody and recovery", "托管与恢复"), route: "products/custody" },
    },
    center: [
      {
        visual: "replica",
        title: t("Sanitized cloud replica", "脱敏云端副本"),
        body: t(
          "Allowlisted domain, note, tag and target-price fields plus signed audit evidence — no credentials, listing observations, or live task queues.",
          "仅同步白名单内的域名、备注、标签、目标价与签名审计证据，不含凭据、挂售观察或运行任务队列。",
        ),
      },
      {
        visual: "backup",
        title: t("A backup you can open alone", "离线独立打开的备份"),
        body: t(
          "One encrypted GDBK v3 file and one recovery key. Opens offline without an account.",
          "一份加密 GDBK v3 文件加一把恢复密钥，无需账号即可离线打开。",
        ),
      },
    ],
    right: {
      visual: "lease",
      title: t("Two computers, one active", "双机绑定，单机执行"),
      body: t(
        "Only the Active device can edit and run actions. The Standby device shows synced data and waits.",
        "同一时刻仅 Active 主控设备可编辑与执行，Standby 设备保持只读待命。",
      ),
      link: { label: t("Device continuity", "双机交接与容灾"), route: "solutions/device-continuity" },
    },
  },
  spectrum: {
    heading: {
      eyebrow: t("Engine", "执行引擎"),
      title: t("Built around repeatable operations", "围绕高频域名操作而建"),
      lead: t(
        "Not a general dashboard. These are the actions and checks the engine knows by name.",
        "不是通用看板。以下是执行引擎逐一识别的操作与核查项。",
      ),
    },
    rows: [
      [v("reprice"), v("publish"), v("delist"), v("update_terms"), v("switch_dns_provider"), v("verify_txt"), v("zone.import"), v("lease.handoff")],
      [v("BIN"), v("floor_price"), v("min_offer"), v("nameservers"), v("expires_at"), v("auto_renew"), v("transfer_lock"), v("ownership_review"), v("target_price")],
      [v("read_back"), v("reconcile"), v("recheck"), v("drain_outbox"), v("rotate_credential"), v("export_gdbk"), v("resolve_conflict"), v("skip_high_risk")],
    ],
    trio: [
      {
        icon: "diff",
        title: t("Preview first", "先预览"),
        body: t(
          "Every batch opens as a list of before and after values, grouped by risk.",
          "每个批次先列出修改前后的值，并按风险分级。",
        ),
      },
      {
        icon: "history",
        title: t("Resume where it stopped", "从中断处继续"),
        body: t(
          "Close the laptop mid-batch. On reopen it checks each platform, then continues.",
          "批次中途合上电脑，重新打开后会先对账各平台状态再继续。",
        ),
      },
      {
        icon: "shield",
        title: t("Know what was confirmed", "区分确认状态"),
        body: t(
          "Accepted, visible in DNS and verified are three different states, shown as such.",
          "已受理、DNS 可见与已验证是三种独立状态，界面分别标注。",
        ),
      },
    ],
  },
  platforms: {
    heading: {
      eyebrow: t("Adapters", "平台适配器"),
      title: t("Twelve platforms, each with its own status", "十二个首发平台，状态透明"),
      lead: t(
        "Under [ADR-0027](changelog) a platform is only called ready once it passes a real-account qualification. None has yet, so every tile states where it stands.",
        "按 [ADR-0027](changelog) 规定，平台只有通过真实账户资格验收才算就绪。目前尚无平台通过，以下如实标注进度。",
      ),
    },
    more: { label: t("Compare all 12 by role", "按角色查看全部 12 个平台"), route: "platforms" },
  },
  pricing: {
    heading: {
      eyebrow: t("Pricing", "授权期限"),
      title: t("One feature set, three terms", "一套功能，三种期限"),
      lead: t(
        "Pay by the month, the year or the decade. Nothing is held back for a higher tier.",
        "按月、按年或一次十年。所有功能全量包含，不分档位。",
      ),
    },
    more: { label: t("Full entitlement breakdown", "完整权益明细"), route: "pricing" },
  },
  faq: {
    title: t("Common questions", "开始之前的常见问题"),
    lead: t(
      "More detail in the [guides](guides) and on the [security page](security).",
      "更多细节见[操作指南](guides)与[安全页面](security)。",
    ),
    items: [
      {
        q: t("Can GoodDealer be used today?", "现在可以使用 GoodDealer 吗？"),
        a: t(
          "Not yet. It is in pre-release: installers are not signed and published, and checkout is closed. The [download page](download) lists every open gate.",
          "暂不可以。产品处于预发布阶段，已签名安装包尚未发布，结账未开放。[下载页](download)列出了所有待通过门槛。",
        ),
      },
      {
        q: t("Are registrar and marketplace keys stored in the cloud?", "注册商和市场密钥会存在云端吗？"),
        a: t(
          "No. Keys live in the operating system's secret store on the computer that connected them. When the default-on vault option is kept during GDBK v3 backup export, they are encrypted under the user-held `.gdkey` recovery key.",
          "不会上传至云端。密钥存于本机系统密钥库；导出 GDBK v3 便携备份并保留默认开启的凭据保险库时，以用户自持的 `.gdkey` 加密封装。",
        ),
      },
      {
        q: t("Does it keep working while the computer is asleep?", "电脑休眠时还会继续运行吗？"),
        a: t(
          "No. Work runs while the app is open, pauses on sleep or exit, and checks each platform again before resuming.",
          "不会。任务仅在应用打开时运行，休眠或退出后暂停，恢复前会先核对各平台状态。",
        ),
      },
      {
        q: t("Are listings taken down automatically when a domain sells?", "域名售出后会自动下架吗？"),
        a: t(
          "No. Nothing is delisted automatically. Target review workflows highlight stale listings for manual approval before any removal runs.",
          "不会自动下架。目标核查流程仅标出疑似遗留挂售，须经人工批准后才会执行下架。",
        ),
      },
      {
        q: t("Does GoodDealer appraise domains?", "会提供域名自动估价吗？"),
        a: t(
          "No. Valuations are user-entered target prices shown next to prices observed on each marketplace.",
          "不会。估值仅采用自行设定的目标价，并与各市场观察价并列展示。",
        ),
      },
      {
        q: t("Which currencies are supported?", "支持哪些币种？"),
        a: t(
          "Prices stay in the currency each venue uses: US dollars, euros, pounds or yuan. GoodDealer does not convert currencies.",
          "价格按各市场原始币种保存：美元、欧元、英镑或人民币，不做自动换汇。",
        ),
      },
    ],
  },
};
