import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";

import type {
  AdminAnnouncementView,
  AnnouncementAudience,
} from "../src/features/announcements/admin-announcements";
import type { AdminAuditEventView } from "../src/features/audit/admin-audit";
import type { AdminFlagView } from "../src/features/config/admin-config";
import type {
  AdminCustomersMetrics,
  AdminCustomerView,
} from "../src/features/customers/admin-customers";
import type {
  AdminDashboardAttentionMeta,
  AdminMrrPoint,
  AdminRecentTransactionRow,
  AdminTermMixRow,
} from "../src/features/dashboard/admin-dashboard";
import type {
  AdminFleetDeviceView,
  AdminFleetMetrics,
} from "../src/features/fleet/admin-fleet";
import type {
  AdminIncidentView,
  AdminInfraMetrics,
  AdminInfraServiceView,
  AdminQueueMetricView,
  AdminSigningPurposeView,
} from "../src/features/infra/admin-infra";
import type {
  AdminLicensesMetrics,
  AdminLicenseView,
} from "../src/features/licenses/admin-licenses";
import type {
  AdminRetryQueueRow,
  AdminRevenueMetrics,
  AdminTransactionView,
} from "../src/features/revenue/admin-revenue";
import type {
  AdminSupportMetrics,
  AdminTicketView,
} from "../src/features/support/admin-support";

export const mockMrrTotal = 19900;
export const mockMrrLabel = "$19.9k";

export const mockCustomersMetrics: AdminCustomersMetrics = {
  total: 2847,
  active: 2413,
  refundWindow: 92,
  pastDue: 48,
  newThisMonth: 124,
  netNewThisMonth: 71,
  churnedThisMonth: 53,
  churnRatePct: 1.8,
  footerMrrK: 19.9,
};

export const mockLicensesMetrics: AdminLicensesMetrics = {
  active: 2413,
  refundWindow: 92,
  renewalsThisMonth: 297,
  pastDue: 48,
  fixedExpiring90d: 7,
};

export const mockRevenueMetrics: AdminRevenueMetrics = {
  netNewMrrUsd: 1840,
  refundsUsd: 9.8,
  refundCount: 1,
  pastDueUsd: 4120,
  todayNetUsd: 694,
};

export const mockFleetMetrics: AdminFleetMetrics = {
  bound: 4106,
  customerCount: 2413,
  active: 1842,
  standby: 1903,
  switching: 59,
  waitingExpiry: 302,
  alerts: 37,
};

export const mockInfraMetrics: AdminInfraMetrics = {
  uptimePct: 99.97,
  latencyMs: 41,
  errorRatePct: 0.04,
};

export const mockSupportMetrics: AdminSupportMetrics = {
  avgFirstResponseLabel: "42m",
  closureRatePct: 91,
};

export const mockAnnouncementAudienceCounts: Record<AnnouncementAudience, number> = {
  all: 2847,
  active: 2413,
  monthly: 1420,
  annual: 780,
  ten_year: 213,
};

export const mockAnnouncementScheduledDate = "2027-01-05";

export const mockDashboardAttentionMeta: AdminDashboardAttentionMeta = {
  webhookQueueCount: 14,
  webhookIncidentId: "INC-241",
  pastDueCount: 2,
  pastDueCustomer: "Sana Qureshi",
  pastDueOrg: "Halcyon Group",
  switchCustomer: "Sana Qureshi",
  switchDeviceId: "D-9110",
  switchEpoch: 53,
};

const isZh = (locale: Locale) => locale === "zh-CN";
const rel = (locale: Locale, en: string, zh: string) => (isZh(locale) ? zh : en);

export const mockMrrSeries: readonly AdminMrrPoint[] = [
  { month: "2026-01", valueK: 11.4 },
  { month: "2026-02", valueK: 12.1 },
  { month: "2026-03", valueK: 12.9 },
  { month: "2026-04", valueK: 13.7 },
  { month: "2026-05", valueK: 14.3 },
  { month: "2026-06", valueK: 15.1 },
  { month: "2026-07", valueK: 15.8 },
  { month: "2026-08", valueK: 16.5 },
  { month: "2026-09", valueK: 17.4 },
  { month: "2026-10", valueK: 18.2 },
  { month: "2026-11", valueK: 19.1 },
  { month: "2026-12", valueK: 19.9 },
];

