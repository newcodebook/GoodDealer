import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const porkbun: Source<PlatformPageContent> = {
  meta: {
    title: t("Porkbun: API v3.112 & TXT Checks", "Porkbun：v3 资产与 TXT 写入"),
    description: t(
      "Porkbun OpenAPI v3.112 details: header API keys, per-domain opt-in, 1,000-row pagination sorted by name, and read-only presets.",
      "Porkbun OpenAPI v3.112 对接细节：请求头密钥传输、逐域名开启 API 提示、按域名排序 1,000 条分页与只读预设权限。",
    ),
  },
  emblem: "ledger",
  title: t("Porkbun via OpenAPI v3.112", "Porkbun，基于 OpenAPI v3.112"),
  lead: t(
    "Reads registrar inventory sorted deterministically by domain name, verifies authoritative delegation, and appends TXT records — keeping funding endpoints strictly out of the allowlist.",
    "按域名稳定排序拉取资产清单，核验注册局权威委派并追加 TXT；资金扣款端点全部排除在白名单外。",
  ),
  strip: [
    { term: v("API v3.112"), detail: t("Header auth (`X-API-Key`)", "请求头传递密钥") },
    { term: t("1,000 / page", "每页 1,000 条"), detail: t("Sorted by domain name", "固定按域名排序防漏页") },
    { term: t("Per-domain opt-in", "需开启域名 API"), detail: t("Disabled domains won't list", "未开启的域名不会返回") },
    { term: t("No money scopes", "禁用资金端点"), detail: t("Purchase/funding blocked", "购买与充值接口全排除") },
  ],
  tiles: { title: t("Peer API registrars", "同类官方 API 注册商"), ids: ["porkbun", "namecheap", "godaddy"], columns: 3 },
  table: {
    title: t("Porkbun capabilities", "Porkbun 能力覆盖"),
    columns: [t("Operation", "操作"), t("Status", "状态"), t("Contract rule", "接口规则")],
    rows: [
      [t("Inventory (`listAll`)", "资产清单（`listAll`）"), { t: t("In testing", "测试中"), tone: "system" }, t("Sorted `sortName=domain` to stabilize pagination", "按域名排序避免同日到期分页错位")],
      [t("Delegation (`getNs`)", "委派读取（`getNs`）"), { t: t("In testing", "测试中"), tone: "system" }, t("Compared as an unordered nameserver set", "按无序集合比对权威 NS")],
      [t("DNS reads (`retrieve`)", "DNS 读取（`retrieve`）"), { t: t("In testing", "测试中"), tone: "system" }, t("Up to 2,500 records per zone", "单解析区上限 2,500 条")],
      [t("TXT writes & NS updates", "TXT 写入与 NS 更新"), { t: t("In testing", "测试中"), tone: "system" }, t("Scope `dns` / `domains` required", "需分别开启对应写权限")],
    ],
  },
  inspector: {
    title: t("Allowed endpoints vs excluded billing routes", "允许端点与排除的资金路由"),
    panes: [
      {
        title: t("Allowlisted read / DNS", "白名单读取与 DNS 端点"),
        file: "api.porkbun.com/api/json/v3",
        lines: [
          { k: v("POST /domain/listAll"), v: t("Header-only credentials", "凭据仅放请求头") },
          { k: v("GET /domain/getNs/{domain}"), v: t("Registry delegation", "实时注册局委派") },
          { k: v("GET /dns/retrieve/{domain}"), v: t("Read-only preset suffices", "只读预设即可") },
        ],
      },
      {
        title: t("Hard-excluded billing endpoints", "明确排除的资金端点"),
        file: t("Never called by GoodDealer", "GoodDealer 绝不调用"),
        lines: [
          { k: v("/domain/create · /renew"), v: t("Excluded", "禁止调用") },
          { k: v("/closeout/buy · /account/topup"), v: t("Excluded", "禁止调用") },
          { k: v("purchase / funding scopes"), v: t("Leave unticked", "切勿勾选") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Header-auth schema compatibility requires live-account confirmation.", "需真实账户验收请求头认证兼容性。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("Per-domain API toggle", "逐域名 API 开关"), status: "enforced", detail: t("API returns only domains with API Access enabled in Porkbun settings.", "仅返回已开启 API 访问的域名，界面如实说明。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why are some Porkbun domains missing after sync?", "为何部分 Porkbun 域名未出现在同步清单？"), a: t("Porkbun requires enabling API Access per domain (or globally). Disabled domains are omitted by `/domain/listAll`.", "Porkbun 默认按域名开关 API 访问，未开启的域名不会出现在接口返回中。") },
      { q: t("Does Porkbun support selling my own listings via API?", "Porkbun 支持 API 管理自有挂售吗？"), a: t("No. `/aftermarket/search` only browses public listings; Porkbun has no seller listing management API.", "不支持；公开检索接口仅用于浏览，无卖方挂售管理 API。") },
    ],
  },
};
