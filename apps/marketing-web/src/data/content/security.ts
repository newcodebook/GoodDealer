import { t, type Source } from "../localize";
import type { AuditRow, Cell, FactsCopy, FaqItem, IconCopy, OperationProof, PageMeta, SectionCopy } from "../types";

export interface SecurityContent {
  meta: PageMeta;
  title: string;
  lead: string;
  facts: FactsCopy;
  /** What an outside party has not confirmed yet, said before any claim. */
  note: string;
  proofs: { title: string; items: OperationProof[] };
  data: SectionCopy & { columns: string[]; rows: Cell[][] };
  controls: SectionCopy & { items: IconCopy[] };
  /** `evidence` names the internal record behind each row for whoever edits this file; the page does not show it. */
  missing: SectionCopy & { rows: AuditRow[] };
  disclosure: { title: string; paragraphs: string[]; rules: string[] };
  faq: { title: string; items: FaqItem[] };
}

export const security: Source<SecurityContent> = {
  meta: {
    title: t("Security: Where Keys and Domains Are Kept", "安全：密钥与域名数据存在哪里"),
    description: t(
      "Platform keys stay on the computer and never reach GoodDealer's servers. What the cloud does hold, how it is protected, and what is still missing.",
      "平台密钥只留在本机，从不上传到 GoodDealer 的服务器。云端保存什么、如何保护、还有哪些没做到，都在这里说明。",
    ),
  },
  title: t("Platform keys never reach our servers", "平台密钥，从不上我们的服务器"),
  lead: t(
    "They stay in the computer's own credential store. A breach on our side would expose nothing that opens a registrar or marketplace account.",
    "密钥只存在电脑自带的凭据库里。即使我们的服务器被攻破，也拿不到能打开注册商或交易市场账户的东西。",
  ),
  facts: {
    title: t("If our servers were breached", "假如我们的服务器被攻破"),
    rows: [
      { term: t("Platform keys and sign-ins", "平台密钥与登录信息"), detail: t("Not there", "不在服务器上") },
      { term: t("Platform account names", "平台账户名"), detail: t("Not there", "不在服务器上") },
      { term: t("Card numbers", "银行卡号"), detail: t("Not there, held by Stripe", "不在，由 Stripe 保管") },
      { term: t("Domains, notes, target prices", "域名、备注、目标价"), detail: t("There, separated by account", "在，按账号隔离") },
      { term: t("Email, password hash, devices", "邮箱、密码哈希、设备"), detail: t("There", "在") },
    ],
  },
  note: t(
    "In development. No outside firm has audited GoodDealer yet.",
    "开发中，尚未经过外部机构审计。",
  ),
  proofs: {
    title: t("Where do keys go?", "密钥去了哪里？"),
    items: [
      {
        shot: "connect",
        question: t("What happens to a key once it is entered?", "密钥填进去之后，去了哪里？"),
        answer: t(
          "A system window takes it and puts it in macOS Keychain or Windows Credential Manager. The rest of the application only learns that a key is saved.",
          "由系统窗口接收，存入 macOS 钥匙串或 Windows 凭据管理器。应用的其他部分只知道“已保存”，看不到内容。",
        ),
        alt: t(
          "Connection window: the permissions to grant, a name for the account, and a note that the key is stored on this computer only.",
          "连接窗口：需要开通的权限、账户备注名，以及密钥仅保存在本机的说明。",
        ),
        link: { label: t("How keys are kept", "了解密钥存放"), route: "products/custody" },
      },
      {
        shot: "backup",
        question: t("Are the keys in a backup too?", "备份里也有密钥吗？"),
        answer: t(
          "Yes, unless that option is switched off. The file is encrypted, and only a separate recovery key opens it. We hold neither.",
          "默认有，也可以关掉这一项。备份文件经过加密，只有单独保存的恢复密钥能打开，两者我们都没有。",
        ),
        alt: t(
          "Backup page with buttons to open a backup offline and to create an encrypted one.",
          "备份页面，有“打开离线备份”与“创建加密备份”两个按钮。",
        ),
        link: { label: t("Backup and recovery guide", "备份与恢复指南"), route: "guides/portable-backup-recovery" },
      },
    ],
  },
  data: {
    title: t("What is kept where?", "哪些数据，存在哪里？"),
    columns: [t("Data", "数据"), t("On the computer", "在电脑上"), t("On our servers", "在我们的服务器上")],
    rows: [
      [
        t("Platform keys and sign-ins", "平台密钥与登录信息"),
        t("System credential store", "系统凭据库"),
        { t: t("Never", "从不"), tone: "success" },
      ],
      [
        t("Platform account names", "平台账户名"),
        t("Encrypted database", "加密数据库"),
        { t: t("Never", "从不"), tone: "success" },
      ],
      [
        t("Listings and expiry dates", "挂售与到期日"),
        t("Encrypted database", "加密数据库"),
        { t: t("Never", "从不"), tone: "success" },
      ],
      [
        t("DNS records", "解析记录"),
        t("Encrypted database", "加密数据库"),
        t("Only how many of each type, for Cloudflare", "仅 Cloudflare 各类型记录的数量"),
      ],
      [
        t("Domains, groups, notes, tags, target prices", "域名、分组、备注、标签、目标价"),
        t("Encrypted database", "加密数据库"),
        t("A copy, separated by account", "一份副本，按账号隔离"),
      ],
      [
        t("Proof of what was carried out", "操作的执行凭证"),
        t("Encrypted database", "加密数据库"),
        t("A signed copy", "一份签名副本"),
      ],
      [
        t("Email, password hash, devices, plan", "邮箱、密码哈希、设备、方案"),
        t("Only what the sign-in needs", "仅登录所需的部分"),
        t("Yes", "保存"),
      ],
    ],
  },
  controls: {
    title: t("What already protects it?", "已经有哪些保护？"),
    items: [
      // ADR-0016
      { icon: "lock", title: t("The database is encrypted", "数据库加密"), body: t("Its key lives in the system credential store, not beside the file.", "数据库的密钥存在系统凭据库里，不和文件放在一起。") },
      // ADR-0006
      { icon: "route", title: t("Requests go direct", "请求直达平台"), body: t("The computer talks to each platform itself. Nothing passes through our servers.", "由电脑直接连接各平台，不经过我们的服务器。") },
      // ADR-0038
      { icon: "shield", title: t("Official sign-ins are sealed off", "官方登录窗口隔离"), body: t("eName and 22.cn open in a private window that can show only their own pages.", "易名与爱名网在无痕窗口中打开，窗口只能显示它们自己的页面。") },
      // ADR-0020
      { icon: "check", title: t("Permission is signed", "权限带签名"), body: t("Plan and permission to act are checked on the computer. A forged or expired one is refused.", "方案与执行权限都在本机校验，伪造或过期的一律拒绝。") },
    ],
  },
  missing: {
    title: t("What is still missing?", "还有哪些没做到？"),
    lead: t(
      "Three things are not done yet. The last one is left out on purpose.",
      "前三项还没完成，最后一项是有意不做。",
    ),
    rows: [
      {
        control: t("Signed installers", "已签名的安装包"),
        status: "pending",
        detail: t("They need Apple's notarization and a trusted Windows certificate.", "需要 Apple 公证与受信任的 Windows 证书。"),
        evidence: "Architecture decision · ADR-0018",
      },
      {
        control: t("Signing keys for real use", "正式环境的签名密钥"),
        status: "pending",
        detail: t("Plans and permissions are signed with development keys so far.", "目前方案与执行权限仍由开发环境的密钥签名。"),
        evidence: "Architecture decision · ADR-0021",
      },
      {
        control: t("An independent audit", "独立安全审计"),
        status: "pending",
        detail: t("No outside firm has reviewed the code.", "尚无外部机构审查过代码。"),
        evidence: "Verification record · VERIFICATION.md",
      },
      {
        control: t("Hidden browser automation", "隐藏的浏览器自动操作"),
        status: "excluded",
        detail: t("GoodDealer never clicks through a platform's website behind the scenes.", "GoodDealer 不会在后台代为点击平台网页。"),
        evidence: "Browser policy · BROWSER_AUTOMATION.md",
      },
    ],
  },
  disclosure: {
    title: t("Found a security problem?", "发现了安全问题？"),
    paragraphs: [
      t(
        "Write to [security@gooddealer.com](mailto:security@gooddealer.com). There is no bounty program.",
        "请发邮件到 [security@gooddealer.com](mailto:security@gooddealer.com)。目前没有漏洞奖励计划。",
      ),
      t(
        "Please allow reasonable time for a fix before publishing details.",
        "公开细节之前，请留出合理的修复时间。",
      ),
    ],
    rules: [
      t("Test only with self-owned accounts and domains.", "仅使用本人拥有的账号与域名测试。"),
      t("Leave real keys, passwords and personal data out of the report.", "报告中不要附上真实密钥、密码或个人数据。"),
      t("Problems on a registrar's or marketplace's own site go to that company.", "注册商或交易市场自身的问题，请直接向对方报告。"),
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Can GoodDealer staff see stored domains?", "GoodDealer 的人能看到域名数据吗？"),
        a: t(
          "The cloud copy holds domain names, notes, tags, groups and target prices, so it is not hidden from the people who run it. Keys, account names and listings are not in it. See the [privacy policy](privacy).",
          "云端副本中有域名、备注、标签、分组与目标价，对运维人员并非不可见；其中没有密钥、平台账户名与挂售信息。详见[隐私政策](privacy)。",
        ),
      },
      {
        q: t("What if a laptop is stolen?", "电脑被偷了怎么办？"),
        a: t(
          "The database stays encrypted, and its key is tied to the computer's own sign-in. End the session on the account site, replace the keys at each platform, then [take over from the second computer](solutions/device-continuity).",
          "数据库仍是加密的，其密钥与那台电脑的系统登录绑定。先在账号网站终止它的登录，到各平台更换密钥，再[用第二台电脑接管](solutions/device-continuity)。",
        ),
      },
      {
        q: t("Is the source code public?", "源代码公开吗？"),
        a: t(
          "No. Until an outside audit is done, the statements here are GoodDealer's own.",
          "不公开。在外部审计完成之前，本页内容均为 GoodDealer 的自述。",
        ),
      },
    ],
  },
};