export function mockTermMix(locale: Locale): readonly AdminTermMixRow[] {
  const cust = getAdminCopy(locale, "adminCustomers");
  return [
    { key: "monthly", label: cust.termMonthly, count: 1000, mrrUsd: 9800, swatch: "gold" },
    { key: "annual", label: cust.termAnnual, count: 1237, mrrUsd: 10100, swatch: "blue" },
    { key: "ten_year", label: cust.termTenYear, count: 176, mrrUsd: 0, swatch: "neutral" },
  ];
}

export const mockRecentTransactions: readonly AdminRecentTransactionRow[] = [
  { id: "TX-88214", customer: "Harbor Domains", kind: "charge", status: "succeeded", amount: 98.0 },
  { id: "TX-88211", customer: "Kestrel Ventures", kind: "charge", status: "succeeded", amount: 498.0 },
  { id: "TX-88205", customer: "Bayside Studio", kind: "charge", status: "failed", amount: 9.8 },
  { id: "TX-88199", customer: "Northstar Digital", kind: "refund", status: "succeeded", amount: 9.8 },
  { id: "TX-88193", customer: "Cedar Ridge Names", kind: "charge", status: "succeeded", amount: 98.0 },
];

export function mockCustomers(locale: Locale): readonly AdminCustomerView[] {
  return [
    { id: "C-10428", name: "Harbor Domains", email: "ops@harbor-example.invalid", country: "US", term: "annual", status: "active", devices: 2, syncedRecords: 1480, mrr: 8.17, since: "2025-03-14", lastSeen: rel(locale, "2m ago", "2 分钟前"), refundUntil: null, securityEpoch: 4 },
    { id: "C-10412", name: "Kestrel Ventures", email: "desk@kestrel-example.invalid", country: "SG", term: "ten_year", status: "active", devices: 1, syncedRecords: 3290, mrr: 0, since: "2026-12-21", lastSeen: rel(locale, "11m ago", "11 分钟前"), refundUntil: "2027-01-04", securityEpoch: 1 },
    { id: "C-10397", name: "Bayside Studio", email: "admin@bayside-example.invalid", country: "GB", term: "monthly", status: "past_due", devices: 2, syncedRecords: 612, mrr: 9.8, since: "2026-06-08", lastSeen: rel(locale, "4h ago", "4 小时前"), refundUntil: null, securityEpoch: 3 },
    { id: "C-10384", name: "Northstar Digital", email: "billing@northstar-example.invalid", country: "CA", term: "monthly", status: "churned", devices: 0, syncedRecords: 48, mrr: 0, since: "2026-12-16", lastSeen: rel(locale, "6d ago", "6 天前"), refundUntil: null, securityEpoch: 2 },
    { id: "C-10371", name: "Cedar Ridge Names", email: "portfolio@cedar-example.invalid", country: "DE", term: "annual", status: "active", devices: 2, syncedRecords: 894, mrr: 8.17, since: "2025-11-02", lastSeen: rel(locale, "29m ago", "29 分钟前"), refundUntil: null, securityEpoch: 5 },
    { id: "C-10359", name: "Meridian Assets", email: "team@meridian-example.invalid", country: "JP", term: "monthly", status: "active", devices: 1, syncedRecords: 204, mrr: 9.8, since: "2026-12-24", lastSeen: rel(locale, "18m ago", "18 分钟前"), refundUntil: "2027-01-07", securityEpoch: 1 },
  ];
}

