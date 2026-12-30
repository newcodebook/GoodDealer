import { PUBLIC_SITE_URL } from "../config";
import { LEGAL_LAST_CHANGED } from "./content/legal";
import { t, v, type Locale, type Pair, type Verbatim } from "./localize";
import type { IconName, OgFamily } from "./types";

/**
 * Every indexable route, once. Navigation, footer, breadcrumbs, the locale switcher, the sitemap and
 * `getStaticPaths()` all read this table, so a page cannot exist in one of them and not the others.
 */
export type RouteFamily = "core" | "products" | "platforms" | "solutions" | "resources" | "legal";
export type RouteBadge = "v2" | "target";

export interface RouteDefinition {
  readonly family: RouteFamily;
  readonly ogFamily: OgFamily;
  readonly icon: IconName;
  readonly label: Pair | Verbatim;
  readonly summary: Pair | Verbatim;
  readonly badge?: RouteBadge;
  /** Real content or legal milestone date for sitemap `<lastmod>`. Never a synthetic build date. */
  readonly lastmod?: string;
}

const definitions = {
  home: {
    family: "core", ogFamily: "home", icon: "seal",
    label: t("Home", "首页"),
    summary: t("The local-first terminal for domain investors", "面向域名投资人的本地优先终端"),
    lastmod: "2026-12-29",
  },
  pricing: {
    family: "core", ogFamily: "pricing", icon: "tag",
    label: t("Pricing", "价格"),
    summary: t("One feature set, three terms", "一套功能，三种期限"),
    lastmod: "2026-12-29",
  },
  download: {
    family: "core", ogFamily: "home", icon: "download",
    label: t("Download", "下载"),
    summary: t("macOS and Windows, with release status", "macOS 与 Windows，附发布进度"),
    lastmod: "2026-12-29",
  },
  "products/portfolio": {
    family: "products", ogFamily: "products", icon: "ledger",
    label: t("Unified Portfolio", "统一资产台账"),
    summary: t("Every registrar in one valuation ledger", "所有注册商，一本估值台账"),
    lastmod: "2026-12-29",
  },
  "products/aftermarket": {
    family: "products", ogFamily: "products", icon: "store",
    label: t("Aftermarket Sales", "交易市场挂售"),
    summary: t("List and reprice across venues and currencies", "跨市场、跨币种挂售与批量改价"),
    lastmod: "2026-12-29",
  },
  "products/dns": {
    family: "products", ogFamily: "products", icon: "globe", badge: "v2",
    label: t("DNS & Provider Switch", "DNS 与服务商切换"),
    summary: t("Verify ownership without touching email records", "验证所有权，保留邮件记录"),
    lastmod: "2026-12-29",
  },
  "products/workflows": {
    family: "products", ogFamily: "products", icon: "workflow", badge: "v2",
    label: t("Batch Workflows", "批量工作流"),
    summary: t("Diff preview, one approval, durable steps", "差异预览、一次批准、步骤可续"),
    lastmod: "2026-12-29",
  },
  "products/acquisition": {
    family: "products", ogFamily: "products", icon: "gavel", badge: "target",
    label: t("Acquisition", "域名获取"),
    summary: t("Roadmap spec: every bid is its own confirmed quote", "规划规格：每次出价单独报价确认"),
    lastmod: "2026-12-29",
  },
  "products/custody": {
    family: "products", ogFamily: "security", icon: "vault",
    label: t("Custody & Recovery", "托管与恢复"),
    summary: t("Local vault, two devices, GDBK v3 backup", "本地保险库、双设备、GDBK v3 备份"),
    lastmod: "2026-12-29",
  },
  platforms: {
    family: "platforms", ogFamily: "platforms", icon: "grid",
    label: t("All 12 platforms", "全部 12 个平台"),
    summary: t("Roles, credentials and qualification status", "角色、凭据与资格状态"),
    lastmod: "2026-12-29",
  },
  "platforms/registrars": {
    family: "platforms", ogFamily: "platforms", icon: "building",
    label: t("Registrars", "注册商"),
    summary: t("Consolidate assets across 10 registrars", "归集分散在 10 家注册商的资产"),
    lastmod: "2026-12-29",
  },
  "platforms/marketplaces": {
    family: "platforms", ogFamily: "platforms", icon: "store",
    label: t("Marketplaces", "交易市场"),
    summary: t("Venue rules, currencies and price steps", "各市场规则、币种与价格粒度"),
    lastmod: "2026-12-29",
  },
  "platforms/dns-providers": {
    family: "platforms", ogFamily: "platforms", icon: "globe",
    label: t("DNS providers", "DNS 服务商"),
    summary: t("Zone ownership and binding succession", "解析区归属与绑定接替"),
    lastmod: "2026-12-29",
  },
  "platforms/spaceship": {
    family: "platforms", ogFamily: "platforms", icon: "rocket",
    label: v("Spaceship"),
    summary: t("One key for registrar, DNS and SellerHub", "一把密钥覆盖注册商、DNS 与 SellerHub"),
    lastmod: "2026-12-29",
  },
  "platforms/cloudflare": {
    family: "platforms", ogFamily: "platforms", icon: "cloud",
    label: v("Cloudflare"),
    summary: t("User token for Registrar, DNS and zone provisioning", "用户令牌覆盖注册商读取、DNS 与建区"),
    lastmod: "2026-12-29",
  },
  "platforms/afternic": {
    family: "platforms", ogFamily: "platforms", icon: "layers",
    label: v("Afternic"),
    summary: t("500-item bulk listing, whole USD and ownership review", "每批 500 条挂售、整数美元与审核跟进"),
    lastmod: "2026-12-29",
  },
  "platforms/atom": {
    family: "platforms", ogFamily: "platforms", icon: "layers",
    label: v("Atom"),
    summary: t("Standard listings and partner API admission", "Standard 挂售与官方 API 准入门槛"),
    lastmod: "2026-12-29",
  },
  "platforms/namecheap": {
    family: "platforms", ogFamily: "platforms", icon: "shield",
    label: v("Namecheap"),
    summary: t("IPv4 allowlist and guarded whole-zone DNS writes", "IPv4 白名单与受保护整区 DNS 写入"),
    lastmod: "2026-12-29",
  },
  "platforms/godaddy": {
    family: "platforms", ogFamily: "platforms", icon: "building",
    label: v("GoDaddy"),
    summary: t("Scoped token for inventory, nameservers and TXT", "限定权限令牌处理资产、NS 与 TXT"),
    lastmod: "2026-12-29",
  },
  "platforms/sedo": {
    family: "platforms", ogFamily: "platforms", icon: "store",
    label: v("Sedo"),
    summary: t("Multi-currency fixed-price listings up to 50 per batch", "多币种一口价挂售，每批上限 50 条"),
    lastmod: "2026-12-29",
  },
  "platforms/alibaba-cloud": {
    family: "platforms", ogFamily: "platforms", icon: "cloud",
    label: t("Alibaba Cloud", "阿里云（万网）"),
    summary: t("RAM AccessKey for registrar and Alidns switching", "RAM AccessKey 覆盖万网注册商与云解析切换"),
    lastmod: "2026-12-29",
  },
  "platforms/porkbun": {
    family: "platforms", ogFamily: "platforms", icon: "building",
    label: v("Porkbun"),
    summary: t("API v3 inventory, nameservers and DNS TXT writes", "API v3 资产、NS 与 DNS TXT 写入"),
    lastmod: "2026-12-29",
  },
  "platforms/ename": {
    family: "platforms", ogFamily: "platforms", icon: "lock",
    label: t("eName", "易名（eName）"),
    summary: t("Isolated sign-in custody and CNY repricing", "隔离官方登录会话与人民币改价下架"),
    lastmod: "2026-12-29",
  },
  "platforms/22-cn": {
    family: "platforms", ogFamily: "platforms", icon: "lock",
    label: t("22.cn", "爱名网（22.cn）"),
    summary: t("Isolated sign-in custody and CNY marketplace pricing", "隔离官方登录会话与人民币一口价改价"),
    lastmod: "2026-12-29",
  },
  "platforms/dynadot": {
    family: "platforms", ogFamily: "platforms", icon: "clock",
    label: v("Dynadot"),
    summary: t("Launch-scope roadmap; no adapter written yet", "首发范围规划中，尚未编写适配器"),
    lastmod: "2026-12-29",
  },
  "solutions/bulk-listing": {
    family: "solutions", ogFamily: "products", icon: "stack",
    label: t("Bulk listing", "跨市场批量挂售"),
    summary: t("Playbook: list and verify across venues", "实战流程：跨市场挂售与验证"),
    lastmod: "2026-12-29",
  },
  "solutions/portfolio-consolidation": {
    family: "solutions", ogFamily: "products", icon: "merge",
    label: t("Consolidation", "中美米表归集"),
    summary: t("Playbook: US and Chinese registrars in one table", "实战流程：中美注册商同表管理"),
    lastmod: "2026-12-29",
  },
  "solutions/dns-migration": {
    family: "solutions", ogFamily: "products", icon: "route",
    label: t("DNS migration", "无中断 DNS 迁移"),
    summary: t("Playbook: move DNS in batches and keep email working", "实战流程：批量迁移解析并保邮件"),
    lastmod: "2026-12-29",
  },
  "solutions/device-continuity": {
    family: "solutions", ogFamily: "security", icon: "laptops",
    label: t("Device continuity", "双机交接与容灾"),
    summary: t("Playbook: hand off, take over or restore", "实战流程：交接、接管与离线恢复"),
    lastmod: "2026-12-29",
  },
  guides: {
    family: "resources", ogFamily: "guides", icon: "book",
    label: t("Guides", "操作指南"),
    summary: t("Quickstart, credentials, batches, recovery", "快速开始、凭据、批量与恢复"),
    lastmod: "2026-12-29",
  },
  "guides/quickstart": {
    family: "resources", ogFamily: "guides", icon: "clock",
    label: t("Quickstart", "快速开始"),
    summary: t("Account, active lease and first sync", "账号、活动租约与首次同步"),
    lastmod: "2026-12-29",
  },
  "guides/least-privilege-credentials": {
    family: "resources", ogFamily: "guides", icon: "key",
    label: t("Least-privilege credentials", "最小权限凭据"),
    summary: t("The exact scopes each platform key needs", "各平台密钥所需的最小权限"),
    lastmod: "2026-12-29",
  },
  "guides/batch-diff-and-risk-ritual": {
    family: "resources", ogFamily: "guides", icon: "diff",
    label: t("Batch diffs and risk", "批量差异与风险"),
    summary: t("Read a preview and skip the risky subset", "读懂预览，跳过高风险子集"),
    lastmod: "2026-12-29",
  },
  "guides/portable-backup-recovery": {
    family: "resources", ogFamily: "guides", icon: "archive",
    label: t("Portable backup", "便携备份"),
    summary: t("Create, open offline and import GDBK v3", "创建、离线打开与导入 GDBK v3"),
    lastmod: "2026-12-29",
  },
  compare: {
    family: "resources", ogFamily: "pricing", icon: "scale",
    label: t("Compare approaches", "方案对比"),
    summary: t("Local-first against spreadsheets, SaaS and scripts", "本地优先与表格、云端 SaaS 及脚本对比"),
    lastmod: "2026-12-29",
  },
  security: {
    family: "resources", ogFamily: "security", icon: "shield",
    label: t("Security", "安全"),
    summary: t("What is enforced, and what is still pending", "已强制执行的边界与待验收项"),
    lastmod: "2026-12-29",
  },
  glossary: {
    family: "resources", ogFamily: "guides", icon: "letters",
    label: t("Glossary", "术语表"),
    summary: t("Domain investing and architecture terms", "域名投资与架构术语"),
    lastmod: "2026-12-29",
  },
  changelog: {
    family: "resources", ogFamily: "guides", icon: "history",
    label: t("Changelog", "更新日志"),
    summary: t("Repository milestones with their gates", "仓库里程碑与对应门槛"),
    lastmod: "2026-12-25",
  },
  about: {
    family: "resources", ogFamily: "home", icon: "info",
    label: t("About", "关于"),
    summary: t("Built by an investor, for the same work", "由投资人为同样的工作而建"),
    lastmod: "2026-12-29",
  },
  brand: {
    family: "resources", ogFamily: "home", icon: "seal",
    label: t("Brand", "品牌"),
    summary: t("Coin Seal, color tokens and numerals", "Coin Seal、色彩令牌与数字字形"),
    lastmod: "2026-12-29",
  },
  privacy: {
    family: "legal", ogFamily: "security", icon: "lock",
    label: t("Privacy", "隐私"),
    summary: t("What is stored, where, and by whom", "数据存储位置、范围与责任方"),
    lastmod: LEGAL_LAST_CHANGED,
  },
  terms: {
    family: "legal", ogFamily: "pricing", icon: "doc",
    label: t("Terms", "条款"),
    summary: t("Plans, devices and responsibilities", "方案、设备与责任边界"),
    lastmod: LEGAL_LAST_CHANGED,
  },
  "refund-policy": {
    family: "legal", ogFamily: "pricing", icon: "refund",
    label: t("Refund policy", "退款政策"),
    summary: t("Full refund within 14 days of a first purchase", "首次购买 14 天内全额退款"),
    lastmod: LEGAL_LAST_CHANGED,
  },
} as const satisfies Record<string, RouteDefinition>;

