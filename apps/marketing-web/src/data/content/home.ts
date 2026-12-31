import { t, type Source } from "../localize";
import type { FaqItem, IconName, LinkTarget, OperationProof, PageMeta, SectionCopy } from "../types";

export interface CustodyColumn {
  icon: IconName;
  title: string;
  items: string[];
  link: LinkTarget;
}

export interface HomeContent {
  meta: PageMeta;
  hero: {
    lines: [string, string];
    lead: string;
    primary: LinkTarget;
    secondary: LinkTarget;
    note: string;
    shotAlt: string;
    shotCaption: string;
  };
  operations: { heading: SectionCopy; items: OperationProof[] };
  platforms: { heading: SectionCopy; more: LinkTarget };
  custody: { heading: SectionCopy; columns: CustodyColumn[] };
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
    primary: { label: t("See launch progress", "查看上线进度"), route: "download" },
    secondary: { label: t("See pricing", "查看价格"), route: "pricing" },
    note: t(
      "In development for macOS and Windows. There is nothing to download yet.",
      "macOS 与 Windows 版本开发中，暂未开放下载。",
    ),
    shotAlt: t(
      "The GoodDealer asset library: 214 domains with tags, registrar, marketplaces, sync status, target price and expiry date in one table.",
      "GoodDealer 域名管理界面：214 个域名列在一张表里，含标签、注册商、交易市场、同步状态、目标价与到期日。",
    ),
    shotCaption: t("The real application with sample data.", "真实应用界面，数据为示例。"),
  },
  operations: {
    heading: {
      title: t("See it before it runs. Check it after.", "执行前看清，执行后可查"),
      lead: t(
        "Three jobs where a slip costs money, shown on the screens that handle them.",
        "三件一出错就亏钱的事，直接看处理它们的界面。",
      ),
    },
    items: [
      {
        shot: "reprice",
        question: t("Can a price change go out wrong?", "改价会不会改错？"),
        answer: t(
          "Every marketplace is listed with its current price beside the new one. Nothing is sent until the change is confirmed.",
          "每个市场的当前价与新价格并排列出，确认之前不会提交到任何平台。",
        ),
        steps: [
          { mark: "current", label: t("Read the current price on each marketplace", "看各市场的当前价") },
          { mark: "next", label: t("Compare it with the new price", "对照新价格") },
          { mark: "confirm", label: t("Confirm, and only then is it sent", "确认后才提交") },
        ],
        alt: t(
          "Price change dialog for one domain: Afternic, Sedo and Spaceship each show a current price, a new price and the status Awaiting confirmation.",
          "单个域名的改价窗口：Afternic、Sedo 与 Spaceship 各列出当前价格、新价格与“待确认”状态。",
        ),
        link: { label: t("How sales work", "了解挂售与改价"), route: "products/aftermarket" },
      },
      {
        shot: "dns",
        question: t("Will records go missing when DNS moves?", "换 DNS 会不会丢记录？"),
        answer: t(
          "A, AAAA, CNAME, TXT and MX records are copied to the new provider first. Nameservers change last, so the old zone answers until then. Other types, such as CAA and SRV, are copied by hand.",
          "先把 A、AAAA、CNAME、TXT 与 MX 记录复制到新服务商，最后才切换 Nameserver，此前由旧解析区继续应答。CAA、SRV 等其他类型需手动复制。",
        ),
        alt: t(
          "DNS switch dialog: the current Porkbun nameservers on the left, the target Cloudflare nameservers on the right.",
          "切换 DNS 窗口：左侧为当前的 Porkbun Nameserver，右侧为目标的 Cloudflare Nameserver。",
        ),
        link: { label: t("How DNS moves work", "了解 DNS 迁移"), route: "solutions/dns-migration" },
      },
      {
        shot: "history",
        question: t("What changed, and when?", "改过什么，还查得到吗？"),
        answer: t(
          "Each confirmed change keeps its time, old value and new value. History is a record to read: it cannot undo a change yet.",
          "每次已确认的改动都保留时间、旧值与新值。历史目前只供查阅，还不能一键撤销。",
        ),
        alt: t(
          "Operation history entry: one domain, its target price before and after the edit, the time and the source.",
          "操作历史中的一条记录：某个域名目标价修改前后的数值、时间与来源。",
        ),
        link: { label: t("How batches work", "了解批量操作"), route: "products/workflows" },
      },
    ],
  },
  platforms: {
    heading: {
      title: t("Which platforms does it work with?", "支持哪些平台？"),
      lead: t(
        "Twelve are in the launch scope. A platform counts as ready only after it passes tests on a real account, and none has yet.",
        "首发范围共十二个。平台通过真实账户测试才算就绪，目前还没有一个通过。",
      ),
    },
    more: { label: t("Compare all 12 by role", "按角色查看全部 12 个平台"), route: "platforms" },
  },
  custody: {
    heading: {
      title: t("Who holds the keys?", "密钥在谁手里？"),
      lead: t(
        "The computer they were entered on. The app talks to each platform directly, and our cloud never receives a platform key.",
        "在录入密钥的那台电脑上。应用直连各平台，云端从不接收平台密钥。",
      ),
    },
    columns: [
      {
        icon: "lock",
        title: t("Stays on the computer", "只留在本机"),
        items: [
          t("Platform keys, in macOS Keychain or Windows Credential Manager", "平台密钥，存于 macOS 钥匙串或 Windows 凭据管理器"),
          t("Listing data", "挂售数据"),
          t("Work in progress", "执行中的操作"),
        ],
        link: { label: t("Custody and recovery", "托管与恢复"), route: "products/custody" },
      },
      {
        icon: "cloud",
        title: t("Syncs to the cloud copy", "同步到云端副本"),
        items: [
          t("Domains, notes and tags", "域名、备注与标签"),
          t("Target prices", "目标价"),
          t("Signed audit records", "签名审计记录"),
        ],
        link: { label: t("Security in detail", "安全说明"), route: "security" },
      },
      {
        icon: "archive",
        title: t("If the computer is lost", "电脑丢了怎么办"),
        items: [
          t("One encrypted backup file opens with its recovery key, offline and without an account", "一份加密备份加一把恢复密钥，离线、无需账号即可打开"),
          t("A second computer stands by; only one is active at a time", "可绑定第二台电脑待命，同一时刻仅一台可执行"),
        ],
        link: { label: t("Moving between computers", "双机交接"), route: "solutions/device-continuity" },
      },
    ],
  },
  pricing: {
    heading: {
      title: t("What does it cost, and when?", "多少钱，什么时候能用？"),
      lead: t(
        "One feature set, three terms. Checkout stays closed until there is an app to download.",
        "一套功能，三种期限。开放下载之前不收款。",
      ),
    },
    more: { label: t("Compare plans in full", "完整方案对比"), route: "pricing" },
  },
  faq: {
    title: t("Before starting", "开始之前"),
    lead: t(
      "More detail in the [guides](guides) and on the [security page](security).",
      "更多细节见[操作指南](guides)与[安全页面](security)。",
    ),
    items: [
      {
        q: t("Can GoodDealer be used today?", "现在可以使用 GoodDealer 吗？"),
        a: t(
          "Not yet. There is no installer to download and checkout is closed. The [download page](download) lists what is left before launch.",
          "暂不可以。安装包与结账均未开放，[下载页](download)列出了上线前的剩余事项。",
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
          "No. Nothing is delisted automatically. A planned review marks listings that look stale, and each removal needs approval.",
          "不会自动下架。规划中的核查只标出疑似遗留的挂售，每次下架都须人工批准。",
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