export const mockLicenses: readonly AdminLicenseView[] = [
  { id: "LIC-4421", customer: "Harbor Domains", term: "annual", providerLabel: "Stripe", slotState: "active", devices: 2, mrr: 8.17, scheduleDate: "2027-03-14", daysUntil: 75, status: "active", refundUntil: null, authorityEpoch: 12 },
  { id: "LIC-4419", customer: "Kestrel Ventures", term: "ten_year", providerLabel: "Stripe", slotState: "active", devices: 1, mrr: 0, scheduleDate: "2036-12-21", daysUntil: 3645, status: "active", refundUntil: "2027-01-04", authorityEpoch: 2 },
  { id: "LIC-4408", customer: "Bayside Studio", term: "monthly", providerLabel: "Stripe", slotState: "refund_retry_wait", devices: 2, mrr: 9.8, scheduleDate: "2027-01-08", daysUntil: 10, status: "past_due", refundUntil: null, authorityEpoch: 9 },
  { id: "LIC-4402", customer: "Northstar Digital", term: "monthly", providerLabel: "Stripe", slotState: "manual_resolution", devices: 0, mrr: 0, scheduleDate: "2026-12-30", daysUntil: 1, status: "past_due", refundUntil: null, authorityEpoch: 4 },
  { id: "LIC-4395", customer: "Cedar Ridge Names", term: "annual", providerLabel: "Stripe", slotState: "cancellation_pending", devices: 2, mrr: 8.17, scheduleDate: "2027-11-02", daysUntil: 308, status: "active", refundUntil: null, authorityEpoch: 15 },
  { id: "LIC-4389", customer: "Meridian Assets", term: "monthly", providerLabel: "Stripe", slotState: "checkout_pending", devices: 1, mrr: 9.8, scheduleDate: "2027-01-24", daysUntil: 26, status: "active", refundUntil: "2027-01-07", authorityEpoch: 1 },
];

export const mockTransactions: readonly AdminTransactionView[] = [
  { id: "TX-88214", customer: "Harbor Domains", type: "charge", method: "Stripe · Visa 4242", amount: 98.0, status: "succeeded", date: "2026-12-29", refundEligible: false },
  { id: "TX-88211", customer: "Kestrel Ventures", type: "charge", method: "Stripe · MC 4444", amount: 498.0, status: "succeeded", date: "2026-12-21", refundEligible: true },
  { id: "TX-88205", customer: "Bayside Studio", type: "charge", method: "Stripe · Visa 0002", amount: 9.8, status: "failed", date: "2026-12-28", refundEligible: false },
  { id: "TX-88199", customer: "Northstar Digital", type: "refund", method: "Stripe · Visa 4242", amount: 9.8, status: "succeeded", date: "2026-12-26", refundEligible: false },
  { id: "TX-88193", customer: "Cedar Ridge Names", type: "charge", method: "Stripe · Amex 8431", amount: 98.0, status: "succeeded", date: "2026-12-20", refundEligible: false },
  { id: "TX-88188", customer: "Meridian Assets", type: "charge", method: "Stripe · Visa 4242", amount: 9.8, status: "succeeded", date: "2026-12-24", refundEligible: true },
];

export function mockRetryQueue(locale: Locale): readonly AdminRetryQueueRow[] {
  return [
    { id: "RQ-301", customer: "Bayside Studio", kind: "worker_retry", amount: 9.8, tries: 3, nextAt: "2026-12-30 01:15Z" },
    { id: "RQ-298", customer: "Northstar Digital", kind: "manual_resolution", amount: 9.8, tries: 5, nextAt: rel(locale, "operator", "人工处置") },
    { id: "RQ-294", customer: "Harbor Domains", kind: "dunning", amount: 98.0, tries: 1, nextAt: "2027-01-01 06:00Z" },
  ];
}

export function mockFleetDevices(locale: Locale): readonly AdminFleetDeviceView[] {
  return [
    { id: "D-8841", customer: "Harbor Domains", name: "MacBook Pro 16", os: "macOS", osVersion: "15.2", state: "active", epoch: 4, health: "ok", lastSeen: rel(locale, "1m ago", "1 分钟前") },
    { id: "D-8842", customer: "Harbor Domains", name: "Studio Display Mini", os: "macOS", osVersion: "15.1", state: "standby", epoch: 4, health: "ok", lastSeen: rel(locale, "6m ago", "6 分钟前") },
    { id: "D-8819", customer: "Kestrel Ventures", name: "ThinkPad X1", os: "Windows", osVersion: "11 24H2", state: "active", epoch: 1, health: "ok", lastSeen: rel(locale, "4m ago", "4 分钟前") },
    { id: "D-8794", customer: "Bayside Studio", name: "Workstation Win", os: "Windows", osVersion: "11 23H2", state: "draining", epoch: 3, health: "warn", lastSeen: rel(locale, "47m ago", "47 分钟前") },
    { id: "D-8772", customer: "Cedar Ridge Names", name: "Mac mini M4", os: "macOS", osVersion: "15.2", state: "bootstrapping", epoch: 5, health: "ok", lastSeen: rel(locale, "2m ago", "2 分钟前") },
    { id: "D-8755", customer: "Meridian Assets", name: "Surface Laptop", os: "Windows", osVersion: "11 24H2", state: "waiting_expiry", epoch: 1, health: "stale", lastSeen: rel(locale, "3d ago", "3 天前") },
  ];
}

