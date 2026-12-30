import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const cloudflare: Source<PlatformPageContent> = {
  meta: {
    title: t("Cloudflare: User Token, DNS & Zones", "Cloudflare：用户令牌、注册商与建区"),
    description: t(
      "Why Cloudflare Registrar requires a User API Token with Registrar Domains Read, how zone provisioning works, and why NS changes stay manual.",
      "说明 Cloudflare 注册商为何需用 User API Token（Registrar Domains Read），以及建区导入与 NS 手动变更流程。",
    ),
  },
  emblem: "zones",
  title: t("Cloudflare with least-privilege User Tokens", "Cloudflare，限定最小权限的用户令牌"),
  lead: t(
    "Read registrar inventory, provision new zones during DNS switches, and append verification TXT records — without accepting the Global API Key.",
    "读取注册商资产、迁移时自动建区并追加 TXT 验证记录；明确拒收全局 API Key。",
  ),
  strip: [
    { term: t("User API Token", "用户 API 令牌"), detail: t("Required for Registrar API", "账户级令牌不兼容注册商") },
    { term: t("Switch target", "DNS 切换目标"), detail: t("Creates & fills external zones", "可为外部域名自动建区") },
    { term: t("Registrar read", "注册商资产读取"), detail: t("Cursor pagination, 50/page", "游标分页，每页上限 50") },
    { term: t("Manual nameservers", "NS 手动变更"), detail: t("No Registrar NS endpoint", "官方未提供该接口") },
  ],
  tiles: { title: t("Both DNS switch targets", "两大 DNS 切换目标"), ids: ["cloudflare", "alibaba-cloud"], columns: 2 },
  table: {
    title: t("User API Token permissions", "用户 API 令牌所需权限"),
    columns: [t("Permission", "权限"), t("Used for", "用途"), t("Required when", "启用场景")],
    rows: [
      [v("`Zone:Read`"), t("List zones and activation status", "列出解析区及激活状态"), t("DNS role", "DNS 角色")],
      [v("`DNS:Read`"), t("Read records before edits or switching", "变更或迁移前读取记录"), t("DNS role", "DNS 角色")],
      [v("`DNS:Edit`"), t("Add TXT and imported records", "写入 TXT 与导入记录"), t("Verification or switch", "验证或迁移")],
      [v("`Zone:Edit`"), t("Create zones for migrated domains", "为迁入域名创建解析区"), t("Switch to Cloudflare", "切换到 Cloudflare")],
      [v("`Registrar Domains:Read`"), t("Read Cloudflare Registrar inventory & expiry", "读取注册商资产与到期日"), t("Registrar role (User Token only)", "注册商角色（仅限用户令牌）")],
    ],
  },
  inspector: {
    title: t("Token type compatibility check", "令牌类型兼容性核对"),
    panes: [
      {
        title: t("Accepted: User API Token", "接受：用户 API 令牌"),
        file: "Bearer <user_token>",
        lines: [
          { k: v("GET /accounts/{id}/registrar/registrations"), v: t("Supported", "支持") },
          { k: v("GET /zones/{id}/dns_records"), v: t("Supported", "支持") },
          { k: v("POST /zones"), v: t("Supported with Zone:Edit", "需 Zone:Edit") },
          { k: t("Global API Key", "全局 API Key"), v: t("Rejected", "明确拒收") },
        ],
      },
      {
        title: t("Incompatible: Account-owned Token", "不兼容：账户级令牌"),
        file: t("Cloudflare compatibility matrix", "Cloudflare 兼容矩阵"),
        lines: [
          { k: t("Registrar API", "注册商 API"), v: t("Marked incompatible by Cloudflare", "官方标注不兼容") },
          { k: t("Registrar NS & glue", "注册商 NS 与 glue"), v: t("Support ticket only (no API)", "无端点，需联系官方支持") },
          { k: t("Result in GoodDealer", "应用处理"), v: t("Manual task with Recheck", "转为人工任务并支持复查") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Not yet qualified on a production account.", "尚未通过生产账户资格验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("Global API Key", "全局 API Key"), status: "excluded", detail: t("Rejected because it grants unrestricted account privileges.", "因权限过大明确拒收。"), evidence: "Security policy · SECURITY.md" },
      { control: t("Registrar nameserver API", "注册商侧 NS 接口"), status: "excluded", detail: t("Cloudflare exposes no endpoint; changes route to a guided manual task.", "官方未提供端点，改为人工引导任务。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Why doesn't an Account-owned API Token work for Registrar?", "为何账户级令牌无法读取注册商资产？"), a: t("Cloudflare's own compatibility matrix marks Account-owned tokens incompatible with Registrar endpoints. Use a User API Token with Registrar read access.", "Cloudflare 官方兼容性表明确标注 Account-owned Token 不兼容注册商端点，须使用 User API Token。") },
      { q: t("Are imported DNS records proxied automatically?", "导入记录会自动开启橙色云朵代理吗？"), a: t("No. Records import as plain DNS so behavior matches the source host.", "不会；以纯 DNS 方式导入，确保与原服务商行为一致。") },
    ],
  },
};
