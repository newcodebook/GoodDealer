import { COMMERCIAL } from "../commercial";
import { t, v, type Source } from "../localize";

export type SchematicKind = "vault" | "providers" | "switch" | "zones" | "hub" | "backup" | "devices";

export interface ChangelogEntry {
  id: string;
  /** ISO date of the repository milestone, not of a public release. */
  date: string;
  record: string;
  title: string;
  summary: string;
  points: string[];
  tabs: { label: string; rows: { k: string; v: string }[] }[];
  schematic: SchematicKind;
}

/** Newest first. Every entry is a merged repository change; none of them is a public release. */
export const changelogEntries: readonly Source<ChangelogEntry>[] = [
  {
    id: "encrypted-credential-vault-backup",
    date: "2026-12-25",
    record: "ADR-0037",
    title: t("Portable backups can carry an encrypted credential vault", "便携备份支持封装加密凭据保险库"),
    summary: t(
      "New backups are written as GDBK v3. Platform credentials can travel inside the file, encrypted under the recovery key, so a new computer does not start from an empty connection list.",
      "新备份升级为 GDBK v3 格式。平台凭据经独立子密钥加密后可随文件携带，换机恢复时无需从零重填。",
    ),
    points: [
      t("The vault is on by default and can be switched off for each backup.", "凭据保险库默认开启，每次导出均可关闭。"),
      t("GDBK v2 files still open with their original key.", "旧版 GDBK v2 文件仍可用原密钥打开。"),
      t("JSON exports never contain credentials.", "可读 JSON 导出从不包含任何凭据。"),
    ],
    tabs: [
      {
        label: t("Format", "格式"),
        rows: [
          { k: t("Container", "容器"), v: v(".gdbk") },
          { k: t("Recovery key file", "恢复密钥文件"), v: v(".gdkey") },
          { k: t("Key prefix", "密钥前缀"), v: v("GDBK3-") },
        ],
      },
      {
        label: t("Custody", "保管"),
        rows: [
          { k: t("Key holder", "密钥保管方"), v: t("User only, never the cloud", "用户本地自持，云端无备份") },
          { k: t("Without the key", "缺少密钥时"), v: t("The file cannot be opened", "文件无法解密打开") },
        ],
      },
    ],
    schematic: "vault",
  },
  {
    id: "namecheap-ename-22cn",
    date: "2026-12-25",
    record: "ADR-0038",
    title: t("Namecheap, eName and 22.cn adapters enter testing", "Namecheap、易名与爱名网（22.cn）适配器进入测试"),
    summary: t(
      "Three more platforms have native adapters. eName and 22.cn have no public account API, so sign-in happens on their official page inside an isolated incognito window with zero IPC access.",
      "新增三个平台的原生适配器。易名与爱名网（22.cn）无公开用户 API，登录在零 IPC、无痕、HTTPS 白名单官方页面窗口内完成。",
    ),
    points: [
      t("The sign-in window is incognito, limited to an HTTPS allowlist and closed after capture.", "登录窗口为无痕模式，限定 HTTPS 白名单域名，采集完成后立即销毁。"),
      t("GoodDealer never asks for or stores site passwords or trading passwords.", "不索取也不存储登录密码或交易密码。"),
      t("Chinese venues price in whole yuan and stay in CNY.", "国内市场采用整数人民币计价，全程保持 CNY。"),
    ],
    tabs: [
      {
        label: t("Adapters", "适配器"),
        rows: [
          { k: v("Namecheap"), v: t("Registrar, DNS", "注册商、DNS") },
          { k: t("eName", "易名（eName）"), v: t("Registrar, DNS, marketplace", "注册商、DNS、交易市场") },
          { k: t("22.cn", "爱名网（22.cn）"), v: t("Registrar, DNS, marketplace", "注册商、DNS、交易市场") },
        ],
      },
      {
        label: t("Boundary", "边界"),
        rows: [
          { k: t("App IPC access", "对应用 IPC 访问"), v: t("None", "无") },
          { k: t("Production status", "生产状态"), v: t("Awaiting qualification", "等待资格验收") },
        ],
      },
    ],
    schematic: "providers",
  },
  {
    id: "unified-execution-engine",
    date: "2026-12-24",
    record: "ADR-0036",
    title: t("One execution engine for listing, pricing and DNS switching", "挂售、改价与 DNS 切换共用同一执行引擎"),
    summary: t(
      "Publish, reprice, terms, delist and DNS provider switches now compile into the same durable steps, with the same preview, read-back and restart recovery.",
      "挂售、改价、条款调整、下架与 DNS 服务商切换统一编译为可续步骤，共享预览、回读与重启对账恢复。",
    ),
    points: [
      t("Each provider declares what it can do, and the engine refuses undeclared actions.", "各平台声明能力清单，未声明操作一律拒绝。"),
      t("An unknown result is reconciled before any retry.", "结果未知时先对账，再决定是否重试。"),
      t("Switching DNS is always high risk with dedicated confirmation.", "切换 DNS 始终属于高风险操作，需单独确认。"),
    ],
    tabs: [
      {
        label: t("Intents", "意图"),
        rows: [
          { k: t("Listings", "挂售"), v: t("Publish, reprice, terms, delist", "挂售、改价、条款、下架") },
          { k: v("DNS"), v: t("DNS provider switch", "DNS 服务商切换") },
        ],
      },
      {
        label: t("Recovery", "恢复"),
        rows: [
          { k: t("On sleep or exit", "休眠或退出时"), v: t("Pauses", "暂停") },
          { k: t("On reopen", "重新打开时"), v: t("Reads provider state, then continues", "先核对平台状态，再继续") },
        ],
      },
    ],
    schematic: "switch",
  },
  {
    id: "dns-zone-succession",
    date: "2026-12-06",
    record: "ADR-0033",
    title: t("DNS zone bindings follow the registrar's delegation", "解析区绑定严格跟随注册商委派"),
    summary: t(
      "When a domain moves between DNS providers, the new zone takes over and the old binding stays as detached history. Both can never be active at once.",
      "域名更换 DNS 服务商后，新解析区接替生效，旧绑定保留为 detached 历史，不会出现双区同时生效。",
    ),
    points: [
      t("Evidence comes from registrar nameservers and public DNS.", "证据来自注册商委派与公共 DNS 查询。"),
      t("Any mismatch becomes a conflict rather than a silent rebind.", "证据不一致时标为冲突，绝不静默改绑。"),
    ],
    tabs: [
      {
        label: t("States", "状态"),
        rows: [
          { k: v("verified"), v: t("The zone the registrar delegates to", "注册商当前委派的解析区") },
          { k: v("detached"), v: t("Former zone kept as history", "历史解析区，仅作留档") },
          { k: v("conflicted"), v: t("Evidence disagrees; manual choice needed", "证据冲突，待人工裁定") },
        ],
      },
    ],
    schematic: "zones",
  },
  {
    id: "connections-hub",
    date: "2026-12-05",
    record: "ADR-0035",
    title: t("A single connections hub for all 12 platforms", "12 个平台统一连接中心"),
    summary: t(
      "Connecting, testing and rotating a credential happens in one place, and one connection can serve several roles.",
      "连接、检测与轮换凭据集中在一处，单个连接可同时覆盖多种角色。",
    ),
    points: [
      t("Credentials are entered in a native window, never the web layer.", "凭据在原生窗口录入，不经过网页层。"),
      t("Rotation swaps the secret while keeping domains and tasks attached.", "原位轮换仅替换密钥，保留全部关联关系。"),
    ],
    tabs: [
      {
        label: t("Roles", "角色"),
        rows: [
          { k: v("Spaceship"), v: t("Registrar, DNS, SellerHub", "注册商、DNS、SellerHub") },
          { k: v("Cloudflare"), v: t("Registrar, DNS", "注册商、DNS") },
        ],
      },
    ],
    schematic: "hub",
  },
  {
    id: "gdbk-v2-portable-backup",
    date: "2026-11-20",
    record: "GDBK v2",
    title: t("Portable backup readable without an account", "无需账号即可离线打开的便携备份"),
    summary: t(
      "GDBK v2 introduced offline encrypted exports for domains, notes, tags, portfolio assignments and target prices.",
      "GDBK v2 首次提供离线加密导出，包含域名、备注、标签、分组与目标价。",
    ),
    points: [
      t("The recovery key is shown once and held solely by the user.", "恢复密钥仅显示一次，由用户本地保管。"),
      t("Import displays diffs before writing anything.", "导入前先预览差异，确认后再写入。"),
    ],
    tabs: [
      {
        label: t("Contents", "内容"),
        rows: [
          { k: t("Included", "包含"), v: t("Domain, notes, tags, portfolio, target price", "域名、备注、标签、分组、目标价") },
          { k: t("Key prefix", "密钥前缀"), v: v("GDBK2-") },
        ],
      },
    ],
    schematic: "backup",
  },
  {
    id: "device-lease-handoff",
    date: "2026-11-19",
    record: "ADR-0032",
    title: t("Two computers, one active lease, and a clean handoff", "双机绑定、单一活动租约与安全交接"),
    summary: t(
      `Normal handoff drains pending outbox changes and signs a proof. Forced takeover requires ${COMMERCIAL.reauthWindowMinutes}-minute re-authentication and waits until the old lease expires without renewing.`,
      `正常交接先排空 Outbox 并签署证明；强制接管须在 ${COMMERCIAL.reauthWindowMinutes} 分钟内重认证，并等待旧租约在无续租情况下失效。`,
    ),
    points: [
      t("Only the Active device can edit or execute.", "仅 Active 设备可执行编辑与平台操作。"),
      t("Credentials do not move automatically during a device switch.", "切换设备不会自动迁移平台凭据。"),
    ],
    tabs: [
      {
        label: t("Paths", "路径"),
        rows: [
          { k: t("Handoff", "正常交接"), v: t("Drain, sign, activate", "排空、签名、激活") },
          { k: t("Forced takeover", "强制接管"), v: t("Wait out expiry without renewal, then claim", "旧设备停续租并到期后认领") },
        ],
      },
    ],
    schematic: "devices",
  },
];