export function mockInfraServices(locale: Locale): readonly AdminInfraServiceView[] {
  return [
    { id: "public-http", name: "Public HTTP", subtitle: rel(locale, "Sync, license status & desktop OAuth ingress", "同步、许可状态与桌面端 OAuth 入口"), status: "ok", latencyMs: 41, uptimePct: 99.98 },
    { id: "identity-outbox", name: "Identity & Email Outbox", subtitle: rel(locale, "Session auth, verification & encrypted Resend outbox", "会话鉴权、邮箱验证与加密 Resend Outbox"), status: "warn", latencyMs: 186, uptimePct: 99.91 },
    { id: "stripe-worker", name: "Licensing & Stripe Worker", subtitle: rel(locale, "Hosted checkout reconciliation & refund state worker", "托管结账对账与退款状态作业"), status: "ok", latencyMs: 68, uptimePct: 99.97 },
    { id: "openbao-transit", name: "OpenBao Transit Signer", subtitle: rel(locale, "Purpose-isolated signing keys & rotation watcher", "目的隔离签名密钥与轮换监测"), status: "ok", latencyMs: 23, uptimePct: 99.99 },
    { id: "postgres-sync", name: "PostgreSQL Sync Replica", subtitle: rel(locale, "Allowlisted metadata & append-only sync revisions", "白名单元数据与追加式同步版本"), status: "ok", latencyMs: 18, uptimePct: 99.99 },
    { id: "audit-chain", name: "Signed Audit Chain", subtitle: rel(locale, "Hash-chained user / staff / service audit writer", "哈希链式 user / staff / service 审计写入"), status: "ok", latencyMs: 29, uptimePct: 100.0 },
  ];
}

export function mockIncidents(locale: Locale): readonly AdminIncidentView[] {
  return [
    { id: "INC-241", title: rel(locale, "Email outbox retry latency spike", "邮件 Outbox 重试延迟升高"), status: "monitoring", severity: "normal", startedAt: "2026-12-29 21:40Z", scope: "Identity & Email Outbox" },
    { id: "INC-238", title: rel(locale, "Stripe webhook retry backlog drained", "Stripe Webhook 重试积压已清空"), status: "mitigated", severity: "normal", startedAt: "2026-12-28 14:12Z", scope: "Licensing & Stripe Worker" },
    { id: "INC-235", title: rel(locale, "Scheduled OpenBao Transit key verification", "OpenBao Transit 计划密钥校验"), status: "completed", severity: "low", startedAt: "2026-12-24 03:00Z", scope: "OpenBao Transit Signer" },
  ];
}

export function mockQueues(locale: Locale): readonly AdminQueueMetricView[] {
  return [
    { id: "email_outbox", label: rel(locale, "Encrypted email outbox", "加密邮件 Outbox"), depth: 34, capacity: 120 },
    { id: "stripe_webhook", label: rel(locale, "Stripe webhook reconciler", "Stripe Webhook 对账队列"), depth: 12, capacity: 100 },
    { id: "refund_retry", label: rel(locale, "First-purchase refund worker", "首次购买退款作业"), depth: 3, capacity: 40 },
    { id: "audit_signer", label: rel(locale, "Audit hash-chain batch signer", "审计哈希链批量签名"), depth: 8, capacity: 160 },
  ];
}

