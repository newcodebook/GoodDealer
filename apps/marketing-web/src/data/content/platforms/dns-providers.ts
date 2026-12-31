import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { none, planned, review, testing } from "./status-cells";

export const dnsProviders: Source<PlatformPageContent> = {
  meta: {
    title: t("10 DNS Providers & Zone Succession", "10 家 DNS 服务商与解析区接替"),
    description: t(
      "Ten DNS providers compared: who can read records, add TXT, create a zone and take over a domain. Eight are in testing, two planned.",
      "十家 DNS 服务商对照：谁能读取记录、追加 TXT、创建解析区并接管域名；八家测试中、两家计划中。",
    ),
  },
  title: t("Which DNS zone is really in charge?", "到底哪个解析区在生效？"),
  lead: t(
    "A domain can have zones at several providers, but only one of them answers the world. GoodDealer finds it, and keeps the others as history.",
    "同一个域名可能在几家服务商都有解析区，真正对外应答的只有一个。GoodDealer 会找出它，其余保留为历史。",
  ),
  facts: {
    title: t("At a glance", "概览"),
    rows: [
      { term: t("In testing", "测试中"), detail: t("8 providers", "8 家") },
      { term: t("Planned", "计划中"), detail: v("Atom, Dynadot") },
      { term: t("Can take over a domain", "可接管域名"), detail: t("Cloudflare, Alibaba Cloud DNS", "Cloudflare、阿里云云解析") },
      { term: t("Old zones", "旧解析区"), detail: t("Kept, never deleted", "保留，从不删除") },
    ],
  },
  table: {
    title: t("What works with which provider?", "哪家服务商能做什么？"),
    columns: [t("Provider", "服务商"), t("Read records", "读取记录"), t("Add TXT", "追加 TXT"), t("Take over a domain", "接管域名")],
    rows: [
      [t("[Cloudflare](platforms/cloudflare)", "[Cloudflare](platforms/cloudflare)"), testing, testing, testing],
      [t("[Alibaba Cloud DNS](platforms/alibaba-cloud)", "[阿里云云解析](platforms/alibaba-cloud)"), testing, testing, testing],
      [t("[Spaceship](platforms/spaceship)", "[Spaceship](platforms/spaceship)"), testing, testing, none],
      [t("[GoDaddy](platforms/godaddy)", "[GoDaddy](platforms/godaddy)"), testing, testing, none],
      [t("[Namecheap](platforms/namecheap)", "[Namecheap](platforms/namecheap)"), testing, t("In testing, some zones refused", "测试中，部分解析区拒写"), none],
      [t("[Porkbun](platforms/porkbun)", "[Porkbun](platforms/porkbun)"), testing, testing, none],
      [t("[eName](platforms/ename)", "[易名（eName）](platforms/ename)"), testing, testing, none],
      [t("[22.cn](platforms/22-cn)", "[爱名网（22.cn）](platforms/22-cn)"), testing, testing, none],
      [t("[Atom](platforms/atom)", "[Atom](platforms/atom)"), planned, planned, none],
      [t("[Dynadot](platforms/dynadot)", "[Dynadot](platforms/dynadot)"), planned, planned, review],
    ],
  },
  inspector: {
    title: t("How does a new zone take over?", "新解析区怎样接替旧的？"),
    lead: t("Three sources have to agree. Until they do, the old zone stays in charge.", "三处信息必须一致；在此之前，仍由旧解析区负责。"),
    panes: [
      {
        title: t("What is checked", "核对什么"),
        file: "quaybook.example",
        lines: [
          { k: t("The registrar points to", "注册商指向"), v: v("ada.ns.cloudflare.com") },
          { k: t("Public DNS answers", "公共 DNS 返回"), v: v("ada.ns.cloudflare.com") },
          { k: t("The new zone reports", "新解析区状态"), v: t("Active", "已激活") },
        ],
      },
      {
        title: t("What follows", "结果如何"),
        file: "quaybook.example",
        lines: [
          { k: v("Cloudflare"), v: t("In charge", "正在生效"), note: t("All later changes go here", "此后的改动都写到这里") },
          { k: v("Spaceship"), v: t("Kept as history", "保留为历史") },
          { k: t("If they disagree", "若不一致"), v: t("Changes stop", "暂停改动"), note: t("Until a person decides", "等待人工判断") },
        ],
      },
    ],
  },
  notes: {
    title: t("How DNS is handled", "解析这一侧怎么处理"),
    items: [
      { icon: "route", title: t("One zone in charge", "只有一个在生效"), body: t("Two zones are never treated as active at once.", "绝不会把两个解析区同时当作有效。") },
      { icon: "shield", title: t("Nameservers get their own confirmation", "换 NS 要单独确认"), body: t("A nameserver change is high risk and never hides inside a batch.", "变更 Nameserver 属于高风险，不会混在批次里带过。") },
      { icon: "info", title: t("DNSSEC has to be off first", "先关闭 DNSSEC"), body: t("Switching it is not supported yet. Turn it off at the registrar before moving DNS.", "目前还不能代为处理，迁移前请先在注册商处关闭。") },
      { icon: "archive", title: t("Old zones stay", "旧解析区不删除"), body: t("They are marked as former, so nothing is lost by moving on.", "只标记为历史，迁移不会丢掉任何内容。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why only two providers to move to?", "为什么只能迁到两家？"), a: t("Moving needs a provider that can create a zone for a domain registered elsewhere. Among the launch platforms, those are Cloudflare and Alibaba Cloud DNS.", "迁移要求服务商能为在别处注册的域名建立解析区，首发平台中只有 Cloudflare 与阿里云云解析可以。") },
      { q: t("What does a conflict stop?", "出现冲突时会停掉什么？"), a: t("Every DNS change for that domain, until someone decides which zone is right.", "该域名的所有解析改动都会暂停，直到有人确认哪个解析区才对。") },
    ],
  },
};
