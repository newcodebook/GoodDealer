import { t, v, type Source } from "../localize";
import type { IconCopy, PageMeta, SectionCopy } from "../types";

export const changelogPage: Source<{
  meta: PageMeta;
  title: string;
  lead: string;
  banner: { title: string; body: string };
  copy: string;
  spec: string;
}> = {
  meta: {
    title: t("Changelog: repository milestones", "更新日志：仓库里程碑"),
    description: t(
      "Finished work in the GoodDealer repository, with dates and design records. None of these entries is a public release.",
      "GoodDealer 仓库中已完成的架构与平台适配里程碑，附合并日期与 ADR 设计记录；所有条目均非公开发布版本。",
    ),
  },
  title: t("What has been built so far", "目前已完成的工作"),
  lead: t(
    "Newest first. The number beside each date is the design record behind the change.",
    "按时间倒序排列。日期旁的编号为对应的设计记录。",
  ),
  banner: {
    title: t("Built is not the same as released", "已完成不等于已发布"),
    body: t(
      "Each entry is code merged into the repository. Signing, platform qualification and payment readiness are tracked separately on the [download page](download#gates).",
      "每个条目均为已合并到仓库的代码。签名、平台资格与支付就绪另行跟踪，见[下载页](download#gates)。",
    ),
  },
  copy: t("Copy link", "复制链接"),
  spec: t("Details", "详细信息"),
};

export interface AboutContent {
  meta: PageMeta;
  title: string;
  lead: string;
  story: { title: string; paragraphs: string[] };
  numbers: { value: string; label: string }[];
  beliefs: SectionCopy & { items: IconCopy[] };
  promises: SectionCopy & { items: { title: string; body: string }[] };
  who: { title: string; body: string };
}

export const about: Source<AboutContent> = {
  meta: {
    title: t("About: built by a domain investor", "关于：由域名投资人打造"),
    description: t(
      "GoodDealer began as one investor's tool for around 300 domains on six platforms. Why it runs locally, and what it commits to.",
      "GoodDealer 源于一份跨 6 个平台、约 300 个域名的真实米表。说明本地优先设计动因与公开承诺。",
    ),
  },
  title: t("Built for one real portfolio first", "先为一份真实米表而建"),
  lead: t(
    "Around 300 domains, six platforms, two languages and too many browser tabs.",
    "约 300 个域名、六个平台、两种语言，以及太多浏览器标签页。",
  ),
  story: {
    title: t("How it started", "缘起"),
    paragraphs: [
      t(
        "GoodDealer was started by a domain investor holding names at 22.cn, eName, Alibaba Cloud, GoDaddy, Spaceship and Cloudflare. Changing prices meant six logins. Verifying ownership meant copying TXT records by hand and hoping mail records survived.",
        "GoodDealer 发起自一位同时持有爱名网（22.cn）、易名（eName）、阿里云（万网）、GoDaddy、Spaceship 与 Cloudflare 域名的投资人。一次批量改价要登录六个网站，验证所有权要手动复制 TXT 记录并时刻担心邮件解析受损。",
      ),
      t(
        "Hosted tools could have helped, but they ask for the keys to every account. For assets like domains, handing over keys was the wrong trade.",
        "托管工具虽能省事，却需要交出全部平台密钥。对高价值域名资产而言，这笔交换并不划算。",
      ),
      t(
        "So the work moved to the desktop: keys in the operating system, data in a local encrypted database, and a cloud that knows as little as possible.",
        "因此核心工作回到桌面端：密钥交由系统密钥库，数据存入本地加密数据库，云端只保留最小必要脱敏副本。",
      ),
    ],
  },
  numbers: [
    { value: v("~300"), label: t("domains in the first portfolio", "首份米表中的域名数") },
    { value: v("6"), label: t("platforms it was spread across", "分布的初始平台数") },
    { value: v("2"), label: t("languages from day one", "首日即支持的语言") },
  ],
  beliefs: {
    title: t("Design principles", "设计原则"),
    items: [
      { icon: "lock", title: t("Local first", "本地优先"), body: t("Even if our servers disappear tomorrow, local data and offline GDBK backups still open.", "即使服务器明天停运，本地数据与离线 GDBK 备份依然可用。") },
      { icon: "diff", title: t("Preview before running", "先预览，再执行"), body: t("Every change is listed with its current and new value.", "每项变更均列出当前值与目标新值。") },
      { icon: "info", title: t("State what is unknown", "如实标出未知"), body: t("Unknown results stay marked unknown, in the app and on this site.", "结果未知时保持未知状态，产品与官网同一口径。") },
    ],
  },
  promises: {
    title: t("Commitments", "公开承诺"),
    items: [
      { title: t("Platform keys never enter GoodDealer Cloud", "平台密钥不进入云端"), body: t("Kept in the OS secret store, and encrypted in user-held GDBK v3 backups only when opted in.", "由操作系统密钥库保管；导出 GDBK v3 备份时仅在开启保险库选项后加密封装于自持文件中。") },
      { title: t("Data opens without an active plan", "无有效方案仍可查看"), body: t("Existing offline GDBK backups open anytime; Commercial Read-Only retains local viewing and planned launch-qualified export.", "既有离线 GDBK 备份随时可开；方案到期进入商业只读后保留本地查看与发布验收后的导出。") },
      { title: t("Money moves one confirmation at a time", "资金操作逐笔确认"), body: t("No automatic bids, no proxy maximums, no bundled purchases.", "无自动加价、无代理最高价、无捆绑购买。") },
      { title: t("No claims ahead of proof", "无证据不宣称"), body: t("A platform is called ready only after passing a real-account qualification.", "仅在真实账户通过资格验收后，才会标注平台就绪。") },
    ],
  },
  who: {
    title: t("Who is behind it", "运营主体"),
    body: t(
      "GoodDealer is run by an individual, not a company. For general or privacy inquiries write to [hello@gooddealer.com](mailto:hello@gooddealer.com). The legal name, country and contact address will be published here and in the [terms](terms) before checkout opens.",
      "GoodDealer 由个人独立运营，而非公司。常规咨询或隐私请求可发送邮件至 [hello@gooddealer.com](mailto:hello@gooddealer.com)。在开放结账前，法定姓名、所在国家与地址会公布在本页与[使用条款](terms)中。",
    ),
  },
};

