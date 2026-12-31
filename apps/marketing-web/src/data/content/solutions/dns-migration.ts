import { t, type Source } from "../../localize";
import type { SolutionContent } from "./index";

export const dnsMigration: Source<SolutionContent> = {
  meta: {
    title: t("Move Dozens of Domains to New DNS", "几十个域名，分批换 DNS"),
    description: t(
      "Move domains to Cloudflare or Alibaba Cloud DNS in batches: records are copied first, nameservers change last, and the old zone answers until then.",
      "分批把域名迁到 Cloudflare 或阿里云云解析：先复制记录，最后才切换 Nameserver，在那之前一直由旧解析区应答。",
    ),
  },
  title: t("New DNS for dozens of domains", "几十个域名，一起换 DNS"),
  lead: t(
    "Records are copied to the new provider first; nameservers change last. Until then the old zone keeps answering for mail and websites.",
    "先把记录复制到新服务商，最后才切换 Nameserver。在那之前，邮件与网站一直由旧解析区应答。",
  ),
  shot: {
    name: "batch-dns",
    alt: t(
      "Batch form for switching DNS: a list of domains, Cloudflare as the target, a ticked box for copying existing records, and a Preview plan button.",
      "批量切换 DNS 的表单：一份域名清单，目标为 Cloudflare，已勾选迁移现有记录，以及“预览执行计划”按钮。",
    ),
  },
  steps: {
    title: t("The order that protects mail", "顺序对了，邮件才稳"),
    items: [
      {
        title: t("Find the records that will not be copied", "先找出不会自动复制的记录"),
        body: t(
          "`A`, `AAAA`, `CNAME`, `TXT` and `MX` are copied. The plan counts the rest, such as `CAA` and `SRV`, so they can be added by hand.",
          "`A`、`AAAA`、`CNAME`、`TXT` 与 `MX` 会自动复制。`CAA`、`SRV` 等其他类型，计划会列出数量，需手动补上。",
        ),
      },
      {
        title: t("Turn off DNSSEC where it is on", "开着 DNSSEC 的，先关掉"),
        body: t(
          "Signatures from the old provider make the new zone look forged. Turn them off at the registrar and let the old answers expire. The application does not check this yet.",
          "旧服务商的签名会让新解析区被当成伪造。先在注册商处关闭，等旧结果过期后再迁移。应用目前还不会检查这一项。",
        ),
      },
      {
        title: t("Try two or three domains", "先迁两三个试试"),
        body: t(
          "Take names that receive little mail, send a test message, then move the rest in batches.",
          "挑几个邮件不多的域名，迁完发一封测试邮件，没问题再分批迁其余的。",
        ),
      },
      {
        title: t("Read the plan, then tick the box", "看清计划，再勾选确认"),
        body: t(
          "Every domain takes the same four steps, and its nameservers come third. A switch always counts as high risk, so it has a box of its own.",
          "每个域名都走同样的四步，Nameserver 排在第三。切换始终按高风险处理，必须单独勾选。",
        ),
        shot: {
          name: "dns-plan",
          alt: t(
            "DNS switch for one domain: current and target nameservers, four steps in order, and a box to tick before approving.",
            "单个域名的 DNS 切换窗口：当前与目标 Nameserver、按顺序排列的四个步骤，以及批准前必须勾选的确认项。",
          ),
        },
      },
      {
        title: t("Wait for the public answer", "等公共解析给出新结果"),
        body: t(
          "A domain is done when the registrar, public resolvers and the new zone agree. The old zone is not deleted.",
          "注册商、公共解析器与新解析区三方一致，这个域名才算完成。旧解析区不会被删除。",
        ),
      },
    ],
  },
  notes: {
    title: t("How moves usually go wrong", "迁移通常错在哪里"),
    items: [
      { icon: "letters", title: t("SPF is forgotten", "漏了 SPF"), body: t("Mail then lands in spam. SPF is a `TXT` record, so it is copied with the others.", "邮件会进垃圾箱。SPF 是一条 `TXT` 记录，会随其他记录一起复制。") },
      { icon: "clock", title: t("Nameservers change too early", "太早切换 Nameserver"), body: t("An empty zone answers nobody. Here the copy always comes first.", "空的解析区谁也不应答。这里总是先复制，再切换。") },
      { icon: "building", title: t("The registrar has no way in", "注册商不开放接口"), body: t("Cloudflare Registrar becomes a task by hand, with the exact values to enter.", "Cloudflare 注册商会转为人工任务，并给出要填写的准确值。") },
      { icon: "history", title: t("Nobody kept a way back", "没留退路"), body: t("The old zone stays, so another switch can point the domain back to it.", "旧解析区仍在，可以再切换一次指回去。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does one failed domain stop the others?", "一个域名失败，会拖住其他域名吗？"), a: t("No. Each domain has its own steps and stops or finishes by itself.", "不会。每个域名各走各的步骤，各自完成或停下。") },
      { q: t("What if the current records cannot be read?", "读不到现有记录怎么办？"), a: t("The plan says so: the new zone would start empty. Connect the current DNS provider first, or add the records by hand.", "计划会注明：新解析区将是空的。先接入当前的 DNS 服务商，或手动补上记录。") },
      { q: t("Which providers can domains move to?", "可以迁到哪些服务商？"), a: t("Cloudflare and Alibaba Cloud DNS. See [DNS providers](platforms/dns-providers).", "Cloudflare 与阿里云云解析。详见[DNS 服务商](platforms/dns-providers)。") },
    ],
  },
  next: { label: t("How DNS changes work", "了解 DNS 切换"), route: "products/dns" },
};