export const mockSigningPurposes: readonly AdminSigningPurposeView[] = [
  { purpose: "license_authority_token", keyRef: "transit/gd-lic-v4", state: "active", lastRotated: "2026-11-12" },
  { purpose: "device_lease_grant", keyRef: "transit/gd-lease-v3", state: "active", lastRotated: "2026-11-28" },
  { purpose: "execution_evidence_seal", keyRef: "transit/gd-evid-v2", state: "active", lastRotated: "2026-10-30" },
  { purpose: "audit_hash_chain", keyRef: "transit/gd-audit-v3", state: "rotation_pending", lastRotated: "2026-09-19" },
  { purpose: "recovery_manifest_sig", keyRef: "transit/gd-rec-v2", state: "active", lastRotated: "2026-12-01" },
];

export function mockTickets(locale: Locale): readonly AdminTicketView[] {
  return [
    {
      id: "T-4821",
      subject: rel(locale, "First-purchase refund retry_wait status question", "首次购买退款等待重试状态确认"),
      customer: "Bayside Studio",
      purpose: "support_case",
      priority: "high",
      assignee: null,
      status: "open",
      updatedAt: rel(locale, "14m ago", "14 分钟前"),
      messages: [
        {
          id: "MSG-1",
          author: "Bayside Studio",
          role: "customer",
          at: "2026-12-29 21:55Z",
          body: rel(
            locale,
            "Our account shows retry_wait after submitting a first-purchase refund. Can you confirm the slot remains reserved until settled?",
            "账户提交首次购买退款后显示等待重试，想确认结算完成前支付槽位是否持续占用。",
          ),
        },
      ],
    },
    {
      id: "T-4818",
      subject: rel(locale, "Data rights export request", "数据权利导出请求"),
      customer: "Cedar Ridge Names",
      purpose: "data_rights_request",
      priority: "normal",
      assignee: "ops-lin",
      status: "pending",
      updatedAt: rel(locale, "2h ago", "2 小时前"),
      messages: [
        {
          id: "MSG-2",
          author: "Cedar Ridge Names",
          role: "customer",
          at: "2026-12-29 19:10Z",
          body: rel(locale, "Please share confirmation of our allowlisted cloud metadata export.", "请确认我们的云端白名单元数据导出进度。"),
        },
        {
          id: "MSG-3",
          author: "ops-lin",
          role: "staff",
          at: "2026-12-29 19:42Z",
          body: rel(
            locale,
            "Verified under data_rights_request. Server archive job queued without exposing any local credentials.",
            "已按数据权利请求核验，服务端归档任务已排队执行，不涉及任何本地凭据。",
          ),
        },
      ],
    },
    {
      id: "T-4812",
      subject: rel(locale, "Security lock after laptop replacement", "更换笔记本后的安全锁定确认"),
      customer: "Harbor Domains",
      purpose: "security_incident",
      priority: "low",
      assignee: "ops-chen",
      status: "resolved",
      updatedAt: rel(locale, "1d ago", "1 天前"),
      messages: [
        {
          id: "MSG-4",
          author: "Harbor Domains",
          role: "customer",
          at: "2026-12-28 08:20Z",
          body: rel(
            locale,
            "Old MacBook was revoked and entered Security Lock as expected. New device is now active.",
            "旧 MacBook 已按预期吊销并进入安全锁定，新设备已正常激活。",
          ),
        },
      ],
    },
  ];
}

export const mockAuditEvents: readonly AdminAuditEventView[] = [
  { id: "AUD-9041", timestamp: "2026-12-29 22:08:14Z", kind: "staff", actor: "ops-lin", action: "admin.device.force_revoke", purposeRef: "security_incident", target: "D-8794", keyTransitionId: "KT-2026-12-03", prevDigest: "sha256:9f31c0a2…", digest: "sha256:4a8b7d11…", sensitive: true },
  { id: "AUD-9040", timestamp: "2026-12-29 21:54:02Z", kind: "service", actor: "refund-worker", action: "licensing.refund.retry_scheduled", purposeRef: null, target: "LIC-4408", keyTransitionId: "KT-2026-12-03", prevDigest: "sha256:2d14be08…", digest: "sha256:9f31c0a2…", sensitive: false },
  { id: "AUD-9039", timestamp: "2026-12-29 21:31:45Z", kind: "user", actor: "C-10428", action: "account.session.rotated", purposeRef: null, target: "S-9012", keyTransitionId: "KT-2026-12-03", prevDigest: "sha256:77c0aa12…", digest: "sha256:2d14be08…", sensitive: false },
  { id: "AUD-9038", timestamp: "2026-12-29 20:18:22Z", kind: "staff", actor: "ops-chen", action: "licensing.refund.manual_review", purposeRef: "support_case", target: "TX-88205", keyTransitionId: "KT-2026-12-03", prevDigest: "sha256:1c55de90…", digest: "sha256:77c0aa12…", sensitive: true },
  { id: "AUD-9037", timestamp: "2026-12-29 18:04:11Z", kind: "service", actor: "openbao-watcher", action: "audit.key.rotation_notice", purposeRef: null, target: "transit/gd-audit-v3", keyTransitionId: "KT-2026-12-03", prevDigest: "sha256:e004f81a…", digest: "sha256:1c55de90…", sensitive: true },
];

