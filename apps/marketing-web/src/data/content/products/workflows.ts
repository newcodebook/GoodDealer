import { t, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const workflows: Source<ProductContent> = {
  meta: {
    title: t("Batch Engine, Diff Preview and 3-Tier Risk", "可续批量引擎、差异预览与三级风险确认"),
    description: t(
      "Preview hundreds of domain changes as a diff, approve once by risk level, and resume safely after sleep or restart.",
      "以逐字段差异预览数百项域名跨平台变更，按三级风险一次批准执行，休眠或重启后先对账再安全续跑。",
    ),
  },
  title: t("Change hundreds, check every line", "几百个域名，一次改完"),
  lead: t(
    "Tick the domains, see each value before and after, approve once. Close the laptop at any point: work goes on from where it stopped.",
    "勾选域名，看清每一项的前后值，一次批准整批。中途可以合上电脑，重开后从停下的地方继续。",
  ),
  shot: {
    name: "selection",
    layout: "window",
    alt: t(
      "The domain table with six rows ticked. The buttons above it now read Switch DNS, 6, and Create batch plan, 6.",
      "域名表中勾选了六行，上方按钮随之显示“切换 DNS · 6”与“创建批量计划 · 6”。",
    ),
  },
  proofs: {
    title: t("What keeps a big batch safe?", "批量大了，靠什么不出错？"),
    items: [
      {
        shot: "confirm",
        question: t("Can a risky change slip through with the rest?", "高风险改动会混在里面一起过吗？"),
        answer: t(
          "No. Price edits are approved together, but a nameserver change has its own box to tick. Until then its button stays off.",
          "不会。改价可以整批批准，切换 Nameserver 则必须单独勾选确认，勾选之前按钮不可用。",
        ),
        alt: t(
          "Foot of the DNS switch dialog: an unticked box acknowledging a high-risk change, beside a disabled approve button.",
          "DNS 切换窗口底部：一个尚未勾选的高风险确认项，旁边的执行按钮处于不可用状态。",
        ),
        link: { label: t("Risk levels explained", "了解风险分级"), route: "guides/batch-diff-and-risk-ritual" },
      },
      {
        shot: "history",
        question: t("What was changed, and when?", "改过什么，什么时候改的？"),
        answer: t(
          "Each confirmed change keeps its time, old value and new value. History is a record to read: it cannot undo a change yet.",
          "每次已确认的改动都保留时间、旧值与新值。历史目前只供查阅，还不能一键撤销。",
        ),
        alt: t(
          "Operation history entry: one domain, its target price before and after the edit, the time and the source.",
          "操作历史中的一条记录：某个域名目标价修改前后的数值、时间与来源。",
        ),
        link: { label: t("See the whole table", "查看域名管理"), route: "products/portfolio" },
      },
    ],
  },
  rules: {
    title: t("What happens when something goes wrong", "出了岔子会怎样"),
    items: [
      { icon: "minus", title: t("One failure stays one failure", "一项失败，只影响一项"), body: t("Every step is saved as it finishes. The rest of the batch goes on, and the failed item can be retried.", "每一步完成即保存。其余项目照常执行，失败项可单独重试。") },
      { icon: "history", title: t("No answer is not a failure", "没有回音，不当失败处理"), body: t("If the connection drops midway, the platform is read before anything is sent a second time.", "中途断线时，先回读平台的实际状态，再决定是否重发。") },
      { icon: "info", title: t("Some steps need a person", "有些步骤要人来做"), body: t("Where a platform offers no way in, the step becomes a task with instructions and a Recheck button.", "平台不开放接口的步骤会转为人工任务，附说明与“重新检查”按钮。") },
      { icon: "clock", title: t("Sleep means pause", "休眠就是暂停"), body: t("Nothing runs on a server in the meantime. On waking, each platform is checked before work goes on.", "期间没有服务器代为执行；唤醒后先核对各平台，再继续。") },
    ],
  },
  inspector: {
    title: t("Which changes ask twice?", "哪些改动要多确认一次？"),
    panes: [
      {
        title: t("Approved with the batch", "随整批批准"),
        file: t("One approval for all of them", "一次批准全部生效"),
        lines: [
          { k: t("Reprice", "改价"), v: t("Routine", "常规") },
          { k: t("List or delist", "挂售或下架"), v: t("Routine", "常规") },
          { k: t("Add a TXT record", "新增 TXT 记录"), v: t("Attention", "需留意") },
          { k: t("Lower a floor price", "下调底价"), v: t("Attention", "需留意") },
        ],
      },
      {
        title: t("Confirmed on its own", "单独确认"),
        file: t("Never carried along by a batch", "不会被整批带过"),
        lines: [
          { k: t("Change nameservers", "变更 Nameserver"), v: t("Separate tick", "单独勾选确认") },
          { k: t("Switch DNS provider", "切换 DNS 服务商"), v: t("Separate tick", "单独勾选确认") },
          { k: t("Bid or purchase", "出价或购买"), v: t("One by one", "逐笔确认"), note: t("Planned, never part of a batch", "规划中，不会进入批次") },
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
          "It pauses. A platform may still finish what it already accepted, so on reopening each platform is read before work goes on.",
          "批次随即暂停。平台已受理的操作可能会继续完成，因此重开后先核对各平台状态，再接着执行。",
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
          "Only failures that are safe to repeat are retried. When the outcome is unclear, the platform is read first.",
          "只有重复执行也安全的失败项才会自动重试；结果不明时，一律先回读平台状态。",
        ),
      },
      {
        q: t("Must every single price edit be confirmed separately?", "每项改价都要单独确认吗？"),
        a: t(
          "No. One approval covers every routine change in the preview. See the [batch diff guide](guides/batch-diff-and-risk-ritual).",
          "不需要。一次批准即可覆盖预览中的全部常规改动。详见[批量差异指南](guides/batch-diff-and-risk-ritual)。",
        ),
      },
    ],
  },
};
