import { t, v, type Source } from "../../localize";
import type { GuideContent } from "./index";

const pre = t(
  "This guide describes the first public release, which is not out yet. Screens may still change. See the [download page](download) for current status.",
  "本指南描述尚未发布的首个公开版本，界面仍可能微调。当前进度见[下载页](download)。",
);

export const portableBackupRecovery: Source<GuideContent> = {
  meta: {
    title: t("Create and restore a portable GDBK v3 backup", "创建与恢复便携 GDBK v3 备份"),
    description: t(
      "Make a .gdbk (GDBK v3) archive and .gdkey recovery key, open it offline without an account, export JSON, and restore credentials with read-only liveness probes.",
      "创建 .gdbk（GDBK v3）备份与 .gdkey 恢复密钥，无账号离线查看、导出 JSON，并在恢复保险库时执行只读探活。",
    ),
  },
  title: t("A backup readable without GoodDealer Cloud", "无需云端即可打开的离线备份"),
  lead: t("Encrypted locally under a user-held `.gdkey` recovery key. Store the backup and key separately.", "文件在本地使用自持 `.gdkey` 密钥加密，建议将备份文件与密钥分开存放。"),
  facts: [v(".gdbk + .gdkey"), t("Written as GDBK v3", "写入格式 GDBK v3"), t("GDBK v2 still opens", "兼容打开 GDBK v2")],
  sections: [
    { id: "contents", title: t("What is inside", "备份包含内容"), blocks: [
      { kind: "note", text: pre },
      { kind: "table", caption: t("Contents of a backup", "备份内容"), columns: [t("Data", "数据"), t("In `.gdbk` backup", "`.gdbk` 备份中"), t("In JSON export", "JSON 导出中")], rows: [
        [t("Domains, notes, tags, groups", "域名、备注、标签、分组"), t("Yes", "包含"), t("Yes", "包含")],
        [t("Target prices", "目标价"), t("Yes", "包含"), t("Yes", "包含")],
        [t("Platform credentials", "平台凭据"), t("Default on, encrypted vault", "默认包含，独立子密钥加密"), t("Never", "从不包含")],
        [t("Running tasks and history", "进行中任务与历史"), t("No", "不包含"), t("No", "不包含")],
      ] },
    ] },
    { id: "create", title: t("Create a backup", "创建备份"), blocks: [
      { kind: "steps", items: [
        { title: t("Open Settings → Backup", "打开设置 → 备份"), body: t("Keep or disable the credential vault option (enabled by default).", "确认是否保留默认开启的凭据保险库选项。") },
        { title: t("Save `.gdkey` separately", "单独保存 `.gdkey` 密钥"), body: t("Store it in a password manager or offline USB drive separate from the archive.", "存入密码管理器或离线 U 盘，勿与备份放在同一目录。") },
        { title: t("Save `.gdbk`", "保存 `.gdbk` 备份"), body: t("The encrypted container can sit on any disk or cloud folder; without `.gdkey` it is unreadable.", "加密文件可存放在任意硬盘或云盘，缺失密钥无法解密。") },
      ] },
      { kind: "note", text: t("Anyone holding both `.gdbk` and `.gdkey` can decrypt the backup — and platform credentials if the vault was included.", "同时取得 `.gdbk` 与 `.gdkey` 即可解密全部资产；若含凭据保险库，也可解出平台凭据。") },
    ] },
    { id: "open-offline", title: t("Open offline", "离线打开"), blocks: [
      { kind: "text", text: t("Choose **Open backup** on the sign-in screen and pick both files. No account, plan or network connection is required; viewing is read-only.", "在登录页选择**打开备份**并选中两个文件。无需账号、有效订阅或联网，即可只读浏览。") },
      { kind: "panel", panel: { kind: "facts", title: v("portfolio.gdbk"), rows: [{ k: t("Format", "格式"), v: v("GDBK v3") }, { k: t("Created", "创建于"), v: v("2027-03-01") }, { k: t("Domains", "域名"), v: v("312") }, { k: t("Credential vault", "凭据保险库"), v: t("Included, encrypted", "已包含并加密") }] } },
      { kind: "text", text: t("Readable JSON export never includes credentials. Note that standalone Commercial Read-Only workspace export (`local:export`) is tracked separately for v1.0 qualification.", "可读 JSON 导出从不包含凭据；商业只读状态下的工作区导出（`local:export`）另行随 v1.0 验收。") },
    ] },
    { id: "import", title: t("Import on another computer", "在新电脑导入与恢复"), blocks: [
      { kind: "steps", items: [
        { title: t("Sign in and activate the device", "登录并设为 Active"), body: t("Importing mutates the workspace, so Standby devices cannot run it.", "导入会修改工作区，Standby 设备不可执行。") },
        { title: t("Inspect the diff", "核对差异"), body: t("Preview lists missing domains and empty fields eligible to fill.", "预览列出缺失域名及可补齐的空字段。") },
        { title: t("Approve import", "批准导入"), body: t("Existing non-empty values stay preserved; deleted domains are not silently restored.", "已有非空字段保持不变，已删除域名不会静默恢复。") },
        { title: t("Probe and restore the vault", "探活并恢复凭据保险库"), body: t("When restoring a GDBK v3 vault, the native host runs read-only liveness probes against each platform and skips already-connected accounts. Short-lived web sessions (eName / 22.cn) or IP-bound Namecheap keys may require fresh sign-in.", "恢复 GDBK v3 保险库时，原生层直接向各平台发起只读连通性探针并幂等跳过已连接账号。易名、爱名网短期网页会话或绑定 IPv4 的 Namecheap 密钥可能在新网络下失效，届时需重新授权。") },
      ] },
    ] },
    { id: "lost-key", title: t("If `.gdkey` is lost", "恢复密钥丢失时"), blocks: [
      { kind: "text", text: t("That backup stays permanently sealed — GoodDealer has no copy and cannot reset it. Create a fresh backup from any working device.", "该备份将永久无法解密，GoodDealer 无副本亦无法找回。请在仍可用的设备上重新生成备份与新密钥。") },
    ] },
  ],
};
