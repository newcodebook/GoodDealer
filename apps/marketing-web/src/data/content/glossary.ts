import { COMMERCIAL } from "../commercial";
import { t, v, type Source } from "../localize";
import type { GlossaryTerm, GlossaryTermId, PageMeta } from "../types";

export const glossary: Source<{
  meta: PageMeta;
  title: string;
  lead: string;
  label: string;
  related: string;
}> = {
  meta: {
    title: t("Glossary of 41 domain investing terms", "41 个域名投资与产品术语表"),
    description: t(
      "Plain definitions of 41 terms including BIN, floor price, SPF, EPP code, registrar lock, active lease, GDBK (v3 / v2), and DNS provider switching.",
      "用平实语言解释 41 个术语：一口价 BIN、底价、SPF、EPP 转移码、注册商锁、活动租约、GDBK（v3 / v2）与 DNS 服务商切换等。",
    ),
  },
  title: t("The words, in plain language", "用平实语言解释术语"),
  lead: t(
    "41 terms from the domain trade, from DNS and from GoodDealer itself.",
    "涵盖域名交易、DNS 与 GoodDealer 架构的 41 个核心术语。",
  ),
  label: t("Terms by letter", "按字母查找"),
  related: t("Related terms", "相关术语"),
};

const term = (
  id: GlossaryTermId,
  en: string,
  zh: string,
  definition: Source<string>,
  related: GlossaryTermId[],
): Source<GlossaryTerm> => ({
  id,
  term: v(en),
  local: t(en, zh),
  definition,
  related,
});

