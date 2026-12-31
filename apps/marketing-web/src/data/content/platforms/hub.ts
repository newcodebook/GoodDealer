import { t, type Source } from "../../localize";
import type { FaqItem, IconCopy, PageMeta, SectionCopy } from "../../types";

export interface PlatformHubContent {
  meta: PageMeta;
  title: string;
  lead: string;
  facts: string[];
  tiles: SectionCopy;
  rules: SectionCopy & { items: IconCopy[] };
  faq: { title: string; items: FaqItem[] };
}

export const platformHub: Source<PlatformHubContent> = {
  meta: {
    title: t("12 domain platforms by role and status", "12 个首发域名平台：角色、凭据与测试进度"),
    description: t(
      "Launch-scope specs for all 12 platforms: Cloudflare, Spaceship, Afternic, Atom, Namecheap, GoDaddy, Sedo, Alibaba Cloud, Porkbun, eName, 22.cn and Dynadot.",
      "覆盖 12 个首发域名注册商、DNS 与交易市场规格页：含 Cloudflare、Spaceship、GoDaddy、Afternic、Sedo、阿里云、易名与爱名网等。",
    ),
  },
  title: t("Which platforms does it work with?", "支持哪些平台？"),
  lead: t(
    "Twelve at launch. Each one shows what it is used for and how far the connection has come.",
    "首发支持十二个。每个平台都写明用途，以及目前做到哪一步。",
  ),
  facts: [
    t("12 in launch scope", "首发范围 12 个"),
    t("11 in testing", "11 个测试中"),
    t("0 ready for daily use", "0 个可日常使用"),
  ],
  tiles: { title: t("Find platforms by role", "按角色筛选平台") },
  rules: {
    title: t("What has to happen before daily use?", "离日常使用还差什么？"),
    items: [
      { icon: "check", title: t("A pass on real accounts", "通过真实账户测试"), body: t("Every action has to work on a real account first. None has passed yet.", "每项操作都要先在真实账户上跑通，目前还没有通过的。") },
      { icon: "building", title: t("Access from the platform", "平台开放访问"), body: t("Some review accounts before opening up. [Atom](platforms/atom) is the strictest.", "有些平台会先审核账户，其中 [Atom](platforms/atom) 最严格。") },
      { icon: "key", title: t("A key the owner controls", "由持有人掌握的密钥"), body: t("It stays on the computer, and in encrypted backups unless turned off. It can be replaced without losing domains or running tasks.", "密钥存于本机，加密备份默认包含（可关闭）；更换密钥不影响域名与进行中的任务。") },
      { icon: "minus", title: t("No hidden browser", "没有隐藏的浏览器"), body: t("What a platform does not allow is refused or handed over as a guided task.", "平台不允许的操作，要么拒绝执行，要么转为引导任务。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Will more platforms be added before v1.0?", "首个版本前会新增平台吗？"), a: t("No. These twelve cover the launch portfolio and core marketplaces.", "不会；首发范围锁定这 12 个核心注册商、解析与交易平台。") },
      { q: t("Is GoodDealer affiliated with these platforms?", "与这些平台存在合作或从属关系吗？"), a: t("No. Platform names belong to their respective owners and identify compatibility only.", "没有。平台名称归各自权利人所有，仅用于说明兼容对象。") },
      { q: t("What does \"In testing\" mean?", "“测试中”代表什么？"), a: t("The connection is built and runs in development tests, but has not yet passed on a real account.", "平台连接已实现并在开发测试中运行，但尚未在真实账户上通过测试。") },
    ],
  },
};
