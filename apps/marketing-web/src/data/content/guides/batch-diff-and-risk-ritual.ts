import { t, type Source } from "../../localize";
import { samplePanels } from "../sample-panels";
import type { GuideContent } from "./index";

const pre = t(
  "This guide describes the first public release, which is not out yet. Screens may still change. See the [download page](download) for current status.",
  "本指南描述尚未发布的首个公开版本，界面仍可能微调。当前进度见[下载页](download)。",
);

export const batchDiffAndRiskRitual: Source<GuideContent> = {
  meta: {
    title: t("How to read a batch diff and skip risky changes", "如何读懂批量差异并跳过高风险变更"),
    description: t(
      "Walk through a batch of 832 changes: three risk tiers, skipping high-risk items cleanly, and reconciling unknown outcomes.",
      "以 832 项跨平台批量变更为例，详解三级风险分级、一键跳过高风险子集以及未知结果的回读对账机制。",
    ),
  },
  title: t("Read a batch before approving it", "批准之前，先读懂差异预览"),
  lead: t("Trace one batch of 832 changes from diff preview to completion while isolating 3 high-risk nameserver edits.", "以 832 项变更批次为例，从预览到完成，并安全隔离 3 项高风险 Nameserver 修改。"),
  facts: [t("812 routine", "812 项常规"), t("17 attention", "17 项需留意"), t("3 high risk", "3 项高风险")],
  sections: [
    { id: "preview", title: t("Read the preview", "阅读差异预览"), blocks: [
      { kind: "note", text: pre },
      { kind: "text", text: t("Each row shows domain, platform, field, before value and after value. Unchanged rows are omitted.", "每行展示域名、平台、字段及修改前后数值；无变化的条目不会显示。") },
      { kind: "panel", panel: samplePanels.batch },
      { kind: "text", text: t("Verify the **before** column first. Unexpected values mean the platform was edited outside the app and needs a refresh.", "优先核对**修改前**一列；若与预期不符，说明平台侧有外部改动，应先刷新同步。") },
    ] },
    { id: "levels", title: t("The three risk levels", "三级风险说明"), blocks: [
      { kind: "table", caption: t("Risk levels", "风险等级"), columns: [t("Level", "等级"), t("Typical change", "典型变更"), t("If it goes wrong", "潜在影响")], rows: [
        [{ t: t("Routine", "常规"), tone: "system", pill: true }, t("Reprice, publish, delist", "改价、挂售、下架"), t("Reversible via another batch", "可再发批次修正")],
        [{ t: t("Attention", "需留意"), tone: "warning", pill: true }, t("Add TXT record, lower floor price", "新增 TXT 记录、下调底价"), t("Visible externally right away", "会立即对外生效")],
        [{ t: t("High risk", "高风险"), tone: "danger", pill: true }, t("Nameservers, DNS provider switch", "Nameserver、切换 DNS 服务商"), t("Can interrupt mail or web resolution", "可能导致邮件或网站中断")],
      ] },
    ] },
    { id: "skip", title: t("Submit only the safe subset", "仅提交安全子集"), blocks: [
      { kind: "steps", items: [
        { title: t("Choose Skip high-risk changes", "选择“跳过高风险变更”"), body: t("The 3 nameserver rows stay recorded as skipped.", "3 行 Nameserver 变更会以“已跳过”状态保留在记录中。") },
        { title: t("Confirm the button count", "核对按钮上的精确数量"), body: t("It updates to **Submit 829 changes**.", "按钮文案随即为**提交 829 项修改**。") },
        { title: t("Approve once", "一次批准"), body: t("One approval covers all 829 non-financial items.", "一次确认覆盖全部 829 项非资金变更。") },
      ] },
      { kind: "text", text: t("Handle the 3 high-risk items separately by reading the impact note and ticking the acknowledgement checkbox before the button unlocks.", "后续单独处理 3 项高风险变更时，需阅读后果提示并勾选确认框后按钮才会解锁。") },
    ] },
    { id: "progress", title: t("Step states while running", "执行阶段状态"), blocks: [
      { kind: "table", caption: t("Step states", "步骤状态"), columns: [t("State", "状态"), t("Meaning", "含义"), t("Next action", "处理方式")], rows: [
        [t("Confirmed", "已确认"), t("Read back from the platform", "已回读确认一致"), t("None", "无需处理")],
        [t("Unknown result", "结果未知"), t("Connection dropped mid-write", "写入途中连接中断"), t("Wait for reconciliation read before retry", "等待自动回读对账")],
        [t("Failed, can retry", "失败，可重试"), t("Temporary rejection", "临时性失败"), t("Retry failed steps only", "仅重试失败项")],
        [t("Manual task", "人工任务"), t("No API available", "平台无对应 API"), t("Complete on site, then click Recheck", "在网页完成后点击重新检查")],
      ] },
    ] },
    { id: "interrupted", title: t("If the computer sleeps", "电脑休眠时"), blocks: [
      { kind: "text", text: t("The batch pauses. Upon wake, GoodDealer checks which writes already landed before continuing remaining steps.", "批次自动暂停；唤醒后先核查哪些写入已落地，再推进剩余步骤。") },
    ] },
  ],
};
