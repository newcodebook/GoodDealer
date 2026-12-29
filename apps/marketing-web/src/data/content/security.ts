import { t, v, type Source } from "../localize";
import type { AuditRow, Cell, FaqItem, NodeDiagramCopy, PageMeta, SectionCopy } from "../types";

export interface SecurityContent {
  meta: PageMeta;
  title: string;
  lead: string;
  facts: string[];
  cloud: SectionCopy & { nodes: NodeDiagramCopy };
  controls: SectionCopy & { rows: AuditRow[] };
  data: SectionCopy & { columns: string[]; rows: Cell[][] };
  disclosure: { title: string; paragraphs: string[]; rules: string[] };
  faq: { title: string; items: FaqItem[] };
}

export const security: Source<SecurityContent> = {
  meta: {
    title: t("Security: what is enforced and what is pending", "安全：已强制执行的边界与待验收项"),
    description: t(
      "Where GoodDealer keeps platform keys and GDBK v3 vaults, what its cloud replica holds, which controls are enforced in code, and what is pending.",
      "说明平台密钥与 GDBK v3 加密保险库的存放边界、云端副本字段清单、已强制执行的代码控制项与待验收项。",
    ),
  },
  title: t("Our cloud never holds platform keys", "云端从不持有任何平台密钥"),
  lead: t(
    "A server compromise cannot expose registrar accounts because those credentials are never uploaded. This page also lists every control that still awaits external proof.",
    "即使云端服务器受入侵，也无法交出注册商账户密钥，因为这些凭据从不上传。本页同时如实列出尚待外部证明的控制项。",
  ),
  facts: [
    t("Pre-release", "预发布阶段"),
    t("No external audit yet", "尚无外部审计"),
    t("0 platform credentials in cloud", "云端平台凭据：0"),
  ],
  cloud: {
    title: t("Who can see what", "数据可见边界"),
    lead: t(
      "The desktop calls each platform directly. GoodDealer Cloud is never in the request path.",
      "桌面端直连各平台接口，GoodDealer 云端不在请求链路之中。",
    ),
    nodes: {
      left: {
        title: t("Desktop computer", "本机桌面端"),
        caption: t("Full data and local secrets", "完整数据与本地密钥"),
        rows: [
          { k: t("Platform keys", "平台密钥"), v: t("OS secret store (+ optional GDBK v3)", "系统密钥库（可加密写入 GDBK v3）") },
          { k: t("Database", "本地数据库"), v: v("SQLCipher") },
          { k: t("Platform traffic", "平台流量"), v: t("Direct HTTPS", "直连 HTTPS") },
        ],
      },
      center: {
        title: t("Field allowlist", "字段白名单过滤"),
        caption: t("Only listed fields may pass", "仅放行清单内业务字段"),
      },
      right: {
        title: t("GoodDealer Cloud", "GoodDealer 云端"),
        caption: t("Account, lease and sanitized replica", "账号、租约与脱敏副本"),
        rows: [
          { k: t("Platform keys", "平台密钥"), v: { t: t("None", "无"), tone: "success" } },
          { k: t("Platform account names", "平台账户名"), v: { t: t("None", "无"), tone: "success" } },
          { k: t("Card numbers", "银行卡号"), v: { t: t("None, held by Stripe", "无，由 Stripe 处理"), tone: "success" } },
        ],
      },
      forward: t("Allowlisted domains, notes, tags, target prices & signed audit evidence", "白名单域名、备注、标签、目标价与签名审计证据"),
      back: t("Signed lease and plan", "签名租约与方案"),
    },
  },
  controls: {
    title: t("Controls and their status", "控制项与状态"),
    lead: t(
      "**Enforced** means the codebase rejects alternative paths. It does not claim a production service is already live.",
      "**Enforced** 表示代码会拒绝越界路径，不代表生产服务已对外运行。",
    ),
    rows: [
      {
        control: t("Secrets stay out of the interface", "界面层隔离密钥"),
        status: "enforced",
        detail: t("Keys enter via a native window. The web layer only receives saved/missing status.", "凭据通过原生窗口录入，网页层仅获知是否已保存。"),
        evidence: "Architecture decision · ADR-0006",
      },
      {
        control: t("Platform keys and sessions", "平台密钥与会话"),
        status: "local",
        detail: t("Stored in macOS Keychain or Windows Credential Manager; optionally packaged encrypted inside user-held GDBK v3 backups (default on). Never uploaded to our cloud.", "存于 macOS 钥匙串或 Windows 凭据管理器；导出 GDBK v3 备份时默认以 `.gdkey` 加密封装，从不上传至云端。"),
        evidence: "Architecture decision · ADR-0037",
      },
      {
        control: t("Local database encryption", "本机数据库加密"),
        status: "enforced",
        detail: t("Encrypted with SQLCipher using a key stored in the OS secret store.", "使用 SQLCipher 静态加密，主密钥存于系统密钥库。"),
        evidence: "Architecture decision · ADR-0016",
      },
      {
        control: t("Signed plan and lease", "签名方案与租约"),
        status: "enforced",
        detail: t("Verified locally against pinned public keys. Invalid or expired signatures are refused.", "应用内置公钥校验签名，过期或异常签名一律拒绝。"),
        evidence: "Architecture decision · ADR-0020",
      },
      {
        control: t("Isolated sign-in windows", "隔离官方登录窗口"),
        status: "enforced",
        detail: t("User-driven, incognito, zero-IPC WebView restricted to HTTPS allowlists for eName and 22.cn — distinct from prohibited hidden automation.", "易名与爱名网（22.cn）使用无 IPC、无痕、HTTPS 白名单官方登录窗口，由人工亲自登录；与被禁止的隐藏自动化严格区分。"),
        evidence: "Architecture decision · ADR-0038",
      },
      {
        control: t("Portable encrypted backup", "便携加密备份"),
        status: "local",
        detail: t("Encrypted with a user-held `.gdkey` file. Restoring a credential vault triggers read-only liveness probes against each platform.", "由用户自持的 `.gdkey` 保护；恢复凭据保险库时会向各平台发起只读连通性探针。"),
        evidence: "Architecture decision · ADR-0037",
      },
      {
        control: t("Production signing keys", "生产签名密钥"),
        status: "pending",
        detail: t("Key signing works in development. A production cluster is not yet stood up.", "签名服务已在开发环境运行，生产集群尚未建立。"),
        evidence: "Architecture decision · ADR-0021",
      },
      {
        control: t("Signed installers", "已签名安装包"),
        status: "pending",
        detail: t("Requires Apple notarization and a trusted Windows code-signing certificate.", "需要 Apple 公证与受信任 Windows 证书。"),
        evidence: "Architecture decision · ADR-0018",
      },
      {
        control: t("Independent security audit", "第三方安全审计"),
        status: "pending",
        detail: t("No external firm has audited the codebase yet.", "尚无外部机构完成审计。"),
        evidence: "Verification record · VERIFICATION.md",
      },
      {
        control: t("Hidden browser automation", "隐藏浏览器自动化"),
        status: "excluded",
        detail: t("Excluded from V1. GoodDealer never drives platform websites in a hidden browser.", "V1 明确禁止；不会在隐藏浏览器中代为操作平台网站。"),
        evidence: "Browser policy · BROWSER_AUTOMATION.md",
      },
    ],
  },
  data: {
    title: t("Five classes of data", "五类数据"),
    lead: t("Each class has one storage boundary and one rule.", "每类数据对应明确的存放边界与规则。"),
    columns: [t("Class", "类别"), t("Examples", "示例"), t("Lives in", "存放位置"), t("In our cloud", "是否进入云端")],
    rows: [
      [
        t("Secrets", "秘密"),
        t("API keys, sessions, database key", "API 密钥、会话、数据库密钥"),
        t("OS secret store (and user-held GDBK v3 vault when enabled)", "系统密钥库（默认可加密写入自持 GDBK v3）"),
        { t: t("Never", "从不"), tone: "success" },
      ],
      [
        t("Platform account details", "平台账户信息"),
        t("Account names, account IDs", "账户名、账户 ID"),
        t("Local database", "本机数据库"),
        { t: t("Never", "从不"), tone: "success" },
      ],
      [
        t("Business data", "业务数据"),
        t("Domains, target prices, notes, tags, listings", "域名、目标价、备注、标签、挂售"),
        t("Local database", "本机数据库"),
        t("Allowlisted fields only", "仅白名单字段"),
      ],
      [
        t("Sanitized replica & evidence", "脱敏副本与审计证据"),
        t("Allowlisted domain, note, tag, target-price fields, Cloudflare DNS summary counts, and signed execution evidence (no live task queues)", "白名单域名、备注、标签、目标价、Cloudflare DNS 摘要计数与签名执行证据（不含运行队列）"),
        t("Cloud, tenant-isolated", "云端，按账号隔离"),
        t("Yes", "是"),
      ],
      [
        t("Account and plan", "账号与方案"),
        t("Email, devices, lease, billing status", "邮箱、设备、租约、付费状态"),
        t("Cloud", "云端"),
        t("Yes", "是"),
      ],
    ],
  },
  disclosure: {
    title: t("Reporting a vulnerability", "报告安全漏洞"),
    paragraphs: [
      t(
        "Report security issues to [security@gooddealer.com](mailto:security@gooddealer.com). There is no bounty program.",
        "安全漏洞请发送至 [security@gooddealer.com](mailto:security@gooddealer.com)。目前不设漏洞奖励计划。",
      ),
      t(
        "Allow reasonable remediation time before disclosing details publicly.",
        "在公开漏洞细节前，请留出合理的修复窗口。",
      ),
    ],
    rules: [
      t("Test only with self-owned accounts and domains.", "仅使用本人拥有的账号与域名测试。"),
      t("Never include real API keys, passwords or personal data in reports.", "报告中请勿附加真实 API 密钥、密码或个人数据。"),
      t("Report vulnerabilities in third-party registrars or venues directly to those companies.", "注册商或交易市场自身的问题，请直接向对应平台报告。"),
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("Can GoodDealer staff see stored domains?", "GoodDealer 人员能看到域名数据吗？"),
        a: t(
          "The tenant-isolated cloud replica holds allowlisted domain names, notes, tags, portfolio groups, target prices, Cloudflare DNS summary counts, and signed audit evidence — not platform keys, account names, listing observations, or live task queues. See the [privacy policy](privacy).",
          "按账号隔离的云端副本仅包含白名单域名、备注、标签、分组、目标价、Cloudflare DNS 摘要计数与签名审计证据，不含平台密钥、平台账户名、挂售观察或运行任务队列。详见[隐私政策](privacy)。",
        ),
      },
      {
        q: t("What happens if a laptop is stolen?", "电脑被盗如何处理？"),
        a: t(
          "The SQLCipher database is encrypted with a key bound to the OS login. Revoke the device on the account site, revoke platform keys at each registrar/venue, then initiate forced takeover from the second computer.",
          "本机 SQLCipher 数据库已加密且密钥绑定系统登录。应在账号站点撤销该设备、在各平台吊销旧密钥，再用另一台电脑发起强制接管。",
        ),
      },
      {
        q: t("Is the source code public?", "源代码是否公开？"),
        a: t(
          "No. Labels in the **Where it is defined** column reference internal architecture records and policies so every claim remains traceable.",
          "不公开。表格“定义位置”一列标注的是内部架构决策与规范文档，用于确保各项说明可追溯。",
        ),
      },
    ],
  },
};
