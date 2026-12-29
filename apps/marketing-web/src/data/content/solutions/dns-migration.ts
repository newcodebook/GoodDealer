import { t, v, type Source } from "../../localize";
import { screens } from "../screens";
import type { SolutionContent } from "./index";

export const dnsMigration: Source<SolutionContent> = {
  meta: {
    title: t("Playbook: zero-downtime batch DNS migration", "实战流程：批量迁移 DNS 且邮件不停"),
    description: t(
      "Move dozens of domains to Cloudflare or Alibaba Cloud DNS in batches with MX, SPF, DKIM and DMARC copied before nameservers change.",
      "分批将域名迁移至 Cloudflare 或阿里云云解析，在变更 NS 前完整复制 MX、SPF、DKIM 与 DMARC。",
    ),
  },
  emblem: "zones",
  title: t("Zero-downtime DNS cutover for email-bearing domains", "无中断批量切换 DNS，邮件不停"),
  lead: t(
    "Move dozens of domains onto Cloudflare or Alibaba Cloud DNS: every zone is provisioned, populated and checked before delegation moves.",
    "将大量域名平稳迁入 Cloudflare 或阿里云云解析：先建区、导入并校验记录，最后变更权威委派。",
  ),
  strip: [
    { term: t("Records first", "先导入记录"), detail: t("New zone populated before switch", "启用前填充新解析区") },
    { term: t("Nameservers last", "最后换 NS"), detail: t("Old zone answers until then", "此前旧区继续解析") },
    { term: t("Per-domain isolation", "逐域名推进"), detail: t("One failure pauses only that name", "单个失败不阻塞其余") },
    { term: t("Rollback preserved", "保留回退路径"), detail: t("Old zone never deleted", "旧解析区不会被删除") },
  ],
  steps: {
    title: t("Five-step migration playbook", "五步完成批量迁移"),
    items: [
      { icon: "globe", title: t("Audit live delegation", "核查当前委派状态"), body: t("Compare registrar nameservers with public DNS; conflicting domains are held aside.", "比对注册商委派与公共 DNS 结果，存在冲突的域名先搁置。"), panel: { kind: "facts", title: t("Before starting", "迁移前检查"), rows: [{ k: t("Selected", "已选域名"), v: v("40") }, { k: t("Ready", "可迁移"), v: { t: v("38"), tone: "success" } }, { k: t("In conflict", "存在冲突"), v: { t: v("1"), tone: "danger" } }, { k: t("DNSSEC active", "DNSSEC 已开启"), v: { t: v("1"), tone: "warning" } }] } },
      { icon: "layers", title: t("Provision and populate target zones", "创建新解析区并导入"), body: t("Target zones are created and loaded with observed `A`, `AAAA`, `CNAME`, `TXT` and `MX` records.", "在目标服务商建区并自动导入观察到的 `A`、`AAAA`、`CNAME`、`TXT` 与 `MX` 记录。"), panel: { kind: "table", title: t("Import summary", "导入统计"), columns: [{ label: t("Domain", "域名") }, { label: t("Read", "读取") }, { label: t("Imported", "导入"), align: "end" }], rows: [[v("quaybook.example"), v("16"), { t: v("13"), tone: "success" }], [v("birchwell.example"), v("9"), { t: v("7"), tone: "success" }], [v("flintline.example"), v("22"), { t: v("20"), tone: "success" }]], foot: t("Skipped rows are NS, SOA and stale verification records.", "差额为 NS、SOA 与历史验证记录。") } },
      { icon: "check", title: t("Verify mail records", "逐项复核邮件记录"), body: t("MX, SPF, DKIM and DMARC counts are surfaced per domain prior to approval.", "批准前逐域名列明 MX、SPF、DKIM 与 DMARC 条数。"), panel: { kind: "table", title: t("Mail records in target zone", "目标区邮件记录"), columns: [{ label: t("Domain", "域名") }, { label: v("MX") }, { label: v("SPF") }, { label: v("DKIM") }, { label: v("DMARC"), align: "end" }], rows: [[v("quaybook.example"), { t: v("1"), tone: "success" }, { t: v("1"), tone: "success" }, { t: v("2"), tone: "success" }, { t: v("1"), tone: "success" }], [v("flintline.example"), { t: v("2"), tone: "success" }, { t: v("1"), tone: "success" }, { t: v("1"), tone: "success" }, { t: v("0"), tone: "warning" }]] } },
      { icon: "building", title: t("Update registrar nameservers", "变更注册商 Nameserver"), body: t("Always high risk with dedicated acknowledgement. Registrars without API support become manual tasks.", "始终属于高风险操作，需单独确认；无 API 的注册商转为人工任务。"), panel: { kind: "diff", title: t("At the registrars", "注册商侧"), rows: [{ target: v("quaybook.example"), field: v("Spaceship"), before: v("spaceship.net"), after: v("cloudflare.com"), risk: "high" }, { target: v("flintline.example"), field: v("Namecheap"), before: v("registrar-servers"), after: v("cloudflare.com"), risk: "high" }] } },
      { icon: "history", title: t("Wait for global propagation", "等待全球解析生效"), body: t("Public DoH resolvers confirm agreement before marking the old binding `detached`.", "公共 DoH 解析器一致后，旧绑定转为 `detached` 历史记录。"), panel: screens.dns.panel },
    ],
  },
  diagram: {
    title: t("Dual zones, single live authority", "双区过渡，始终唯一解析生效"),
    nodes: {
      left: { title: t("Old provider", "原服务商"), caption: t("Answers until delegation moves", "委派切换前持续应答"), rows: [{ k: t("Mail records", "邮件记录"), v: v("5") }, { k: t("After switch", "切换后"), v: v("detached") }] },
      center: { title: t("DNS switch", "DNS 迁移"), caption: t("Import, compare, delegate", "导入、核对、委派") },
      right: { title: t("New provider", "新服务商"), caption: t("Populated before serving traffic", "接管前已完整导入"), rows: [{ k: t("Mail records", "邮件记录"), v: { t: v("5"), tone: "success" } }, { k: t("After switch", "切换后"), v: { t: v("verified"), tone: "success" } }] },
      forward: t("Records copied first", "先复制记录"),
      back: t("Public DoH confirms", "公共 DoH 确认"),
    },
  },
  cards: {
    title: t("Common migration failures avoided", "规避的常见迁移故障"),
    items: [
      { visual: "spf", title: t("Missing SPF record", "漏迁 SPF 记录"), body: t("Mail silently lands in spam. Previews highlight mail records separately before cutover.", "预览单独汇总邮件记录，避免漏迁导致邮件进垃圾箱。") },
      { visual: "switch", title: t("Nameservers switched too early", "过早切换 Nameserver"), body: t("Empty target zones drop live traffic. Here the step order is strictly enforced.", "固定顺序禁止在导入完成前变更权威委派。") },
      { panel: { kind: "facts", title: t("Before switching", "切换前置条件"), rows: [{ k: v("DNSSEC"), v: { t: t("Disable first", "须先关闭"), tone: "warning" } }, { k: t("Where", "操作位置"), v: t("Old host and registrar", "原服务商与注册商") }, { k: t("Automation status", "自动化状态"), v: t("Planned (not in current build)", "规划中，当前版本未包含") }] }, title: t("DNSSEC left enabled", "未提前关闭 DNSSEC"), body: t("Old signatures break resolution on the new host. Disable DNSSEC and wait for expiry before cutting over.", "旧签名会让新解析区被判定异常；迁移前须先关闭并等待缓存失效。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Are records outside A/AAAA/CNAME/TXT/MX copied?", "A/AAAA/CNAME/TXT/MX 以外的记录会被复制吗？"), a: t("No. Automatic import covers `A`, `AAAA`, `CNAME`, `TXT` and `MX` records only. Copy `CAA`, `SRV`, `HTTPS` or other record types manually after checking the source dashboard.", "不会。当前仅自动导入 `A`、`AAAA`、`CNAME`、`TXT` 与 `MX` 五类记录；`CAA`、`SRV`、`HTTPS` 等其他记录请对照原控制台手动添加。") },
      { q: t("Should the whole portfolio move at once?", "需要一次性迁移全部域名吗？"), a: t("Migrate a small pilot batch first, confirm mail delivery, then run the remaining batches.", "建议先以少量域名试迁并核实邮件收发，再分批推进其余资产。") },
    ],
  },
  next: { label: t("DNS and verification architecture", "了解 DNS 与验证架构"), route: "products/dns" },
};