export function mockFlags(locale: Locale): readonly AdminFlagView[] {
  return [
    { key: "email_outbox_delivery", section: "control_plane", title: rel(locale, "Email outbox delivery", "邮件 Outbox 投递"), description: rel(locale, "Controls transactional verification and password-reset dispatch through the encrypted outbox.", "控制通过加密 Outbox 派发邮箱验证与密码重置邮件。"), rolloutPct: 100, enabled: true },
    { key: "stripe_webhook_worker", section: "control_plane", title: rel(locale, "Stripe webhook worker", "Stripe Webhook 作业"), description: rel(locale, "Reconciles hosted checkout, cancellation, and refund webhook notifications.", "对账托管结账、取消续订与退款 Webhook 通知。"), rolloutPct: 100, enabled: true },
    { key: "sync_replica_compaction", section: "replication", title: rel(locale, "Sync replica compaction", "同步副本压缩"), description: rel(locale, "Compacts allowlisted metadata snapshots while keeping execution evidence append-only.", "压缩白名单元数据快照，并保持执行证据追加只读。"), rolloutPct: 60, enabled: true },
    { key: "audit_chain_verification", section: "replication", title: rel(locale, "Audit chain verification", "审计哈希链校验"), description: rel(locale, "Runs scheduled OpenBao Transit hash-chain integrity verification jobs.", "执行定时 OpenBao Transit 哈希链完整性校验任务。"), rolloutPct: 100, enabled: true },
  ];
}

export function mockAnnouncements(locale: Locale): readonly AdminAnnouncementView[] {
  return [
    {
      id: "ANN-0043",
      title: rel(locale, "Scheduled control-plane maintenance window", "控制面计划维护窗口通知"),
      body: rel(
        locale,
        "Cloud sync ingestion will pause briefly on 2027-01-05 03:00Z while the PostgreSQL sync replica applies routine maintenance. Authorized desktop apps continue committing locally.",
        "2027-01-05 03:00Z 期间 PostgreSQL 同步副本将进行例行维护，云端同步接收短时暂停。已授权桌面客户端继续提交本地业务并排队等待恢复。",
      ),
      audience: "all",
      audienceCount: 2847,
      status: "scheduled",
      dateLabel: "2027-01-05",
      readRatePct: null,
    },
    {
      id: "ANN-0042",
      title: rel(locale, "Pre-release installer signing status", "预发布安装包签名状态说明"),
      body: rel(
        locale,
        "macOS and Windows signed installers remain gated pending release qualification. Account Web and Cloud licensing remain open for staging verification.",
        "macOS 与 Windows 签名安装包仍处于发行资格化门禁中；Account Web 与 Cloud 许可链路维持预发布验证开放。",
      ),
      audience: "active",
      audienceCount: 2413,
      status: "published",
      dateLabel: "2026-12-22",
      readRatePct: 78,
    },
    {
      id: "ANN-0041",
      title: rel(locale, "10-year fixed term renewal reminder clarity", "10 年固定期到期提醒说明"),
      body: rel(
        locale,
        "10-year fixed licenses do not auto-renew and are not perpetual. Reminder notices appear inside Account Web before term end.",
        "10 年固定期许可不自动续费且非永久许可，到期前将在 Account Web 内显示提醒。",
      ),
      audience: "ten_year",
      audienceCount: 213,
      status: "draft",
      dateLabel: rel(locale, "draft", "草稿"),
      readRatePct: null,
    },
  ];
}
