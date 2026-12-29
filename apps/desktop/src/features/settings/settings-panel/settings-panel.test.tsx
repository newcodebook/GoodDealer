import { connectionSettingsViewModelSchema, parseSettingsRead, projectConnectionSettings, syncSettingsViewModelSchema } from "@gooddealer/client-core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SettingsPanel, StorageRepairDialog } from "./settings-panel";
import { canHandoffTo, connectionStatus, type DeviceRuntimeView } from "./settings-contract";

const sync = syncSettingsViewModelSchema.parse({
  schemaVersion: 1, kind: "sync_settings", businessSynchronization: "mandatory", pullRefreshCadence: "every_5_minutes", conflictResolution: "manual_review",
});
const meta = { provider: "Spaceship", accountAlias: "main", remoteAccountId: null, category: "registrar", method: "oauth" } as const;
const activeConnections = connectionSettingsViewModelSchema.parse({
  schemaVersion: 1,
  surface: "active",
  groups: [{ category: "registrar", connections: [
    { ...meta, view: "active", providerConnectionId: "c1", summary: "812 域名", credentialHealth: "healthy", quotaSummary: null, lastCheckedAt: null, admission: { actionAvailability: "available", action: "manage" } },
    { ...meta, view: "active", providerConnectionId: "c2", provider: "Dynadot", summary: "69 域名", credentialHealth: "action_required", quotaSummary: null, lastCheckedAt: null, admission: { actionAvailability: "available", action: "reauthorize" } },
  ] }],
});
const standbyConnections = connectionSettingsViewModelSchema.parse({
  schemaVersion: 1,
  surface: "standby",
  groups: [{ category: "registrar", connections: [
    { ...meta, view: "standby", providerConnectionId: "c1", summary: "812 域名", candidateState: "configured_candidate", admission: { actionAvailability: "unavailable" } },
  ] }],
});
const devices: DeviceRuntimeView = {
  leaseEpoch: 42,
  devices: [
    { id: "mac", name: "MacBook Pro", self: true, state: "active", lastSeenLabel: "现在" },
    { id: "mini", name: "Mac mini", self: false, state: "standby", lastSeenLabel: "08:30" },
    { id: "air", name: "MacBook Air", self: false, state: "standby", lastSeenLabel: "06-12" },
  ],
  handoffTargetIds: ["mini"],
};
const about = { version: "0.9.0", dataDirectory: "~/GoodDealer", revisionBase: 8241, storageIntegrity: null };
const noop = () => undefined;

describe("Settings panel", () => {
  it("opens on General with 3 clean tabs when optional sections are unavailable and embeds sync policy in Devices & sync", () => {
    const html = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" devices={null} dataBackup={<div>BACKUP_CARD</div>} onHandoff={noop} license="unavailable" sync={null} about={about} />,
    );
    expect(html).not.toContain(">连接<");
    expect(html).not.toContain(">许可<");
    expect(html).not.toContain(">同步偏好<");
    expect(html).toContain(">通用<");
    expect(html).toContain(">设备与同步<");
    expect(html).toContain(">关于<");
    expect(html).toContain("BACKUP_CARD");

    const devicesHtml = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" initialSection="devices" devices={null} onHandoff={noop} license="unavailable" sync={null} about={about} />,
    );
    expect(devicesHtml).toContain("总是人工裁决");
    expect(devicesHtml).toContain("强制启用 GoodDealer Cloud 异步复制");
  });

  it("offers a handoff only to standby devices the Host admits", () => {
    const html = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" initialSection="devices" connections={activeConnections} devices={devices} onHandoff={noop} license={null} sync={sync} about={about} />,
    );
    expect(html.match(/>移交执行权</gu)).toHaveLength(1);
    expect(html).toContain("Epoch 42");
    expect(html).not.toContain("Sunset");
  });

  it("maps connection admission to exactly one action per row", () => {
    const html = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" initialSection="connections" connections={activeConnections} onConnectionAction={noop} devices={devices} license={null} sync={sync} about={about} />,
    );
    expect(html).toContain(">管理<");
    expect(html).toContain(">重新授权<");
    expect(html).toContain("需重新授权");
  });

  it("never claims a verified connection or offers actions on Standby", () => {
    const html = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" initialSection="connections" connections={standbyConnections} onConnectionAction={noop} devices={devices} license={null} sync={sync} about={about} />,
    );
    expect(html).toContain("曾配置候选");
    expect(html).toContain("未验证，切换为 Active 后才能检查");
    expect(html).not.toContain(">已连接<");
    expect(html).not.toMatch(/class="gd-btn[^"]*"[^>]*>(管理|重新授权|连接)</u);
  });

  it("reports mandatory synchronization without a way to turn it off", () => {
    const html = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" initialSection="sync" connections={activeConnections} devices={devices} license={null} sync={sync} about={about} />,
    );
    expect(html).toMatch(/<input type="checkbox" role="switch" disabled="" checked=""\/>/u);
    expect(html).not.toContain(">仅手动<");
  });
});

