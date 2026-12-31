import { t, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, testing } from "./status-cells";

export const atom: Source<PlatformPageContent> = {
  meta: {
    title: t("Atom: Standard Listings and API Access", "Atom：Standard 挂售与接口准入"),
    description: t(
      "Atom approves each account before opening its seller interface. See what is in testing for Standard listings and what stays on Atom's website.",
      "Atom 须先审批账户才开放卖家接口；说明 Standard 挂售的测试范围，以及哪些操作仍在 Atom 网站完成。",
    ),
  },
  title: t("Atom, once Atom lets the account in", "Atom，先过它的准入"),
  lead: t(
    "Atom's interface is a limited beta, and Atom decides who gets in. With access, Standard listings can be created, read and removed from the same sales desk.",
    "Atom 的接口仍是有限测试，由它决定谁能使用。获批之后，Standard 挂售可在同一张销售台里创建、读取与下架。",
  ),
  shot: {
    name: "connect-atom",
    alt: t(
      "The Atom connection window asks for a seller user ID, a seller API token and an account name, and notes that keys stay on this computer.",
      "Atom 连接窗口：需要卖家用户 ID、卖家 API 令牌与账户名，并说明密钥仅保存在本机。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("Create a Standard listing", "创建 Standard 挂售"), testing, t("Whole US dollars", "整数美元")],
      [t("Read listings", "读取挂售"), testing, t("Read twice, to tell Standard from Premium", "读取两遍，以区分 Standard 与 Premium")],
      [t("Remove a Standard listing", "下架 Standard 挂售"), testing, t("Only after approval", "须经批准")],
      [t("Reprice or edit", "改价与编辑"), planned, t("Done on Atom's website for now", "目前在 Atom 网站操作")],
      [t("Remove a Premium listing", "下架 Premium 挂售"), planned, t("Atom requires 30 days' notice", "Atom 要求提前 30 天通知")],
      [t("Registrar and DNS", "注册商与 DNS"), planned, t("A separate approval from Atom", "须另行向 Atom 申请")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "info", title: t("Around 500 listings to apply", "约 500 条挂售才能申请"), body: t("Atom suggests that number for its seller interface. Smaller accounts may be turned down.", "这是 Atom 对卖家接口给出的参考门槛，规模较小的账户可能被拒。") },
      { icon: "building", title: t("Registrar access is separate", "注册商接口单独审批"), body: t("Atom asks for about 100 domains or an active seller account.", "Atom 要求约 100 个域名，或为活跃卖家。") },
      { icon: "shield", title: t("The token is kept out of logs", "令牌不写入日志"), body: t("Atom expects it inside the web address, so addresses are never recorded.", "Atom 要求把令牌放在网址里，因此完整网址从不记录。") },
      { icon: "history", title: t("Nothing is sent twice", "不会重复提交"), body: t("When an answer is lost, the listing is read again before anything else happens.", "没有收到回音时，先重新读取挂售状态，再决定下一步。") },
    ],
  },
  related: ["afternic", "sedo"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("What if Atom declines the application?", "Atom 不批准怎么办？"), a: t("Selling on Atom's website goes on as before, and the other marketplaces are unaffected.", "仍可在 Atom 网站上正常出售，其他市场也不受影响。") },
      { q: t("Can prices be changed on Atom?", "可以在 Atom 改价吗？"), a: t("Not yet. Repricing is planned; until then prices are edited on Atom's website.", "还不行。改价在计划中，目前须在 Atom 网站修改。") },
    ],
  },
};
