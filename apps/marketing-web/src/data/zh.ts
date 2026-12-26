// marketing-web 中文内容（zh-CN 默认 locale）。公开落地页（漏斗顶部）。产品尚未发布：
// 文案不得让人以为现在可以购买、下载或正式使用。所有能力文案锚定
// docs/PRODUCT_REQUIREMENTS.md，严守首版诚实边界：无后台轮询 / OS 唤醒 / Cloud Relay / 无人值守执行 /
// 自动下架；平台账号身份与凭据永不上传云端
// （用户可自行把加密凭据写入离线备份，因此不写「永不离开设备」）；云同步是强制异步复制（无永久纯本地模式），
// Desktop 业务先写本地数据库，并可在已验证离线授权窗口内继续运行；最多两台设备、单 Active；
// publish/公开展示是未来功能，不宣传。定价与 account-web 一致。
//
// 文案语气：面向客户、结果导向。不用开发者术语（无「凭据/回滚/增量同步/轮询/Punycode/
// Priority-0/Active 设备/非秘密业务数据」）。技术准确性不变，用日常语言表达。
import type { MkData, PageMeta } from "./types";

export const meta: PageMeta = {
  lang: "zh-Hans",
  title: "GoodDealer — 域名批量管理软件 | 多注册商、多平台一处掌控",
  description:
    "开发中的域名管理桌面软件：跨注册商与销售平台统一资产表、批量上架、所有权验证与价格更新。API 密钥和平台凭据不会上传到我们的云端。计划支持 macOS 与 Windows。",
  ogLocale: "zh_CN",
  ogTitle: "GoodDealer — 域名批量管理软件",
  ogDescription: "开发中：多注册商域名统一管理，批量上架、所有权验证、价格同步。API 密钥和平台凭据不会上传到我们的云端。",
  twitterTitle: "GoodDealer — 域名批量管理软件",
  twitterDescription: "开发中：多注册商域名统一管理，批量上架、所有权验证、价格同步。平台凭据不上云。",
  jsonLd: [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "GoodDealer",
      applicationCategory: "BusinessApplication",
      operatingSystem: "macOS, Windows",
      description:
        "开发中的域名批量管理桌面软件：从多个注册商统一管理域名资产，批量上架到销售平台，验证所有权，同步价格。API 密钥和平台凭据不会上传到我们的云端。",
    },
  ],
};

