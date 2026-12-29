import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

const testing = { t: t("In testing", "测试中"), tone: "system" } as const;
const planned = { t: t("Planned", "计划中") } as const;
const none = { t: t("Not offered", "不提供") } as const;

export const dnsProviders: Source<PlatformPageContent> = {
  meta: {
    title: t("10 DNS Providers & Zone Succession", "10 家 DNS 服务商与解析区接替"),
    description: t(
      "Eight DNS hosts in testing and two planned (Atom, Dynadot). See which providers support reading, TXT verification, zone creation and bulk DNS switching.",
      "8 家 DNS 服务商测试中、2 家计划中（Atom、Dynadot）。对照读取记录、追加 TXT、建区与迁移目标支持情况。",
    ),
  },
  emblem: "zones",
  title: t("Know which DNS zone is authoritative", "确认唯一生效的解析区"),
  lead: t(
    "A domain may have zones at multiple providers. Only the one delegated by the registrar answers globally — GoodDealer tracks succession without losing history.",
    "同一域名可能在多家服务商同时存在解析区；仅注册商委派的那一个生效。GoodDealer 持续跟踪接替状态并保留历史。",
  ),
  strip: [
    { term: t("Eight readable", "八家测试中"), detail: t("Atom and Dynadot are planned", "Atom 与 Dynadot 计划中") },
    { term: t("Two switch targets", "两个切换目标"), detail: t("Cloudflare and Alibaba Cloud DNS", "Cloudflare 与阿里云云解析") },
    { term: t("One active binding", "唯一有效绑定"), detail: t("Never two active simultaneously", "绝不会双区同时生效") },
    { term: t("Old zones kept", "历史区保留"), detail: t("Detached, never deleted", "标记 detached，不自动删除") },
  ],
  tiles: {
    title: t("All 10 DNS providers in launch scope", "首发范围全部 10 家 DNS 服务商"),
    ids: ["cloudflare", "alibaba-cloud", "spaceship", "godaddy", "namecheap", "porkbun", "ename", "22-cn", "atom", "dynadot"],
    columns: 4,
  },
  table: {
    title: t("Capabilities across all 10 providers", "10 家 DNS 服务商能力对照"),
    columns: [t("Provider", "服务商"), t("Read records", "读取记录"), t("Add TXT", "追加 TXT"), t("Create zone", "创建解析区"), t("Switch target", "切换目标")],
    rows: [
      [v("Cloudflare"), testing, testing, testing, t("Yes", "是")],
      [t("Alibaba Cloud DNS", "阿里云云解析"), testing, testing, testing, t("Yes", "是")],
      [v("Spaceship"), testing, testing, none, t("No", "否")],
      [v("GoDaddy"), testing, testing, none, t("No", "否")],
      [v("Namecheap"), testing, { t: t("In testing (whole-zone guard)", "测试中（整区写入保护）"), tone: "system" }, none, t("No", "否")],
      [v("Porkbun"), testing, testing, none, t("No", "否")],
      [t("eName", "易名（eName）"), testing, testing, none, t("No", "否")],
      [t("22.cn", "爱名网（22.cn）"), testing, testing, none, t("No", "否")],
      [v("Atom"), planned, planned, none, t("No", "否")],
      [v("Dynadot"), planned, planned, { t: t("Under review", "核实中"), tone: "warning" }, t("No", "否")],
    ],
  },
  inspector: {
    title: t("Zone succession under ADR-0033", "ADR-0033 解析区接替证据"),
    lead: t("The target zone takes over only when every piece of evidence agrees.", "仅当三方证据完全一致时，新解析区才正式接替。"),
    panes: [
      {
        title: t("Evidence", "核验证据"),
        file: "quaybook.example",
        lines: [
          { k: t("Registrar delegates to", "注册商委派"), v: v("ada.ns.cloudflare.com") },
          { k: t("Public DoH answers", "公共 DoH 返回"), v: v("ada.ns.cloudflare.com") },
          { k: t("Provider zone status", "服务商区状态"), v: v("active") },
        ],
      },
      {
        title: t("Bindings", "绑定记录"),
        file: "quaybook.example",
        lines: [
          { k: v("Cloudflare"), v: v("verified"), note: t("Receives new writes", "承担所有后续写入") },
          { k: v("Spaceship"), v: v("detached"), note: t("Preserved as history", "保留为历史记录") },
          { k: t("On mismatch", "证据不一致时"), v: v("conflicted"), note: t("Waits for decision", "暂停写入待裁定") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("No DNS provider has passed production qualification yet.", "尚无服务商通过生产资格验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Nameserver changes", "Nameserver 变更"), status: "enforced", detail: t("Always high risk with dedicated confirmation.", "始终属于高风险操作，须单独勾选确认。"), evidence: "Architecture decision · ADR-0036" },
      { control: v("DNSSEC"), status: "pending", detail: t("Not in current build (V1 catalog pending). Disable DNSSEC manually before switching DNS providers.", "当前版本暂未实现（属 V1 目录待办）；切换前须先手动关闭。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Atom & Dynadot DNS adapters", "Atom 与 Dynadot DNS 适配器"), status: "pending", detail: t("In launch scope; not implemented yet.", "属于首发范围，尚未实现。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why only two switch targets?", "为何仅支持切换到两家服务商？"), a: t("Switching requires an API capable of creating a zone for an external domain; Cloudflare and Alibaba Cloud DNS provide that.", "迁移要求 API 能为外部注册域名创建解析区，首发仅 Cloudflare 与阿里云云解析支持。") },
      { q: t("What does a conflict state block?", "冲突状态会阻止哪些操作？"), a: t("All DNS writes halt for that domain until the authoritative zone is chosen manually.", "在人工选定权威解析区之前，该域名所有 DNS 写入均会暂停。") },
    ],
  },
};
