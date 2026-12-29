import type { ArticleSection } from "../../article";
import { t, type Source } from "../../localize";
import type { GuideSlug } from "../../routes";
import type { IconName, PageMeta } from "../../types";
import { batchDiffAndRiskRitual } from "./batch-diff-and-risk-ritual";
import { leastPrivilegeCredentials } from "./least-privilege-credentials";
import { portableBackupRecovery } from "./portable-backup-recovery";
import { quickstart } from "./quickstart";

export interface GuideContent {
  meta: PageMeta;
  title: string;
  lead: string;
  facts: string[];
  sections: ArticleSection[];
}

export const guideOrderSlugs: readonly GuideSlug[] = [
  "quickstart",
  "least-privilege-credentials",
  "batch-diff-and-risk-ritual",
  "portable-backup-recovery",
];

export const guideHub: Source<{
  meta: PageMeta;
  title: string;
  lead: string;
  start: string;
  read: string;
  order: { icon: IconName; slug: GuideSlug; body: string }[];
}> = {
  meta: {
    title: t("Guides: setup, keys, batches and recovery", "指南：设置、凭据、批量与恢复"),
    description: t(
      "Four step-by-step guides: first sync, least-privilege API keys, reading a batch preview, and restoring a portable GDBK v3 backup.",
      "四篇分步指南：首次同步、最小权限 API 密钥、读懂批量预览，以及恢复便携 GDBK v3 备份。",
    ),
  },
  title: t("Four guides, in order", "四篇指南，循序阅读"),
  lead: t("Start with quickstart. The other three stand on their own.", "建议从快速开始读起，其余三篇可按需查阅。"),
  start: t("Start here", "从这里开始"),
  read: t("Read the guide", "阅读指南"),
  order: [
    { icon: "clock", slug: "quickstart", body: t("Create an account, bind a computer, connect a registrar and run the first sync.", "创建账号、绑定电脑、连接注册商并完成首次同步。") },
    { icon: "key", slug: "least-privilege-credentials", body: t("Which scopes each platform key needs — and which permissions to leave unticked.", "各平台密钥所需的最小权限范围，以及切勿勾选的高危权限。") },
    { icon: "diff", slug: "batch-diff-and-risk-ritual", body: t("Read a diff preview, skip high-risk rows and submit the rest.", "读懂差异预览，一键跳过高风险项，安全提交其余变更。") },
    { icon: "archive", slug: "portable-backup-recovery", body: t("Create a GDBK v3 archive, separate its `.gdkey`, open offline and restore.", "创建 GDBK v3 备份、分离保存 `.gdkey`、离线打开并导入恢复。") },
  ],
};

export const guides: Record<GuideSlug, Source<GuideContent>> = {
  quickstart,
  "least-privilege-credentials": leastPrivilegeCredentials,
  "batch-diff-and-risk-ritual": batchDiffAndRiskRitual,
  "portable-backup-recovery": portableBackupRecovery,
};
