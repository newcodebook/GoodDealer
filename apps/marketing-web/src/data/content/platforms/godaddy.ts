import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { testing } from "./status-cells";

export const godaddy: Source<PlatformPageContent> = {
  meta: {
    title: t("GoDaddy: Domains, Nameservers and DNS", "GoDaddy：域名、NS 与解析记录"),
    description: t(
      "Read GoDaddy domains and expiry dates, change nameservers and add TXT records with a personal access token limited to three permissions.",
      "用仅含三项权限的个人访问令牌读取 GoDaddy 域名与到期日，变更 NS 并追加 TXT 记录。",
    ),
  },
  title: t("GoDaddy, with a token kept narrow", "GoDaddy，只给三项权限"),
  lead: t(
    "Domains, expiry dates, nameservers and DNS records come from the account the token belongs to. Payment permissions are never needed.",
    "域名、到期日、Nameserver 与解析记录，都读自令牌所属的账户；任何付款权限都不需要。",
  ),
  shot: {
    name: "connect-godaddy",
    alt: t(
      "The GoDaddy connection window lists the three token permissions to grant, a field for the account name, and a note that the token stays on this computer.",
      "GoDaddy 连接窗口：列出令牌需要的三项权限、账户名输入框，以及令牌仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("Permission", "所需权限"), t("What to know", "说明")],
    rows: [
      [t("Domains and expiry dates", "域名与到期日"), testing, v("`domains.domain:read`"), t("Read 200 at a time", "每次读取 200 个")],
      [t("Change nameservers", "变更 Nameserver"), testing, v("`domains.nameserver:update`"), t("High risk, confirmed on its own", "高风险，需单独确认")],
      [t("Read DNS records", "读取解析记录"), testing, v("`domains.dns:update`"), t("For zones hosted at GoDaddy", "限由 GoDaddy 托管的解析区")],
      [t("Add a TXT record", "追加 TXT 记录"), testing, v("`domains.dns:update`"), t("Existing records stay untouched", "现有记录不受影响")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "key", title: t("Reading DNS needs a write permission", "读解析也要写权限"), body: t("GoDaddy has no read-only choice for DNS records.", "GoDaddy 没有为解析记录提供只读选项。") },
      { icon: "building", title: t("The account needs a domain or a plan", "账户里要有域名或套餐"), body: t("GoDaddy refuses requests from an account that holds neither.", "两者都没有的账户，GoDaddy 会拒绝请求。") },
      { icon: "store", title: t("Afternic is a separate connection", "Afternic 需另行连接"), body: t("A GoDaddy token cannot manage Afternic listings.", "GoDaddy 令牌管理不了 Afternic 挂售。") },
      { icon: "lock", title: t("No money permissions", "不碰资金权限"), body: t("Buying, renewing and transferring are not part of this connection.", "购买、续费与转移都不在这个连接的范围内。") },
    ],
  },
  related: ["namecheap", "afternic"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why does reading DNS need an update permission?", "读取解析为什么要更新权限？"), a: t("GoDaddy publishes no read-only permission for DNS records, and the update permission includes reading.", "GoDaddy 没有公布解析记录的只读权限，更新权限已包含读取。") },
      { q: t("Can Afternic be managed with this token?", "能用这枚令牌管理 Afternic 吗？"), a: t("No. [Afternic](platforms/afternic) has its own key and secret.", "不能，[Afternic](platforms/afternic) 使用自己的 Key 与 Secret。") },
    ],
  },
};
