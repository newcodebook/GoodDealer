import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const spaceship: Source<PlatformPageContent> = {
  meta: {
    title: t("Spaceship: Registrar, DNS and SellerHub", "Spaceship：注册商、DNS 与挂售"),
    description: t(
      "How one Spaceship API key serves three roles with independent per-role preflight, single-domain SellerHub API pacing, and TXT ownership verification.",
      "一把 Spaceship API 密钥承担注册商、DNS 与 SellerHub 三重角色，各角色独立预检权限并支持 SellerHub TXT 验证。",
    ),
  },
  emblem: "platforms",
  title: t("One Spaceship key, three jobs", "一把 Spaceship 密钥，三项工作"),
  lead: t(
    "Registrar inventory, hosted DNS and SellerHub listings flow through one connection, with each role checked independently.",
    "注册商资产、托管 DNS 与 SellerHub 挂售共用单个连接，每个角色按所授权限独立预检启用。",
  ),
  strip: [
    { term: t("One connection", "单个连接"), detail: t("Registrar, DNS and SellerHub", "注册商、DNS 与 SellerHub") },
    { term: t("Six scopes", "六项权限"), detail: t("Each role verified separately", "缺失某角色权限不影响其余") },
    { term: t("Cents allowed", "支持美分"), detail: t("SellerHub minimum USD 1", "SellerHub 最低 USD 1") },
    { term: t("Single-domain API", "单域名接口"), detail: t("300 req / 300s · ≥65s NS checks", "300 次 / 300 秒 · NS 复查 ≥65 秒") },
  ],
  tiles: { title: t("Related multi-role platform", "相关多角色平台"), ids: ["spaceship", "cloudflare"], columns: 2 },
  table: {
    title: t("Scopes and independent role preflight", "权限与各角色独立预检"),
    lead: t("Missing a scope disables only the corresponding role — other authorized roles keep working.", "缺少某项权限仅停用对应角色，其余已授权角色照常可用。"),
    columns: [t("Scope", "权限"), t("Used for", "用途"), t("If omitted", "缺少时")],
    rows: [
      [v("`domains:read`"), t("Inventory, expiry, nameservers", "资产、到期日、Nameserver"), t("Registrar role unavailable; DNS/SellerHub unaffected", "注册商角色关闭，其余独立检查")],
      [v("`domains:write`"), t("Nameserver changes", "Nameserver 变更"), t("Becomes a manual task", "转为人工任务")],
      [v("`dnsrecords:read`"), t("Read hosted DNS records", "读取托管 DNS 记录"), t("DNS role unavailable", "DNS 角色关闭")],
      [v("`dnsrecords:write`"), t("Add TXT verification records", "追加 TXT 验证记录"), t("Becomes a manual task", "转为人工任务")],
      [v("`sellerhub:read`"), t("Read SellerHub listings", "读取 SellerHub 挂售"), t("Marketplace role unavailable", "交易市场角色关闭")],
      [v("`sellerhub:write`"), t("List, reprice, delist (single domain)", "单域名挂售、改价、下架"), t("Listings stay read-only", "挂售只读")],
    ],
  },
  inspector: {
    title: t("Connection inside and outside native custody", "连接状态与原生密钥库边界"),
    panes: [
      {
        title: t("Visible in desktop UI", "桌面端可见状态"),
        file: t("Connections hub", "连接中心"),
        lines: [
          { k: t("Platform", "平台"), v: v("Spaceship") },
          { k: t("Roles", "角色"), v: t("Registrar, DNS, SellerHub", "注册商、DNS、SellerHub") },
          { k: t("Credential", "凭据"), v: t("Stored, checked 14:02", "已保存，14:02 检查") },
          { k: t("Key value", "密钥内容"), v: t("Never shown", "从不显示") },
        ],
      },
      {
        title: t("OS secret store (optional GDBK v3 vault)", "原生系统密钥库（可选加密备份）"),
        file: t("Keychain / Credential Manager", "钥匙串 / 凭据管理器"),
        lines: [
          { k: v("X-API-Key"), v: v("••••••••") },
          { k: v("X-API-Secret"), v: v("••••••••") },
          { k: v("Verification rate"), v: v("10 req / 60s") },
          { k: t("Generation", "代次"), v: v("3"), note: t("Increments on in-place rotation", "原位轮换时加一") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Not yet qualified on a production account.", "尚未通过生产账户资格验收。"), evidence: "Architecture decision · ADR-0027" },
      { control: t("SellerHub ownership TXT", "SellerHub 所有权 TXT"), status: "enforced", detail: t("Verification records read from `/v1/sellerhub/verification-records` (10 req / 60s) and appended additively.", "从 `/v1/sellerhub/verification-records` 读取要求并追加 TXT 记录。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
      { control: t("SafePay escrow purchase", "SafePay 托管购买"), status: "pending", detail: t("API supports named-domain escrow (≥USD 100); tracked under acquisition roadmap.", "API 支持具名域名托管购买，归入域名获取规划。"), evidence: "API review · PROVIDER_API_REVIEW.md" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does Spaceship SellerHub support 500-item batch calls?", "SellerHub 支持每批 500 条吗？"), a: t("No. SellerHub mutates one domain per request (`/v1/sellerhub/domains/{domain}`), paced under 300 req / 300s (list `take` max 100).", "不支持。SellerHub 接口为单域名操作，限速 300 次 / 300 秒（列表每页上限 100）。") },
      { q: t("Can a read-only key still be used?", "可以只提供只读密钥吗？"), a: t("Yes. Reads succeed while write actions clearly report the missing write scope.", "可以；只读操作正常工作，写入操作会标注缺少的具体写权限。") },
    ],
  },
};