export const glossaryTerms: readonly Source<GlossaryTerm>[] = [
  term("active-lease", "Active Lease", "活动租约（Active）", t(
    `A signed, time-limited permission that lets one computer run edits and platform actions. Each grant lasts ${COMMERCIAL.activeLeaseHours} hours and renews while online.`,
    `经过签名且有时限的执行许可，允许一台电脑执行编辑与平台操作。单次有效期 ${COMMERCIAL.activeLeaseHours} 小时，在线时自动续期。`,
  ), ["standby-device", "drain-handoff", "lease-epoch"]),
  term("aftermarket-listing", "Aftermarket Listing", "交易市场挂售", t(
    "An offer to sell an owned domain on a marketplace such as Afternic or Sedo. Each listing ties to one domain and one marketplace account.",
    "将已持有的域名在 Afternic、Sedo 等市场挂售的条目。在 GoodDealer 中，每条挂售对应唯一域名与市场账户。",
  ), ["buy-it-now", "ownership-challenge", "delist-checklist"]),
  term("authoritative-nameserver", "Authoritative Nameserver", "权威 Nameserver", t(
    "The server holding the final answer for a domain's DNS records, configured at the registrar.",
    "对域名 DNS 记录具有最终解释权的服务器，由注册商侧委派设置决定。",
  ), ["dns-zone", "switch-dns-provider", "registrar"]),
  term("batch-diff", "Batch Diff", "批量差异预览", t(
    "The field-by-field preview shown before a batch runs, listing current and new values.",
    "批次执行前展示的逐字段对比清单，列出当前值与目标新值。",
  ), ["risk-level", "read-back"]),
  term("buy-it-now", "BIN", "一口价（BIN）", t(
    "Short for Buy It Now: a fixed price at which a buyer purchases immediately without negotiating.",
    "Buy It Now 缩写，买家无需议价即可按此固定价格成交。",
  ), ["floor-price", "minimum-offer", "aftermarket-listing"]),
  term("commercial-read-only", "Commercial Read-Only", "商业只读", t(
    "App state when no paid plan is active (expired or refunded). Local viewing and launch-qualified export (`local:export`) remain; edits, sync and platform actions stop.",
    "无有效付费方案时的应用状态（到期或退款后）。保留本地查看与发布验收后的导出（`local:export`），编辑、同步与平台操作停止。",
  ), ["security-lock", "portable-backup"]),
  term("conflict", "Conflict", "冲突", t(
    "Two sources report different values for one field, such as a price edited directly on a venue site. Both remain until resolved manually.",
    "两个来源对同一字段返回不同值（如在市场网页手动改价）。选定一方前保留双侧记录。",
  ), ["read-back", "dns-zone"]),
  term("connection", "Connection", "连接", t(
    "One account at one platform together with its credential. One connection can serve several roles.",
    "单一平台上的一个账户及其凭据，同一连接可承担多个角色。",
  ), ["credential-rotation", "least-privilege"]),
  term("delist-checklist", "Delist Checklist", "待核查下架清单", t(
    "Target workflow listing active marketplace offers for domains missing from inventory so they can be reviewed and approved before removal.",
    "目标核查流程：刷新后标出已离开资产库但仍在售的挂售（售出防漏下架，防一米多卖），须经人工批准后才会下架。",
  ), ["aftermarket-listing", "registrar"]),
  term("dmarc", "DMARC", "DMARC", t(
    "A TXT record telling receiving mail servers how to handle mail failing SPF and DKIM checks.",
    "一种 TXT 记录，指示收件服务器如何处理未通过 SPF 与 DKIM 校验的邮件。",
  ), ["spf-dkim-dmarc", "txt-record"]),
  term("dns-zone", "DNS Zone", "解析区（DNS Zone）", t(
    "All DNS records for one domain at one provider. Only the zone delegated by the registrar answers globally.",
    "域名在某家服务商的全部解析记录。同一域名可能在多处存在解析区，但仅注册商委派的那一个生效。",
  ), ["authoritative-nameserver", "switch-dns-provider"]),
  term("dnssec", "DNSSEC", "DNSSEC", t(
    "Cryptographic signatures allowing resolvers to detect forged DNS answers. Turn it off before switching DNS providers.",
    "用于识别伪造 DNS 应答的签名机制。切换 DNS 服务商前须先关闭，以免解析中断。",
  ), ["switch-dns-provider", "dns-zone"]),
  term("doh", "DNS over HTTPS", "DNS over HTTPS", t(
    "Encrypted DNS queries sent over HTTPS. GoodDealer uses public DoH resolvers to verify external visibility.",
    "通过 HTTPS 加密发起的 DNS 查询。GoodDealer 使用公共 DoH 解析器确认全球可见状态。",
  ), ["authoritative-nameserver", "read-back"]),
  term("drain-handoff", "Drain Handoff", "排空交接", t(
    "Normal lease transfer: the old device uploads pending changes, signs a drain proof, and steps down.",
    "正常的双机租约转移：旧设备先上传全部待处理变更、签署排空证明，再让渡控制权。",
  ), ["active-lease", "outbox", "forced-takeover"]),
  term("epp-auth-code", "EPP Auth Code", "EPP 转移码", t(
    "A registrar-issued password authorizing domain transfers out. GoodDealer does not collect it.",
    "注册商签发用于授权域名转出的密码。GoodDealer 不会索取。",
  ), ["registrar-lock", "registrar"]),
  term("escrow", "Escrow", "托管交易", t(
    "A neutral intermediary holds buyer payment until the domain transfer completes.",
    "由中立第三方托管买家资金，直至域名完成过户。",
  ), ["aftermarket-listing", "per-bid-quote-confirmation"]),
  term("floor-price", "Floor Price", "底价", t(
    "The lowest acceptable price used internally for negotiation on venues that support it; hidden from buyers.",
    "在支持该字段的交易市场用于议价的最低可接受价，不向买家公开。",
  ), ["buy-it-now", "minimum-offer"]),
  term("forced-takeover", "Forced Takeover", "强制接管", t(
    `Moving the lease after losing the old device. Requires password/passkey re-authentication within ${COMMERCIAL.reauthWindowMinutes} minutes, waits until the old lease expires without renewing (up to ${COMMERCIAL.activeLeaseHours} hours after last renewal — if the old device stays online renewing, takeover is deferred), then opens a ${COMMERCIAL.takeoverClaimHours}-hour claim window.`,
    `旧设备丢失时的租约接管路径：需在 ${COMMERCIAL.reauthWindowMinutes} 分钟内完成密码/通行密钥重认证；旧设备停止续租后最长等待 ${COMMERCIAL.activeLeaseHours} 小时待旧租约失效（若旧设备持续在线续租则会延后），随后开放 ${COMMERCIAL.takeoverClaimHours} 小时认领窗口。`,
  ), ["drain-handoff", "active-lease"]),
  term("gdbk", "GDBK (v3 / v2)", "GDBK 备份格式（v3 / v2）", t(
    "GoodDealer's encrypted portable backup container opened offline with `.gdkey`. New backups write GDBK v3 (optionally carrying an encrypted credential vault, default on); GDBK v2 files remain readable.",
    "使用 `.gdkey` 离线打开的加密便携备份格式。新备份以 GDBK v3 写入（默认可选包含加密凭据保险库），旧版 GDBK v2 文件仍可读取。",
  ), ["portable-backup", "sqlcipher"]),
  term("credential-rotation", "In-Place Credential Rotation", "原位凭据轮换", t(
    "Replacing a platform key without deleting the connection so domains, listings and tasks stay attached.",
    "在不移除连接的前提下替换平台密钥，保留全部关联域名、挂售与任务。",
  ), ["connection", "least-privilege"]),
  term("lease-epoch", "Lease Epoch", "租约 Epoch", t(
    "A monotonic counter incremented on each lease transfer. Operations signed with an older epoch are rejected.",
    "每次转移租约时递增的代次编号；旧代次签署的任何操作一律拒收。",
  ), ["active-lease", "forced-takeover"]),
  term("least-privilege", "Least Privilege", "最小权限", t(
    "Granting a key only the scopes needed for its tasks. See the [credential guide](guides/least-privilege-credentials).",
    "仅授予密钥完成任务所需的最小权限范围。详见[凭据指南](guides/least-privilege-credentials)。",
  ), ["connection", "credential-rotation"]),
  term("manual-task-recheck", "Manual Task Recheck", "人工任务重新检查", t(
    "After finishing a step on a platform website, Recheck verifies the live state and unlocks waiting steps.",
    "在平台网站完成人工步骤后，点击重新检查读取最新状态并解锁后续步骤。",
  ), ["read-back", "authoritative-nameserver"]),
  term("minimum-offer", "Minimum Offer", "最低报价", t(
    "The lowest buyer offer a marketplace will forward.",
    "交易市场愿意转达的最低买家报价门槛。",
  ), ["floor-price", "buy-it-now"]),
  term("outbox", "Outbox", "Outbox 待同步队列", t(
    "The local queue of pending business changes not yet synced to the cloud. Must drain before a normal handoff.",
    "尚未同步至云端的本机业务变更队列，正常交接前必须排空。",
  ), ["drain-handoff", "sanitized-cloud-replica"]),
  term("ownership-challenge", "Ownership Challenge", "所有权验证", t(
    "A marketplace request proving domain control, typically by publishing a specified TXT record.",
    "市场要求证明域名控制权的验证步骤，通常为发布指定 TXT 记录。",
  ), ["txt-ownership-challenge", "aftermarket-listing"]),
  term("per-bid-quote-confirmation", "Per-Bid Quote Confirmation", "逐次报价确认", t(
    "Each bid binds one auction, amount, currency and closing time. Part of [acquisition](products/acquisition) (roadmap spec).",
    "每次出价单独绑定一场拍卖、金额、币种与截止时间，属于[域名获取](products/acquisition)规划规格。",
  ), ["escrow", "risk-level"]),
  term("pkce", "PKCE", "PKCE", t(
    "A sign-in safeguard proving the desktop app started the browser flow, rendering intercepted codes unusable.",
    "登录保护机制：确保桌面端能证明登录由自身发起，拦截的授权码无法被滥用。",
  ), ["active-lease", "security-lock"]),
  term("portable-backup", "Portable Backup", "便携备份", t(
    "An encrypted `.gdbk` archive opening on any supported computer without an account or network. See the [backup guide](guides/portable-backup-recovery).",
    "无需账号与网络即可在受支持电脑上离线打开的加密 `.gdbk` 文件。详见[备份指南](guides/portable-backup-recovery)。",
  ), ["gdbk", "commercial-read-only"]),
  term("read-back", "Read-Back", "回读核实", t(
    "Re-reading a field from the platform after writing before marking the change confirmed.",
    "写入后再次读取平台当前值，确认一致后才标记变更完成。",
  ), ["batch-diff", "conflict"]),
  term("registrar", "Registrar", "注册商", t(
    "The company holding a domain's registration, renewal and authoritative nameserver delegation.",
    "管理域名注册、续费与权威 Nameserver 委派的服务商。",
  ), ["registrar-lock", "authoritative-nameserver"]),
  term("registrar-lock", "Registrar Lock", "注册商锁", t(
    "A lock blocking outbound transfers until intentionally disabled.",
    "阻止域名被转出至其他注册商的保护锁。",
  ), ["epp-auth-code", "registrar"]),
  term("risk-level", "Risk Level", "风险等级", t(
    "Routine, attention or high. High-risk changes require explicit acknowledgement and can be skipped from a batch.",
    "分为常规、需留意与高风险。高风险变更须单独确认，也可在批次中跳过。",
  ), ["batch-diff", "switch-dns-provider"]),
  term("sanitized-cloud-replica", "Sanitized Cloud Replica", "脱敏云端副本", t(
    "Allowlisted copy of domain metadata and signed audit evidence synced for a second computer — no keys, platform account names, or live task queues.",
    "供第二台电脑同步使用的白名单域名元数据与签名审计证据副本，不含密钥、平台账户名或运行任务队列。",
  ), ["outbox", "standby-device"]),
  term("security-lock", "Security Lock", "安全锁定", t(
    "Protective lock triggered by device revocation, recovery or integrity check failure. Data remains encrypted until fresh sign-in.",
    "因设备撤销、账号恢复或完整性校验失败触发的保护锁定。数据保持加密，重新登录后解锁。",
  ), ["commercial-read-only", "active-lease"]),
  term("spf-dkim-dmarc", "SPF / DKIM / DMARC", "SPF / DKIM / DMARC", t(
    "Three DNS records proving outbound email authenticity. Dropping any one can push mail to spam.",
    "用于验证发件真实性的三类核心邮件解析记录，缺失其一可能导致邮件进入垃圾箱。",
  ), ["dmarc", "txt-record", "switch-dns-provider"]),
  term("sqlcipher", "SQLCipher", "SQLCipher", t(
    "An encrypted SQLite database engine used to store local GoodDealer business data.",
    "带静态加密能力的 SQLite 引擎，用于保存本机 GoodDealer 业务数据库。",
  ), ["portable-backup", "sanitized-cloud-replica"]),
  term("standby-device", "Standby Device", "待命设备（Standby）", t(
    "The second bound computer. Displays synced read-only data (after initial replica bootstrap) and can take over the lease.",
    "已绑定的第二台电脑。完成初始副本引导后可只读查看同步数据，并可接管租约。",
  ), ["active-lease", "sanitized-cloud-replica"]),
  term("switch-dns-provider", "SwitchDnsProvider", "DNS 服务商切换（SwitchDnsProvider）", t(
    "Guided operation that creates the target zone, imports observed records, changes nameservers last, and confirms propagation. See [DNS](products/dns).",
    "按固定安全顺序迁移解析区的引导操作：先建区、再导记录、最后变更 Nameserver 并核查生效。详见 [DNS](products/dns)。",
  ), ["dns-zone", "authoritative-nameserver", "spf-dkim-dmarc"]),
  term("txt-ownership-challenge", "TXT Ownership Challenge", "TXT 所有权验证", t(
    "Verification asking for a specific TXT record. GoodDealer appends it alongside existing records without overwriting.",
    "要求发布指定 TXT 记录的所有权校验；GoodDealer 仅做追加，不覆盖现有记录。",
  ), ["ownership-challenge", "txt-record"]),
  term("txt-record", "TXT Record", "TXT 记录", t(
    "A free-text DNS record shared by SPF, DMARC and ownership checks; domains often hold several.",
    "存放自由文本的 DNS 记录，常同时承载 SPF、DMARC 与所有权验证，单个域名通常有多条。",
  ), ["spf-dkim-dmarc", "txt-ownership-challenge"]),
];
