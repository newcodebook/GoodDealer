import { t, v, type Locale, type Pair, type Verbatim } from "../../localize";
import { routePath, type RouteKey } from "../../routes";
import type { PlatformId } from "../../types";

/**
 * What each launch platform is meant to do and how far this repository has taken it.
 * Per-role states summarize `packages/protocol/src/domain-providers/capability-manifest.ts`
 * (cross-checked by `scripts/marketing-truth-policy.test.mjs`):
 * - "testing": at least one adapter capability is implemented and awaiting ADR-0027 qualification
 * - "planned": official API offers it (or planned in launch scope); not yet implemented
 * - "review": official support or private contract is still being checked
 * - "none": platform does not offer this role
 */
export const platformRoles = ["registrar", "dns", "marketplace", "acquisition"] as const;
export type PlatformRole = (typeof platformRoles)[number];
export type RoleState = "testing" | "planned" | "review" | "none";
export type Channel = "api" | "native" | "undecided";

export interface Platform {
  readonly id: PlatformId;
  readonly name: Pair | Verbatim;
  /** Two-letter mono plate. Third-party logos are not reproduced. */
  readonly plate: string;
  readonly roles: Readonly<Record<PlatformRole, RoleState>>;
  readonly channel: Channel;
  readonly credential: Pair | Verbatim;
  readonly note: Pair | Verbatim;
  readonly route: RouteKey;
}

const roles = (registrar: RoleState, dns: RoleState, marketplace: RoleState, acquisition: RoleState) => ({
  registrar,
  dns,
  marketplace,
  acquisition,
});

