import { t, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, testing } from "./status-cells";

export const ename: Source<PlatformPageContent> = {
  meta: {
    title: t("eName (易名): Sign-In and Yuan Pricing", "易名（eName）：官方登录与人民币改价"),
    description: t(
      "eName has no public interface for individuals. Sign in on its own page, then read domains, add TXT records, reprice in whole yuan and delist.",
      "易名没有面向个人的公开接口；在其官方页面登录后，可读取域名、追加 TXT、以整数人民币改价与下架。",
    ),
  },
  title: t("eName, through its own sign-in page", "易名，在官方页面登录"),
  lead: t(
    "eName offers individuals no keys. The official sign-in page opens in a separate private window, and the password is typed there, never into GoodDealer.",
    "易名不向个人提供密钥。应用会在独立的无痕窗口中打开官方登录页，密码只在那里输入，不经过 GoodDealer。",
  ),
  shot: {
    name: "connect-ename",
    alt: t(
      "The eName connection window names the official sign-in it will open, asks for an account name, and notes that the session stays on this computer.",
      "易名连接窗口：写明将要打开的官方登录页、账户名输入框，以及登录信息仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("Domains and nameservers", "域名与 Nameserver"), testing, t("Read, and change after confirmation", "可读取，确认后可变更")],
      [t("DNS records", "解析记录"), testing, t("Read, and add TXT", "可读取，可追加 TXT")],
      [t("Reprice and delist", "改价与下架"), testing, t("Whole yuan only", "仅限整数人民币")],
      [t("Publish a new listing", "新上架"), planned, t("Needs the trading password, so it stays on ename.net", "需要交易密码，保留在易名网站操作")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "shield", title: t("The sign-in window is sealed off", "登录窗口与应用隔离"), body: t("It shows only eName's pages, and closes once the sign-in is done.", "窗口只能打开易名的页面，登录完成后随即关闭。") },
      { icon: "minus", title: t("No trading password", "不收交易密码"), body: t("GoodDealer never asks for it, and refuses any step that needs it.", "GoodDealer 从不索要，需要它的步骤一律不做。") },
      { icon: "clock", title: t("Sign-ins expire", "登录会过期"), body: t("eName decides when. The connection then asks for a new sign-in.", "由易名决定有效期，过期后连接会提示重新登录。") },
      { icon: "tag", title: t("Prices stay in yuan", "价格保持人民币"), body: t("Nothing is converted from or to dollars.", "不与美元互相换算。") },
    ],
  },
  related: ["22-cn", "alibaba-cloud"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Is the website operated behind the scenes?", "会在后台偷偷操作网页吗？"), a: t("No. The window is visible and used only to sign in. No hidden browser clicks through eName's pages.", "不会。窗口是可见的，只用来登录；没有隐藏的浏览器代为点击网页。") },
      { q: t("Why can't a new listing be published?", "为什么不能直接上架？"), a: t("eName asks for the trading password at that step, and GoodDealer does not collect or keep it.", "易名在这一步要求交易密码，而 GoodDealer 不采集也不保存它。") },
    ],
  },
};
