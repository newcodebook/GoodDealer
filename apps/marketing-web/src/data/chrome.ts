import type { SiteCopy } from "./chrome-types";
import { COMMERCIAL } from "./commercial";
import { t, v, type Source } from "./localize";

/**
 * Shared interface copy across every page.
 * Chinese UI chrome follows the brand rule: zero second-person pronouns ("您"/"你"), direct
 * factual statements and imperatives only.
 */
export const chrome: Source<SiteCopy> = {
  skip: t("Skip to main content", "跳到主要内容"),
  announcement: {
    label: t("Release status announcement", "发布状态公告"),
    text: t(
      "Pre-release: one execution engine now runs listing, pricing and DNS switching",
      "预发布阶段：上架、改价与 DNS 切换已由同一套执行引擎处理",
    ),
    link: t("Read the changelog", "查看更新日志"),
  },
  nav: {
    label: t("Main navigation", "主导航"),
    mobileLabel: t("Mobile navigation", "移动端导航"),
    products: t("Products", "产品"),
    platforms: t("Platforms", "平台"),
    solutions: t("Solutions", "解决方案"),
    resources: t("Resources", "资源"),
    pricing: t("Pricing", "价格"),
    topPlatforms: t("Top platforms", "主要平台"),
    byRole: t("By role", "按角色"),
    latest: t("Latest changes", "最近更新"),
    learn: t("Learn and trust", "学习与信任"),
    preRelease: t("Pre-release", "预发布"),
    releaseStatus: t("Launch progress", "上线进度"),
    account: t("Account", "账号"),
    preferences: t("Preferences", "偏好设置"),
    accountTitle: t("GoodDealer Account", "GoodDealer 账号"),
    accountPreRelease: t("Sign-in and registration open with the first signed release.", "登录与注册随首个签名版本开放。"),
    createAccount: t("Create account", "注册账号"),
    releaseGroup: t("Release", "发布"),
    signIn: t("Sign In", "登录"),
    download: t("Download", "下载"),
    menu: t("Menu", "菜单"),
    dialogLabel: t("Site navigation", "站点导航"),
    closeMenu: t("Close menu", "关闭菜单"),
    language: t("Language", "语言"),
    productNav: t("Product lines", "产品线"),
    onThisPage: t("On this page", "本页内容"),
    home: t("GoodDealer home", "GoodDealer 首页"),
    breadcrumb: t("Breadcrumb", "面包屑导航"),
    footer: t("Footer", "页脚"),
  },
  anchors: {
    screens: t("Screens", "界面"),
    rules: t("Rules", "规则"),
    details: t("Details", "细节"),
    faq: t("FAQ", "常见问题"),
  },
  badges: { target: t("Planned", "规划中") },
  app: {
    pictured: t(
      "In development for macOS and Windows. Pictured: the real application with sample data.",
      "macOS 与 Windows 版本开发中。图为真实应用界面，数据为示例。",
    ),
    risk: {
      routine: t("Routine", "常规"),
      attention: t("Attention", "需留意"),
      high: t("High risk", "高风险"),
    },
    step: {
      done: t("Done", "完成"),
      active: t("Running", "执行中"),
      waiting: t("Waiting", "等待"),
      manual: t("Action needed", "待人工处理"),
    },
  },
  status: {
    enforced: t("Enforced", "已强制执行"),
    local: t("Local-Only", "仅存本机"),
    pending: t("Not done yet", "待完成"),
    excluded: t("Excluded in V1", "V1 不包含"),
  },
  audit: {
    control: t("Control", "控制项"),
    status: t("Status", "状态"),
    detail: t("What it means", "含义"),
  },
  compare: {
    feature: t("What to compare", "对比项"),
    yes: t("Yes", "支持"),
    no: t("No", "不支持"),
    partial: t("Partly", "部分支持"),
  },
  copy: {
    action: t("Copy", "复制"),
    done: t("Copied", "已复制"),
    failed: t("Copy failed", "复制失败"),
    link: t("Copy link to term", "复制术语链接"),
  },
  filter: {
    label: t("Filter by role", "按角色筛选"),
    all: t("All", "全部"),
    registrar: t("Registrar", "注册商"),
    dns: v("DNS"),
    marketplace: t("Marketplace", "交易市场"),
    acquisition: t("Acquisition", "获取"),
    count: t("{n} of {total} platforms shown", "显示 {n} 个平台，共 {total} 个"),
  },
  platformPage: {
    testing: t(
      "In testing means built and running in development tests. No action has passed on a real account yet.",
      "“测试中”指已经实现，并在开发测试中运行；目前还没有操作在真实账户上通过测试。",
    ),
    related: t("Often connected together", "常与它一起连接"),
  },
  platformState: {
    testing: t("In testing", "测试中"),
    planned: t("Planned", "计划中"),
    review: t("Under review", "核实中"),
    none: t("Not offered", "不提供"),
  },
  feedLabel: t("Updates feed", "更新订阅源"),
  footer: {
    tagline: t("The local-first terminal for domain investors.", "面向域名投资人的本地优先终端。"),
    products: t("Products", "产品"),
    platforms: t("Platforms", "平台"),
    solutions: t("Solutions", "解决方案"),
    resources: t("Resources", "资源"),
    company: t("Company", "公司"),
    legal: t("Legal", "法律"),
    payment: t("Payments will run on Stripe-hosted checkout. GoodDealer never sees a card number.", "付款将由 Stripe 托管结账处理，GoodDealer 不接触卡号。"),
    status: t("Pre-release", "预发布"),
    signIn: t("Account sign-in", "账号登录"),
  },
  pricing: {
    plansTitle: t("Subscription plans", "订阅方案"),
    plans: [
      {
        key: "monthly",
        name: t("Monthly", "月付"),
        price: v(COMMERCIAL.plans.monthly.display),
        unit: t("/mo", "/月"),
        sub: t("Billed every month", "按月计费"),
        renewal: t("Renews monthly. Cancel anytime and keep access to the end of the paid month.", "每月自动续费，可随时取消，可用至已付月份结束。"),
        cta: t("Open account", "前往账号"),
        features: [
          { t: t("Every feature, no tiers", "全部功能，不分档位"), hint: t("All three plans unlock the same capabilities. Only the term differs.", "三种方案功能完全相同，区别只在期限。") },
          { t: t("Two bound computers", "可绑定两台电脑"), hint: t("One Active device executes; the other stays on read-only Standby.", "一台 Active 主控设备执行操作，另一台 Standby 待命只读。") },
          { t: t("All connected platforms", "全部已连接平台") },
          { t: t("Portable encrypted backup", "便携加密备份") },
        ],
      },
      {
        key: "annual",
        name: t("Annual", "年付"),
        price: v(COMMERCIAL.plans.annual.display),
        unit: t("/yr", "/年"),
        sub: t(
          `${COMMERCIAL.plans.annual.monthlyEquivalent} a month, billed yearly`,
          `折合每月 ${COMMERCIAL.plans.annual.monthlyEquivalent}，按年计费`,
        ),
        badge: t("Save 17%", "节省 17%"),
        renewal: t("Renews yearly. Cancel anytime and keep access to the end of the paid year.", "每年自动续费，可随时取消，可用至已付年度结束。"),
        cta: t("Open account", "前往账号"),
        features: [
          { t: t("Every feature, no tiers", "全部功能，不分档位"), hint: t("All three plans unlock the same capabilities. Only the term differs.", "三种方案功能完全相同，区别只在期限。") },
          { t: t("Two bound computers", "可绑定两台电脑"), hint: t("One Active device executes; the other stays on read-only Standby.", "一台 Active 主控设备执行操作，另一台 Standby 待命只读。") },
          { t: t("All connected platforms", "全部已连接平台") },
          { t: t("Portable encrypted backup", "便携加密备份") },
        ],
      },
      {
        key: "ten-year",
        name: t("10-Year Special", "十年期特惠"),
        price: v(COMMERCIAL.plans["ten-year"].display),
        unit: t("/10 yrs", "/10 年"),
        sub: t(
          `${COMMERCIAL.plans["ten-year"].monthlyEquivalent} a month, prepaid once`,
          `折合每月 ${COMMERCIAL.plans["ten-year"].monthlyEquivalent}，一次预付`,
        ),
        badge: t("Prepaid", "预付"),
        renewal: t("A fixed ten-year term. It never renews by itself and is not a permanent license.", "固定十年期限，不会自动续费，也不是永久授权。"),
        cta: t("Open account", "前往账号"),
        features: [
          { t: t("Every feature, no tiers", "全部功能，不分档位"), hint: t("All three plans unlock the same capabilities. Only the term differs.", "三种方案功能完全相同，区别只在期限。") },
          { t: t("Two bound computers", "可绑定两台电脑"), hint: t("One Active device executes; the other stays on read-only Standby.", "一台 Active 主控设备执行操作，另一台 Standby 待命只读。") },
          { t: t("All connected platforms", "全部已连接平台") },
          { t: t("No renewal charge to track", "无需留意续费扣款") },
        ],
      },
    ],
    note: t(
      "Planned launch prices in US dollars, excluding tax. Checkout opens with the first public release and will be handled by Stripe.",
      "以上为计划首发价格，以美元计，不含税。结账随首个公开版本开放，由 Stripe 托管处理。",
    ),
    planned: t("Checkout opens at v1.0", "结账随 v1.0 开放"),
    plannedBadge: t("Planned launch price", "计划首发价"),
    releaseGateCta: t("See launch progress", "查看上线进度"),
    includes: t("Included", "包含内容"),
  },
  launch: {
    title: t("Hear when it opens", "第一时间知道何时开放"),
    body: t(
      "Follow the updates feed, no account needed, or ask about launch at [hello@gooddealer.com](mailto:hello@gooddealer.com).",
      "订阅更新动态，无需注册账号；也可以发邮件到 [hello@gooddealer.com](mailto:hello@gooddealer.com) 询问上线安排。",
    ),
    feed: t("Updates feed", "更新订阅源"),
  },
  conversion: {
    eyebrow: t("Local-first terminal", "本地优先终端"),
    title: t("Run the whole portfolio from one desk", "在一张工作台上管理全部域名"),
    body: t(
      "See how far along the macOS and Windows versions are, or read the prices first.",
      "查看 macOS 与 Windows 版本的进展，或先了解价格。",
    ),
    primary: t("See launch progress", "查看上线进度"),
    secondary: t("See pricing", "查看价格"),
    note: t("In development. There is nothing to download yet.", "开发中，暂未开放下载。"),
    specs: [
      t("macOS & Windows", "macOS 与 Windows"),
      t("No keys in the cloud", "密钥不上云"),
      t("Offline backup", "离线备份"),
    ],
  },
};
