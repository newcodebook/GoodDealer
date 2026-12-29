import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

const testing = { t: t("In testing", "测试中"), tone: "system" } as const;
const planned = { t: t("Planned", "计划中") } as const;

export const registrars: Source<PlatformPageContent> = {
  meta: {
    title: t("10 Domain Registrars & Expiry Status", "10 家域名注册商：资产与到期状态"),
    description: t(
      "Track domains, expiry and nameservers across 10 launch registrars: 8 in testing and 2 planned (Atom, Dynadot), with exact credential needs.",
      "涵盖 10 家注册商（8 测试中、2 计划中）：Cloudflare、Spaceship、GoDaddy、Namecheap、Porkbun、阿里云、易名、爱名网等。",
    ),
  },
  emblem: "ledger",
  title: t("All ten registrars in one inventory", "十家注册商，一份资产清单"),
  lead: t(
    "Eight registrar adapters are in testing and two are planned (Atom and Dynadot). Domains, expiry dates and nameservers consolidate into one table.",
    "8 家注册商适配器测试中，2 家（Atom 与 Dynadot）处于计划中。所有域名、到期日与 Nameserver 汇入同一米表。",
  ),
  strip: [
    { term: t("Eight in testing", "八家测试中"), detail: t("Atom and Dynadot are planned", "Atom 与 Dynadot 计划中") },
    { term: t("One row per domain", "每个域名一行"), detail: t("Even across split DNS hosts", "即使 DNS 托管在别处") },
    { term: t("Read first", "先读后写"), detail: t("Writes start from live state", "变更基于最新状态") },
    { term: t("No CSV required", "无需 CSV 导入"), detail: t("Registrars act as source of truth", "以注册商返回为准") },
  ],
  tiles: {
    title: t("All 10 registrars in launch scope", "首发范围全部 10 家注册商"),
    ids: ["spaceship", "godaddy", "namecheap", "porkbun", "cloudflare", "alibaba-cloud", "ename", "22-cn", "atom", "dynadot"],
    columns: 4,
  },
  table: {
    title: t("Coverage across all 10 registrars", "10 家注册商能力覆盖"),
    columns: [t("Registrar", "注册商"), t("Inventory & expiry", "资产与到期日"), t("Nameserver change", "NS 变更"), t("Connects with", "连接方式")],
    rows: [
      [v("Spaceship"), testing, t("API, paced ≥65 s checks", "API，间隔 ≥65 秒复查"), t("API key and secret", "API Key 与 Secret")],
      [v("GoDaddy"), testing, v("API"), t("Scoped PAT token", "限定权限访问令牌")],
      [v("Namecheap"), testing, v("API"), t("API user, key and IPv4 allowlist", "API 用户、密钥与 IPv4 白名单")],
      [v("Porkbun"), testing, v("API"), t("API key and secret key", "API Key 与 Secret Key")],
      [v("Cloudflare"), testing, t("Guided manual task", "人工任务引导"), t("User API token", "用户 API 令牌")],
      [t("Alibaba Cloud", "阿里云（万网）"), testing, t("Async API task", "异步任务 API"), v("RAM AccessKey")],
      [t("eName", "易名（eName）"), testing, t("Account session", "隔离登录会话"), t("Official sign-in page", "官方登录页")],
      [t("22.cn", "爱名网（22.cn）"), testing, t("Account session", "隔离登录会话"), t("Official sign-in page", "官方登录页")],
      [v("Atom"), planned, planned, t("Registrar Bearer token (beta)", "Registrar 令牌（审批制）")],
      [v("Dynadot"), planned, planned, t("REST v1.0.0 key (under review)", "REST v1.0.0 密钥（待核实）")],
    ],
  },
  diagram: {
    title: t("Two connection channels", "两种连接通道"),
    lead: t("Eight launch registrars expose official APIs. eName and 22.cn use isolated user-driven sign-in sessions.", "8 家提供官方 API；易名与爱名网（22.cn）无个人 API，采用隔离人工登录会话。"),
    nodes: {
      left: {
        title: t("Official API", "官方 API"),
        caption: t("Revocable keys or tokens", "可随时撤销的密钥"),
        rows: [
          { k: t("Registrars", "注册商"), v: v("8") },
          { k: t("Rotation", "轮换"), v: t("In place", "原位替换") },
          { k: t("Scope", "权限"), v: t("Least privilege", "最小权限") },
        ],
      },
      center: { title: t("Native host", "原生宿主"), caption: t("Sole boundary touching secrets", "唯一接触密钥的层") },
      right: {
        title: t("Bounded native adapter", "受限原生适配器"),
        caption: t("For sites without user APIs", "无公开用户 API 平台"),
        rows: [
          { k: t("Registrars", "注册商"), v: v("2") },
          { k: t("Sign-in", "登录"), v: t("Zero-IPC official page", "零 IPC 隔离官方页") },
          { k: t("Password", "密码"), v: t("Never collected", "从不采集") },
        ],
      },
      forward: t("Fixed allowlist of hosts and endpoints", "固定主机与端点白名单"),
      back: t("Status only, no raw secrets", "仅返回状态，不含密钥"),
    },
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("No registrar has passed real-account qualification yet.", "尚无注册商通过真实账户验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Registration and renewal", "注册与续费"), status: "pending", detail: t("In V1 catalog scope, not implemented in the current build. Renew on each registrar site today.", "属于 V1 范围但当前版本未实现，续费仍在注册商网页完成。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Registrar credentials", "注册商凭据"), status: "local", detail: t("Held in the OS secret store and optionally encrypted inside user-held GDBK v3 backups.", "存于系统密钥库；导出 GDBK v3 备份时默认加密封装于自持文件中。"), evidence: "Architecture decision · ADR-0037" },
      { control: t("Atom & Dynadot adapters", "Atom 与 Dynadot 适配器"), status: "pending", detail: t("In launch scope; not implemented yet.", "属于首发范围，尚未编写适配器。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Can multiple accounts at one registrar be connected?", "同一注册商可绑定多个账户吗？"), a: t("Yes. Each account is its own connection with its own secret and owner label.", "可以；每个账户为独立连接，使用独立凭据并标明所属。") },
      { q: t("Can GoodDealer transfer domains out?", "能通过 GoodDealer 转出域名吗？"), a: t("No transfer-out feature is in the current build. Use the narrowest key scopes in the [credential guide](guides/least-privilege-credentials).", "当前版本不包含转出功能；请按[凭据指南](guides/least-privilege-credentials)仅授予最小权限。") },
    ],
  },
};
