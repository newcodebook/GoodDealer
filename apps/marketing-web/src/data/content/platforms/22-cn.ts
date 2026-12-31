import { t, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, testing } from "./status-cells";

export const twoTwoCn: Source<PlatformPageContent> = {
  meta: {
    title: t("22.cn (爱名网): Sign-In and Yuan Pricing", "爱名网（22.cn）：官方登录与人民币改价"),
    description: t(
      "Sign in on 22.cn's own page, then read domains and nameservers, add TXT records and reprice fixed-price listings in whole yuan.",
      "在爱名网官方页面登录后，可读取域名与 NS、追加 TXT，并以整数人民币调整一口价。",
    ),
  },
  title: t("22.cn, through its own sign-in page", "爱名网，在官方页面登录"),
  lead: t(
    "The official page at `i.22.cn` opens in a separate private window. An ordinary account is enough, and the password never passes through GoodDealer.",
    "应用会在独立的无痕窗口中打开 `i.22.cn` 官方页面。普通账户即可使用，密码不经过 GoodDealer。",
  ),
  shot: {
    name: "connect-22-cn",
    alt: t(
      "The 22.cn connection window names the official sign-in it will open, asks for an account name, and notes that the session stays on this computer.",
      "爱名网连接窗口：写明将要打开的官方登录页、账户名输入框，以及登录信息仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("Domains and nameservers", "域名与 Nameserver"), testing, t("Read, and change after confirmation", "可读取，确认后可变更")],
      [t("DNS records", "解析记录"), testing, t("Read, and add TXT", "可读取，可追加 TXT")],
      [t("Reprice a fixed-price listing", "调整一口价"), testing, t("Whole yuan only", "仅限整数人民币")],
      [t("List and delist", "上架与下架"), planned, t("Done on 22.cn for now", "目前在爱名网操作")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "shield", title: t("The sign-in window is sealed off", "登录窗口与应用隔离"), body: t("It shows only 22.cn's pages, and closes once the sign-in is done.", "窗口只能打开爱名网的页面，登录完成后随即关闭。") },
      { icon: "minus", title: t("Security codes are not collected", "不收安全码与验证码"), body: t("If 22.cn asks for one during a change, that change stops and says so.", "改动途中若爱名网要求验证，该操作会停下并说明原因。") },
      { icon: "clock", title: t("Sign-ins expire", "登录会过期"), body: t("22.cn decides when. The connection then asks for a new sign-in.", "由爱名网决定有效期，过期后连接会提示重新登录。") },
      { icon: "user", title: t("No paid membership needed", "不需要付费会员"), body: t("Neither the reseller interface nor a Platinum plan is required.", "无需开通代理接口或白金会员。") },
    ],
  },
  related: ["ename", "alibaba-cloud"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does a restored backup keep 22.cn signed in?", "恢复备份后，爱名网还保持登录吗？"), a: t("Not for long. 22.cn sets the expiry, so a restored sign-in may already be out of date and needs repeating.", "未必。有效期由爱名网决定，恢复出来的登录可能已经过期，需要重新登录。") },
      { q: t("Is a reseller account required?", "需要代理账户吗？"), a: t("No. The ordinary website account is used.", "不需要，使用普通网站账户即可。") },
    ],
  },
};