export const platforms: readonly Platform[] = [
  {
    id: "cloudflare",
    name: v("Cloudflare"),
    plate: "CF",
    roles: roles("testing", "testing", "none", "planned"),
    channel: "api",
    credential: t("User API token (scoped)", "限定权限的用户 API 令牌"),
    note: t(
      "Registrar inventory, zone provisioning and TXT checks. Registrar nameserver changes become a guided task.",
      "注册商资产读取、建区与 TXT 验证；注册商侧 NS 变更转为人工引导任务。",
    ),
    route: "platforms/cloudflare",
  },
  {
    id: "spaceship",
    name: v("Spaceship"),
    plate: "SP",
    roles: roles("testing", "testing", "testing", "planned"),
    channel: "api",
    credential: t("One key and secret pair", "一组 Key 与 Secret"),
    note: t(
      "One connection serves registrar, DNS and SellerHub with independent per-role preflight.",
      "单一连接覆盖注册商、DNS 与 SellerHub，各角色独立预检权限。",
    ),
    route: "platforms/spaceship",
  },
  {
    id: "afternic",
    name: v("Afternic"),
    plate: "AF",
    roles: roles("none", "none", "testing", "none"),
    channel: "api",
    credential: t("Account-level key and secret", "账号级 Key 与 Secret"),
    note: t(
      "Bulk upsert up to 500 domains, whole USD, terms, delist and ownership review resubmission.",
      "每批最多 500 个域名，整数美元，支持条款调整、下架与审核重提。",
    ),
    route: "platforms/afternic",
  },
  {
    id: "atom",
    name: v("Atom"),
    plate: "AT",
    roles: roles("planned", "planned", "testing", "planned"),
    channel: "api",
    credential: t("Account API token (beta)", "审批后签发的 API 令牌"),
    note: t(
      "Standard listing creation, observation and delisting. Seller API admission is gated by Atom.",
      "Standard 挂售创建、读取与下架；Seller API 准入由 Atom 审批。",
    ),
    route: "platforms/atom",
  },
  {
    id: "namecheap",
    name: v("Namecheap"),
    plate: "NC",
    roles: roles("testing", "testing", "none", "review"),
    channel: "api",
    credential: t("API user, key and allowed IPv4", "API 用户、密钥与白名单 IPv4"),
    note: t(
      "Fail-closed whole-zone DNS writes abort if records are inactive, unsupported, or reach 799+.",
      "整区覆写带失败关闭保护：遇到未激活、不支持类型或 ≥799 条记录立即拒写。",
    ),
    route: "platforms/namecheap",
  },
  {
    id: "godaddy",
    name: v("GoDaddy"),
    plate: "GD",
    roles: roles("testing", "testing", "none", "review"),
    channel: "api",
    credential: t("Scoped access token (PAT)", "限定权限的访问令牌"),
    note: t(
      "Inventory, nameservers, DNS reads and TXT verification via Domains v3.1.0.",
      "基于 Domains v3.1.0 读取资产、NS、解析记录并追加 TXT 验证。",
    ),
    route: "platforms/godaddy",
  },
  {
    id: "sedo",
    name: v("Sedo"),
    plate: "SD",
    roles: roles("none", "none", "testing", "planned"),
    channel: "api",
    credential: t("Partner ID, sign key and account login", "Partner ID、签名密钥与账户登录"),
    note: t(
      "Fixed-price listings in USD, EUR or GBP up to 50 per SOAP request.",
      "支持 USD、EUR 与 GBP 一口价挂售，SOAP 单批上限 50 条。",
    ),
    route: "platforms/sedo",
  },
  {
    id: "alibaba-cloud",
    name: t("Alibaba Cloud", "阿里云（万网）"),
    plate: "AL",
    roles: roles("testing", "testing", "planned", "planned"),
    channel: "api",
    credential: t("RAM AccessKey pair", "RAM 子账号 AccessKey"),
    note: t(
      "Registrar and Alidns zone creation/import with async task reconciliation.",
      "万网注册商与云解析建区导入，支持异步任务回读对账。",
    ),
    route: "platforms/alibaba-cloud",
  },
  {
    id: "porkbun",
    name: v("Porkbun"),
    plate: "PB",
    roles: roles("testing", "testing", "none", "planned"),
    channel: "api",
    credential: t("API key and secret key", "API Key 与 Secret Key"),
    note: t(
      "API v3.112 inventory, delegation checks, DNS reads and TXT writes.",
      "基于 API v3.112 读取资产、权威委派、解析记录并写入 TXT。",
    ),
    route: "platforms/porkbun",
  },
  {
    id: "ename",
    name: t("eName", "易名（eName）"),
    plate: "EN",
    roles: roles("testing", "testing", "testing", "review"),
    channel: "native",
    credential: t("Isolated official sign-in session", "隔离官方登录窗口会话"),
    note: t(
      "CNY repricing and delisting. Publishing requires a trading password and remains on the official site.",
      "支持人民币改价与下架；上架需交易密码，保留在官方网站操作。",
    ),
    route: "platforms/ename",
  },
  {
    id: "22-cn",
    name: t("22.cn", "爱名网（22.cn）"),
    plate: "22",
    roles: roles("testing", "testing", "testing", "review"),
    channel: "native",
    credential: t("Isolated official sign-in session", "隔离官方登录窗口会话"),
    note: t(
      "Inventory, TXT verification and whole-yuan CNY marketplace repricing.",
      "支持资产读取、TXT 验证与人民币整数一口价改价。",
    ),
    route: "platforms/22-cn",
  },
  {
    id: "dynadot",
    name: v("Dynadot"),
    plate: "DY",
    roles: roles("planned", "planned", "review", "review"),
    channel: "undecided",
    credential: t("REST v1.0.0 API key (under review)", "REST v1.0.0 密钥（待沙箱核实）"),
    note: t(
      "In launch scope. Sandbox response format is still under review; no adapter exists yet.",
      "属于首发范围；沙箱响应格式尚待核实，暂未编写适配器。",
    ),
    route: "platforms/dynadot",
  },
];

/** Order used in compact mega-menus and highlights. */
export const topPlatforms = platforms.slice(0, 8);

export const platformById = (id: PlatformId): Platform => {
  const platform = platforms.find((candidate) => candidate.id === id);
  if (!platform) throw new Error(`Unknown platform "${id}"`);
  return platform;
};

/** Every platform maps 1:1 to its dedicated localized route. */
export const platformHref = (platform: Platform, locale: Locale): string => routePath(platform.route, locale);
