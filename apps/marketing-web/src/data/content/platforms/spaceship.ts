import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const spaceship: Source<PlatformPageContent> = {
  meta: {
    title: t("Spaceship: Registrar, DNS and SellerHub", "Spaceship：注册商、DNS 与挂售"),
    description: t(
      "One Spaceship API key covers domains, DNS records and SellerHub listings. See which permission does what, and what happens if one is left out.",
      "一把 Spaceship API 密钥覆盖域名、解析记录与 SellerHub 挂售；列明每项权限的用途，以及缺少时的影响。",
    ),
  },
  title: t("One Spaceship key, three jobs", "一把 Spaceship 密钥，三项工作"),
  lead: t(
    "Domains, DNS records and SellerHub listings all come through one connection. Each job works on its own, so a missing permission stops only that job.",
    "域名、解析记录与 SellerHub 挂售共用一个连接。三项工作互不牵连，缺少某项权限只影响对应的那一项。",
  ),
  shot: {
    name: "connect-spaceship",
    alt: t(
      "The Spaceship connection window lists the six permissions to grant, a field for the account name, and a note that keys stay on this computer.",
      "Spaceship 连接窗口：列出需要授予的六项权限、账户名输入框，以及密钥仅保存在本机的说明。",
    ),
  },
  table: {
    title: t("What is each permission for?", "每项权限用来做什么？"),
    columns: [t("Permission", "权限"), t("Used for", "用途"), t("If left out", "缺少时")],
    rows: [
      [v("`domains:read`"), t("Domains, expiry dates, nameservers", "域名、到期日、Nameserver"), t("Domains are not listed", "不显示域名")],
      [v("`domains:write`"), t("Changing nameservers", "变更 Nameserver"), t("Becomes a manual task", "转为人工任务")],
      [v("`dnsrecords:read`"), t("Reading DNS records", "读取解析记录"), t("DNS is not shown", "不显示解析")],
      [v("`dnsrecords:write`"), t("Adding TXT records", "追加 TXT 记录"), t("Becomes a manual task", "转为人工任务")],
      [v("`sellerhub:read`"), t("Reading SellerHub listings", "读取 SellerHub 挂售"), t("Listings are not shown", "不显示挂售")],
      [v("`sellerhub:write`"), t("Listing, repricing, delisting", "挂售、改价、下架"), t("Listings are read-only", "挂售只读")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "tag", title: t("Prices may include cents", "价格可以带美分"), body: t("SellerHub takes US dollars from USD 1, cents included.", "SellerHub 以美元计价，最低 USD 1，支持美分。") },
      { icon: "clock", title: t("Large batches take a while", "大批量需要时间"), body: t("SellerHub changes one domain per request, at most 300 in five minutes.", "SellerHub 每次只改一个域名，五分钟内最多 300 次。") },
      { icon: "check", title: t("Ownership is proven with a TXT record", "用 TXT 记录证明所有权"), body: t("The value SellerHub asks for is read and added next to the existing records.", "自动读取 SellerHub 要求的验证值，追加在现有记录旁。") },
      { icon: "minus", title: t("Buying is not included", "不含购买"), body: t("Spaceship can sell through escrow by interface. In GoodDealer that is planned.", "Spaceship 接口支持托管购买，GoodDealer 尚在规划。") },
    ],
  },
  related: ["cloudflare", "afternic"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does SellerHub accept a whole batch in one request?", "SellerHub 能一次提交整批吗？"), a: t("No. Each domain is sent on its own. The batch is still approved once, and each domain reports its own result.", "不能，每个域名单独提交。整批仍只需批准一次，结果逐个域名回报。") },
      { q: t("Is a read-only key enough?", "只给只读密钥可以吗？"), a: t("Yes, for viewing. An action that needs more names the missing permission.", "可以，用于查看没有问题；需要更多权限的操作会写明缺哪一项。") },
    ],
  },
};
