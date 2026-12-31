import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, review } from "./status-cells";

export const dynadot: Source<PlatformPageContent> = {
  meta: {
    title: t("Dynadot: Planned for Launch, Not Built Yet", "Dynadot：首发范围内，尚未实现"),
    description: t(
      "Dynadot is one of the 12 launch platforms, but nothing is built yet: its published documentation contradicts itself and has to be checked first.",
      "Dynadot 属于 12 个首发平台，但尚未开始实现：其公开文档自相矛盾，须先核实清楚。",
    ),
  },
  title: t("Dynadot is planned, not built", "Dynadot 在计划中，尚未实现"),
  lead: t(
    "It belongs to the twelve launch platforms, but no connection exists today. Work starts once Dynadot's real answers show which part of its documentation is right.",
    "它属于十二个首发平台，但目前还没有可用的连接。待核实 Dynadot 的真实返回、弄清文档哪一处正确后，再动手实现。",
  ),
  facts: {
    title: t("Where it stands", "目前进展"),
    rows: [
      { term: t("Connection", "连接"), detail: t("Not built", "尚未实现") },
      { term: t("Waiting for", "正在等待"), detail: t("A check in Dynadot's test system", "在 Dynadot 测试环境中核实") },
      { term: t("Planned to connect with", "计划使用"), detail: t("An API key", "API 密钥") },
      { term: t("Until then", "在此之前"), detail: t("Dynadot's own website", "在 Dynadot 网站操作") },
    ],
  },
  table: {
    title: t("What is planned?", "计划做什么？"),
    lead: t("None of this works yet. It waits for the check described below.", "以下都还不能用，须等下面说到的核实完成。"),
    columns: [t("Role", "角色"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("Registrar", "注册商"), planned, t("Domains, expiry dates and nameservers", "域名、到期日与 Nameserver")],
      [v("DNS"), planned, t("Records and TXT verification", "解析记录与 TXT 验证")],
      [t("Marketplace", "交易市场"), review, t("Still finding out what sellers may do", "仍在确认卖家可用的功能")],
      [t("Acquisition", "域名获取"), review, t("Still finding out what buyers may do", "仍在确认买家可用的功能")],
    ],
  },
  notes: {
    title: t("Why it is waiting", "为什么还在等"),
    items: [
      { icon: "diff", title: t("The documentation disagrees with itself", "文档前后矛盾"), body: t("The description and the example name the same fields differently.", "同一字段在说明与示例里写法不同。") },
      { icon: "info", title: t("Some answers are missing", "有些信息没写"), body: t("It does not say how many results there are, or in which unit time is given.", "没有写明结果总数，也没有写明时间单位。") },
      { icon: "clock", title: t("The newer version is a beta", "新版仍是测试版"), body: t("Dynadot warns that it may change without notice.", "Dynadot 说明它可能随时变动，不另行通知。") },
      { icon: "check", title: t("Guessing is not an option", "不靠猜测来做"), body: t("A misread expiry date can cost a domain.", "到期日读错一次，就可能丢掉一个域名。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Will Dynadot be ready at launch?", "首发时能用上 Dynadot 吗？"), a: t("It is in the launch plan. Until it works, this page and the [changelog](changelog) will say so.", "它在首发计划内。在可用之前，本页与[更新日志](changelog)都会如实说明。") },
      { q: t("Can Dynadot domains be added by hand?", "可以手动添加 Dynadot 域名吗？"), a: t("Yes, by name. Expiry dates and nameservers are not refreshed until the connection exists.", "可以，按名称添加；到期日与 Nameserver 要等连接完成后才会自动刷新。") },
    ],
  },
};
