import { COMMERCIAL } from "../../commercial";
import { t, v, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const custody: Source<ProductContent> = {
  meta: {
    title: t("Local Custody, Lease & GDBK v3 Recovery", "本地保险库、双设备与 GDBK v3 恢复"),
    description: t(
      "Keep keys in the OS secret store, run two computers on one signed lease, and recover offline from GDBK v3 backups with optional vault.",
      "平台密钥存于系统密钥库，双设备共享单一签名租约，并通过 GDBK v3 加密备份（默认可选包含加密凭据保险库）实现离线恢复。",
    ),
  },
  emblem: "vault",
  title: t("Data and keys under local custody", "数据与密钥，本地自主保管"),
  lead: t(
    "An encrypted local database, OS secret-store keys, and GDBK v3 backups readable offline without GoodDealer Cloud.",
    "本机加密数据库、系统密钥库托管凭据，以及无需云端即可离线解密的 GDBK v3 备份。",
  ),
  strip: [
    { term: v("SQLCipher"), detail: t("Local database encrypted at rest", "本机数据库静态加密") },
    { term: t("OS secret store", "系统密钥库"), detail: t("Keychain or Credential Manager", "钥匙串或凭据管理器") },
    { term: t("Two devices", "双机绑定"), detail: t("One Active, one Standby", "一台主控，一台待命") },
    { term: t("GDBK v3 backup", "GDBK v3 备份"), detail: t("Opens offline with `.gdkey`", "凭 `.gdkey` 离线打开") },
  ],
  tour: {
    title: t("Where each class lives", "各类数据存放位置"),
    items: [
      {
        icon: "key",
        title: t("Platform keys", "平台密钥"),
        body: t("Entered in a native window and stored by the OS. The web layer receives only connection status.", "在原生窗口录入并交由系统保存；网页层仅获知连接状态。"),
        panel: {
          kind: "table",
          title: t("Connections on this device", "本机连接"),
          columns: [{ label: t("Platform", "平台") }, { label: t("Secret held by", "密钥保管方") }, { label: t("State", "状态"), align: "end" }],
          rows: [
            [v("Spaceship"), v("Keychain"), { t: t("Connected", "已连接"), tone: "success" }],
            [v("Cloudflare"), v("Keychain"), { t: t("Connected", "已连接"), tone: "success" }],
            [v("GoDaddy"), v("Keychain"), { t: t("Rotate soon", "建议轮换"), tone: "warning" }],
          ],
        },
      },
      {
        icon: "vault",
        title: t("Domains, prices and history", "域名、目标价与历史"),
        body: t("Stored in a local SQLCipher database whose unlock key also stays in the OS secret store.", "存于本机 SQLCipher 数据库，解锁密钥同样交由系统密钥库保管。"),
        panel: {
          kind: "facts",
          title: t("Local database", "本机数据库"),
          rows: [
            { k: t("Encryption", "加密"), v: v("SQLCipher") },
            { k: t("Unlock key", "解锁密钥"), v: t("OS secret store", "系统密钥库") },
            { k: t("Signed out", "退出登录后"), v: t("Locked, not deleted", "锁定，不删除") },
          ],
        },
      },
      {
        icon: "cloud",
        title: t("The sanitized cloud copy", "脱敏云端副本"),
        body: t("Allowlisted business metadata and signed audit evidence sync for the second device — never keys, account IDs or live task queues.", "仅同步白名单业务元数据与签名审计证据供第二台设备使用，不含密钥、账户 ID 或运行任务队列。"),
        panel: {
          kind: "table",
          title: t("Field by field", "逐项说明"),
          columns: [{ label: t("Data", "数据") }, { label: t("Cloud", "云端"), align: "end" }],
          rows: [
            [t("Domain, note, tag, target price", "域名、备注、标签、目标价"), { t: v("SYNCED"), tone: "system", pill: true }],
            [t("Signed audit evidence", "签名审计证据"), { t: v("SYNCED"), tone: "system", pill: true }],
            [t("Live task queue", "运行任务队列"), { t: t("Local only", "仅限本机"), pill: true }],
            [t("Credentials & account IDs", "凭据与平台账户 ID"), { t: t("Local only", "仅限本机"), pill: true }],
          ],
        },
      },
      {
        icon: "laptops",
        title: t("The active lease", "活动租约"),
        body: t(`A signed lease grants one device execution rights for ${COMMERCIAL.activeLeaseHours} hours per grant before renewing.`, `签名租约授权单一设备执行操作，单次有效期 ${COMMERCIAL.activeLeaseHours} 小时，到期前须联网续期。`),
        panel: {
          kind: "facts",
          title: t("Lease", "租约"),
          rows: [
            { k: v("studio-mac"), v: { t: v("Active"), dot: "active" } },
            { k: v("travel-win"), v: { t: v("Standby"), dot: "standby" } },
            { k: t("Valid until", "有效至"), v: v("2027-03-15 09:40") },
            { k: v("Epoch"), v: v("41") },
          ],
        },
      },
      {
        icon: "archive",
        title: t("The portable backup (GDBK v3)", "便携备份（GDBK v3）"),
        body: t("New backups use GDBK v3 with an encrypted credential vault enabled by default under `.gdkey`. Legacy GDBK v2 files still open.", "新备份采用 GDBK v3，默认包含受 `.gdkey` 加密保护的凭据保险库；旧版 GDBK v2 仍可打开。"),
        panel: {
          kind: "facts",
          title: v("portfolio.gdbk"),
          rows: [
            { k: t("Domains", "域名"), v: v("312") },
            { k: t("Credential vault", "凭据保险库"), v: { t: t("Included by default, encrypted", "默认包含并加密"), tone: "success" } },
            { k: t("Recovery key", "恢复密钥"), v: v("portfolio.gdkey") },
            { k: t("Key holder", "密钥保管方"), v: t("User only", "用户自持") },
          ],
        },
      },
    ],
  },
  mosaic: {
    title: t("Three safe recovery paths", "换机与设备丢失时的三种保障"),
    cards: [
      {
        visual: "lease",
        title: t("Hand off", "正常排空交接"),
        body: t("The old device drains pending work, signs a proof and steps down; the second takes the lease.", "旧设备排空待同步变更、签署证明后让渡控制权，新设备接管租约。"),
      },
      {
        panel: {
          kind: "steps",
          title: t("Forced takeover (ADR-0032)", "强制接管（ADR-0032）"),
          rows: [
            { label: t("Re-authenticate (5 min window)", "重认证（5 分钟窗口）"), meta: v("Passkey / Password"), state: "done" },
            { label: t("Wait out old lease after renewal stops", "旧设备停续租后等待旧租约失效"), meta: t("Up to 24h after last renewal", "停续租后最长 24h"), state: "active" },
            { label: t("Claim within 24h window", "24 小时认领窗口内接管"), meta: v("Epoch 42"), state: "waiting" },
          ],
        },
        title: t("Take over", "强制接管"),
        body: t("If the old device keeps renewing online, takeover is deferred. Total elapsed time is not capped at 24 hours from request.", "若旧设备持续在线续租，接管会被延后；不能将 24 小时理解为发起到完成的总时长上限。"),
      },
      {
        visual: "backup",
        title: t("Restore", "离线备份恢复"),
        body: t("Open `.gdbk` with `.gdkey`, diff missing records, import, and let native probes check restored vault credentials.", "以 `.gdkey` 打开 `.gdbk`，比对导入缺失项；若恢复凭据保险库，原生层会逐家执行只读探活。"),
      },
    ],
  },
  diagram: {
    title: t("What passes through GoodDealer Cloud", "经过云端的数据边界"),
    lead: t("The desktop sits in the middle. GoodDealer Cloud never connects to third-party platforms.", "本机位于中心，GoodDealer 云端与任何域名平台之间均无直连。"),
    nodes: {
      left: {
        title: t("GoodDealer Cloud", "GoodDealer 云端"),
        caption: t("Account, lease and sanitized replica", "账号、租约与脱敏副本"),
        rows: [
          { k: t("Platform keys", "平台密钥"), v: { t: t("None", "无"), tone: "success" } },
          { k: t("Platform account names", "平台账户名"), v: { t: t("None", "无"), tone: "success" } },
          { k: t("Platform connections", "与平台直连"), v: { t: t("None", "无"), tone: "success" } },
        ],
      },
      center: { title: t("Desktop computer", "本机桌面端"), caption: t("Holds keys and full local DB", "保管密钥与完整本机库") },
      right: {
        title: t("Domain platforms", "各域名平台"),
        caption: t("Called directly from desktop", "由本机直接访问"),
        rows: [
          { k: t("Route", "路径"), v: t("Direct HTTPS", "直连 HTTPS") },
          { k: t("Key source", "密钥来源"), v: t("OS secret store", "系统密钥库") },
          { k: t("Account", "账户归属"), v: t("Owner-held", "自有账户") },
        ],
      },
      forward: t("Requests straight to each platform", "请求直达各平台"),
      back: t("Allowlisted copy + audit evidence", "脱敏副本与签名审计证据"),
    },
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("What if the `.gdkey` recovery key is lost?", "恢复密钥 `.gdkey` 丢失怎么办？"),
        a: t(
          "That backup cannot be opened by anyone, including GoodDealer. Active desktop installs stay unaffected; create a fresh backup with a new key.",
          "该备份文件无法再解密（GoodDealer 亦无副本）。正在运行的桌面端不受影响，请立即重新生成备份与新密钥。",
        ),
      },
      {
        q: t("Do credentials move during a normal device switch?", "切换设备会自动迁移凭据吗？"),
        a: t(
          "No. Reconnect each platform on the new computer, or restore from an encrypted GDBK v3 backup containing the credential vault.",
          "不会。可在新电脑重新连接平台，或从包含凭据保险库的 GDBK v3 加密备份中恢复。",
        ),
      },
      {
        q: t("What happens when a subscription ends?", "订阅结束后数据如何处理？"),
        a: t(
          "The app enters Commercial Read-Only: local viewing and launch-qualified export remain, while edits, sync and platform actions lock. See the [terms](terms).",
          "应用进入商业只读状态：保留本地查看与发布验收后的导出，停止编辑、同步与平台操作。详见[使用条款](terms)。",
        ),
      },
      {
        q: t("Can three computers be bound simultaneously?", "可以同时绑定三台电脑吗？"),
        a: t(
          `Up to ${COMMERCIAL.maxBoundDevices} computers may be bound at once. Remove one before binding another.`,
          `同时最多绑定 ${COMMERCIAL.maxBoundDevices} 台电脑；移除一台后方可添加新设备。`,
        ),
      },
    ],
  },
};