export interface BrandContent {
  meta: PageMeta;
  title: string;
  lead: string;
  marks: SectionCopy & { download: string; items: { file: "mark" | "mark-flat" | "mark-16" | "seal" | "keyhole" | "active-lease"; name: string; use: string }[] };
  colors: SectionCopy & { shares: { share: number; name: string; role: string; token: string; swatches: { token: string; use: string }[] }[]; copy: string };
  type: SectionCopy & { mono: string; monoNote: string; sans: string; sansNote: string; sansSample: string };
  rules: { title: string; doTitle: string; dontTitle: string; dos: string[]; donts: string[] };
  usage: { title: string; body: string };
}

export const brand: Source<BrandContent> = {
  meta: {
    title: t("Brand: Coin Seal, colors and numerals", "品牌：Coin Seal、色彩与数字"),
    description: t(
      "Download the GoodDealer Coin Seal mark and inspect the 70/20/10 color tokens, JetBrains Mono numerals, and usage guidelines.",
      "下载 GoodDealer Coin Seal 标志，查看 70/20/10 色彩令牌、JetBrains Mono 等宽数字与使用规范。",
    ),
  },
  title: t("The Coin Seal and how to use it", "Coin Seal 与使用规范"),
  lead: t(
    "A round coin with a square hole, split by a seam. Two halves that only match each other, like a contract torn in two.",
    "外圆内方，中有骑缝。两半只与彼此吻合，如同一分为二的契约。",
  ),
  marks: {
    title: t("Marks", "标志"),
    lead: t("Pick the file by size, not by taste.", "按尺寸选择对应版本，而非按喜好。"),
    download: t("Download SVG", "下载 SVG"),
    items: [
      { file: "mark", name: v("mark.svg"), use: t("48 px and larger, with the gold gradient", "48 px 及以上，金色渐变") },
      { file: "mark-flat", name: v("mark-flat.svg"), use: t("24 to 48 px, one flat gold", "24 至 48 px，纯金色") },
      { file: "mark-16", name: v("mark-16.svg"), use: t("20 px and smaller, without the seam", "20 px 及以下，无骑缝") },
      { file: "seal", name: v("seal.svg"), use: t("Certificates and closing moments", "凭证与成交时刻") },
      { file: "keyhole", name: v("keyhole.svg"), use: t("Local keys and custody", "本地密钥与托管") },
      { file: "active-lease", name: v("active-lease.svg"), use: t("The Active and Standby pair", "Active 与 Standby 双持") },
    ],
  },
  colors: {
    title: t("Seventy, twenty, ten", "七十、二十、十"),
    lead: t("Ink is the stage, gold marks value, blue does the work. Select a value to copy it.", "墨黑作舞台，金色标价值，蓝色承操作。点击色值即可复制。"),
    copy: t("Copy", "复制"),
    shares: [
      {
        share: 70,
        name: t("Ink", "墨黑"),
        role: t("Backgrounds, panels and lines", "背景、面板与描线"),
        token: v("--gd-ink"),
        swatches: [
          { token: v("--gd-ink"), use: t("Page", "页面") },
          { token: v("--gd-panel"), use: t("Panel", "面板") },
          { token: v("--gd-panel-raised"), use: t("Raised panel", "浮起面板") },
          { token: v("--gd-line-strong"), use: t("Lines", "描线") },
          { token: v("--gd-control-border"), use: t("Control borders", "控件边框") },
        ],
      },
      {
        share: 20,
        name: t("Gold", "金"),
        role: t("Prices, ownership and the mark. Twenty percent is the ceiling.", "价格、所有权与标志，二成为上限"),
        token: v("--gd-gold"),
        swatches: [
          { token: v("--gd-gold"), use: t("Text and strokes", "文字与描边") },
          { token: v("--gd-gold-highlight"), use: t("Gradient start", "渐变起点") },
          { token: v("--gd-gold-deep"), use: t("Gradient end, never text", "渐变终点，不作文字") },
        ],
      },
      {
        share: 10,
        name: t("Blue", "蓝"),
        role: t("Focus, links inside the app and sync state. Always matte.", "焦点、应用内链接与同步状态，始终哑光"),
        token: v("--gd-blue"),
        swatches: [
          { token: v("--gd-blue"), use: t("Focus and sync", "焦点与同步") },
          { token: v("--gd-blue-fill"), use: t("Buttons", "按钮") },
        ],
      },
    ],
  },
  type: {
    title: t("Numerals carry the brand", "数字承载品牌"),
    lead: t(
      "Prices, domains and codes are set in JetBrains Mono with tabular figures so columns align everywhere.",
      "价格、域名与代码统一采用 JetBrains Mono 等宽数字，在任意系统上列对齐一致。",
    ),
    mono: v("JetBrains Mono"),
    monoNote: t("Self-hosted with Latin subsets under OFL-1.1.", "以 OFL-1.1 许可自托管 Latin 子集。"),
    sans: t("System interface font", "系统界面字体"),
    sansNote: t("SF Pro and PingFang on macOS, Segoe UI and YaHei on Windows.", "macOS 使用 SF Pro 与苹方，Windows 使用 Segoe UI 与微软雅黑。"),
    sansSample: t("Your platforms, your keys, one ledger", "平台独立，密钥归本地，一本台账"),
  },
  rules: {
    title: t("Do and do not", "应当与避免"),
    doTitle: t("Do", "应当"),
    dontTitle: t("Do not", "避免"),
    dos: [
      t("Leave clear space of one square hole around the mark.", "标志四周留出一个内方尺寸的安全区。"),
      t("Keep the square hole upright and empty.", "内方保持正交且镂空。"),
      t("Place the gold mark on ink or panel backgrounds.", "金色标志置于墨黑或面板底色上。"),
      t("Set every amount in JetBrains Mono.", "所有金额使用 JetBrains Mono。"),
    ],
    donts: [
      t("Rotate, stretch, recolor or outline the mark.", "旋转、拉伸、改色或描边。"),
      t("Add a glow, or blend gold into blue.", "添加辉光，或将金色与蓝色混合渐变。"),
      t("Use the gradient version below 48 px.", "在 48 px 以下使用渐变版本。"),
      t("Fill large areas or body text with gold.", "大面积填充金色，或用金色排正文。"),
    ],
  },
  usage: {
    title: t("Using the mark", "使用许可"),
    body: t(
      "These files may be used to refer to GoodDealer in articles, reviews and directories, without implying endorsement of another product.",
      "可在文章、评测与目录中使用这些文件指代 GoodDealer，但不得暗示对其他产品的背书。",
    ),
  },
};

export const notFound: Source<{ meta: PageMeta; code: string; title: string; body: string; links: string }> = {
  meta: {
    title: t("Page not found", "页面不存在"),
    description: t("This address does not match any page on gooddealer.com.", "该地址与 gooddealer.com 上的任何页面都不匹配。"),
  },
  code: v("404 // ROUTE_NOT_FOUND"),
  title: t("This page does not exist", "页面不存在"),
  body: t("The address may be mistyped, or the page may have moved. Try one of these.", "地址可能有误，或页面已移动。可从以下入口继续。"),
  links: t("Places to go next", "常用入口"),
};