export const data: MkData = {
  nav: [
    ["features", "功能"],
    ["platforms", "平台"],
    ["demo", "演示"],
    ["security", "安全"],
    ["pricing", "定价"],
    ["faq", "FAQ"],
  ],
  hero: {
    sub: "注册信息、DNS、价格、上架状态统一管理；两台设备同步数据，随时切换工作。",
    ctaPrimary: "了解如何运作",
    ctaSecondary: "查看定价",
    trust: "你的 API 密钥和平台凭据不会上传——GoodDealer 云端只同步域名和价格等业务数据。",
  },
  // 好处盘点 — outcomes (what you GET), framed as before→after. Distinct from pillars (what it DOES).
  benefits: [
    { metric: "1 屏", title: "不再逐平台登录核对", from: "4 个平台 · 5 个账户来回切换", to: "注册商 · DNS · 销售状态一处总览" },
    { metric: "批量", title: "几百个域名一次改完", from: "逐个改价、逐个上下架", to: "筛选后批量执行，先看改动再提交" },
    { metric: "本地", title: "凭据掌控权在你手里", from: "把账号密码托管给第三方", to: "API 密钥和平台凭据存在你的电脑上，不进入我们的云端" },
    { metric: "优先", title: "售出提醒、跨平台下架", from: "卖掉了还在为死域名续费", to: "主动刷新发现售出后，优先生成跨平台下架清单" },
  ],
  // 核心流程 — the core loop, auto-cycled on the page for a dynamic walkthrough.
  workflow: [
    { k: "01", title: "筛选资产", desc: "按标签、注册商、后缀、上架状态与到期日，筛出要处理的域名。" },
    { k: "02", title: "预览改动", desc: "逐项列出即将发生的变化、风险提示与不支持项；高风险单列，可跳过。" },
    { k: "03", title: "确认并执行", desc: "用你自己的 API 密钥或凭据连接各平台，确认操作计划后由软件代为执行。" },
    { k: "04", title: "同步与纠正", desc: "操作结果自动同步到另一台设备；失败项可重试，已完成的改动通过新的、可审阅的纠正操作处理。" },
  ],
  // 功能动效 — features shown THROUGH motion (not static screenshots). Each panel loops a demonstration of the
  // real mechanic. Honesty: listing/pricing carry a user "确认执行" beat (not unattended); verify polling &
  // sync propagation are automatic. Alternating image/text rows. Reduced-motion freezes on a resolved frame.
  showcase: [
    { side: "left", tag: "统一归集", title: "多注册商域名，归到一张表", desc: "从 Spaceship、GoDaddy、Porkbun、阿里云把域名导入统一资产表，自动识别并合并重复域名。", anim: "aggregate" },
    { side: "right", tag: "批量上架", title: "确认后批量上架到多个销售平台", desc: "确认操作计划后，一批域名同时上架到 Atom、SellerHub、Afternic，状态逐个更新。", anim: "list" },
    { side: "left", tag: "自动验证", title: "平台验证，软件自动批量完成", desc: "上架前各销售平台要求验证域名所有权。软件自动为一整批域名写入验证记录、等待生效、确认通过——不用逐个手动操作。", anim: "verify" },
    { side: "right", tag: "价格同步", title: "改一次价，支持的平台同步更新", desc: "确认批量改价后，结果同步到已支持的销售平台和第二台设备；发现错误时，重新审阅并提交一项纠正改动。", anim: "sync" },
  ],
  pillars: [
    { k: "资产库", title: "统一资产库", body: "从已连接的 Spaceship、GoDaddy、Porkbun 等注册商读取域名；未接入平台的域名可手动添加。自动识别重复域名。注册商、到期日、续费价、锁定状态与 DNS 服务商一屏可见。", items: ["标签 · 投资组合 · 购入成本 · 备注", "浮盈浮亏随售价一并显示"] },
    { k: "销售", title: "多平台销售管理", body: "查看 Atom、SellerHub、Afternic 的上架状态，批量设置一口价、最低报价与各平台售价；平台上的价格被手动改过时自动提醒。", items: ["同平台多账户分别管理", "不支持自动化的平台会生成手工操作指引"] },
    { k: "DNS", title: "DNS 与所有权验证", body: "自动识别域名实际使用的 DNS 服务商，在 Cloudflare 或注册商 DNS 添加验证记录，不会覆盖你已有的邮件相关设置（SPF / DKIM / DMARC）。", items: ["修改 DNS 服务商前单独确认风险", "自动等待 DNS 生效并检查验证结果"] },
    { k: "批量", title: "批量操作，先看再改", body: "按标签、注册商、后缀、上架状态与到期日筛选，批量改价、上下架、改 DNS。执行前逐项列出即将发生的变化、风险提示与不支持项。", items: ["确认按钮显示精确操作数量", "结果按成功 / 失败 / 等待生效 / 需手工处理分类显示"] },
  ],
  security: {
    title: "你的平台凭据，不会上传到我们的云端",
    sub: "这和「把账号交给第三方托管」完全不同。",
    points: [
      { t: "本地执行", tone: "gold", d: "批量操作由你当前操作的电脑直接执行到各平台。API 密钥和平台凭据保存在这台电脑的系统密钥库中，不会上传到我们的云端，GoodDealer 也读不到。" },
      { t: "云端同步", tone: "blue", d: "域名、价格、上架状态等业务数据同步到 GoodDealer 云端，供第二台设备查看。云端不存储任何 API 密钥或平台凭据。" },
      { t: "两台设备 · 一台操作", tone: "gold", d: "最多绑定两台电脑，任何时候只有一台能执行操作；另一台只能查看。换第三台需要先解绑旧设备。" },
      { t: "你确认，软件执行", tone: "blue", d: "API 密钥和平台凭据由你在安全的系统窗口中亲自输入。软件只在你确认操作计划后代为执行；平台要求额外验证时，该步骤会等待你处理。" },
    ],
  },
  plans: [
    { key: "monthly", name: "月付", price: 9.8, unit: "/月", period: "按月续费 · 随时取消" },
    { key: "annual", name: "年付", price: 98, unit: "/年", sub: "≈ $8.2/月 · 省 17%", period: "按年续费 · 随时取消" },
    { key: "ten-year", name: "10 年特惠", price: 498, unit: "/10 年", sub: "一次预付 · 固定 10 年", period: "不自动续费 · 到期可续购", gold: true },
  ],
  planFeatures: ["完整功能 · 资产库 · 销售 · DNS · 批量操作", "最多两台电脑 · 一台操作", "平台凭据不上传", "首次购买 14 天内可全额退款"],
  planNote: "以下为计划中的首发价格，以美元计，不含税；目前尚未开放购买。三个方案功能完全一样，区别只在时长。付款将由 Stripe 处理，GoodDealer 不接触你的卡号。",
  faq: [
    { q: "现在可以购买或下载 GoodDealer 吗？", a: "还不可以。桌面客户端仍在开发中，目前没有公开下载，也未开放购买。首发计划支持 macOS 与 Windows。" },
    { q: "会自动监控售出并自动下架吗？", a: "不会。应用关闭后不会执行任何操作，未经你确认也不会下架。当刷新或其他操作发现域名已售出时，软件按设计会生成跨平台下架清单，由你确认后执行。" },
    { q: "我的 API 密钥和平台凭据会上传吗？", a: "不会。它们保存在你电脑的系统密钥库中，不会上传；平台账号资料和连接名称也只留在本机。GoodDealer 云端和运营后台都无法读取；云端只保存允许同步的域名、价格等业务副本。" },
    { q: "能绑定几台设备？", a: "最多两台电脑，任何时候只有一台能执行操作，另一台只能查看。换第三台需先解绑旧设备；如果解绑的是正在操作的那台，新设备需要等旧设备完成当前操作后才能接管。" },
    { q: "支持哪些注册商与平台？", a: "目前都还没有正式开放。测试中：Cloudflare、Spaceship（含 SellerHub）、Afternic、Atom、GoDaddy、Porkbun、Sedo、Namecheap、阿里云、易名与 22.cn。计划中：Dynadot，以及通过阿里云出售域名。每个平台都要通过兼容性与安全检查后才会开放；未接入平台的域名可手动添加。" },
    { q: "有纯本地、不联网的模式吗？", a: "没有永久纯本地模式：云同步会自动复制允许同步的业务副本，供另一台电脑恢复和查看。但桌面客户端始终先把业务变更写入本机加密数据库；完成账号与设备授权后，在已验证的离线授权窗口内仍可继续本地业务，网络恢复后再同步排队变更。平台账号资料、API 密钥和其他平台凭据不会上传。" },
    { q: "10 年特惠授权会自动续费吗？", a: "不会。10 年特惠授权一次预付 10 年，到期后不自动续费；月付和年付可随时取消，到期后不再续费。" },
  ],
  availability: {
    title: "尚未开放",
    sub: "GoodDealer 仍在开发中，目前没有可下载或可购买的版本。",
    note: "首发计划支持 macOS 与 Windows，准备就绪后会更新本页。",
  },
  // 支持平台 — every platform name is an SEO anchor. Honesty: gold marks platforms under test, not availability.
  platforms: {
    registrars: {
      title: "域名注册商",
      sub: "读取域名资产、到期日、锁定状态与 DNS 信息",
      items: [
        { name: "Spaceship", status: "testing" },
        { name: "GoDaddy", status: "testing" },
        { name: "Porkbun", status: "testing" },
        { name: "Namecheap", status: "testing" },
        { name: "阿里云(万网)", status: "testing" },
        { name: "Cloudflare Registrar", status: "testing" },
        { name: "易名", status: "testing" },
        { name: "22.cn", status: "testing" },
        { name: "Dynadot", status: "planned" },
      ],
    },
    sales: {
      title: "域名销售平台",
      sub: "上架、改价、查询状态与所有权验证",
      items: [
        { name: "Afternic", status: "testing" },
        { name: "Atom", status: "testing" },
        { name: "Spaceship SellerHub", status: "testing" },
        { name: "Sedo", status: "testing" },
        { name: "易名", status: "testing" },
        { name: "22.cn", status: "testing" },
        { name: "阿里云", status: "planned" },
      ],
    },
    dns: {
      title: "DNS 管理平台",
      sub: "添加验证记录、等待生效、避免覆盖邮件设置",
      items: [
        { name: "Cloudflare", status: "testing" },
        { name: "Spaceship", status: "testing" },
        { name: "GoDaddy", status: "testing" },
        { name: "Porkbun", status: "testing" },
        { name: "Namecheap", status: "testing" },
        { name: "阿里云 DNS", status: "testing" },
        { name: "易名", status: "testing" },
        { name: "22.cn", status: "testing" },
        { name: "Dynadot", status: "planned" },
      ],
    },
  },
  footer: {
    tagline: "平台凭据不上传 · 域名批量管理 · 多设备同步",
    cols: [
      ["产品", [["features", "功能"], ["platforms", "平台"], ["security", "安全模型"]]],
      ["发布", [["availability", "发布状态"], ["pricing", "计划定价"], ["faq", "常见问题"]]],
    ],
  },
  // ui — component-level strings (section headers, eyebrows, diagram labels, animation captions).
  ui: {
    shell: { availability: "发布状态", footerLegal: "开发中 · 尚未发售", otherLang: { label: "English", href: "/", lang: "en" } },
    hero: { eyebrowSub: "域名资产管理 · 开发中", titleBefore: "分散在多个注册商\n与平台的域名，", titleGold: "一处掌控" },
    benefits: { tag: "功能亮点", tagSub: "你得到什么", h2: "多注册商域名，统一批量管理", lead: "不再在注册商和销售平台之间来回切换——筛选、改价、上架、验证，一处完成。", from: "从", to: "到" },
    pillars: { tag: "核心场景", tagSub: "四项核心能力", h2: "从资产库到批量操作", lead: "注册商、DNS、销售平台各管各的；GoodDealer 把它们统一成一张可以批量操作、先看后改的域名总表。" },
    workflow: { tag: "核心流程", tagSub: "一次批量操作的四步", h2: "筛选 · 预览 · 确认 · 同步", lead: "每一次批量操作都走同一条路径——先看清即将发生的变化，再由你确认执行。" },
    showcase: {
      tag: "功能",
      tagSub: "示意动画 · 示例数据",
      h2: "它将如何运作",
      aggWin: "统一归集 · 资产库",
      aggSrc: "域名注册商",
      aggDomain: "域名",
      aggRegistrar: "注册商",
      aggExpiry: "到期",
      aggAlibaba: "阿里云",
      aggNote: "连接注册商即批量拉取 · 整批沿线汇入 · 一次插入多行",
      listWin: "批量上架 · 域名 × 平台",
      listListed: "在售 ✓",
      listDone: "已上架 12 项 · 3 平台",
      listBody: ["把选中的 ", "4", " 个域名上架到 Atom · SellerHub · Afternic 共 ", "3", " 个销售平台。"],
      listDialog: "提交批量上架任务",
      listCancel: "取消",
      listConfirm: "确认提交",
      listNote: "提交任务后软件自动跨平台上架 · — 未上架，在售 ✓ 已上架",
      verifyWin: "自动执行平台验证",
      verifyLive: "自动执行中",
      verifyHead: "· 软件为一批域名自动跑平台验证",
      verifyDomain: "域名",
      verifyPlatform: "销售平台",
      verifyStatus: "验证",
      verifyWait: "待验证",
      verifyIng: "验证中",
      verifyOk: "已验证",
      verifyNote: "软件自动写入验证记录、等待生效、确认通过 · 不用逐个手动操作",
      syncWin: "价格同步 · 改一次价",
      syncBin: "BIN 一口价",
      syncDevice: "设备 2",
      syncNote: "改一次价 · 脉冲沿辐条射向各平台与设备 · 逐个同步",
    },
    platforms: { tag: "平台覆盖", tagSub: "注册商 · 销售 · DNS", h2: "首发计划支持十二个平台", lead: "金色表示集成正在测试的平台，其余为计划中。目前都还没有正式开放：每个平台都要先通过兼容性与安全检查。", planned: "计划中", footerNote: "■ 金色边框 = 测试中，尚未开放 · 未接入平台的域名可手动添加" },
    security: {
      tag: "安全模型",
      tagSub: "平台凭据不上传 · 云端只读",
      neverLeaves: "不会上传到我们的云端",
      localNode: { title: "你的电脑", sub: "操作在这台执行", items: ["API 密钥", "平台凭据", "登录会话"] },
      arrow: { label: "只同步业务数据", sub: "不含凭据" },
      cloudNode: { title: "GoodDealer 云端", sub: "供第二台设备查看", items: ["域名 · 价格 · 上架状态", "操作记录（不含凭据）"] },
    },
    pricing: { tag: "定价", tagSub: "月付 · 年付 · 10 年", h2: "选一个时长，功能完全一样", oneTime: "一次预付" },
    faq: { tag: "常见问题", tagSub: "边界与承诺", h2: "把边界说清楚" },
    availability: { tag: "发布状态", tagSub: "macOS · Windows" },
  },
};
