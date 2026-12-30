import { t, v, type Source } from "../../localize";
import type { PlatformPageContent } from "./index";

export const twoTwoCn: Source<PlatformPageContent> = {
  meta: {
    title: t("22.cn (爱名网): Isolated Login and CNY Pricing", "爱名网（22.cn）：隔离登录与人民币改价"),
    description: t(
      "22.cn (爱名网) adapter details under ADR-0038: zero-IPC official login window, registrar inventory, DNS TXT append, and whole-yuan CNY repricing.",
      "爱名网（22.cn）适配细节（ADR-0038）：零 IPC 官方登录窗口、资产与 NS 读取、TXT 验证追加及人民币整数一口价改价。",
    ),
  },
  emblem: "vault",
  title: t("22.cn (爱名网) via isolated official sign-in", "爱名网（22.cn），隔离官方登录会话"),
  lead: t(
    "Signs in visibly at `i.22.cn` inside a zero-IPC incognito window to read inventory, append TXT records and reprice fixed-price listings in whole yuan.",
    "在零 IPC 无痕隔离窗口中人工登录 `i.22.cn`，支持资产读取、TXT 验证追加与人民币整数一口价改价。",
  ),
  strip: [
    { term: t("Zero-IPC WebView", "零 IPC 隔离窗口"), detail: t("Official `i.22.cn` login page", "仅放行官方登录域名") },
    { term: t("Whole CNY", "整数人民币"), detail: t("Fixed-price repricing in yuan", "一口价全程保持 CNY") },
    { term: t("2FA fail-closed", "二次验证即拦截"), detail: t("Safety codes never persisted", "安全码/短信验证码不落盘") },
    { term: t("No trading password", "不采交易密码"), detail: t("Publish & delist stay manual", "上架与下架保留官网操作") },
  ],
  tiles: { title: t("Chinese launch platforms", "国内首发平台"), ids: ["22-cn", "ename", "alibaba-cloud"], columns: 3 },
  table: {
    title: t("22.cn (爱名网) capabilities (ADR-0038)", "爱名网（22.cn）能力覆盖（ADR-0038）"),
    columns: [t("Capability", "能力"), t("Status", "状态"), t("Boundary", "安全边界")],
    rows: [
      [t("Registrar inventory & NS", "注册商资产与 NS"), { t: t("In testing", "测试中"), tone: "system" }, t("Authenticated session at `i.22.cn`", "使用 `i.22.cn` 官方会话")],
      [t("DNS reads & TXT append", "解析读取与追加 TXT"), { t: t("In testing", "测试中"), tone: "system" }, t("Idempotent additive write", "幂等追加，保留既有记录")],
      [t("Fixed-price CNY reprice", "一口价人民币改价"), { t: t("In testing", "测试中"), tone: "system" }, t("Whole yuan only (`Editykj`)", "仅支持整数人民币")],
      [t("Publish & delist", "挂售上架与下架"), { t: t("Planned", "计划中") }, t("Read-only capture has not verified delist flow yet", "尚未完成安全验证，暂留官网操作")],
    ],
  },
  inspector: {
    title: t("Session safety & fail-closed redirects", "会话安全与重定向拦截"),
    panes: [
      {
        title: t("Capture window", "登录采集窗口"),
        file: "ADR-0038 · i.22.cn/Domain/My/",
        lines: [
          { k: t("Mode", "模式"), v: t("Incognito, zero IPC", "无痕、零 IPC") },
          { k: t("Storage", "存储"), v: t("OS secret store (+ optional GDBK v3)", "系统密钥库（可加密写入 GDBK v3）") },
          { k: t("Session expiry", "会话过期"), v: t("HTTP 302 /SSO → re-auth required", "识别跳转 /SSO 提示重登") },
        ],
      },
      {
        title: t("Blocked prompts (fail-closed)", "立即拦截的验证项"),
        file: t("Never collected or stored", "绝不采集或保存"),
        lines: [
          { k: v("anquanma"), v: t("Returns Forbidden", "安全码不采集，返回受阻") },
          { k: v("b_mcode / b_mailcode"), v: t("Returns Forbidden", "短信/邮箱验证码不采集") },
          { k: t("Account password", "登录密码"), v: t("Submitted to 22.cn only", "仅直交官方登录页") },
        ],
      },
    ],
  },
  gates: {
    title: t("Open gates", "待通过门槛"),
    rows: [
      { control: t("Real-account qualification", "真实账户资格验收"), status: "pending", detail: t("Four capabilities are implemented locally and await live session qualification.", "4 项能力已实现，等待真实会话资格验收。"), evidence: "Architecture decision · ADR-0038" },
      { control: t("Credential vault portability", "备份恢复失效提示"), status: "enforced", detail: t("Short-lived web sessions inside GDBK v3 may expire and require re-login on a new device.", "短期网页会话随备份恢复后可能已失效，届时提示重新登录。"), evidence: "Architecture decision · ADR-0037" },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      { q: t("Are proxy or Platinum membership APIs required?", "需要开通爱名网代理 API 或白金会员吗？"), a: t("No. The adapter connects via an isolated session from the normal official account login.", "不需要；通过正常官方网页账户在隔离窗口中登录采集会话。") },
      { q: t("Does a GDBK v3 restore keep 22.cn logged in forever?", "恢复 GDBK v3 后爱名网会话会永久有效吗？"), a: t("No. 22.cn controls session expiry server-side; the restore probe checks liveness and prompts re-login if expired.", "不会；服务端控制会话有效期，恢复探活若发现失效将提示重新登录。") },
    ],
  },
};
