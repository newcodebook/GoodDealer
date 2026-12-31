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

export interface Platform {
  readonly id: PlatformId;
  readonly name: Pair | Verbatim;
  /** Two-letter mono plate. Third-party logos are not reproduced. */
  readonly plate: string;
  readonly roles: Readonly<Record<PlatformRole, RoleState>>;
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
    credential: t("User API token (scoped)", "限定权限的用户 API 令牌"),
    note: t(
      "Domain list, zone creation and TXT checks. Nameserver changes become a guided manual step.",
      "读取域名、建区与 TXT 验证；注册商侧 NS 变更转为人工引导任务。",
    ),
    route: "platforms/cloudflare",
  },
  {
    id: "spaceship",
    name: v("Spaceship"),
    plate: "SP",
    roles: roles("testing", "testing", "testing", "planned"),
    credential: t("One key and secret pair", "一组 Key 与 Secret"),
    note: t(
      "One connection covers registrar, DNS and SellerHub. Permissions are checked for each.",
      "单一连接覆盖注册商、DNS 与 SellerHub，各角色分别检查权限。",
    ),
    route: "platforms/spaceship",
  },
  {
    id: "afternic",
    name: v("Afternic"),
    plate: "AF",
    roles: roles("none", "none", "testing", "none"),
    credential: t("Account-level key and secret", "账号级 Key 与 Secret"),
    note: t(
      "List or update up to 500 domains at a time in whole US dollars, delist, and resubmit ownership reviews.",
      "每批最多 500 个域名，整数美元，支持条款调整、下架与审核重提。",
    ),
    route: "platforms/afternic",
  },
  {
    id: "atom",
    name: v("Atom"),
    plate: "AT",
    roles: roles("planned", "planned", "testing", "planned"),
    credential: t("Account API token (beta)", "审批后签发的 API 令牌"),
    note: t(
      "Create, read and remove Standard listings. Atom has to approve API access first.",
      "Standard 挂售创建、读取与下架；API 使用须先经 Atom 审批。",
    ),
    route: "platforms/atom",
  },
  {
    id: "namecheap",
    name: v("Namecheap"),
    plate: "NC",
    roles: roles("testing", "testing", "none", "review"),
    credential: t("API user, key and allowed IPv4", "API 用户、密钥与白名单 IPv4"),
    note: t(
      "Each DNS write replaces the whole zone, so inactive, unsupported or very large zones are refused.",
      "每次 DNS 写入都会覆盖整个解析区；未激活、含不支持类型或记录过多时直接拒写。",
    ),
    route: "platforms/namecheap",
  },
  {
    id: "godaddy",
    name: v("GoDaddy"),
    plate: "GD",
    roles: roles("testing", "testing", "none", "review"),
    credential: t("Scoped access token (PAT)", "限定权限的访问令牌"),
    note: t(
      "Domain list, nameservers, DNS records and TXT verification.",
      "读取域名、NS 与解析记录，并追加 TXT 验证。",
    ),
    route: "platforms/godaddy",
  },
  {
    id: "sedo",
    name: v("Sedo"),
    plate: "SD",
    roles: roles("none", "none", "testing", "planned"),
    credential: t("Partner ID, sign key and account login", "Partner ID、签名密钥与账户登录"),
    note: t(
      "Fixed-price listings in USD, EUR or GBP up to 50 at a time.",
      "支持 USD、EUR 与 GBP 一口价挂售，每批最多 50 条。",
    ),
    route: "platforms/sedo",
  },
  {
    id: "alibaba-cloud",
    name: t("Alibaba Cloud", "阿里云（万网）"),
    plate: "AL",
    roles: roles("testing", "testing", "planned", "planned"),
    credential: t("RAM AccessKey pair", "RAM 子账号 AccessKey"),
    note: t(
      "Domain list, plus DNS zone creation and record import.",
      "读取万网域名，并在云解析中建区与导入记录。",
    ),
    route: "platforms/alibaba-cloud",
  },
  {
    id: "porkbun",
    name: v("Porkbun"),
    plate: "PB",
    roles: roles("testing", "testing", "none", "planned"),
    credential: t("API key and secret key", "API Key 与 Secret Key"),
    note: t(
      "Domain list, nameserver checks, DNS reads and TXT writes.",
      "读取域名、NS 与解析记录，并写入 TXT。",
    ),
    route: "platforms/porkbun",
  },
  {
    id: "ename",
    name: t("eName", "易名（eName）"),
    plate: "EN",
    roles: roles("testing", "testing", "testing", "review"),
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
    credential: t("Isolated official sign-in session", "隔离官方登录窗口会话"),
    note: t(
      "Domain list, TXT verification and repricing in whole yuan.",
      "支持资产读取、TXT 验证与人民币整数一口价改价。",
    ),
    route: "platforms/22-cn",
  },
  {
    id: "dynadot",
    name: v("Dynadot"),
    plate: "DY",
    roles: roles("planned", "planned", "review", "review"),
    credential: t("REST v1.0.0 API key (under review)", "REST v1.0.0 密钥（待沙箱核实）"),
    note: t(
      "In launch scope. Its API is still being checked, so nothing is built yet.",
      "属于首发范围；接口仍在核实，尚未开始实现。",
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
