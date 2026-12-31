import { COMMERCIAL } from "../../commercial";
import { t, type Source } from "../../localize";
import type { SolutionContent } from "./index";

export const deviceContinuity: Source<SolutionContent> = {
  meta: {
    title: t("When a Computer Is Replaced, Lost or Broken", "换电脑、丢电脑，域名管理不中断"),
    description: t(
      "Hand over between two computers, take over from a lost one, or open an encrypted backup offline. What carries over and what has to be reconnected.",
      "两台电脑之间如何交接，丢失后如何接管，两台都没了如何从加密备份恢复；哪些数据会跟过去，哪些需要重新连接。",
    ),
  },
  title: t("A new, lost or broken computer", "换电脑、丢电脑、电脑坏了"),
  lead: t(
    `Up to ${COMMERCIAL.maxBoundDevices} computers can belong to one account. One does the work, the other stands by to take over.`,
    `一个账号最多绑定 ${COMMERCIAL.maxBoundDevices} 台电脑：一台执行，另一台待命，需要时接手。`,
  ),
  shot: {
    name: "devices",
    alt: t(
      "Device list with two computers, a Mac marked as this device and a Windows laptop, and when each was last seen.",
      "设备列表中有两台电脑：标为“本机”的 Mac 与一台 Windows 笔记本，以及各自最近一次报告的时间。",
    ),
  },
  steps: {
    title: t("What happened?", "遇到的是哪一种？"),
    items: [
      {
        icon: "laptops",
        title: t("Moving to another computer", "换到另一台电脑"),
        body: t(
          "On the old one, choose the computer to hand over to. It uploads what is pending and stops working; the new one finishes its setup and carries on.",
          "在旧电脑上选择要移交到的那台。旧电脑先上传未同步的内容，然后停止执行；新电脑完成设置后接着工作。",
        ),
        shot: {
          name: "handoff",
          alt: t(
            "Settings, Hand off execution: a button that hands over to the second computer, Travel laptop.",
            "设置中的“移交执行权”：一个移交到第二台电脑 Travel laptop 的按钮。",
          ),
        },
      },
      {
        icon: "warning",
        title: t("Lost or stolen", "丢了，或者被偷"),
        body: t(
          `End its session on the account site, so it cannot renew its permission. Then sign in again on the second computer and take over. That waits until the old permission runs out, up to ${COMMERCIAL.activeLeaseHours} hours after its last renewal.`,
          `先在账号网站终止它的登录，让它无法续期。再到第二台电脑重新登录并接管：需要等旧电脑的执行权限到期，最长为其最后一次续期后 ${COMMERCIAL.activeLeaseHours} 小时。`,
        ),
      },
      {
        icon: "archive",
        title: t("Both computers are gone", "两台都没了"),
        body: t(
          "Open the backup file with its recovery key: offline, without an account. Missing domains can then be imported into a signed-in workspace.",
          "用恢复密钥打开备份文件，离线即可，不需要账号。登录后，再把缺少的域名导入工作区。",
        ),
        shot: {
          name: "backup",
          alt: t(
            "Backup page with buttons to open a backup offline and to create an encrypted one.",
            "备份页面，有“打开离线备份”与“创建加密备份”两个按钮。",
          ),
        },
      },
    ],
  },
  notes: {
    title: t("What comes along, and what does not", "哪些会跟过去，哪些不会"),
    items: [
      { icon: "cloud", title: t("Domains, notes, prices", "域名、备注与目标价"), body: t("They come from the cloud copy, as of its last sync.", "来自云端副本，以最后一次同步为准。") },
      { icon: "store", title: t("Listings and expiry dates", "挂售与到期日"), body: t("Read again from each platform once it is reconnected.", "重新连接平台后，再从各平台读取。") },
      { icon: "key", title: t("Platform keys", "平台密钥"), body: t("Never sent through the cloud. Reconnect each platform, or restore a backup that includes them.", "从不经过云端。需重新连接平台，或从包含密钥的备份恢复。") },
      { icon: "warning", title: t("Unsynced changes", "未同步的改动"), body: t("A handover uploads them first. After a loss, they stay on the lost computer.", "正常交接会先上传；电脑丢失时，它们留在那台电脑上。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Can both computers edit at the same time?", "两台电脑可以同时编辑吗？"), a: t("No. Only one edits and works on the platforms at a time, so two computers never send conflicting changes.", "不可以。同一时刻只有一台能编辑并操作平台，避免两台电脑发出互相冲突的改动。") },
      { q: t("What happens after a day without internet?", "断网超过一天会怎样？"), a: t(`Editing and platform actions stop once the ${COMMERCIAL.activeLeaseHours}-hour permission runs out. Everything stays readable, and going online renews it.`, `${COMMERCIAL.activeLeaseHours} 小时的执行权限到期后，编辑与平台操作会暂停，数据仍可查看；重新联网即可续期。`) },
      { q: t("Are backups made automatically?", "备份是自动的吗？"), a: t("No. Create one from Settings, and keep the file and its recovery key in two different places. See the [backup guide](guides/portable-backup-recovery).", "不是。需在设置中手动创建，并把文件与恢复密钥分开存放。详见[备份指南](guides/portable-backup-recovery)。") },
    ],
  },
  next: { label: t("Where keys are kept", "了解密钥存放"), route: "products/custody" },
};
