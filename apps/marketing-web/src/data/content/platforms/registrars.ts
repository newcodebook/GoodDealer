import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, testing } from "./status-cells";

export const registrars: Source<PlatformPageContent> = {
  meta: {
    title: t("10 Domain Registrars & Expiry Status", "10 家域名注册商：资产与到期状态"),
    description: t(
      "Domains, expiry dates and nameservers from ten registrars in one table: eight in testing, two planned, and what each one needs to connect.",
      "十家注册商的域名、到期日与 NS 汇入一张表：八家测试中、两家计划中，并列明各家的连接方式。",
    ),
  },
  title: t("Ten registrars, one list of domains", "十家注册商，一份域名清单"),
  lead: t(
    "Domains, expiry dates and nameservers are read from each account into one table. Nothing is exported or imported by hand.",
    "从各账户读取域名、到期日与 Nameserver，汇入同一张表，无需手动导出导入。",
  ),
  facts: {
    title: t("At a glance", "概览"),
    rows: [
      { term: t("In testing", "测试中"), detail: t("8 registrars", "8 家") },
      { term: t("Planned", "计划中"), detail: v("Atom, Dynadot") },
      { term: t("Connect with a key", "用密钥连接"), detail: t("6 of the 8", "其中 6 家") },
      { term: t("Connect by signing in", "用官方登录连接"), detail: t("eName and 22.cn", "易名与爱名网（22.cn）") },
    ],
  },
  table: {
    title: t("What works with which registrar?", "哪家注册商能做什么？"),
    columns: [t("Registrar", "注册商"), t("Domains and expiry", "域名与到期日"), t("Nameserver change", "变更 Nameserver"), t("Connects with", "连接方式")],
    rows: [
      [t("[Spaceship](platforms/spaceship)", "[Spaceship](platforms/spaceship)"), testing, testing, t("API key and secret", "API Key 与 Secret")],
      [t("[GoDaddy](platforms/godaddy)", "[GoDaddy](platforms/godaddy)"), testing, testing, t("Personal access token", "个人访问令牌")],
      [t("[Namecheap](platforms/namecheap)", "[Namecheap](platforms/namecheap)"), testing, testing, t("API key and a registered IPv4", "API 密钥与已登记的 IPv4")],
      [t("[Porkbun](platforms/porkbun)", "[Porkbun](platforms/porkbun)"), testing, testing, t("API key and secret key", "API Key 与 Secret Key")],
      [t("[Cloudflare](platforms/cloudflare)", "[Cloudflare](platforms/cloudflare)"), testing, t("By hand, with guidance", "人工操作，附引导"), t("User API token", "用户 API 令牌")],
      [t("[Alibaba Cloud](platforms/alibaba-cloud)", "[阿里云（万网）](platforms/alibaba-cloud)"), testing, testing, t("RAM sub-account key", "RAM 子账号密钥")],
      [t("[eName](platforms/ename)", "[易名（eName）](platforms/ename)"), testing, testing, t("Official sign-in page", "官方登录页")],
      [t("[22.cn](platforms/22-cn)", "[爱名网（22.cn）](platforms/22-cn)"), testing, testing, t("Official sign-in page", "官方登录页")],
      [t("[Atom](platforms/atom)", "[Atom](platforms/atom)"), planned, planned, t("Token, after approval by Atom", "经 Atom 审批的令牌")],
      [t("[Dynadot](platforms/dynadot)", "[Dynadot](platforms/dynadot)"), planned, planned, t("API key", "API 密钥")],
    ],
  },
  notes: {
    title: t("How registrars are handled", "注册商这一侧怎么处理"),
    items: [
      { icon: "merge", title: t("One row per domain", "一个域名一行"), body: t("Even when its DNS sits with another provider.", "解析放在别家也一样。") },
      { icon: "history", title: t("Read first, then change", "先读后改"), body: t("Every change starts from what the registrar shows at that moment.", "每次改动都以注册商当下的数据为准。") },
      { icon: "clock", title: t("Renewing stays at the registrar", "续费仍在注册商处"), body: t("Expiry dates are collected here. Renewing itself is planned.", "这里汇总到期日，续费功能仍在计划中。") },
      { icon: "key", title: t("Keys can be replaced in place", "密钥可以直接更换"), body: t("A new key takes over without losing domains or running tasks.", "换上新密钥后，域名与进行中的任务都不受影响。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Can several accounts at one registrar be connected?", "同一注册商能连接多个账户吗？"), a: t("Yes. Each account is its own connection with its own key and name.", "可以，每个账户都是独立的连接，各有密钥与名称。") },
      { q: t("Can domains be transferred out?", "能通过它转出域名吗？"), a: t("No. That is not in the current build, and the [credential guide](guides/least-privilege-credentials) shows how to keep keys narrow.", "不能，当前版本没有这项功能。如何收紧密钥权限，见[凭据指南](guides/least-privilege-credentials)。") },
    ],
  },
};
