import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { planned, testing } from "./status-cells";

export const alibabaCloud: Source<PlatformPageContent> = {
  meta: {
    title: t("Alibaba Cloud: Domains, DNS and RAM Keys", "阿里云（万网）：域名、云解析与 RAM"),
    description: t(
      "Read Alibaba Cloud domains, change nameservers and move DNS to Alibaba Cloud DNS with a limited RAM user key, never the root account key.",
      "用限定权限的 RAM 子账号密钥读取万网域名、变更 NS，并把解析迁入阿里云云解析；切勿使用主账号密钥。",
    ),
  },
  title: t("Alibaba Cloud, domains and DNS together", "阿里云，域名与解析一起管"),
  lead: t(
    "One key for a limited sub-account reads the domains and runs Alibaba Cloud DNS, which can also take over domains registered elsewhere.",
    "一把子账号密钥，既读取万网域名，也管理云解析；在别处注册的域名同样可以迁入云解析。",
  ),
  shot: {
    name: "connect-alibaba-cloud",
    alt: t(
      "The Alibaba Cloud connection window lists the permissions to grant the sub-account, a field for the account name, and a note that the key stays on this computer.",
      "阿里云连接窗口：列出子账号需要的各项权限、账户名输入框，以及密钥仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("Permissions", "所需权限"), t("What to know", "说明")],
    rows: [
      [t("Domains and expiry dates", "域名与到期日"), testing, v("`domain:QueryCommonInfo`"), t("Read-only", "只读")],
      [t("Change nameservers", "变更 Nameserver"), testing, v("`domain:DnsModification` `domain:QueryDomainTask`"), t("Runs as a job at Alibaba Cloud, followed until it ends", "由阿里云异步执行，持续查询直到完成")],
      [t("Read zones and records", "读取解析区与记录"), testing, v("`alidns:DescribeDomains` `alidns:DescribeDomainInfo` `alidns:DescribeDomainRecords`"), t("For domains on Alibaba Cloud DNS", "限使用云解析的域名")],
      [t("Create zones, add records", "建区与新增记录"), testing, v("`alidns:AddDomain` `alidns:AddDomainRecord`"), t("Makes it a target for a DNS switch", "可作为 DNS 切换目标")],
      [t("Selling domains", "出售域名"), planned, v("—"), t("No public interface for sellers found yet", "尚未发现面向卖家的公开接口")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "user", title: t("Use a RAM sub-account", "请用 RAM 子账号"), body: t("The root account key opens everything, billing included.", "主账号密钥能打开一切，包括账单。") },
      { icon: "lock", title: t("Leave two permissions out", "有两项权限不要给"), body: t("`domain:FixPrice` and `domain:IntlFixPrice` can place paid orders.", "`domain:FixPrice` 与 `domain:IntlFixPrice` 可以直接下单扣款。") },
      { icon: "clock", title: t("Nameserver changes take a moment", "NS 变更需要等一会儿"), body: t("Alibaba Cloud accepts the job first and carries it out later.", "阿里云先受理任务，稍后才真正执行。") },
      { icon: "globe", title: t("One of two DNS targets", "两个 DNS 切换目标之一"), body: t("The other is [Cloudflare](platforms/cloudflare).", "另一个是 [Cloudflare](platforms/cloudflare)。") },
    ],
  },
  related: ["cloudflare", "ename"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why leave `domain:FixPrice` out?", "为什么不要给 `domain:FixPrice`？"), a: t("Alibaba Cloud uses it both for viewing fixed-price offers and for buying them. Nothing here needs to buy.", "阿里云把查看一口价与下单购买放在同一项权限里，而这里不需要任何购买能力。") },
      { q: t("Can domains registered elsewhere use Alibaba Cloud DNS?", "在别处注册的域名能用云解析吗？"), a: t("Yes. A zone is created first, then filled, and nameservers change last.", "可以。先建解析区，再填记录，最后切换 Nameserver。") },
    ],
  },
};
