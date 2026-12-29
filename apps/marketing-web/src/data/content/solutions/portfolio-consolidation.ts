import { t, v, type Source } from "../../localize";
import { screens } from "../screens";
import type { SolutionContent } from "./index";

export const portfolioConsolidation: Source<SolutionContent> = {
  meta: {
    title: t("Playbook: Consolidate US and CN Registrars", "实战流程：中美米表跨平台归集"),
    description: t(
      "Replace six logins with one table spanning GoDaddy, Spaceship, Cloudflare, Alibaba Cloud (万网), eName (易名) and 22.cn (爱名网), without transferring.",
      "无需转移域名，将 GoDaddy、Spaceship、Cloudflare、阿里云（万网）、易名（eName）与爱名网（22.cn）六个账户汇入同一米表。",
    ),
  },
  emblem: "ledger",
  title: t("Escape six browser tabs for US and Chinese registrars", "中美注册商，告别六次登录"),
  lead: t(
    "Keep every domain registered where it sits today. Combine official API accounts and isolated sign-in sessions in one bilingual ledger, preserving USD and CNY natively.",
    "域名原地保留不转移；在同一双语台账中统一接入官方 API 与隔离登录会话，原样保留美元与人民币计价。",
  ),
  strip: [
    { term: t("Zero transfers", "零域名转移"), detail: t("Registrations stay in place", "注册商归属保持不变") },
    { term: t("English and Chinese", "中英双语"), detail: t("One app across both regions", "同一应用无缝切换") },
    { term: t("Six core sources", "六大初始平台"), detail: t("3 US APIs, 1 CN API, 2 CN sessions", "海外 API + 国内 API/会话") },
    { term: t("Duplicates merged", "跨处资产去重"), detail: t("One domain, one canonical row", "每个域名唯一一行") },
  ],
  steps: {
    title: t("From six logins to one table", "从六次登录到一份米表"),
    items: [
      { icon: "key", title: t("Connect API-based registrars", "接入官方 API 注册商"), body: t("GoDaddy, Spaceship, Cloudflare (User Token) and Alibaba Cloud issue revocable keys.", "GoDaddy、Spaceship、Cloudflare（用户令牌）与阿里云均可签发可撤销密钥。"), panel: { kind: "table", title: t("Connections", "连接"), columns: [{ label: t("Platform", "平台") }, { label: t("Domains", "域名") }, { label: t("State", "状态"), align: "end" }], rows: [[v("Spaceship"), v("96"), { t: t("Connected", "已连接"), tone: "success" }], [v("GoDaddy"), v("71"), { t: t("Connected", "已连接"), tone: "success" }], [t("Alibaba Cloud", "阿里云（万网）"), v("58"), { t: t("Connected", "已连接"), tone: "success" }], [v("Cloudflare"), v("40"), { t: t("Connected", "已连接"), tone: "success" }]] } },
      { icon: "lock", title: t("Sign in natively where APIs are absent", "无 API 平台隔离登录"), body: t("eName and 22.cn open their official sign-in page in an incognito, zero-IPC window. Passwords go straight to the site.", "易名与爱名网（22.cn）在无痕、零 IPC 隔离窗口中打开官方登录页，密码不经过应用。"), panel: { kind: "facts", title: t("Isolated sign-in window", "隔离登录窗口"), rows: [{ k: t("Page", "页面"), v: v("www.ename.net") }, { k: t("Mode", "模式"), v: t("Incognito", "无痕模式") }, { k: t("App IPC access", "对应用 IPC 访问"), v: t("None", "无") }, { k: t("Password stored", "保存密码"), v: t("No", "否") }] } },
      { icon: "merge", title: t("Unify split registrar and DNS rows", "合并注册商与解析关联"), body: t("A domain registered at Spaceship with DNS on Cloudflare resolves into a single asset row.", "在 Spaceship 注册、于 Cloudflare 解析的域名自动归并为单一资产记录。"), panel: { kind: "facts", title: v("quaybook.example"), rows: [{ k: t("Registrar", "注册商"), v: v("Spaceship") }, { k: v("DNS"), v: v("Cloudflare") }, { k: t("Listings", "挂售"), v: v("Afternic, Sedo") }, { k: t("Ledger rows", "台账行数"), v: { t: v("1"), tone: "success" } }] } },
      { icon: "clock", title: t("Track one expiry calendar", "统一到期提醒"), body: t("Sort all accounts by expiry date and spot domains with auto-renew disabled.", "跨账户按到期日排序，快速识别未开启自动续费的域名。"), panel: screens.renewals.panel },
    ],
  },
  diagram: {
    title: t("Six accounts, one inventory", "六个账户，一份米表"),
    nodes: {
      left: { title: t("US platforms", "海外平台"), caption: t("Official APIs, USD pricing", "官方 API，美元计价"), rows: [{ k: v("Spaceship"), v: v("96") }, { k: v("GoDaddy"), v: v("71") }, { k: v("Cloudflare"), v: v("40") }] },
      center: { title: t("Local ledger", "本机资产库"), caption: t("312 domains, one table", "312 个域名，一张表") },
      right: { title: t("Chinese platforms", "国内平台"), caption: t("API or session, CNY pricing", "API 或会话，人民币计价"), rows: [{ k: t("Alibaba Cloud", "阿里云（万网）"), v: v("58") }, { k: t("eName", "易名"), v: v("47") }, { k: t("22.cn", "爱名网"), v: v("0") }] },
      forward: t("Domains, expiry, nameservers", "域名、到期日、Nameserver"),
      back: t("Nothing transferred", "不发生任何转移"),
    },
  },
  cards: {
    title: t("What stays separated on purpose", "有意保持隔离的边界"),
    items: [
      { visual: "aggregate", title: t("Per-account credentials", "独立账户凭据"), body: t("Each connection holds its own secret; removing one leaves others intact.", "每个连接使用独立密钥或会话，移除单个不影响其余账户。") },
      { visual: "sync", title: t("Native currencies", "独立原始币种"), body: t("Yuan prices stay in yuan; totals are never silently converted.", "人民币保持 CNY 显示，合计按币种分开统计。") },
      { visual: "replica", title: t("Account identifiers", "平台账户标识"), body: t("Platform account names and IDs remain local and stay out of the cloud replica.", "平台账户名与 ID 仅存本机，不进入云端副本。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Do domains need to transfer to one registrar?", "需要把域名转到同一注册商吗？"), a: t("No. Registration, renewal and custody stay at existing registrars.", "不需要；注册、续费与所有权全部原地保留。") },
      { q: t("How often do eName and 22.cn require signing in again?", "易名与爱名网多久需重新登录？"), a: t("Whenever the platform expires the web session. A manual re-auth task appears automatically.", "取决于平台会话过期策略，失效后会生成人工重新登录任务。") },
    ],
  },
  next: { label: t("Unified portfolio architecture", "了解统一台账架构"), route: "products/portfolio" },
};
