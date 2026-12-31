import { t, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";
import { testing } from "./status-cells";

export const namecheap: Source<PlatformPageContent> = {
  meta: {
    title: t("Namecheap: Domains, Nameservers and TXT", "Namecheap：域名、NS 与 TXT 保护"),
    description: t(
      "Read Namecheap domains and expiry dates, change nameservers and add TXT records. Namecheap requires a registered IPv4 address first.",
      "读取 Namecheap 域名与到期日，变更 NS 并追加 TXT 记录；使用前须在 Namecheap 登记公网 IPv4。",
    ),
  },
  title: t("Namecheap, without losing a record", "Namecheap，一条记录都不丢"),
  lead: t(
    "Namecheap replaces the whole zone whenever one record is added. If any existing record could not be written back unchanged, the change is refused.",
    "在 Namecheap 新增一条记录，会重写整个解析区。只要有一条现有记录无法原样写回，就拒绝这次改动。",
  ),
  shot: {
    name: "connect-namecheap",
    alt: t(
      "The Namecheap connection window asks for API access, an API username and key, an allowed IPv4 address and an account name.",
      "Namecheap 连接窗口：需要开通 API、API 用户名与密钥、已登记的 IPv4 地址，以及账户名。",
    ),
  },
  table: {
    title: t("What works today?", "现在能做什么？"),
    columns: [t("Task", "事项"), t("Status", "状态"), t("What to know", "说明")],
    rows: [
      [t("Domains and expiry dates", "域名与到期日"), testing, t("Read 100 at a time", "每次读取 100 个")],
      [t("Change nameservers", "变更 Nameserver"), testing, t("High risk, confirmed on its own", "高风险，需单独确认")],
      [t("Read DNS records", "读取解析记录"), testing, t("Only when Namecheap hosts the DNS", "仅限由 Namecheap 托管解析的域名")],
      [t("Add a TXT record", "追加 TXT 记录"), testing, t("Mail settings are kept, duplicates skipped", "保留邮件设置，已存在则跳过")],
    ],
  },
  notes: {
    title: t("Before connecting", "连接之前要知道的事"),
    items: [
      { icon: "globe", title: t("The computer's IPv4 has to be registered", "要先登记本机公网 IPv4"), body: t("Namecheap answers only addresses entered in its settings. A new network means a new entry.", "Namecheap 只响应已登记的地址，换了网络就要重新登记。") },
      { icon: "minus", title: t("Some zones are left alone", "有些解析区不会去动"), body: t("Inactive records, types such as SRV, or close to 800 records: the TXT step becomes a manual task.", "含停用记录、SRV 等类型，或接近 800 条记录时，追加 TXT 转为人工任务。") },
      { icon: "shield", title: t("The key opens the whole account", "密钥能操作整个账户"), body: t("Namecheap has no narrower permissions. The registered address is the main limit.", "Namecheap 不提供更细的权限，主要靠登记地址来限制。") },
      { icon: "clock", title: t("Speed is capped", "速度有上限"), body: t("At most 50 requests a minute and 8,000 a day.", "每分钟最多 50 次，每天最多 8,000 次。") },
    ],
  },
  related: ["porkbun", "godaddy"],
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why was a TXT record refused?", "TXT 记录为什么被拒？"), a: t("The zone holds a record that Namecheap's interface cannot write back, for example SRV. Refusing is safer than deleting it silently.", "解析区里有接口无法原样写回的记录，例如 SRV。拒绝执行好过悄悄删掉它。") },
      { q: t("Does a changing home IP address matter?", "家里的 IP 会变，有影响吗？"), a: t("Yes. Requests fail until the new IPv4 address is entered at Namecheap.", "有。在 Namecheap 登记新的 IPv4 之前，请求会失败。") },
    ],
  },
};