describe("Settings contract", () => {
  it("fails closed on handoff targets that are not admitted standby devices", () => {
    expect(canHandoffTo(devices, "mini")).toBe(true);
    expect(canHandoffTo(devices, "air")).toBe(false);
    expect(canHandoffTo(devices, "mac")).toBe(false);
    expect(canHandoffTo(devices, "ghost")).toBe(false);
    const draining: DeviceRuntimeView = { ...devices, devices: devices.devices.map((device) => device.id === "mac" ? { ...device, state: "draining" } : device) };
    expect(canHandoffTo(draining, "mini")).toBe(false);
  });

  it("keeps Standby connection status unverified", () => {
    const [connection] = standbyConnections.groups[0]?.connections ?? [];
    expect(connection === undefined ? null : connectionStatus(connection)).toEqual({ tone: "neutral", copyKey: "configuredCandidate" });
  });
});

describe("Settings from the Host projection", () => {
  const connections = projectConnectionSettings(parseSettingsRead({
    schemaVersion: 2, kind: "settings", readGeneration: 1, storageIntegrity: { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 },
    freshness: { source: "active_local", readOnlyReason: null, serverRevision: 7, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
    connections: [{
      providerKind: "cloudflare", connectionLabel: "Cloudflare 主账号", lifecycleStatus: "active", validationStatus: "valid",
      credentialUseState: "active", lastValidatedAt: "2026-01-02T03:04:05Z",
      roles: [{ role: "dns", availability: "unavailable", unavailableReason: "qualification_pending" }],
    }],
  }), () => "能力资格认证前不可用，暂不能执行任何操作");
  const render = (initialSection: "connections" | "devices" | "license" | "sync" | "about") => renderToStaticMarkup(
    <SettingsPanel
      locale="zh-CN"
      initialSection={initialSection}
      connections={connections}
      devices={null}
      license="unavailable"
      sync={null}
      about={{ version: null, dataDirectory: null, revisionBase: 7, storageIntegrity: null }}
    />,
  );

  it("shows connections with unqualified capabilities and no connection controls", () => {
    const html = render("connections");
    expect(html).toContain("Cloudflare 主账号");
    expect(html).toContain("能力资格认证前不可用");
    // The action slot stays empty: connect, reauthorize and manage need Host capabilities not composed yet.
    expect(html).toContain('<span class="settings-conn-action"></span>');
    for (const control of ["重新授权", "新增账户连接", "重新运行接入向导", "浏览器 Profile"]) expect(html).not.toContain(control);
    // An old validation keeps its date instead of reading as a time today.
    expect(html).toMatch(/01[/-]0[12]/u);
  });

  it("lists each connection under each role it declares, unavailable, with checked API method tags", () => {
    const multi = projectConnectionSettings(parseSettingsRead({
      schemaVersion: 2, kind: "settings", readGeneration: 1, storageIntegrity: { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 },
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 7, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      connections: [
        {
          providerKind: "cloudflare", connectionLabel: "CF", lifecycleStatus: "active", validationStatus: "valid",
          credentialUseState: "active", lastValidatedAt: null,
          roles: [{ role: "dns", availability: "unavailable", unavailableReason: "qualification_pending" }],
        },
        {
          providerKind: "spaceship", connectionLabel: "SellerHub", lifecycleStatus: "active", validationStatus: "valid",
          credentialUseState: "active", lastValidatedAt: null,
          roles: [
            { role: "registrar", availability: "unavailable", unavailableReason: "qualification_pending" },
            { role: "marketplace", availability: "unavailable", unavailableReason: "qualification_pending" },
          ],
        },
      ],
    }), () => "能力资格认证前不可用");
    const groups = Object.fromEntries(multi.groups.map((group) => [group.category, group.connections.map((connection) => [connection.provider, connection.method])]));
    expect(groups).toEqual({ registrar: [["Spaceship", "api"]], dns: [["Cloudflare", "api"]], marketplace: [["Spaceship", "api"]], acquisition: [] });
    for (const locale of ["zh-CN", "en-US"] as const) {
      const html = renderToStaticMarkup(
        <SettingsPanel locale={locale} initialSection="connections" connections={multi} devices={null} license="unavailable" sync={null} about={{ version: null, dataDirectory: null, revisionBase: 7, storageIntegrity: null }} />,
      );
      expect(html.match(/>Spaceship</gu)).toHaveLength(2);
      expect(html.match(/>API</gu)).toHaveLength(3);
      expect(html).not.toContain(">OAuth<");
      expect(html.match(/<span class="settings-conn-action"><\/span>/gu)).toHaveLength(3);
      // The acquisition role is listed even with no connection, so its absence is never silent.
      expect(html).toContain(locale === "zh-CN" ? "获取平台" : "Acquisition platform");
    }
    const roleless = projectConnectionSettings(parseSettingsRead({
      schemaVersion: 2, kind: "settings", readGeneration: 1,
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      storageIntegrity: { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 },
      connections: [{
        providerKind: "porkbun", connectionLabel: "Porkbun main", lifecycleStatus: "active", validationStatus: "unknown",
        credentialUseState: "inactive", lastValidatedAt: null, roles: [],
      }],
    }), () => "无可用能力");
    for (const locale of ["zh-CN", "en-US"] as const) {
      const html = renderToStaticMarkup(
        <SettingsPanel locale={locale} initialSection="connections" connections={roleless} devices={null} license="unavailable" sync={null} about={{ version: null, dataDirectory: null, revisionBase: 7, storageIntegrity: null }} />,
      );
      // A connection with no declared role is listed under its own heading, never dropped.
      expect(html).toContain(locale === "zh-CN" ? "未声明角色" : "No declared role");
      expect(html).toContain("Porkbun main");
      expect(html).not.toMatch(/<span class="settings-conn-action"><button/u);
    }
  });

  it("says each section without a Host source is unavailable instead of inventing values", () => {
    expect(render("devices")).toContain("设备信息暂不可用");
    expect(render("devices")).not.toContain("移交执行权<");
    expect(render("license")).toContain("订阅与许可信息暂不可用。");
    const sync = render("sync");
    expect(sync).toContain("总是人工裁决");
    expect(sync).not.toContain("每 5 分钟");
    const about = render("about");
    expect(about).toContain("暂不可用");
    expect(about).toContain(">7<");
  });

  it("reports stored rows other reads reject, says which read each affects, and when repair is unavailable", () => {
    const panel = (storageIntegrity: Parameters<typeof SettingsPanel>[0]["about"]["storageIntegrity"], locale: "zh-CN" | "en-US" = "zh-CN") => renderToStaticMarkup(
      <SettingsPanel locale={locale} initialSection="about" connections={connections} devices={null} license="unavailable" sync={null} about={{ version: null, dataDirectory: null, revisionBase: null, storageIntegrity }} />,
    );
    const clean = { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 };
    expect(panel(clean)).toContain("没有被读取拒绝的数据");
    expect(panel(clean)).not.toContain("修复需要");
    expect(panel(null)).toMatch(/本地数据完整性<\/dt><dd class="gd-key-value--muted">暂不可用/u);

    const html = panel({ ...clean, invalidRegistrarObservations: 1200, malformedOutboxRows: 1 });
    expect(html).toContain("gd-key-value--danger");
    expect(html).toContain("1,200 条注册商观察的名称无效：续费读取变慢");
    expect(html).toContain("1 条变更记录的时间无效：历史无法读取");
    // Only the classes with rows appear.
    expect(html).not.toContain("到期日期无效");
    expect(html).not.toContain("挂牌观察无效");
    // Without a repair capability (read-only, or no Host command) there is no repair button.
    expect(html).toContain("修复需要本设备上可写的工作区");
    expect(html).not.toContain(">修复</button>");
    expect(panel({ ...clean, rejectedDnsRows: 2, rejectedListings: 3, malformedExpiries: 4 }, "en-US")).toMatch(/4 assets with an invalid expiry date: Domains cannot be read, and renewals may not be.*2 assets with an invalid DNS binding.*3 invalid listing observations/su);
  });

  it("offers a repair per affected category only when the workspace can repair", () => {
    const issues = { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 2, rejectedListings: 0, malformedOutboxRows: 1 };
    const html = renderToStaticMarkup(
      <SettingsPanel locale="zh-CN" initialSection="about" connections={connections} devices={null} license="unavailable" sync={null} about={{ version: null, dataDirectory: null, revisionBase: null, storageIntegrity: issues }} onRepairStoredRows={() => Promise.resolve()} />,
    );
    expect(html.match(/>修复<\/button>/gu)).toHaveLength(2);
    expect(html).not.toContain("修复需要");
  });

  it("names the count and the effect of a repair before it runs, and locks while it runs", () => {
    const dialog = (kind: Parameters<typeof StorageRepairDialog>[0]["kind"], pending = false, count = 3, locale: "zh-CN" | "en-US" = "zh-CN") => renderToStaticMarkup(
      <StorageRepairDialog locale={locale} kind={kind} count={count} pending={pending} onClose={() => undefined} onConfirm={() => undefined} />,
    );
    expect(dialog(null)).toBe("");
    const outbox = dialog("malformedOutboxRows");
    expect(outbox).toContain("3 条变更记录的时间无效");
    expect(outbox).toContain("已同步的历史不会被改写");
    expect(outbox).toContain("只保留原值的摘要");
    expect(outbox).toContain("修复 3 行");
    expect(dialog("rejectedDnsRows")).toContain("被隔离的绑定仍占据该资产的 Zone 绑定");
    expect(dialog("malformedExpiries", false, 4, "en-US")).toMatch(/4 assets with an invalid expiry date.*expiry becomes unknown until the next registrar observation.*Repair 4 rows/su);
    const running = dialog("rejectedListings", true);
    expect(running).toContain("正在修复…");
    expect(running.match(/<button[^>]*disabled=""[^>]*>/gu)?.length).toBe(2);
    // A count that reached 0 elsewhere cannot be confirmed.
    expect(dialog("rejectedListings", false, 0)).toMatch(/<button[^>]*disabled=""[^>]*>修复 0 行/u);
  });
});
