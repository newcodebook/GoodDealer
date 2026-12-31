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
  title: t("Move DNS, mail records first", "换 DNS，邮件记录先到位"),
  lead: t(
    "The new zone is created and filled before nameservers change. Until that last step, the old zone keeps answering.",
    "先建好新解析区并复制记录，最后才切换 Nameserver；在此之前，一直由旧解析区应答。",
  ),
  shot: {
    name: "dns-plan",
    layout: "dialog",
    alt: t(
      "DNS switch for one domain: current and target nameservers, four steps in order, and a box to tick before the switch can be approved.",
      "单个域名的 DNS 切换窗口：当前与目标 Nameserver、按顺序排列的四个步骤，以及批准前必须勾选的确认项。",
    ),
  },
  rules: {
    title: t("Four things to settle before a switch", "切换之前，先弄清四件事"),
    items: [
      { icon: "layers", title: t("Which records move?", "哪些记录会跟着走？"), body: t("`A`, `AAAA`, `CNAME`, `TXT` and `MX` are copied. `CAA`, `SRV` and other types are added by hand.", "`A`、`AAAA`、`CNAME`、`TXT` 与 `MX` 自动复制；`CAA`、`SRV` 等其他类型需手动添加。") },
      { icon: "globe", title: t("Where can a zone go?", "能换到哪里？"), body: t("To Cloudflare or Alibaba Cloud DNS. Both can host a domain registered elsewhere.", "Cloudflare 或阿里云云解析，二者都能托管在别处注册的域名。") },
      { icon: "building", title: t("What if the registrar has no way in?", "注册商不开放接口怎么办？"), body: t("Cloudflare Registrar becomes a guided task: the exact values to enter, and a Recheck button to go on.", "Cloudflare 注册商会转为引导任务：给出要填的准确值，改完点“重新检查”继续。") },
      { icon: "check", title: t("When is it finished?", "怎样才算完成？"), body: t("When the registrar, public resolvers and the new zone all agree. A sent change is not a finished one.", "注册商、公共解析器与新解析区三方一致才算完成，发出改动不等于已经生效。") },
    ],
  },
  inspector: {
    title: t("Does proving ownership touch the mail setup?", "验证所有权，会影响邮件吗？"),
    lead: t("One `TXT` record is added. The mail records beside it stay as they were.", "只追加一条 `TXT` 记录，旁边的邮件记录原样保留。"),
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
          "Mail records are copied to the new zone before nameservers change, so mail keeps an address throughout. Records of types that are not copied, such as `CAA` and `SRV`, have to be added by hand first.",
          "邮件记录会先复制到新解析区，再切换 Nameserver，收信地址始终可查。`CAA`、`SRV` 等不自动复制的类型，需事先手动补上。",
        ),
      },
      {
        q: t("How long does propagation take?", "一次切换需要多久？"),
        a: t(
          "The steps in the app take seconds. How soon the world sees them depends on the registry and on how long old answers are cached.",
          "应用内的步骤只需数秒；全球何时生效，取决于注册局更新与旧记录的缓存时长。",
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
          "Cloudflare and Alibaba Cloud DNS: both can create a zone for a domain registered elsewhere. See [DNS providers](platforms/dns-providers).",
          "Cloudflare 与阿里云云解析（二者都能为在别处注册的域名建立解析区）。详见[DNS 服务商](platforms/dns-providers)。",
        ),
      },
    ],
  },
};
