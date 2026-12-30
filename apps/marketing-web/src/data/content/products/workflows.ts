import { t, v, type Source } from "../../localize";
import { screens } from "../screens";
import type { ProductContent } from "./index";

export const workflows: Source<ProductContent> = {
  meta: {
    title: t("Batch Engine, Diff Preview and 3-Tier Risk", "可续批量引擎、差异预览与三级风险确认"),
    description: t(
      "Preview hundreds of domain changes as a diff, approve once by risk level, and resume safely after sleep or restart.",
      "以逐字段差异预览数百项域名跨平台变更，按三级风险一次批准执行，休眠或重启后先对账再安全续跑。",
    ),
  },
  emblem: "batch",
  title: t("Change hundreds of domains, miss none", "批量变更数百域名，逐项可溯"),
  lead: t(
    "Inspect every field before it changes, approve by risk tier, and close the laptop whenever needed — batches resume cleanly.",
    "执行前逐项比对，按风险分级确认；随时合上电脑，重开后自动核对状态并继续。",
  ),
  strip: [
    { term: t("One approval", "一次批准"), detail: t("Covers non-financial items in preview", "覆盖预览中非资金项") },
    { term: t("Three risk levels", "三级风险"), detail: t("Routine, attention and high", "常规、需留意与高风险") },
    { term: t("Exact counts", "精确计数"), detail: t("Buttons state item count, never bare Submit", "按钮写明数量，不写空泛“提交”") },
    { term: t("No blind retries", "绝不盲目重试"), detail: t("Unknown outcomes reconcile first", "结果未知先回读对账") },
  ],
  tour: {
    title: t("A batch from start to finish", "单个批次完整流转"),
    items: [
      {
        icon: "diff",
        title: t("Preview the difference", "预览逐字段差异"),
        body: t("Every row shows domain, platform, field, before value and after value.", "每行列出域名、平台、字段以及修改前后数值。"),
        panel: screens.batch.panel,
      },
      {
        icon: "warning",
        title: t("Skip high-risk rows", "一键跳过高风险项"),
        body: t("Three nameserver changes never block 800 routine price edits.", "3 项 Nameserver 变更不会拖住其余 800 多项改价。"),
        panel: {
          kind: "facts",
          title: t("Will be submitted", "本次将提交"),
          rows: [
            { k: t("Routine", "常规"), v: { t: v("812"), tone: "system" } },
            { k: t("Attention", "需留意"), v: { t: v("17"), tone: "warning" } },
            { k: t("High risk, skipped", "高风险，已跳过"), v: { t: v("3"), tone: "danger" } },
            { k: t("Total", "合计"), v: v("829") },
          ],
        },
      },
      {
        icon: "workflow",
        title: t("Durable per-step state", "每步独立持久化"),
        body: t("Each step persists locally so one failure never marks the whole batch failed or done.", "每完成一步即落盘本机数据库；单项失败不影响其余步骤状态。"),
        panel: screens.running.panel,
      },
      {
        icon: "history",
        title: t("Reconcile unknown results", "对账未知结果"),
        body: t("If a network drop interrupts a write, the live platform is read before deciding whether to retry.", "写入途中断网时先回读平台实际状态，确认未落地才重发。"),
        panel: {
          kind: "steps",
          title: t("Connection lost mid-write", "写入途中连接中断"),
          rows: [
            { label: t("Write sent, no answer", "已发送，无响应"), meta: v("SellerHub · 14:22"), state: "done" },
            { label: t("Read live listing", "回读在售挂售"), meta: t("Price is already USD 899", "价格已是 USD 899"), state: "done" },
            { label: t("Marked confirmed", "标记已确认"), meta: t("No duplicate write sent", "未重复发送写入"), state: "done" },
          ],
        },
      },
      {
        icon: "info",
        title: t("Explicit manual handoff", "无 API 步骤转人工任务"),
        body: t("Steps without API access become manual tasks; Recheck unlocks dependent steps once complete.", "无 API 支持的步骤转为人工任务，完成后点击重新检查解锁后续流程。"),
        panel: screens.manualTasks.panel,
      },
    ],
  },
  workbench: {
    title: t("Preview, run, follow up, audit", "预览、执行、跟进、回溯"),
    tabs: [
      { icon: "diff", title: t("Preview", "预览"), body: t("Grouped by risk", "按风险分组"), screen: screens.batch },
      { icon: "workflow", title: t("Progress", "进度"), body: t("Step by step, per domain", "逐域名、逐步骤"), screen: screens.running },
      { icon: "info", title: t("Manual tasks", "人工任务"), body: t("Action needed outside API", "需在网站侧完成"), screen: screens.manualTasks },
      { icon: "history", title: t("History", "历史"), body: t("Confirmed results log", "已确认操作日志"), screen: screens.history },
    ],
  },
  inspector: {
    title: t("Confirmation rules by risk tier", "各风险等级确认方式"),
    panes: [
      {
        title: t("Routine and attention", "常规与需留意"),
        file: t("Batch approval", "批量审批"),
        lines: [
          { k: t("Reprice", "改价"), v: t("Routine", "常规") },
          { k: t("Publish or delist", "挂售或下架"), v: t("Routine", "常规") },
          { k: t("Add TXT record", "新增 TXT 记录"), v: t("Attention", "需留意") },
          { k: t("Lower floor price", "下调底价"), v: t("Attention", "需留意") },
        ],
      },
      {
        title: t("High risk and money", "高风险与资金"),
        file: t("Dedicated confirmation", "独立确认"),
        lines: [
          { k: t("Change nameservers", "变更 Nameserver"), v: t("Explicit acknowledgement", "单独勾选确认") },
          { k: t("DNS provider switch", "DNS 服务商切换"), v: t("Explicit acknowledgement", "单独勾选确认") },
          { k: t("Bid or purchase", "出价或购买"), v: t("One confirmation each", "逐笔确认"), note: t("Roadmap spec, never batched", "规划规格，绝不进入批次") },
        ],
      },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("What happens if the app closes mid-batch?", "执行中关闭应用会怎样？"),
        a: t(
          "It pauses locally. Accepted server-side jobs may finish on the platform, so reopen reconciles state before continuing.",
          "批次立即暂停；平台已受理的异步任务可能继续完成，重开时先对账再续跑。",
        ),
      },
      {
        q: t("Can a running batch be stopped?", "可以中止执行中的批次吗？"),
        a: t(
          "Unstarted steps can be stopped. Writes already accepted by a platform cannot be recalled.",
          "未开始的步骤可随时停止；已发出的写入无法撤回。",
        ),
      },
      {
        q: t("Why are failures not always retried automatically?", "为何不自动重试全部失败项？"),
        a: t(
          "Only errors proven safe to replay retry automatically. Ambiguous outcomes reconcile first.",
          "仅确认幂等可重试的临时错误允许自动重试；结果不明时一律先回读。",
        ),
      },
      {
        q: t("Must every single price edit be confirmed separately?", "每项改价都要单独确认吗？"),
        a: t(
          "No. One approval covers all non-financial items in the diff. See the [batch diff guide](guides/batch-diff-and-risk-ritual).",
          "不需要。一次批准即可覆盖预览中所有非资金变更。详见[批量差异指南](guides/batch-diff-and-risk-ritual)。",
        ),
      },
    ],
  },
};
