import { t, v, type Source } from "../../localize";
import type { AuditRow, FaqItem, NodeDiagramCopy, PageMeta, SectionCopy } from "../../types";

export interface PlatformHubContent {
  meta: PageMeta;
  title: string;
  lead: string;
  facts: string[];
  tiles: SectionCopy;
  matrix: SectionCopy & { columns: string[]; channel: Record<"api" | "native" | "undecided", string> };
  boundary: SectionCopy & { nodes: NodeDiagramCopy };
  gates: SectionCopy & { rows: AuditRow[] };
  faq: { title: string; items: FaqItem[] };
}

export const platformHub: Source<PlatformHubContent> = {
  meta: {
    title: t("12 domain platforms by role and status", "12 个首发域名平台：角色、凭据与资格状态"),
    description: t(
      "Launch-scope specs for all 12 platforms: Cloudflare, Spaceship, Afternic, Atom, Namecheap, GoDaddy, Sedo, Alibaba Cloud, Porkbun, eName, 22.cn and Dynadot.",
      "覆盖 12 个首发域名注册商、DNS 与交易市场规格页：含 Cloudflare、Spaceship、GoDaddy、Afternic、Sedo、阿里云、易名与爱名网等。",
    ),
  },
  title: t("Twelve platforms, stated plainly", "十二个平台，逐一如实说明"),
  lead: t(
    "Roles, credential requirements and exact progress. Nothing is marked ready before passing a real-account qualification.",
    "写明每个平台的角色、凭据要求与真实进度；通过真实账户资格验收前，绝不标注就绪。",
  ),
  facts: [
    t("12 in launch scope", "首发范围 12 个"),
    t("11 adapters in testing", "11 个适配器测试中"),
    t("0 production-qualified", "0 个通过生产资格"),
  ],
  tiles: { title: t("Find platforms by role", "按角色筛选平台") },
  matrix: {
    title: t("Role by role", "逐角色对照"),
    lead: t("One credential serves every role a platform plays.", "同一平台的多个角色共用一份连接凭据。"),
    columns: [t("Platform", "平台"), t("Registrar", "注册商"), v("DNS"), t("Marketplace", "交易市场"), t("Acquisition", "获取"), t("Connects through", "连接方式")],
    channel: {
      api: t("Official API", "官方 API"),
      native: t("Bounded native adapter", "受限原生适配器"),
      undecided: t("Official API under review, not built", "官方 API 待核实，尚未实现"),
    },
  },
  boundary: {
    title: t("One credential, rotated in place", "一份凭据，原位轮换"),
    lead: t("Rotating a key replaces only the secret. Domains, listings and running tasks remain attached.", "原位轮换仅替换密钥本身，关联域名、挂售与进行中任务不受影响。"),
    nodes: {
      left: {
        title: t("Before rotation", "轮换前"),
        caption: v("Spaceship"),
        rows: [
          { k: t("Generation", "代次"), v: v("3") },
          { k: t("Domains attached", "关联域名"), v: v("96") },
          { k: t("Running tasks", "进行中任务"), v: v("2") },
        ],
      },
      center: { title: t("Native host", "原生宿主"), caption: t("Tests the new key first", "先预检新密钥") },
      right: {
        title: t("After rotation", "轮换后"),
        caption: v("Spaceship"),
        rows: [
          { k: t("Generation", "代次"), v: { t: v("4"), tone: "success" } },
          { k: t("Domains attached", "关联域名"), v: v("96") },
          { k: t("Running tasks", "进行中任务"), v: v("2") },
        ],
      },
      forward: t("Same account verified, then swapped", "确认同一账户后替换"),
      back: t("Old secret purged locally", "旧密钥从本机移除"),
    },
  },
  gates: {
    title: t("Admission and qualification", "准入与资格门槛"),
    lead: t("Two gates stand between an adapter and daily use: platform admission and GoodDealer qualification.", "适配器进入日常使用前须通过两道门槛：平台准入与真实账户资格验收。"),
    rows: [
      { control: t("Platform admission", "平台准入"), status: "pending", detail: t("Some venues review accounts before granting API access. Atom enforces the strictest listing threshold.", "部分平台会审核账户后再开放 API，其中 Atom 门槛最为严格。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("Production qualification", "生产资格验收"), status: "pending", detail: t("Every capability must pass real-account verification before v1.0. The register is currently empty.", "每项能力发布前须经真实账户验证，目前登记表为空。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Undeclared operations", "未声明操作"), status: "enforced", detail: t("The engine refuses any action not declared by a platform's adapter manifest.", "适配器未声明的操作，引擎一律拒收。"), evidence: "Architecture decision · ADR-0036" },
      { control: t("Platform credentials", "平台凭据"), status: "local", detail: t("Stored in the OS secret store and optionally encrypted inside user-held GDBK v3 backups; never uploaded to our cloud.", "存于系统密钥库；导出 GDBK v3 备份时默认加密封装于自持文件中，不进入云端。"), evidence: "Architecture decision · ADR-0037" },
      { control: t("Hidden website automation", "隐藏浏览器自动化"), status: "excluded", detail: t("Excluded from V1. GoodDealer never drives platform websites in a hidden browser.", "V1 明确禁止；不会在隐藏浏览器中代为操作平台网站。"), evidence: "Browser policy · BROWSER_AUTOMATION.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Will more platforms be added before v1.0?", "首个版本前会新增平台吗？"), a: t("No. These twelve cover the launch portfolio and core marketplaces.", "不会；首发范围锁定这 12 个核心注册商、解析与交易平台。") },
      { q: t("Is GoodDealer affiliated with these platforms?", "与这些平台存在合作或从属关系吗？"), a: t("No. Platform names belong to their respective owners and identify compatibility only.", "没有。平台名称归各自权利人所有，仅用于说明兼容对象。") },
      { q: t("What does \"In testing\" mean?", "“测试中”代表什么？"), a: t("Adapter code exists in the repository and runs in development tests, but has not passed real-account qualification for public release.", "仓库中已实现适配器并处于开发验证阶段，但尚未通过正式发布所需的真实账户资格验收。") },
    ],
  },
};