export type RouteKey = keyof typeof definitions;
export const routes: Readonly<Record<RouteKey, RouteDefinition>> = definitions;
export const routeKeys = Object.keys(definitions) as RouteKey[];

export const isRouteKey = (key: string): key is RouteKey => Object.hasOwn(definitions, key);
export const routesInFamily = (family: RouteFamily): RouteKey[] =>
  routeKeys.filter((key) => routes[key].family === family);

type SlugOf<P extends string> = Extract<RouteKey, `${P}/${string}`> extends `${P}/${infer S}` ? S : never;
export type ProductSlug = SlugOf<"products">;
export type PlatformSlug = SlugOf<"platforms">;
export type SolutionSlug = SlugOf<"solutions">;
export type GuideSlug = SlugOf<"guides">;

/** `getStaticPaths()` rows for one extensible collection. */
export function slugPaths<P extends "products" | "platforms" | "solutions" | "guides">(collection: P) {
  return routeKeys
    .filter((key) => key.startsWith(`${collection}/`))
    .map((key) => ({ params: { slug: key.slice(collection.length + 1) as SlugOf<P> } }));
}

/** Site-relative path. Only the two locale roots end in a slash. */
export function routePath(key: RouteKey, locale: Locale): string {
  const path = key === "home" ? "/" : `/${key}`;
  return locale === "zh" ? `/zh${path}` : path;
}

export const routeUrl = (key: RouteKey, locale: Locale): string => `${PUBLIC_SITE_URL}${routePath(key, locale)}`;

export const routeText = (value: Pair | Verbatim, locale: Locale): string =>
  "en" in value ? value[locale] : value.text;

export const routeLabel = (key: RouteKey, locale: Locale): string => routeText(routes[key].label, locale);

export const routeSummary = (key: RouteKey, locale: Locale): string => routeText(routes[key].summary, locale);
