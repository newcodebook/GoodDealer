import { COMMERCIAL } from "../../commercial";
import { t, type Source } from "../../localize";
import type { ProductContent } from "./index";

export const custody: Source<ProductContent> = {
  meta: {
    title: t("Domain Account Keys Kept on Your Computer", "平台密钥留在本机，备份离线可开"),
    description: t(
      "Platform keys stay in the operating system's secret store. Work on one computer, keep a second on standby, and open an encrypted backup offline.",
      "平台密钥存入操作系统自带的密钥库，云端从不接收。一台电脑执行，另一台待命；加密备份离线即可打开，默认包含凭据，也可以不带。",
    ),
  },
  title: t("The keys stay with their owner", "密钥始终在自己手里"),
  lead: t(
    "Platform keys go into the operating system's own secret store. GoodDealer Cloud never receives them, and an encrypted backup opens offline.",
    "平台密钥存入操作系统自带的密钥库，GoodDealer 云端从不接收；加密备份离线即可打开。",
  ),
  shot: {
    name: "connect",
    layout: "dialog",
    alt: t(
      "Connection window for Afternic: the two fields it needs, a name for the account, and a note that credentials are stored only on this computer.",
      "Afternic 连接窗口：列出所需的两个字段、账户备注名，以及凭据仅保存在本机的说明。",
    ),
  },
  rules: {
    title: t("What is kept where", "什么东西存在哪里"),
    items: [
      { icon: "key", title: t("Platform keys", "平台密钥"), body: t("In macOS Keychain or Windows Credential Manager, entered in a system window the web view cannot read.", "存于 macOS 钥匙串或 Windows 凭据管理器，在网页层读不到的系统窗口中录入。") },
      { icon: "vault", title: t("Domains, prices, history", "域名、价格与历史"), body: t("In an encrypted database on the computer. Signing out locks it and deletes nothing.", "存于本机加密数据库；退出登录只会锁定，不会删除。") },
      { icon: "cloud", title: t("The cloud copy", "云端副本"), body: t("Domains, notes, tags, target prices and signed audit records. No keys, no platform account names.", "域名、备注、标签、目标价与签名审计记录，不含密钥与平台账户名。") },
      { icon: "archive", title: t("The backup file", "备份文件"), body: t("Encrypted, with a recovery key only its owner holds. It includes the platform keys unless that is turned off.", "加密保存，恢复密钥只由持有人保管；默认包含平台密钥，可关闭。") },
    ],
  },
  diagram: {
    title: t("What passes through GoodDealer Cloud?", "哪些数据会经过云端？"),
    lead: t("The computer sits in the middle. The cloud never connects to a registrar or a marketplace.", "电脑位于中心；云端与任何注册商或交易市场之间都没有连接。"),
    nodes: {
      left: {
        title: t("GoodDealer Cloud", "GoodDealer 云端"),
        caption: t("Account, devices and a short copy", "账号、设备与精简副本"),
        rows: [
          { k: t("Platform keys", "平台密钥"), v: { t: t("None", "无"), tone: "success" } },
          { k: t("Platform account names", "平台账户名"), v: { t: t("None", "无"), tone: "success" } },
          { k: t("Platform connections", "与平台直连"), v: { t: t("None", "无"), tone: "success" } },
        ],
      },
      center: { title: t("Desktop computer", "本机桌面端"), caption: t("Holds the keys and the full record", "保管密钥与完整记录") },
      right: {
        title: t("Domain platforms", "各域名平台"),
        caption: t("Called directly from desktop", "由本机直接访问"),
        rows: [
          { k: t("Route", "路径"), v: t("Direct HTTPS", "直连 HTTPS") },
          { k: t("Key source", "密钥来源"), v: t("OS secret store", "系统密钥库") },
          { k: t("Account", "账户归属"), v: t("Owner-held", "自有账户") },
        ],
      },
      forward: t("Requests straight to each platform", "请求直达各平台"),
      back: t("Listed fields and signed audit records", "列明的字段与签名审计记录"),
    },
  },
  recovery: {
    title: t("What if the computer is replaced, lost or broken?", "电脑换了、丢了、坏了怎么办？"),
    items: [
      { icon: "laptops", title: t("Replaced: hand over", "换电脑：正常交接"), body: t(`Up to ${COMMERCIAL.maxBoundDevices} computers can be bound, and one is active at a time. The old one finishes its pending work, then the new one takes over.`, `最多可绑定 ${COMMERCIAL.maxBoundDevices} 台电脑，同一时刻只有一台可执行。旧电脑处理完待办后，由新电脑接手。`) },
      { icon: "clock", title: t("Lost: take over", "丢失：强制接管"), body: t(`The second computer signs in again and claims control once the first one's permission runs out, up to ${COMMERCIAL.activeLeaseHours} hours after it was last online.`, `第二台电脑重新登录验证，待第一台的执行权限到期后接管；到期时间最长为其最后一次联网后 ${COMMERCIAL.activeLeaseHours} 小时。`) },
      { icon: "archive", title: t("Broken: restore", "损坏：从备份恢复"), body: t("The backup opens with its recovery key: offline, without an account. Missing records are compared, then imported.", "用恢复密钥打开备份，离线、无需账号；比对缺失记录后再导入。") },
    ],
  },
  faq: {
    title: t("Common questions", "常见问题"),
    items: [
      {
        q: t("What if the recovery key is lost?", "恢复密钥丢失怎么办？"),
        a: t(
          "That backup cannot be opened by anyone, including GoodDealer. The app itself is unaffected: make a new backup with a new key.",
          "该备份无法再打开，GoodDealer 也没有副本。应用本身不受影响，重新生成一份备份与新密钥即可。",
        ),
      },
      {
        q: t("Do platform keys move during a normal device switch?", "换电脑时密钥会自动跟过去吗？"),
        a: t(
          "No. Reconnect each platform on the new computer, or restore from an encrypted backup that includes the keys.",
          "不会。可在新电脑重新连接平台，或从包含密钥的加密备份中恢复。",
        ),
      },
      {
        q: t("What happens when a subscription ends?", "订阅结束后数据如何处理？"),
        a: t(
          "The app becomes read-only. Local data stays viewable; edits, sync and platform actions stop. Exporting the workspace is planned for launch. See the [terms](terms).",
          "应用转为只读：本地数据仍可查看，编辑、同步与平台操作停止；导出工作区计划随首发提供。详见[使用条款](terms)。",
        ),
      },
      {
        q: t("Can three computers be bound simultaneously?", "可以同时绑定三台电脑吗？"),
        a: t(
          `Up to ${COMMERCIAL.maxBoundDevices} computers may be bound at once. Remove one before binding another.`,
          `同时最多绑定 ${COMMERCIAL.maxBoundDevices} 台电脑；移除一台后方可添加新设备。`,
        ),
      },
    ],
  },
};
