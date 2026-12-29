import { t, v, type Source } from "../localize";
import type { AuditRow, FaqItem, IconCopy, IconName, PageMeta, SectionCopy } from "../types";

export interface ScoreboardItem {
  value: string;
  label: string;
  state: "testing" | "pending";
}

export interface DownloadContent {
  meta: PageMeta;
  title: string;
  lead: string;
  facts: string[];
  scoreboard: { title: string; items: ScoreboardItem[] };
  builds: {
    title: string;
    state: string;
    items: { icon: IconName; name: string; body: string; rows: { k: string; v: string }[] }[];
    accountNote: string;
    feedNote: string;
  };
  gates: SectionCopy & { rows: AuditRow[] };
  activation: SectionCopy & { steps: { title: string; body: string }[]; guide: string };
  bounds: SectionCopy & { items: IconCopy[] };
  faq: { title: string; items: FaqItem[] };
}

export const download: Source<DownloadContent> = {
  meta: {
    title: t("Release status and download gates (macOS/Win)", "macOS 与 Windows 发布进度"),
    description: t(
      "Signed GoodDealer installers are not published yet. Inspect the release readiness scoreboard, open gates, activation flow, and runtime boundaries.",
      "GoodDealer 已签名安装包尚未发布。查看发布就绪记分牌、待通过门槛、激活步骤及日常运行边界。",
    ),
  },
  title: t("For macOS and Windows, not released yet", "面向 macOS 与 Windows，尚未发布"),
  lead: t(
    "There is no installer to download today. Signed binaries will appear here once code signing and real-account qualifications pass.",
    "目前没有可下载的安装包。完成代码签名与真实账户资格验收后，将在此处发布。",
  ),
  facts: [
    t("Status: pre-release", "状态：预发布"),
    t("Published installers: 0", "已发布安装包：0"),
  ],
  scoreboard: {
    title: t("Release readiness scoreboard", "发布就绪记分牌"),
    items: [
      { value: v("11 / 12"), label: t("Adapters in testing", "适配器测试中"), state: "testing" },
      { value: v("0 / 12"), label: t("Production-qualified", "通过生产资格验收"), state: "pending" },
      { value: v("0 / 2"), label: t("OS installers signed", "已完成签名安装包"), state: "pending" },
      { value: v("0 / 1"), label: t("Workspace export qualified", "工作区导出资格验收"), state: "pending" },
    ],
  },
  builds: {
    title: t("Desktop builds", "桌面版本"),
    state: t("Not published", "尚未发布"),
    items: [
      {
        icon: "laptops",
        name: v("macOS"),
        body: t("Platform keys are kept in the macOS Keychain.", "平台密钥由 macOS 钥匙串保管。"),
        rows: [
          { k: t("Package", "安装包"), v: v(".dmg") },
          { k: t("Needs", "前置条件"), v: t("Signing and notarization", "签名与公证") },
          { k: t("Secret store", "密钥库"), v: v("Keychain") },
        ],
      },
      {
        icon: "laptops",
        name: v("Windows"),
        body: t("Platform keys are kept in Windows Credential Manager.", "平台密钥由 Windows 凭据管理器保管。"),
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
    feedNote: t("Follow repository milestones or send launch inquiries to [hello@gooddealer.com](mailto:hello@gooddealer.com):", "无需注册账号即可订阅仓库里程碑，或发送咨询至 [hello@gooddealer.com](mailto:hello@gooddealer.com)："),
  },
  gates: {
    title: t("Open release gates", "距离公开发布的待通过门槛"),
    lead: t(
      "A successful build is not a release. Each gate below requires external signing, real-account tests, or payment readiness.",
      "构建成功不等于正式发布。以下门槛依赖外部签名、真实账户测试或支付合规就绪。",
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
        control: t("Platform qualification", "平台资格验收"),
        status: "pending",
        detail: t("Each platform capability must pass verification on a real account first.", "每项平台能力须先在真实账户完成验收。"),
        evidence: "Architecture decision · ADR-0027",
      },
      {
        control: t("Controlled workspace export (`local:export`)", "受控工作区导出（`local:export`）"),
        status: "pending",
        detail: t("Offline GDBK backup viewing already works; controlled read-only export requires release qualification.", "既有 GDBK 备份离线查看已实现；商业只读下的受控导出待完成发布验收。"),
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
    title: t("How activation will work", "发布后的激活流程"),
    lead: t("Four steps once signed installers are published.", "安装包发布后共四个步骤。"),
    steps: [
      { title: t("Install the signed app", "安装签名版应用"), body: t("Download the verified installer from this page and verify its SHA-256 checksum.", "从本页下载已签名安装包并校验 SHA-256 摘要。") },
      { title: t("Sign in through the browser", "浏览器 PKCE 登录"), body: t("The app opens the account site in the system browser; passwords stay out of the desktop app.", "通过默认浏览器登录账号站点，密码不输入桌面端。") },
      { title: t("Make the device Active", "将本机设为 Active"), body: t("The first bound computer receives the 24-hour signed lease and executes actions.", "首台绑定设备获取 24 小时签名租约并负责执行。") },
      { title: t("Connect a registrar", "连接注册商"), body: t("Add one registrar key or isolated session to populate the inventory ledger.", "添加一个注册商密钥或隔离会话即可拉取域名清单。") },
    ],
    guide: t("Read the [quickstart guide](guides/quickstart) for each step.", "各步骤细节见[快速开始指南](guides/quickstart)。"),
  },
  bounds: {
    title: t("Runtime boundaries", "日常运行边界"),
    items: [
      { icon: "clock", title: t("Runs while open", "打开时运行"), body: t("No background server executes changes while the desktop app is closed.", "无后台托管服务器；应用关闭期间不执行平台变更。") },
      { icon: "history", title: t("Pauses on sleep or exit", "休眠或退出即暂停"), body: t("On reopen, each platform is read back before pending work resumes.", "恢复后先回读平台实际状态，再继续待处理步骤。") },
      { icon: "doc", title: t("No CSV import", "不支持 CSV 导入"), body: t("Domains arrive from connected platforms or manual entry.", "域名来自已连接平台或手动添加。") },
      { icon: "laptops", title: t("One device acts at a time", "单机执行"), body: t("A second bound computer stays read-only Standby until handoff or takeover.", "第二台绑定电脑在交接或接管前保持只读待命。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("When will v1.0 ship?", "首个公开版本何时发布？"),
        a: t("There is no committed launch date yet. Merged milestones appear in the [changelog](changelog) and Atom feed.", "目前没有可承诺的发布日期。已合并里程碑见[更新日志](changelog)与 Atom 订阅源。"),
      },
      {
        q: t("Will there be a Linux release?", "会有 Linux 版本吗？"),
        a: t("Not in v1.0. Development builds run on Linux, while public installers target macOS and Windows.", "首个公开版本不包含。开发构建运行于 Linux，公开发布面向 macOS 与 Windows。"),
      },
      {
        q: t("Is there a mobile or web app?", "有手机版或网页版吗？"),
        a: t("No. Platform credentials live on the desktop, so operations run locally. The account site handles devices and billing only.", "没有。平台凭据位于本机，操作也在本机执行。账号站点仅管理设备与付费。"),
      },
    ],
  },
};
