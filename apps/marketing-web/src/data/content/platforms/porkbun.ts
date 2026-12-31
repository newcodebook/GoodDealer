import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { testing } from "./status-cells";

export const porkbun: Source<PlatformPageContent> = {
  meta: {
    title: t("Porkbun: Domains, Nameservers and DNS", "Porkbun：域名、NS 与解析记录"),
    description: t(
      "Read Porkbun domains, check and change nameservers, and add TXT records. API access has to be switched on for each domain at Porkbun.",
      "读取 Porkbun 域名，核对并变更 NS，追加 TXT 记录；须先在 Porkbun 为域名开启 API 访问。",
    ),
  },
  title: t("Porkbun, domains and DNS records", "Porkbun，域名与解析记录"),
  lead: t(
    "Read the domains, check where each one points, and add TXT records. Nothing that spends the account balance is ever called.",
    "读取域名，核对当前指向，追加 TXT 记录；任何会动用账户余额的功能都不会调用。",
  ),
  shot: {
    name: "connect-porkbun",
    alt: t(
      "The Porkbun connection window lists the three key permissions to grant, a field for the account name, and a note that the key stays on this computer.",
      "Porkbun 连接窗口：列出密钥需要的三项权限、账户名输入框，以及密钥仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("Permission", "所需权限"), t("What to know", "说明")],
    rows: [
      [t("Domains and expiry dates", "域名与到期日"), testing, v("`read`"), t("Read 1,000 at a time", "每次读取 1,000 个")],
      [t("Check nameservers", "核对 Nameserver"), testing, v("`read`"), t("As the registry currently reports them", "以注册局当前返回为准")],
      [t("Read DNS records", "读取解析记录"), testing, v("`read`"), t("Up to 2,500 in a zone", "单个解析区最多 2,500 条")],
      [t("Add a TXT record", "追加 TXT 记录"), testing, v("`dns`"), t("Existing records stay untouched", "现有记录不受影响")],
      [t("Change nameservers", "变更 Nameserver"), testing, v("`domains`"), t("High risk, confirmed on its own", "高风险，需单独确认")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "info", title: t("Switch on API access per domain", "逐个域名开启 API"), body: t("Porkbun leaves out every domain where it is off.", "没有开启的域名，Porkbun 不会返回。") },
      { icon: "lock", title: t("Leave the purchase permissions off", "不要给购买权限"), body: t("Registering, renewing, closeouts and top-ups are never used.", "注册、续费、清仓购买与充值都不会用到。") },
      { icon: "key", title: t("Reading works with a read-only key", "只读密钥也能用"), body: t("Porkbun has a ready-made read-only choice. Write access can come later.", "Porkbun 提供现成的只读选项，写权限可以以后再加。") },
      { icon: "store", title: t("No selling here", "这里不能挂售"), body: t("Porkbun's marketplace can be browsed but not managed from outside.", "Porkbun 的市场只能浏览，不开放卖家管理。") },
    ],
  },
  related: ["namecheap", "godaddy"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why are some Porkbun domains missing?", "为什么少了一些 Porkbun 域名？"), a: t("API access is probably off for them. It is a switch at Porkbun, per domain or for the whole account.", "多半是没有开启 API 访问。可在 Porkbun 按域名开启，也可对整个账户开启。") },
      { q: t("Can Porkbun listings be managed?", "能管理 Porkbun 上的挂售吗？"), a: t("No. Porkbun offers no interface for sellers.", "不能，Porkbun 没有面向卖家的接口。") },
    ],
  },
};
