import { COMMERCIAL } from "../../commercial";
import { t, v, type Source } from "../../localize";
import type { SolutionContent } from "./index";

export const deviceContinuity: Source<SolutionContent> = {
  meta: {
    title: t("Playbook: Dual-Device Handoff and Recovery", "实战流程：双机交接、强制接管与离线容灾"),
    description: t(
      "Move active execution between two computers, handle lost hardware accurately under ADR-0032, and recover offline from GDBK v3 backups.",
      "在两台绑定电脑之间安全交接执行权；按 ADR-0032 如实说明丢机强制接管时序与 5 分钟重认证，并支持 GDBK v3 离线恢复。",
    ),
  },
  emblem: "vault",
  title: t("Continuity when switching or losing a computer", "换机与设备丢失时的业务连续性"),
  lead: t(
    `Up to ${COMMERCIAL.maxBoundDevices} computers may bind to one account. One holds the Active lease and executes; the second stays Standby until bootstrapped and promoted.`,
    `单个账号最多绑定 ${COMMERCIAL.maxBoundDevices} 台电脑：主控设备（Active）负责执行，待命设备（Standby）在完成初始副本引导后可随时接管。`,
  ),
  strip: [
    { term: t("Single writer", "单机执行"), detail: t("Two devices never execute at once", "不会同时执行平台写入") },
    { term: t("Clean handoff", "排空交接"), detail: t("Drains outbox before stepping down", "先排空待同步队列") },
    { term: t("Honest takeover clock", "如实接管时序"), detail: t("Starts only after renewals stop", "旧设备停续租后起算") },
    { term: t("Offline GDBK v3", "GDBK v3 离线备份"), detail: t("Opens without account or network", "无账号无网络即可读取") },
  ],
  steps: {
    title: t("Recovery path by situation", "按场景选择恢复路径"),
    items: [
      { icon: "laptops", title: t("Planned trip or desktop switch", "计划换机或出差"), body: t("Initiate Drain Handoff on the old computer: it flushes outbox changes, signs a drain proof and drops to Standby.", "在旧设备发起排空交接：上传待同步变更、签署排空证明后转为待命只读。"), panel: { kind: "steps", title: t("Drain handoff", "排空交接"), rows: [{ label: t("Flush pending changes", "上传待处理变更"), meta: v("Outbox 0"), state: "done" }, { label: t("Sign drain proof", "签署排空证明"), meta: v("studio-mac"), state: "done" }, { label: t("Activate target device", "激活目标设备"), meta: v("Epoch 42"), state: "active" }] } },
      { icon: "warning", title: t("Laptop lost or stolen", "电脑丢失或被盗"), body: t(`Revoke the lost device and pass ${COMMERCIAL.reauthWindowMinutes}-minute password/passkey re-authentication. Forced takeover waits until the old lease expires without renewing (up to ${COMMERCIAL.activeLeaseHours}h after last renewal; continuous renewals defer takeover), then opens a ${COMMERCIAL.takeoverClaimHours}h claim window.`, `先吊销旧设备并完成 ${COMMERCIAL.reauthWindowMinutes} 分钟内密码/通行密钥重认证。旧设备停止续租后最长等待 ${COMMERCIAL.activeLeaseHours} 小时（若旧设备持续在线续租则会延后），随后开放 ${COMMERCIAL.takeoverClaimHours} 小时认领窗口。`), panel: { kind: "facts", title: t("Forced takeover (ADR-0032)", "强制接管（ADR-0032）"), rows: [{ k: t("Re-auth window", "重认证窗口"), v: v(`${COMMERCIAL.reauthWindowMinutes} min`) }, { k: t("Wait after renewal stops", "停续租后等待"), v: t(`Up to ${COMMERCIAL.activeLeaseHours} h`, `${COMMERCIAL.activeLeaseHours} 小时过期窗口`) }, { k: t("Claim window", "认领窗口"), v: v(`${COMMERCIAL.takeoverClaimHours} h`) }] } },
      { icon: "archive", title: t("Both computers unavailable", "两台设备均不可用"), body: t("Open a saved `.gdbk` archive on a fresh computer using `.gdkey`, compare missing domains, and import.", "在新电脑用 `.gdkey` 打开既有 `.gdbk` 文件，预览差异后导入缺失资产。"), panel: { kind: "facts", title: v("portfolio.gdbk"), rows: [{ k: t("Format", "格式"), v: v("GDBK v3") }, { k: t("Domains", "域名"), v: v("312") }, { k: t("Opens with", "解密文件"), v: v("portfolio.gdkey") }, { k: t("Needs an account", "是否需账号"), v: t("No", "否") }] } },
      { icon: "key", title: t("Restoring platform credentials", "恢复平台凭据"), body: t("Device switches never transfer secrets. Reconnect platforms manually or restore from a GDBK v3 credential vault (with read-only liveness checks).", "切换设备不自动迁移凭据；可逐平台重连，或从含保险库的 GDBK v3 备份恢复并执行只读探活。"), panel: { kind: "table", title: t("Sources on a new device", "新设备数据来源"), columns: [{ label: t("Data", "数据") }, { label: t("Comes from", "来源"), align: "end" }], rows: [[t("Domains, notes, tags, target prices", "域名、备注、标签、目标价"), t("Cloud replica (after bootstrap)", "云端副本（需完成初始引导）")], [t("Registrar & listing observations", "注册商与挂售观察"), t("Local refresh after reconnect", "重连平台后本机刷新")], [t("Platform credentials", "平台凭据"), t("Manual setup or GDBK v3 vault", "重新连接或 GDBK v3 保险库")], [t("Live task queues", "运行任务队列"), t("Not replicated across devices", "不跨设备同步")]] } },
    ],
  },
  diagram: {
    title: t("One signed lease across two devices", "两台设备共享单一签名租约"),
    nodes: {
      left: { title: v("studio-mac"), caption: t("Active until handoff", "交接前为主控设备"), rows: [{ k: t("Role", "角色"), v: { t: v("Active"), dot: "active" } }, { k: v("Epoch"), v: v("41") }, { k: t("Can execute", "可执行操作"), v: { t: t("Yes", "是"), tone: "success" } }] },
      center: { title: t("Lease", "租约"), caption: t(`Signed by cloud, ${COMMERCIAL.activeLeaseHours}h per grant`, `云端签发，单次 ${COMMERCIAL.activeLeaseHours} 小时`) },
      right: { title: v("travel-win"), caption: t("Read-only until promoted", "接管前保持只读"), rows: [{ k: t("Role", "角色"), v: { t: v("Standby"), dot: "standby" } }, { k: v("Epoch"), v: v("42") }, { k: t("Can execute", "可执行操作"), v: t("After activation", "激活之后") }] },
      forward: t("Drain, sign, activate", "排空、签名、激活"),
      back: t("Old epoch rejected", "拒收旧 Epoch"),
    },
  },
  cards: {
    title: t("Three layers of resilience", "三层容灾保障"),
    items: [
      { visual: "lease", title: t("Expiring execution lease", "有时限的执行租约"), body: t("An offline stolen laptop loses execution rights once its current 24h lease expires.", "被盗且断网的电脑在当前 24 小时租约到期后自动丧失执行权。") },
      { visual: "backup", title: t("Server-independent backup", "不依赖云端的备份"), body: t("GDBK v3 backups remain readable even if a plan lapses or servers stop.", "即使订阅失效或云端停运，既有 GDBK v3 备份依然可读。") },
      { visual: "replica", title: t("Allowlisted bootstrap replica", "白名单引导副本"), body: t("A freshly bound Standby starts empty (`standby_awaiting_replica`) until initial replica bootstrap finishes; forced overwrite over an existing replica remains gated.", "新绑定 Standby 初始为空，待完成首次引导后展示脱敏副本；强制覆盖既有副本入口仍处于关闭状态。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Can both computers edit at the same time?", "两台电脑可以同时编辑吗？"), a: t("Both can view synced data once bootstrapped. Only the Active device can edit or run platform actions.", "完成引导后两台均可查看数据，但仅 Active 主控设备允许编辑与执行。") },
      { q: t("What happens after being offline for more than 24 hours?", "离线超过 24 小时后会怎样？"), a: t("Both local edits (`workspace:mutate`) and platform actions lock once the 24-hour lease expires. Local viewing remains available until the device reconnects and renews its lease.", "24 小时租约过期后，本地编辑（`workspace:mutate`）与平台操作会一并锁定；联网续租前仅保留本地只读查看。") },
    ],
  },
  next: { label: t("Custody and recovery architecture", "了解托管与恢复架构"), route: "products/custody" },
};
