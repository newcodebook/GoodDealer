import { t, type Source } from "../../localize";
import type { SolutionContent } from "./index";

export const bulkListing: Source<SolutionContent> = {
  meta: {
    title: t("List a Batch of Domains on Several Marketplaces", "一批域名，同时挂上多个交易市场"),
    description: t(
      "Pick domains that share a price, choose Afternic, SellerHub, Atom or Sedo, read every line of the plan, approve once, and follow each listing.",
      "挑出同价的域名，选好 Afternic、SellerHub、Atom 或 Sedo，看清计划的每一行后一次批准，再逐条跟进挂售结果。",
    ),
  },
  title: t("One batch, several marketplaces", "一批域名，同时挂上几个市场"),
  lead: t(
    "Domains that share a price go on sale together. Choose the marketplaces once, read the plan line by line, approve it once.",
    "标价相同的域名可以一起上架：市场只选一次，计划逐行看清，批准也只需一次。",
  ),
  shot: {
    name: "batch",
    alt: t(
      "Batch form: a list of domains, four marketplaces with Afternic and Spaceship ticked, one price in US dollars, and a Preview plan button.",
      "批量表单：一份域名清单，四个市场中勾选了 Afternic 与 Spaceship，一个美元价格，以及“预览执行计划”按钮。",
    ),
  },
  steps: {
    title: t("From a list of names to live listings", "从一份名单，到正式上架"),
    items: [
      {
        title: t("Pick domains that share a price", "挑出标价相同的域名"),
        body: t(
          "Filter the table by registrar or tag, tick the names and choose where to sell them. One plan carries one price; names at another price go into a plan of their own.",
          "在表中按注册商或标签筛选，勾选域名，再选好市场。一份计划只有一个价格，标价不同的域名另开一份。",
        ),
      },
      {
        title: t("Read the plan before anything is sent", "发出之前，先看清计划"),
        body: t(
          "Each listing is a line of its own. SellerHub asks for proof of ownership, so its listings bring one more line: adding a `TXT` record.",
          "每条挂售各占一行。SellerHub 需要验证所有权，所以会多出一行：添加一条 `TXT` 记录。",
        ),
        shot: {
          name: "batch-plan",
          alt: t(
            "Plan with one line per step: two domains, each listed on Afternic and on Spaceship, then a verification TXT record on Cloudflare.",
            "逐行列出的计划：两个域名各自在 Afternic 与 Spaceship 上架，随后在 Cloudflare 发布验证 TXT。",
          ),
        },
      },
      {
        title: t("Approve once, then follow each listing", "批准一次，逐条跟进"),
        body: t(
          "Listings move ahead one by one. A name that waits for a marketplace's check does not hold up the rest.",
          "每条挂售各走各的。某个域名在等市场审核时，其余的照常进行。",
        ),
        shot: {
          name: "batch-progress",
          alt: t(
            "The same plan while it runs: most lines succeeded, one waits for the ownership check, one is running.",
            "执行中的同一份计划：多数已成功，一条正在等待所有权验证，一条执行中。",
          ),
        },
      },
      {
        title: t("Finish by hand what cannot be automated", "不能自动做的，手动补上"),
        body: t(
          "When a domain's DNS is not connected, its `TXT` line becomes a task: it names the record to add, then checks for it.",
          "域名的 DNS 没有接入时，那一行 `TXT` 会变成一项人工任务：写明要添加的记录，添加后再核对是否生效。",
        ),
      },
      {
        title: t("After a sale, clear what is left", "卖出之后，清理其他市场的挂售"),
        body: t(
          "A sold domain can still be on sale elsewhere. The application will list such leftovers for review; until then, take them down by hand.",
          "卖掉的域名可能还挂在别处。之后应用会列出这些遗留挂售供核查，在此之前需要手动下架。",
        ),
        planned: true,
      },
    ],
  },
  notes: {
    title: t("Before a big batch", "批量之前，先知道这几点"),
    items: [
      { icon: "tag", title: t("Price rules differ", "各市场价格规则不同"), body: t("Afternic and Atom take whole dollars only. Sedo also takes euros and pounds.", "Afternic 与 Atom 只接受整数美元，Sedo 还接受欧元与英镑。") },
      { icon: "layers", title: t("Sedo takes 50 at a time", "Sedo 一次最多 50 个"), body: t("The other marketplaces take up to 500 domains in one plan.", "其他市场一份计划最多 500 个域名。") },
      { icon: "scale", title: t("Exclusive contracts stay invisible", "看不到独家协议"), body: t("Some agreements forbid selling elsewhere. GoodDealer cannot see them, so check first.", "有些协议禁止在别处挂售，GoodDealer 无从得知，需事先自行确认。") },
      { icon: "minus", title: t("Nothing comes down by itself", "不会自动下架"), body: t("Taking a listing down is a plan of its own, with its own approval.", "下架是另一份计划，需要单独批准。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("What if a marketplace turns one domain down?", "某个市场拒绝了其中一个域名怎么办？"), a: t("Only that line fails, and the reason stands beside it. The others go on.", "只有那一行失败，旁边会注明原因，其余照常进行。") },
      { q: t("Can eName and 22.cn be part of the batch?", "易名与爱名网可以一起上架吗？"), a: t("Not for new listings. Both can be repriced in whole yuan, and eName listings can also be taken down. See [marketplace rules](platforms/marketplaces).", "新上架暂不支持。两者都能以整数人民币改价，易名还支持下架。详见[市场规则](platforms/marketplaces)。") },
      { q: t("Does the `TXT` record touch email?", "添加 `TXT` 会影响邮件吗？"), a: t("No. One record is added; the mail records beside it stay as they are.", "不会。只新增一条记录，旁边的邮件记录保持原样。") },
    ],
  },
  next: { label: t("How repricing works", "了解挂售与改价"), route: "products/aftermarket" },
};
