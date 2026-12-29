import { t, v, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const dns: Source<ProductContent> = {
  meta: {
    title: t("Authoritative DNS & Safe Provider Switch", "权威 DNS、SPF 安全验证与批量迁移"),
    description: t(
      "Verify ownership without touching MX, SPF, DKIM or DMARC, and migrate A, AAAA, CNAME, TXT and MX records before nameservers change.",
      "在不改动 MX、SPF、DKIM 与 DMARC 的前提下追加 TXT 验证记录；自动导入 A、AAAA、CNAME、TXT 与 MX 后再变更 NS。",
    ),
  },
  emblem: "zones",
  title: t("Change DNS without breaking email", "变更 DNS，邮件解析不中断"),
  lead: t(
    "Verification records are appended beside existing ones. Guided provider switches fill the new zone first and change nameservers last.",
    "验证记录仅追加在既有记录旁。执行 DNS 服务商迁移时，先建区导入记录，最后才变更 Nameserver。",
  ),
  strip: [
    { term: t("Additive writes", "追加而非覆盖"), detail: t("MX, SPF, DKIM and DMARC preserved", "保留既有邮件解析记录") },
    { term: t("Two switch targets", "两个切换目标"), detail: t("Cloudflare and Alibaba Cloud DNS", "Cloudflare 与阿里云云解析") },
    { term: t("Public DoH checks", "公共 DoH 核实"), detail: t("Confirms global delegation", "外部确认权威委派") },
    { term: t("Always high risk", "始终高风险"), detail: t("Dedicated confirmation gate", "需单独勾选确认") },
  ],
  tour: {
    title: t("How a switch runs", "一次切换的五个步骤"),
    lead: t("Each step is verified before the next begins.", "每一步核实通过后，才推进下一步。"),
    items: [
      {
        icon: "globe",
        title: t("Read the existing zone", "读取现有解析区"),
        body: t("Current records are read from the active provider and cross-checked against public DNS delegation.", "通过当前服务商读取全量记录，并与公共 DNS 委派结果比对。"),
        panel: {
          kind: "table",
          title: t("Current zone, 16 records", "当前解析区，16 条记录"),
          columns: [{ label: t("Name", "主机记录") }, { label: t("Type", "类型") }, { label: t("Value", "记录值"), align: "end" }],
          rows: [
            [v("@"), v("MX"), v("10 mail.quaybook…")],
            [v("@"), v("TXT"), v("v=spf1 include…")],
            [v("s1._domainkey"), v("TXT"), v("v=DKIM1; k=rsa…")],
            [v("_dmarc"), v("TXT"), v("p=quarantine")],
            [v("www"), v("CNAME"), v("quaybook.example")],
          ],
        },
      },
      {
        icon: "layers",
        title: t("Create and fill the new zone", "建区并导入记录"),
        body: t("Observed `A`, `AAAA`, `CNAME`, `TXT` and `MX` records are imported automatically. `NS`, `SOA`, stale verification records and other types (`CAA`, `SRV`, etc.) remain skipped or manual.", "自动导入已观察到的 `A`、`AAAA`、`CNAME`、`TXT` 与 `MX` 记录；`NS`、`SOA`、过期验证记录及其他类型（如 `CAA`、`SRV`）跳过或留待手动补充。"),
        panel: {
          kind: "facts",
          title: t("Import into Cloudflare", "导入 Cloudflare"),
          rows: [
            { k: t("Read", "已读取"), v: v("16") },
            { k: t("Imported", "已导入"), v: { t: v("13"), tone: "success" } },
            { k: t("Skipped: NS, SOA", "跳过：NS、SOA"), v: v("2") },
            { k: t("Skipped: old verification", "跳过：旧验证记录"), v: v("1") },
          ],
        },
      },
      {
        icon: "building",
        title: t("Change nameservers last", "最后变更 Nameserver"),
        body: t("Registrars with API support update directly; Cloudflare Registrar becomes a guided manual task with exact values and Recheck.", "支持 API 的注册商直接更新；Cloudflare 注册商转为人工引导任务并附重新检查按钮。"),
        panel: {
          kind: "diff",
          title: t("At the registrar", "注册商侧"),
          rows: [
            { target: v("quaybook.example"), field: v("NS 1"), before: v("launch1.spaceship.net"), after: v("ada.ns.cloudflare.com"), risk: "high" },
            { target: v("quaybook.example"), field: v("NS 2"), before: v("launch2.spaceship.net"), after: v("bob.ns.cloudflare.com"), risk: "high" },
          ],
        },
      },
      {
        icon: "check",
        title: t("Confirm externally", "外部解析确认"),
        body: t("Completion requires public DoH resolvers to agree on the new nameservers and the target zone to report active.", "仅当公共 DoH 解析器一致返回新 Nameserver 且目标解析区已激活时，才标记完成。"),
        panel: {
          kind: "steps",
          title: t("Delegation check", "委派检查"),
          rows: [
            { label: t("Registrar reports new nameservers", "注册商返回新 Nameserver"), meta: v("13:42"), state: "done" },
            { label: t("Public resolvers agree", "公共解析器结果一致"), meta: v("DoH 2 / 2"), state: "done" },
            { label: t("Target zone is active", "目标解析区已激活"), meta: v("Cloudflare"), state: "active" },
          ],
        },
      },
      {
        icon: "history",
        title: t("Keep former bindings as history", "旧绑定保留为历史"),
        body: t("The prior binding moves to `detached` instead of being deleted; mismatched evidence becomes a conflict.", "旧绑定改为 `detached` 状态留档；证据冲突时暂停自动写入等待裁定。"),
        panel: {
          kind: "table",
          title: t("Zone bindings", "解析区绑定"),
          columns: [{ label: t("Zone", "解析区") }, { label: t("Binding", "状态"), align: "end" }],
          rows: [
            [v("Cloudflare"), { t: v("verified"), tone: "success", pill: true }],
            [v("Spaceship"), { t: v("detached"), pill: true }],
          ],
        },
      },
    ],
  },
  mosaic: {
    title: t("Built for domains that carry real email", "专为承载业务邮件的域名设计"),
    cards: [
      {
        visual: "spf",
        title: t("Whole-zone APIs are guarded", "整区覆写 API 强制保护"),
        body: t("Namecheap's `setHosts` overwrites the whole zone: writes abort fail-closed if `IsActive=false`, unsupported types (e.g. `SRV`) exist, or records reach 799+.", "Namecheap `setHosts` 为整区覆写；若检测到 `IsActive=false`、不支持类型（如 `SRV`）或记录数 ≥799，立即失败关闭拒绝写入。"),
      },
      {
        visual: "switch",
        title: t("Nameservers go last", "Nameserver 始终最后切换"),
        body: t("Mail and web traffic stay on the old zone until the new zone is populated and checked.", "新解析区导入核对完成前，邮件与网站继续由旧区解析。"),
      },
      {
        panel: {
          kind: "facts",
          title: t("Manual task", "人工任务"),
          rows: [
            { k: t("Where", "位置"), v: v("Cloudflare Registrar") },
            { k: t("Change to", "改为"), v: v("ns1.alidns.com") },
            { k: t("Unlocks", "解锁"), v: t("Delegation check", "委派检查") },
          ],
        },
        title: t("No API, still guided", "无 API 也有明确引导"),
        body: t("Complete the change on the registrar site; GoodDealer verifies live propagation and resumes.", "在注册商网页完成修改后，点击重新检查即可核实生效并继续。"),
      },
    ],
  },
  inspector: {
    title: t("Before and after SellerHub TXT verification", "SellerHub 所有权 TXT 验证前后对比"),
    lead: t("One record is appended without touching MX, SPF, DKIM or DMARC.", "仅追加一条 TXT 记录，邮件解析记录保持原样。"),
    panes: [
      {
        title: t("Before", "验证前"),
        file: "northpier.example",
        lines: [
          { k: v("MX"), v: v("10 mail.northpier.example") },
          { k: v("TXT @"), v: v("v=spf1 include:_spf.mail.example ~all") },
          { k: v("TXT s1._domainkey"), v: v("v=DKIM1; k=rsa; p=MIIB…") },
          { k: v("TXT _dmarc"), v: v("v=DMARC1; p=quarantine") },
        ],
      },
      {
        title: t("After", "验证后"),
        file: "northpier.example",
        lines: [
          { k: v("MX"), v: v("10 mail.northpier.example") },
          { k: v("TXT @"), v: v("v=spf1 include:_spf.mail.example ~all") },
          { k: v("TXT s1._domainkey"), v: v("v=DKIM1; k=rsa; p=MIIB…") },
          { k: v("TXT _dmarc"), v: v("v=DMARC1; p=quarantine") },
          { k: v("TXT @"), v: v("spaceship-verify=8f3c21"), note: t("The only added record", "唯一新增记录") },
        ],
      },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Will email stop during a switch?", "迁移期间邮件会中断吗？"),
        a: t(
          "The fixed order puts mail records in the target zone before nameservers change. Only `A`, `AAAA`, `CNAME`, `TXT` and `MX` records are imported automatically — copy any `CAA`, `SRV` or other records manually after inspecting the preview.",
          "固定顺序先在新解析区写入邮件记录再变更 NS。当前仅自动导入 `A`、`AAAA`、`CNAME`、`TXT` 与 `MX` 五类记录，若有 `CAA`、`SRV` 等其他记录，请在预览后手动补充。",
        ),
      },
      {
        q: t("How long does propagation take?", "一次切换需要多久？"),
        a: t(
          "Local steps take seconds; registry updates and DNS TTL caches determine external propagation.",
          "本地步骤只需数秒，全球生效时间取决于注册局更新与 DNS TTL 缓存。",
        ),
      },
      {
        q: t("Can a switch be reversed?", "可以回退切换吗？"),
        a: t(
          "The old zone is never deleted automatically, so another switch can move delegation back to it.",
          "旧解析区不会被自动删除，如需回退可再次发起切换指回原服务商。",
        ),
      },
      {
        q: t("Which providers can receive switched zones?", "支持切换到哪些服务商？"),
        a: t(
          "Cloudflare and Alibaba Cloud DNS, whose APIs support provisioning zones for external domains. See [DNS providers](platforms/dns-providers).",
          "Cloudflare 与阿里云云解析（二者 API 均支持为外部域名建区）。详见[DNS 服务商](platforms/dns-providers)。",
        ),
      },
    ],
  },
};
