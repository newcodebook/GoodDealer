import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const ename: Source<PlatformPageContent> = {
  meta: {
    title: t("eName (易名): Isolated Login and CNY Pricing", "易名（eName）：隔离登录与人民币改价"),
    description: t(
      "eName has no public user API: sign in inside a zero-IPC incognito window to read inventory, append TXT, reprice in whole CNY and delist.",
      "易名（eName）无公开个人 API；通过零 IPC、无痕官方登录窗口采集会话，实现资产读取、TXT 验证、人民币整数改价与下架。",
    ),
  },
  emblem: "vault",
  title: t("eName (易名) via isolated official sign-in", "易名（eName），隔离官方登录会话"),
  lead: t(
    "No public API exists for individual sellers. Sign in directly on eName's official pages inside an isolated, zero-IPC incognito window; passwords never enter GoodDealer.",
    "易名无面向个人用户的公开 API。在零 IPC、无痕隔离窗口内登录官方页面，密码与交易密码从不进入应用。",
  ),
  strip: [
    { term: t("Zero-IPC WebView", "零 IPC 隔离窗口"), detail: t("Incognito & HTTPS allowlist", "无痕模式与域名白名单") },
    { term: t("CNY whole yuan", "整数人民币"), detail: t("No currency conversion", "全程保留 CNY") },
    { term: t("5 capabilities in testing", "五项能力测试中"), detail: t("Inventory, NS, TXT, reprice, delist", "资产、NS、TXT、改价、下架") },
    { term: t("No trading password", "不采交易密码"), detail: t("Publishing stays on ename.net", "上架仍在官网完成") },
  ],
  tiles: { title: t("Chinese launch platforms", "国内首发平台"), ids: ["ename", "22-cn", "alibaba-cloud"], columns: 3 },
  table: {
    title: t("eName capabilities (ADR-0038)", "易名能力覆盖（ADR-0038）"),
    columns: [t("Capability", "能力"), t("Status", "状态"), t("Boundary", "安全边界")],
    rows: [
      [t("Registrar inventory & NS", "注册商资产与 NS"), { t: t("In testing", "测试中"), tone: "system" }, t("Signed dual-cookie session on `www.ename.net`", "双域会话隔离签验")],
      [t("DNS reads & TXT append", "云解析读取与追加 TXT"), { t: t("In testing", "测试中"), tone: "system" }, t("Idempotent additive write", "幂等追加，保留原有记录")],
      [t("CNY reprice & delist", "人民币改价与下架"), { t: t("In testing", "测试中"), tone: "system" }, t("Whole yuan only on `auction.ename.com`", "仅支持整数人民币")],
      [t("New listing publish", "新域名上架"), { t: t("Planned", "计划中") }, t("Requires RSA trading password (`opPassword`) — never stored", "需交易密码，应用拒绝落盘")],
    ],
  },
  inspector: {
    title: t("Isolated WebView session custody", "隔离登录窗口与保护机制"),
    panes: [
      {
        title: t("Capture window sandbox", "登录采集窗口沙箱"),
        file: "ADR-0038 · webview_session_capture.rs",
        lines: [
          { k: t("Allowed origins", "允许域名"), v: v("www.ename.net · auction.ename.com") },
          { k: t("IPC bridge to app", "对应用 IPC 访问"), v: t("Disabled (zero IPC)", "完全关闭（零 IPC）") },
          { k: t("Session mode", "会话模式"), v: t("Incognito; destroyed after capture", "无痕，采集后即销毁") },
        ],
      },
      {
        title: t("Fail-closed error guards", "失败关闭拦截"),
        file: t("Observed 2026-12-25", "实测于 2026-12-25"),
        lines: [
          { k: v("OperateProtection (1111)"), v: t("Returns Forbidden", "立即拒收并提醒") },
          { k: v("err10000 / HTML login"), v: t("Marks session expired", "标记需重新登录") },
          { k: v("/publish/second (opPassword)"), v: t("Refused (no password storage)", "拒绝采集交易密码") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Requires live authenticated session verification across both cookie domains.", "需在双 Cookie 域真实会话上完成资格验收。"), evidence: "Architecture decision · ADR-0038" },
      { control: t("Trading password exclusion", "拒绝采集交易密码"), status: "enforced", detail: t("Publishing stays on ename.net; never persisted locally or in cloud.", "上架操作留在官网，绝不存储交易密码。"), evidence: "Architecture decision · ADR-0038" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Does this violate the ban on hidden browser automation?", "这是否违反禁用隐藏浏览器自动化的承诺？"), a: t("No. Login is performed visibly by the user inside an incognito official page window that closes immediately after capturing the session — GoodDealer never drives the site invisibly.", "不违反。登录窗口仅用于人工可见地完成官方登录，采集会话后立即销毁，绝不在后台代为操作网页。") },
      { q: t("Why can't new listings be published on eName?", "为何暂不支持在易名直接上架？"), a: t("eName requires an RSA-encrypted trading password (`opPassword`). GoodDealer refuses to collect or store trading passwords.", "易名上架接口要求交易密码，GoodDealer 拒绝采集或保存任何交易密码。") },
    ],
  },
};
