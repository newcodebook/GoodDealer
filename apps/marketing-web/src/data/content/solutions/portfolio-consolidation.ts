import { t, type Source } from "../../localize";
import type { SolutionContent } from "./index";

export const portfolioConsolidation: Source<SolutionContent> = {
  meta: {
    title: t("US and Chinese Registrars in One Table", "中美注册商的域名，归到一张表"),
    description: t(
      "See domains from GoDaddy, Spaceship, Namecheap, Porkbun, Cloudflare, Alibaba Cloud, eName and 22.cn in one table, without transferring any of them.",
      "无需转移，就能在一张表里看到 GoDaddy、Spaceship、Namecheap、Porkbun、Cloudflare、阿里云、易名与爱名网的域名。",
    ),
  },
  title: t("Many registrars, one table", "多家注册商，合成一张表"),
  lead: t(
    "Domains stay registered where they are. Connect the accounts, and names held in America and in China stand in the same table.",
    "域名留在原注册商，不用转移。连接各个账户后，中美两边的域名就都在同一张表里。",
  ),
  shot: {
    name: "registrars",
    alt: t(
      "Domain table with tags, registrars and marketplaces. The registrars include Spaceship, Porkbun, Namecheap, GoDaddy and Aliyun.",
      "域名表，含标签、注册商与交易市场；注册商一列有 Spaceship、Porkbun、Namecheap、GoDaddy 与 Aliyun。",
    ),
  },
  steps: {
    title: t("From separate accounts to one table", "从分散的账户，到一张表"),
    items: [
      {
        title: t("Connect the registrars that issue keys", "先接能签发密钥的注册商"),
        body: t(
          "Spaceship, Porkbun, Namecheap, GoDaddy, Cloudflare and Alibaba Cloud do. The connection window names what to copy and where to find it.",
          "Spaceship、Porkbun、Namecheap、GoDaddy、Cloudflare 与阿里云都可以。连接窗口会写明要复制什么、在哪里找。",
        ),
        shot: {
          name: "connect-spaceship",
          alt: t(
            "Connection window for Spaceship: the permissions to grant, the two fields to fill in, and a name for the account.",
            "Spaceship 连接窗口：需要开通的权限、要填写的两个字段，以及账户备注名。",
          ),
        },
      },
      {
        title: t("Sign in where there are no keys", "没有密钥的，登录官方页面"),
        body: t(
          "eName and 22.cn open their own sign-in page in a separate private window. The password is typed there, never into GoodDealer.",
          "易名与爱名网会在独立的无痕窗口中打开官方登录页，密码只在那里输入，不经过 GoodDealer。",
        ),
        shot: {
          name: "connect-ename",
          alt: t(
            "The eName connection window: the official sign-in it will open, and a note that the session stays on this computer.",
            "易名连接窗口：写明将要打开的官方登录页，以及登录信息仅保存在本机。",
          ),
        },
      },
      {
        title: t("The table fills itself", "表格自动填好"),
        body: t(
          "Domains, expiry dates and nameservers are read from each account. A name registered at Spaceship with its DNS on Cloudflare is still one row.",
          "域名、到期日与 Nameserver 从各账户读取。在 Spaceship 注册、在 Cloudflare 解析的域名，仍然只占一行。",
        ),
      },
      {
        title: t("Watch one expiry list", "到期日，只看一份清单"),
        body: t(
          "Everything due within 60 days, soonest first, whichever registrar holds it. Renewing itself still happens there.",
          "60 天内到期的域名按先后列出，不论在哪家注册商。续费本身仍在原注册商完成。",
        ),
        shot: {
          name: "renewals",
          alt: t(
            "Expiry table: domains from several registrars sorted by expiry date, with days remaining and auto-renew.",
            "到期清单：来自多家注册商的域名按到期日排序，列出剩余天数与自动续费。",
          ),
        },
      },
    ],
  },
  notes: {
    title: t("What stays separate", "归到一起后，这些仍然分开"),
    items: [
      { icon: "building", title: t("Registration", "注册关系"), body: t("Ownership, renewal and transfer remain with each registrar.", "所有权、续费与转移都留在原注册商。") },
      { icon: "key", title: t("Keys", "密钥"), body: t("Each account has its own. Removing one connection leaves the others alone.", "每个账户各用各的，移除一个连接不影响其他账户。") },
      { icon: "scale", title: t("Currencies", "币种"), body: t("Yuan prices stay in yuan. Nothing is converted.", "人民币标价保持人民币，不互相换算。") },
      { icon: "user", title: t("Account names", "账户名"), body: t("Kept on this computer only. They are not part of the cloud copy.", "只保存在本机，不进入云端副本。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does anything have to be transferred?", "需要转移域名吗？"), a: t("No. GoodDealer reads the accounts; the domains stay where they are.", "不需要。GoodDealer 只是读取各账户，域名原地不动。") },
      { q: t("How often do eName and 22.cn ask for a new sign-in?", "易名与爱名网多久要重新登录？"), a: t("They decide. When a sign-in expires, the connection asks for a new one.", "由平台决定。登录过期后，连接会提示重新登录。") },
      { q: t("What about a registrar that is not listed?", "用的注册商不在列表里怎么办？"), a: t("Its domains can be added by hand. Dynadot is planned. See [registrars](platforms/registrars).", "域名可以手动添加；Dynadot 在规划中。详见[注册商](platforms/registrars)。") },
    ],
  },
  next: { label: t("See the whole table", "查看域名管理"), route: "products/portfolio" },
};
