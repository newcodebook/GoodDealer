import { t, v, type Source } from "../localize";
import type { AuditRow, FaqItem, IconName, PageMeta, SectionCopy } from "../types";

export interface ScoreboardItem {
  value: string;
  label: string;
  state: "testing" | "pending";
}

export interface DownloadContent {
  meta: PageMeta;
  title: string;
  lead: string;
  scoreboard: { title: string; items: ScoreboardItem[] };
  builds: {
    title: string;
    state: string;
    items: { icon: IconName; name: string; rows: { k: string; v: string }[] }[];
    accountNote: string;
  };
  gates: SectionCopy & { rows: AuditRow[] };
  activation: SectionCopy & { steps: { title: string; body: string }[]; alt: string; guide: string };
  faq: { title: string; items: FaqItem[] };
}

export const download: Source<DownloadContent> = {
  meta: {
    title: t("Launch progress for macOS and Windows", "macOS 与 Windows 上线进度"),
    description: t(
      "There is no signed GoodDealer installer to download yet. See what is finished, what is left before launch, and how activation will work.",
      "GoodDealer 已签名安装包尚未发布。查看已完成的工作、上线前的剩余事项、激活步骤与日常使用须知。",
    ),
  },
  title: t("For macOS and Windows, not released yet", "面向 macOS 与 Windows，尚未发布"),
  lead: t(
    "There is no installer to download today. It will appear here once code signing and tests on real accounts are done.",
    "目前没有可下载的安装包。完成代码签名与真实账户测试后，将在此处发布。",
  ),
  scoreboard: {
    title: t("Launch progress", "上线进度"),
    items: [
      { value: v("11 / 12"), label: t("Platforms in testing", "测试中的平台"), state: "testing" },
      { value: v("0 / 12"), label: t("Platforms ready for daily use", "可日常使用的平台"), state: "pending" },
      { value: v("0 / 2"), label: t("Installers signed", "已签名的安装包"), state: "pending" },
      { value: v("0 / 1"), label: t("Workspace export finished", "已完成的工作区导出"), state: "pending" },
    ],
  },
  builds: {
    title: t("Desktop builds", "桌面版本"),
    state: t("Not published", "尚未发布"),
    items: [
      {
        icon: "laptops",
        name: v("macOS"),
        rows: [
          { k: t("Package", "安装包"), v: v(".dmg") },
          { k: t("Needs", "前置条件"), v: t("Signing and notarization", "签名与公证") },
          { k: t("Secret store", "密钥库"), v: v("Keychain") },
        ],
      },
      {
        icon: "laptops",
        name: v("Windows"),
        rows: [
          { k: t("Package", "安装包"), v: v(".exe") },
          { k: t("Needs", "前置条件"), v: t("Code signing", "代码签名") },
          { k: t("Secret store", "密钥库"), v: v("Credential Manager") },
        ],
      },
    ],
    accountNote: t(
      "Accounts, devices and billing will open with the first public release at `app.gooddealer.com`.",
      "账号、设备管理与付费将在首个公开版本发布时于 `app.gooddealer.com` 开放。",
    ),
  },
  gates: {
    title: t("What is left before launch?", "上线前还差什么？"),
    lead: t(
      "The app runs in development. Each of these has to be finished before anyone should rely on it.",
      "应用已能在开发环境运行；以下各项完成之前，还不适合用来管理真实域名。",
    ),
    rows: [
      {
        control: t("Apple signing and notarization", "Apple 签名与公证"),
        status: "pending",
        detail: t("The macOS app must be signed and notarized by Apple before publication.", "macOS 应用须完成签名并通过 Apple 公证。"),
        evidence: "Architecture decision · ADR-0018",
      },
      {
        control: t("Windows code signing", "Windows 代码签名"),
        status: "pending",
        detail: t("The installer requires a trusted code-signing certificate.", "安装包需要受信任的代码签名证书。"),
        evidence: "Architecture decision · ADR-0018",
      },
      {
        control: t("Real-account testing", "真实账户测试"),
        status: "pending",
        detail: t("Every platform action must pass on a real account first.", "每项平台操作须先在真实账户上通过测试。"),
        evidence: "Architecture decision · ADR-0027",
      },
      {
        control: t("Workspace export", "工作区导出"),
        status: "pending",
        detail: t("Opening an existing backup offline already works. Exporting after a plan ends still needs release testing.", "离线打开既有备份已实现；方案到期后的导出仍待发布前测试。"),
        evidence: "Licensing spec · LICENSING.md",
      },
      {
        control: t("Payment and tax readiness", "支付与税务准备"),
        status: "pending",
        detail: t("Stripe checkout has been exercised in test mode only.", "Stripe 结账目前仅在测试模式验证。"),
        evidence: "Licensing spec · LICENSING.md",
      },
      {
        control: t("Unsigned builds", "未签名构建"),
        status: "excluded",
        detail: t("Never published here. Treat any installer found elsewhere as fake.", "从不提供未签名安装包；其他来源的安装包应视为仿冒。"),
        evidence: "Architecture decision · ADR-0018",
      },
    ],
  },
  activation: {
    title: t("What happens after the download?", "下载之后要做什么？"),
    lead: t("Four steps, once signed installers are published.", "安装包发布之后，一共四步。"),
    steps: [
      { title: t("Install the signed app", "安装签名版应用"), body: t("Download it from this page and compare the SHA-256 checksum.", "从本页下载，并核对 SHA-256 校验值。") },
      { title: t("Sign in through the browser", "在浏览器里登录"), body: t("The account site opens in the system browser. The app never sees the password.", "用系统浏览器打开账号站点，应用接触不到密码。") },
      { title: t("Let this computer do the work", "让这台电脑负责执行"), body: t("The first computer runs every change, and renews that permission every 24 hours while online. A second one can stand by.", "首台电脑负责执行所有改动，联网时每 24 小时自动续期；第二台可以待命。") },
      { title: t("Connect the first platform", "连接第一个平台"), body: t("Add a key, or sign in on the platform's own page. Its domains or listings follow.", "添加密钥，或在平台官方页面登录，域名或挂售随即出现。") },
    ],
    alt: t(
      "Connection window for Afternic: the two fields it needs, a name for the account, and a note that credentials are stored only on this computer.",
      "Afternic 连接窗口：列出所需的两个字段、账户备注名，以及凭据仅保存在本机的说明。",
    ),
    guide: t("Read the [quickstart guide](guides/quickstart) for each step.", "各步骤细节见[快速开始指南](guides/quickstart)。"),
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("When will v1.0 ship?", "首个公开版本何时发布？"),
        a: t("There is no committed launch date yet. Merged milestones appear in the [changelog](changelog) and its feed.", "目前没有可承诺的发布日期。已合并里程碑见[更新日志](changelog)及其订阅源。"),
      },
      {
        q: t("Does it work while the computer sleeps?", "电脑休眠时还会继续执行吗？"),
        a: t("No. Nothing runs on a server in the meantime. On waking, each platform is checked before work goes on.", "不会，期间也没有服务器代为执行。唤醒后先核对各平台的状态，再接着做。"),
      },
      {
        q: t("Will there be a Linux release?", "会有 Linux 版本吗？"),
        a: t("Not at first. Public installers are planned for macOS and Windows.", "首个公开版本不包含，安装包面向 macOS 与 Windows。"),
      },
      {
        q: t("Is there a mobile or web app?", "有手机版或网页版吗？"),
        a: t("No. Platform credentials live on the desktop, so operations run locally. The account site handles devices and billing only.", "没有。平台凭据位于本机，操作也在本机执行。账号站点仅管理设备与付费。"),
      },
    ],
  },
};
