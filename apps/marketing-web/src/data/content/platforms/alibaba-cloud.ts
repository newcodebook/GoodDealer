import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const alibabaCloud: Source<PlatformPageContent> = {
  meta: {
    title: t("Alibaba Cloud: RAM, Registrar & Alidns", "阿里云（万网）：RAM、注册商与云解析"),
    description: t(
      "Alibaba Cloud Domain (万网) and Alidns integration: RAM AccessKey least privilege, async nameserver task reconciliation, and zone provisioning for DNS switches.",
      "阿里云（万网）域名与云解析集成：RAM 子账号最小权限、异步 NS 任务对账，以及作为 DNS 切换目标自动建区导入。",
    ),
  },
  emblem: "zones",
  title: t("Alibaba Cloud (万网) and Alidns", "阿里云（万网）注册商与云解析"),
  lead: t(
    "One RAM AccessKey serves both Wanwang registrar inventory and Alidns zone switching, reconciling asynchronous tasks safely.",
    "通过 RAM 子账号 AccessKey 同时覆盖万网注册商资产读取与阿里云云解析建区迁移，异步任务全程回读对账。",
  ),
  strip: [
    { term: t("Switch target", "DNS 切换目标"), detail: t("Creates & fills Alidns zones", "支持为外部域名建区") },
    { term: t("RAM AccessKey", "RAM 子账号密钥"), detail: t("Never use the root key", "切勿使用主账号密钥") },
    { term: t("Async NS tasks", "异步 NS 任务"), detail: t("Reconciled via task polling", "通过任务查询对账") },
    { term: t("CNY pricing", "人民币计价"), detail: t("Selling API planned", "卖家侧能力在计划中") },
  ],
  tiles: { title: t("Chinese launch platforms", "国内首发平台"), ids: ["alibaba-cloud", "ename", "22-cn"], columns: 3 },
  table: {
    title: t("Alibaba Cloud capabilities", "阿里云能力覆盖"),
    columns: [t("Role", "角色"), t("Status", "状态"), t("Key API notes", "接口与权限说明")],
    rows: [
      [t("Registrar inventory", "万网注册商资产"), { t: t("In testing", "测试中"), tone: "system" }, t("`QueryDomainList`, RAM `domain:QueryCommonInfo`", "需 `domain:QueryCommonInfo`")],
      [t("Nameserver updates", "Nameserver 变更"), { t: t("In testing", "测试中"), tone: "system" }, t("`SaveBatchTaskForModifyingDomainDns` (async task)", "异步任务，需轮询核实")],
      [t("Alidns zones & TXT", "云解析建区与 TXT"), { t: t("In testing", "测试中"), tone: "system" }, t("`alidns:DescribeDomainRecords`, `AddDomainRecord`", "可作为 DNS 切换目标")],
      [t("Seller marketplace", "一口价卖家挂售"), { t: t("Planned", "计划中") }, t("No public seller listing endpoint confirmed", "公开交易目录无卖家挂售接口")],
    ],
  },
  inspector: {
    title: t("RAM policy separation warning", "RAM 权限隔离提示"),
    panes: [
      {
        title: t("Recommended RAM actions", "建议授予的 RAM 动作"),
        file: "ACS3 · China region",
        lines: [
          { k: v("domain:QueryCommonInfo"), v: t("Read registrar inventory", "读取域名清单") },
          { k: v("domain:SaveBatchTaskForModifyingDomainDns"), v: t("Async nameserver updates", "异步变更 Nameserver") },
          { k: v("alidns:DescribeDomainInfo"), v: t("Inspect zone status", "读取解析区状态") },
          { k: v("alidns:AddDomain"), v: t("Create zones on switch", "切换迁移时创建解析区") },
          { k: v("alidns:DescribeDomainRecords"), v: t("Read DNS records", "读取解析记录") },
          { k: v("alidns:AddDomainRecord"), v: t("Append TXT & import", "追加 TXT 与导入") },
        ],
      },
      {
        title: t("Leave unticked (money risk)", "切勿勾选（资金风险）"),
        file: "Alibaba Cloud Domain 2018-02-08",
        lines: [
          { k: v("domain:FixPrice"), v: t("Shares read & purchase rights", "读取与下单共用该权限") },
          { k: v("domain:IntlFixPrice"), v: t("Shares read & purchase rights", "读取与下单共用该权限") },
          { k: t("Root account AccessKey", "主账号 AccessKey"), v: t("Never use", "禁止使用") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Requires verified live RAM key qualification.", "需真实 RAM 凭据完成验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Seller listing API", "卖家挂售接口"), status: "pending", detail: t("Public trade APIs cover buyer orders only; seller operations stay planned.", "公开交易接口仅含买方下单，卖方挂售留待后续核实。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why avoid granting `domain:FixPrice`?", "为何不要勾选 `domain:FixPrice`？"), a: t("Alibaba Cloud bundles listing lookup and paid order creation under the same RAM action, violating least-privilege safety for read-only inventory.", "阿里云将严选查询与扣款下单合并在同一 RAM 动作下，不符合最小权限原则。") },
      { q: t("Can Alibaba Cloud DNS act as a migration target?", "支持批量迁移到阿里云云解析吗？"), a: t("Yes. Alongside Cloudflare, Alidns is one of two launch targets capable of creating zones via API.", "支持；与 Cloudflare 同为首发两大支持 API 建区的切换目标。") },
    ],
  },
};
