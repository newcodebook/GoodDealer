// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dnsProviderCapabilityDescriptors,
  marketplaceCapabilityDescriptors,
  parseConflictCenterRead,
  parseBatchOperationsRead,
  parseDnsHealthRead,
  parseDomainDetailViewModel,
  parseSettingsRead,
  registrarNameserverCapabilityDescriptors,
  type AssetLibraryViewModel,
  type ProviderConnectionRecord,
  type ProviderConnectionStatusResponse,
  type SyncSnapshotViewModel,
  type WorkflowCapabilitiesCatalog,
  type WorkflowPlanPreview,
  type WorkflowPlanStatusResponse,
} from "@gooddealer/client-core";
import type { Locale } from "@gooddealer/i18n";

import { adjudicateDesktopPresentation } from "./desktop-presentation";
import { Onboarding } from "./onboarding";
import type { AuthoritativeWorkspacePorts, AuthoritativeWorkspacePublication } from "./workspace-publication";
import { WorkspaceView } from "./workspace-view";

// Every write entry in the composed workspace is handed its write only when the adjudicated
// presentation is writable (`readOnly === null`, i.e. Active with workspace:mutate). The data in
// these fixtures always admits the write (the detail can edit, the conflict has an available
// admission, the Zone is observed), so the presentation gate is the only thing that can hide it.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BusinessStatus = AuthoritativeWorkspacePublication["status"];

const generation = 4;
const hash = "c".repeat(64);
const freshness = { source: "active_local", readOnlyReason: null, serverRevision: 8, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true } as const;
const portfolio: AssetLibraryViewModel = {
  schemaVersion: 3, kind: "asset_library", readGeneration: generation, freshness,
  totalRows: 1, totalValue: null, expiringWithin60Days: 0, conflictCount: 1, listingCount: 0,
  window: { startIndex: 0, size: 25, rows: [{
    id: "vault.io", domain: "vault.io", tags: [], registrar: null, lifecycleStatus: "active", syncStatus: "conflicted",
    targetPrice: { currency: "USD", amount: "4500" }, expiresOn: "2027-09-01", expiring: false, assetVersion: 2, registeredOn: null, listing: null,
  }] },
};
const conflicts = parseConflictCenterRead({
  schemaVersion: 2, kind: "conflict_center", readGeneration: generation, candidateSetVersion: 8,
  freshness: { source: "active_local", serverRevision: 8, observedAt: "2026-09-20T00:00:00Z" },
  conflicts: [{
    candidateId: "c1", candidateKind: "field_conflict", entityDisplay: "vault.io", fieldPath: "targetPrice", group: "price", risk: "normal",
    localValue: { currency: "USD", amount: "4500" }, remoteValue: { currency: "USD", amount: "4200" },
    comparisonServerRevision: 8, currentValueHash: hash, status: "pending",
    resolutionAdmission: { state: "available", candidateId: "c1", expectedRevision: 8, expectedCandidateVersion: 1, expectedCurrentValueHash: hash, choices: ["keep_local", "accept_remote"] },
  }],
});
const sync: SyncSnapshotViewModel = {
  schemaVersion: 1, source: "active_local", readGeneration: generation, transport: "reachable", blockedReason: null,
  activity: "idle", pendingMutationCount: 0, openConflictCount: 1, rejectedMutationCount: 0, recoveryRequired: false,
  appliedThroughServerRevision: 8, lastReplicationActivityAt: null, transportObservedAt: "2026-09-20T00:00:00Z",
};

const defaultProviderStatus: ProviderConnectionStatusResponse = {
  schemaVersion: 2,
  laneState: "ready",
  connections: [],
  lastOperation: null,
  captureSupported: true,
  readGeneration: generation,
};

const defaultWorkflowCapabilities: WorkflowCapabilitiesCatalog = {
  schemaVersion: 2,
  marketplaces: [...marketplaceCapabilityDescriptors],
  dnsProviders: [...dnsProviderCapabilityDescriptors],
  registrarNameservers: [...registrarNameserverCapabilityDescriptors],
};

const defaultWorkflowStatus: WorkflowPlanStatusResponse = {
  schemaVersion: 2,
  plans: [],
  openManualTasks: [],
  readGeneration: generation,
};

const settingsRead = parseSettingsRead({
  schemaVersion: 2, kind: "settings", readGeneration: generation, freshness,
  connections: [{ providerKind: "cloudflare", connectionLabel: "Cloudflare", lifecycleStatus: "active", validationStatus: "valid", credentialUseState: "active", lastValidatedAt: null, roles: [{ role: "dns", availability: "unavailable", unavailableReason: "qualification_pending" }] }],
  storageIntegrity: { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 },
});

function ports(
  readProviderStatus: () => Promise<ProviderConnectionStatusResponse> = async () => defaultProviderStatus,
): AuthoritativeWorkspacePorts {
  const detail = parseDomainDetailViewModel({
    schemaVersion: 3, kind: "domain_detail", readGeneration: generation, freshness, state: "conflict",
    asset: {
      id: "vault.io", domain: "vault.io", tags: [], registrar: null, lifecycleStatus: "active", syncStatus: "conflicted",
      targetPrice: { currency: "USD", amount: "4500" }, expiresOn: "2027-09-01", expiring: false, assetVersion: 2, registeredOn: null, listing: null,
      acquiredOn: null, acquisitionCost: null, autoRenew: null, registrarLock: null, note: null, portfolioId: null,
    },
    conflictFields: ["BIN"],
    marketListings: [],
  });
  const observation = { providerKind: "cloudflare", observedAt: "2026-09-20T00:00:00Z", availability: "available", evidenceStatus: "confirmed", zoneLabel: "vault.io", zoneStatus: "active", authoritativeNameservers: ["ada.ns.cloudflare.com"], dnssecStatus: "unknown", recordCounts: { a: 1, aaaa: 0, cname: 0, txt: 0, other: 0 } };
  return {
    portfolio: { loadDomainDetail: vi.fn(async () => detail) },
    dns: { loadDnsHealth: vi.fn(async () => parseDnsHealthRead({
      schemaVersion: 1, kind: "dns_health", readGeneration: generation, freshness,
      totalRows: 1, assetCount: 1, observedCount: 1, warningCount: 0, delegationIssueCount: 0,
      window: { startIndex: 0, size: 50, rows: [{ entityId: "vault.io", bindable: true, zoneCandidates: [{ providerKind: "cloudflare", connectionLabel: "Cloudflare", action: "bind", requiresConfirmation: false }], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation }] },
    })) },
    business: { bindDomainAssetProvider: vi.fn() },
    settings: { loadSettings: vi.fn(async () => settingsRead) },
    batches: { loadBatchOperations: vi.fn(async () => parseBatchOperationsRead({
      schemaVersion: 1, kind: "batch_operations", readGeneration: generation, freshness,
      totalRows: 0, window: { startIndex: 0, size: 200, rows: [] },
    })) },
    providerConnections: {
      status: vi.fn(readProviderStatus),
      connect: vi.fn(),
      rotate: vi.fn(),
      refresh: vi.fn(),
      revoke: vi.fn(),
      observeDomain: vi.fn(),
    },
    workflows: {
      readCapabilities: vi.fn(async () => defaultWorkflowCapabilities),
      previewPlan: vi.fn(),
      approvePlan: vi.fn(),
      readStatus: vi.fn(async () => defaultWorkflowStatus),
      cancelPlan: vi.fn(),
      recheckManualTask: vi.fn(),
    },
  } as unknown as AuthoritativeWorkspacePorts;
}

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(state: BusinessStatus["state"], capabilities: BusinessStatus["capabilities"], workspacePorts: AuthoritativeWorkspacePorts = ports(), onRunOnboarding = vi.fn(), readGeneration = generation, locale: Locale = "en-US") {
  const publication: AuthoritativeWorkspacePublication = {
    status: { schemaVersion: 2, state, capabilities, readGeneration } as BusinessStatus,
    portfolio, conflicts, sync,
  };
  const presentation = adjudicateDesktopPresentation(false, publication, "authenticated");
  if (presentation.view !== "workspace") throw new Error("expected a workspace");
  await act(async () => {
    root.render(
      <WorkspaceView locale={locale} presentation={presentation} ports={workspacePorts} windowFrame={{ platform: "linux", framed: false }}
        onPublication={vi.fn()} onRefresh={vi.fn()} onLocaleChange={vi.fn()} onRunOnboarding={onRunOnboarding} />,
    );
  });
}

const buttons = () => [...container.querySelectorAll("button")].map((button) => button.textContent?.trim() ?? "");

async function clickButton(name: string) {
  const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name);
  if (button === undefined) throw new Error(`button not found: ${name}`);
  await act(async () => { button.click(); });
}

async function openDetail() {
  const row = [...container.querySelectorAll("tr")].find((candidate) => candidate.textContent?.includes("vault.io"));
  if (row === undefined) throw new Error("asset row not found");
  await act(async () => { row.click(); });
  for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
}

describe("write entries follow the presentation gate", () => {
  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("composes the V2 batch workflow workbench with the %s %j write gate", async (state, capabilities, writable) => {
    const workspacePorts = ports();
    await render(state, [...capabilities], workspacePorts);
    await clickButton("Batch operations");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(workspacePorts.workflows.readCapabilities).toHaveBeenCalled();
    expect(container.querySelector(".wf-workbench textarea") !== null).toBe(true);
    const previewBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Preview workflow DAG"));
    expect(previewBtn?.disabled).toBe(!writable);
    expect(workspacePorts.workflows.previewPlan).not.toHaveBeenCalled();
    expect(workspacePorts.workflows.approvePlan).not.toHaveBeenCalled();
  });

  it("names a batch plan in the current language, also after the language changes", async () => {
    const workspacePorts: AuthoritativeWorkspacePorts = {
      ...ports(),
      batches: { loadBatchOperations: vi.fn(async () => parseBatchOperationsRead({
        schemaVersion: 1, kind: "batch_operations", readGeneration: generation, freshness, totalRows: 1,
        window: { startIndex: 0, size: 200, rows: [{
          title: "switch_dns_provider (2 domains)", operationKind: "switch_dns_provider", planPhase: "awaiting_approval", operationPhase: null,
          riskLevel: "high", itemCount: 8, targetCount: 2, createdAt: "2026-09-20T00:00:00Z", completedAt: null, providerKinds: ["cloudflare"],
          planned: { automatic: 8, manual: 0, unsupported: 0, conflict: 0, excluded: 0, highRisk: 8 }, results: null,
        }] },
      })) },
    };
    const settle = async () => { for (let index = 0; index < 4; index += 1) await act(async () => { await Promise.resolve(); }); };
    await render("active", ["local:read", "workspace:mutate"], workspacePorts);
    await clickButton("Batch operations");
    await settle();
    expect(container.querySelector(".batch-list")?.textContent).toContain("Switch DNS provider · 2 domains");

    await render("active", ["local:read", "workspace:mutate"], workspacePorts, vi.fn(), generation, "zh-CN");
    await settle();
    const list = container.querySelector(".batch-list")?.textContent;
    expect(list).toContain("批量切换 DNS 服务商 · 2 个域名");
    expect(list).not.toContain("switch_dns_provider");
  });

  it("removes self naming immediately when Host demotes Active while settings reads remain stale", async () => {
    const directory = { schemaVersion: 1 as const, listRevision: 1, devices: [{ deviceId: "self", displayName: "Desk", platform: "macos" as const, status: "bound" as const, role: "active" as const, currentDevice: true, lastSeenAt: null }] };
    const workspacePorts = { ...ports(), devices: { read: vi.fn(async () => directory), reportSelf: vi.fn(async () => directory) } };
    await render("active", ["local:read", "workspace:mutate"], workspacePorts);
    await clickButton("Settings");
    await clickButton("Devices & sync");
    expect(container.querySelector('input[name="displayName"]')).not.toBeNull();
    await render("standby_read_only", ["local:read"], workspacePorts, vi.fn(), generation + 1);
    expect(container.querySelector('input[name="displayName"]')).toBeNull();
    expect(workspacePorts.devices.read).toHaveBeenCalledTimes(1);
    expect(workspacePorts.devices.reportSelf).not.toHaveBeenCalled();
  });

  it("keeps an unsaved device name when ordinary synchronization advances the business generation", async () => {
    const directory = { schemaVersion: 1 as const, listRevision: 1, devices: [{ deviceId: "self", displayName: "Desk", platform: "macos" as const, status: "bound" as const, role: "active" as const, currentDevice: true, lastSeenAt: null }] };
    const workspacePorts = { ...ports(), devices: { read: vi.fn(async () => directory), reportSelf: vi.fn(async () => directory) } };
    await render("active", ["local:read", "workspace:mutate"], workspacePorts);
    await clickButton("Settings");
    await clickButton("Devices & sync");
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('input[name="displayName"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Unsaved name");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render("active", ["local:read", "workspace:mutate"], workspacePorts, vi.fn(), generation + 1);
    expect(container.querySelector<HTMLInputElement>('input[name="displayName"]')?.value).toBe("Unsaved name");
    expect(workspacePorts.devices.read).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("offers the detail price edit and conflict resolution for %s %j only when writable", async (state, capabilities, writable) => {
    await render(state, [...capabilities]);
    await openDetail();
    // The detail rendered from the Host read in every state, so a missing edit is the gate.
    expect(container.textContent).toContain("Open Conflict Center");
    expect(buttons().includes("Edit price")).toBe(writable);

    await clickButton("Open Conflict Center");
    expect(container.textContent).toContain("4,200.00");
    expect(buttons().includes("Keep local")).toBe(writable);
    expect(buttons().includes("Accept platform")).toBe(writable);
  });

  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("offers Bind Zone and Switch DNS for %s %j only when writable", async (state, capabilities, writable) => {
    await render(state, [...capabilities]);
    expect(buttons().some((label) => label.startsWith("Switch DNS"))).toBe(writable);
    if (writable) {
      const rowCheckbox = container.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!;
      await act(async () => { rowCheckbox.click(); });
      const switchToolbarBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Switch DNS"),
      )!;
      expect(switchToolbarBtn.disabled).toBe(false);
      await act(async () => { switchToolbarBtn.click(); });
      for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
      expect(container.querySelector<HTMLSelectElement>(".wf-workbench select")?.value).toBe("switch_dns_provider");
      expect(container.querySelector<HTMLTextAreaElement>(".wf-workbench textarea")?.value).toContain("vault.io");
    }

    await clickButton("DNS Verification");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("vault.io");
    expect(buttons().includes("Bind Zone")).toBe(writable);
    expect(buttons().includes("Switch DNS")).toBe(writable);
    if (writable) {
      await clickButton("Switch DNS");
      for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
      expect(document.body.textContent).toContain("Switch DNS provider · vault.io");
    }
  });

  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("platforms shows unified provider connections, account controls, and setup again only when writable for %s %j", async (state, capabilities, writable) => {
    const activeConnection: ProviderConnectionRecord = {
      connectionId: "11111111-1111-4111-8111-111111111111",
      connectionIncarnationId: "22222222-2222-4222-8222-222222222222",
      platform: "cloudflare",
      displayLabel: "Main Cloudflare",
      roles: ["dns", "registrar"],
      grantedCapabilities: ["dns.zone.read", "dns.record.write"],
      credentialGeneration: 2,
      credentialUseState: "active",
      lifecycleStatus: "active",
      validationStatus: "valid",
      accountFingerprint: "a".repeat(64),
      credentialProof: "A".repeat(32),
      lastValidatedAt: "2026-12-01T00:00:00Z",
      activeCredentialChangedAt: "2026-12-01T00:00:00Z",
      purgedAt: null,
    };
    const onRunOnboarding = vi.fn();
    await render(
      state,
      [...capabilities],
      ports(async () => ({ ...defaultProviderStatus, connections: [activeConnection] })),
      onRunOnboarding,
    );
    await clickButton("Platforms");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Main Cloudflare");
    expect(container.textContent).toContain("v2");
    expect(buttons().includes("Connect")).toBe(writable);
    expect(buttons().includes("Rotate / Upgrade Credential")).toBe(writable);
    expect(buttons().includes("Refresh scans")).toBe(writable);
    expect(buttons().includes("Run setup again")).toBe(writable);
    if (writable) {
      await clickButton("Run setup again");
      expect(onRunOnboarding).toHaveBeenCalledOnce();
    }
  });

  it("platforms reports an unreadable V2 provider status cleanly without inventing accounts", async () => {
    await render(
      "active",
      ["local:read", "workspace:mutate"],
      ports(async () => { throw new TypeError("invalid provider status"); }),
    );
    await clickButton("Platforms");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Platform operation did not complete.");
  });

  it("settings omits unused tabs and opens on General with Interface & preferences", async () => {
    await render("active", ["local:read"], ports());
    await clickButton("Settings");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    for (const hidden of ["Platform connections", "Connections", "License", "Sync preferences"]) {
      expect(buttons().includes(hidden)).toBe(false);
    }
    expect(container.textContent).toContain("General");
    expect(container.textContent).toContain("Devices & sync");
    expect(container.textContent).toContain("About");
    expect(container.textContent).toContain("Interface & preferences");
    expect(container.textContent).not.toContain("Cloudflare");
  });

  // Onboarding is offered only to a writable workspace, but its Cloudflare card is gated on its own:
  // a publication that stops being writable while the step is open takes the action away.
  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("offers the onboarding Cloudflare connect for %s %j only when writable and captureSupported", async (state, capabilities, writable) => {
    for (const captureSupported of [true, false]) {
      const workspacePorts = ports(async () => ({
        ...defaultProviderStatus,
        captureSupported,
      }));
      const publication: AuthoritativeWorkspacePublication = {
        status: { schemaVersion: 2, state, capabilities: [...capabilities], readGeneration: generation } as BusinessStatus,
        portfolio: { ...portfolio, totalRows: 0, window: { ...portfolio.window, rows: [] } }, conflicts, sync,
      };
      await act(async () => {
        root.render(
          <Onboarding locale="en-US" windowFrame={{ platform: "linux", framed: false }} lease={{ schemaVersion: 1, deviceId: "device-01HZX", leaseEpoch: 3 }}
            publication={publication} ports={workspacePorts} onPublication={vi.fn()} onFinish={vi.fn()} />,
        );
      });
      await clickButton("Get started");
      await clickButton("Continue");
      for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
      const cards = [...container.querySelectorAll("button")].filter((candidate) => candidate.textContent?.includes("Cloudflare"));
      expect(cards).toHaveLength(1);
      const card = cards[0];
      expect(card?.disabled).toBe(!(writable && captureSupported));
      await act(async () => { card?.click(); });
      if (writable && captureSupported) {
        expect(document.body.textContent).toContain("Prepare to connect Cloudflare");
        const submitBtn = [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === "Open secure credential prompt");
        await act(async () => { submitBtn?.click(); });
        for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
        expect(workspacePorts.providerConnections.connect).toHaveBeenCalledWith({ platform: "cloudflare", displayLabel: "Cloudflare" });
      } else {
        expect(workspacePorts.providerConnections.connect).not.toHaveBeenCalled();
      }
      act(() => root.render(<></>));
    }
  });

  it("places portable backup under Settings and keeps DNS Verification clean when writable", async () => {
    const onOpenBackup = vi.fn();
    const workspacePorts = ports();
    const pub: AuthoritativeWorkspacePublication = {
      status: { schemaVersion: 2, state: "active", capabilities: ["local:read", "workspace:mutate"], readGeneration: generation } as BusinessStatus,
      portfolio, conflicts, sync,
    };
    const presentation = adjudicateDesktopPresentation(false, pub, "authenticated");
    if (presentation.view !== "workspace") throw new Error("expected workspace");

    await act(async () => {
      root.render(
        <WorkspaceView locale="en-US" presentation={presentation} ports={workspacePorts} windowFrame={{ platform: "linux", framed: false }}
          onPublication={vi.fn()} onRefresh={vi.fn()} onLocaleChange={vi.fn()} onOpenBackup={onOpenBackup} />,
      );
    });
    await clickButton("Settings");
    for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
    expect(buttons().includes("Portable business backup")).toBe(true);
    await clickButton("Portable business backup");
    expect(onOpenBackup).toHaveBeenCalledOnce();

    await clickButton("DNS Verification");
    for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("vault.io");
    expect(container.querySelector(".dns-porkbun-tools")).toBeNull();
  });

  it("opens the WorkspaceView command menu with live routes and switches routes on selection", async () => {
    const pub: AuthoritativeWorkspacePublication = {
      status: { schemaVersion: 2, state: "active", capabilities: ["local:read"], readGeneration: generation } as BusinessStatus,
      portfolio, conflicts, sync,
    };
    const presentation = adjudicateDesktopPresentation(false, pub, "authenticated");
    if (presentation.view !== "workspace") throw new Error("expected workspace");

    await act(async () => {
      root.render(
        <WorkspaceView locale="en-US" presentation={presentation} ports={ports()} windowFrame={{ platform: "linux", framed: false }}
          onPublication={vi.fn()} onRefresh={vi.fn()} onLocaleChange={vi.fn()} />,
      );
    });
    const commandBtn = container.querySelector<HTMLButtonElement>(".gd-desktop-shell-command");
    if (commandBtn === null) throw new Error("missing command trigger");
    await act(async () => { commandBtn.click(); });
    expect(document.body.textContent).toContain("DNS Verification");
    const navTarget = [...document.body.querySelectorAll<HTMLElement>('[role="option"], [role="dialog"] button')]
      .find((node) => node.textContent?.includes("DNS Verification"));
    expect(navTarget).toBeDefined();
    await act(async () => { navTarget!.click(); });
    for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("vault.io");
  });

  it("supports cross-page DomainDetail navigation with originating return breadcrumb, Notes & Tags gating, and dismissable action failure banner", async () => {
    const workspacePorts = ports();
    await render("active", ["local:read", "workspace:mutate"], workspacePorts);
    await clickButton("DNS Verification");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    const domainLink = container.querySelector<HTMLButtonElement>(".gd-inline-link");
    expect(domainLink?.textContent).toBe("vault.io");
    await act(async () => { domainLink!.click(); });
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });

    const backBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("DNS Verification"));
    const crumbBtn = container.querySelector<HTMLButtonElement>(".gd-desktop-shell-crumb--clickable");
    expect(backBtn).toBeDefined();
    expect(crumbBtn?.textContent).toBe("DNS Verification");
    expect(buttons().includes("Edit")).toBe(true);

    // Click breadcrumb back to DNS Verification, then check Conflict Center -> DomainDetail & dismissable banner
    await act(async () => { crumbBtn!.click(); });
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.querySelector(".gd-inline-link")).not.toBeNull();

    // Verify read-only hides Notes & Tags Edit button
    await render("standby_read_only", ["local:read"], workspacePorts);
    await openDetail();
    expect(buttons().includes("Edit")).toBe(false);

    // Verify failed mutation shows dismissable actionFailed banner
    const failingPorts = ports();
    vi.mocked(failingPorts.business.bindDomainAssetProvider!).mockRejectedValue(new Error("bind failed"));
    await render("active", ["local:read", "workspace:mutate"], failingPorts);
    await clickButton("DNS Verification");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    await clickButton("Bind Zone");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("The action did not complete");
    await clickButton("Dismiss");
    expect(container.textContent).not.toContain("The action did not complete");
  });

  it("updates DomainDetail market listing prices when repricing settles and when clicking Done", async () => {
    vi.useFakeTimers();
    try {
      const spaceshipId = "aa000000-0000-4000-8000-000000000011";
      const planId = "aa000000-0000-4000-8000-000000000012";
      const opId = "aa000000-0000-4000-8000-000000000013";
      const itemId = "aa000000-0000-4000-8000-000000000014";
      const stepId = "aa000000-0000-4000-8000-000000000015";
      const planHash = "d".repeat(64);
      let settledPrice = false;
      let currentGen = generation;
      const basePorts = ports();
      vi.mocked(basePorts.portfolio.loadDomainDetail).mockImplementation(async () => parseDomainDetailViewModel({
        schemaVersion: 3,
        kind: "domain_detail",
        readGeneration: currentGen,
        freshness,
        state: "normal",
        asset: {
          id: "vault.io", domain: "vault.io", tags: [], registrar: null, lifecycleStatus: "active", syncStatus: "clean",
          targetPrice: { currency: "USD", amount: "4500" }, expiresOn: "2027-09-01", expiring: false, assetVersion: 2, registeredOn: null,
          listing: {
            marketplaces: ["spaceship"],
            listingStatus: "active",
            askingPrice: { currency: "USD", amount: settledPrice ? "1250" : "1200" },
          },
          acquiredOn: null, acquisitionCost: null, autoRenew: null, registrarLock: null, note: null, portfolioId: null,
        },
        conflictFields: [],
        marketListings: [{
          marketplace: "spaceship",
          connectionId: spaceshipId,
          listingStatus: "active",
          askingPrice: { currency: "USD", amount: settledPrice ? "1250" : "1200" },
          actions: ["change_price"],
        }],
      }));
      const previewResponse: WorkflowPlanPreview = {
        planId,
        planHash,
        intentKind: "reprice_listings",
        operationKind: "reprice_listings",
        primaryPlatform: "spaceship",
        workflowRiskLevel: "low",
        riskLevel: "standard",
        title: "Reprice vault.io",
        expiresAt: "2026-12-30T00:00:00Z",
        requiredCapabilities: ["spaceship:marketplace:write"],
        steps: [{
          stepId,
          itemId,
          dependsOnStepId: null,
          ordinal: 0,
          entityId: "vault.io",
          connectionId: spaceshipId,
          credentialGeneration: 1,
          platform: "spaceship",
          capability: "marketplace.listings.write",
          actionKind: "reprice_listing",
          stepKind: "marketplace_listing_reprice",
          mode: "automatic",
          blockedReason: null,
          manualInstructionSummary: null,
          oldNameservers: [],
          newNameservers: [],
          migratedRecordCount: 0,
          unmigratedRecordCount: 0,
          sourceObservationMissing: false,
          unmigratedRecordTypes: [],
          unmigratedRecordWarning: null,
        }],
      };
      vi.mocked(basePorts.workflows.previewPlan).mockResolvedValue(previewResponse);
      vi.mocked(basePorts.workflows.approvePlan).mockResolvedValue({
        planId,
        operationId: opId,
        approvedOperationId: opId,
        phase: "running",
        manualTasksOpened: 0,
      });
      vi.mocked(basePorts.workflows.readStatus).mockImplementation(async () => {
        settledPrice = true;
        return {
          schemaVersion: 2 as const,
          readGeneration: currentGen,
          openManualTasks: [],
          plans: [{
            planId,
            operationId: opId,
            intentKind: "reprice_listings",
            operationKind: "reprice_listings",
            primaryPlatform: "spaceship",
            workflowRiskLevel: "low",
            planPhase: "completed",
            operationPhase: "completed",
            highRiskAcknowledged: false,
            title: "Reprice vault.io",
            expiresAt: "2026-12-30T00:00:00Z",
            createdAt: "2026-12-12T00:00:00Z",
            approvedAt: "2026-12-12T00:00:01Z",
            completedAt: "2026-12-12T00:00:02Z",
            steps: [{
              stepId,
              itemId,
              dependsOnStepId: null,
              ordinal: 0,
              entityId: "vault.io",
              connectionId: spaceshipId,
              platform: "spaceship",
              capability: "marketplace.listings.write",
              stepKind: "marketplace_listing_reprice",
              mode: "automatic",
              effectiveStatus: "succeeded",
              reconcileOutcome: "matched",
              reconcileReason: null,
              blockedReason: null,
              manualInstructionSummary: null,
              oldNameservers: [],
              newNameservers: [],
              migratedRecordCount: 0,
              unmigratedRecordCount: 0,
              sourceObservationMissing: false,
              unmigratedRecordWarning: null,
            }],
          }],
        };
      });
      const workspacePorts = basePorts;

      const renderAtGen = async (gen: number) => {
        const publication: AuthoritativeWorkspacePublication = {
          status: { schemaVersion: 2, state: "active", capabilities: ["local:read", "workspace:mutate"], readGeneration: gen } as BusinessStatus,
          portfolio, conflicts, sync,
        };
        const presentation = adjudicateDesktopPresentation(false, publication, "authenticated");
        if (presentation.view !== "workspace") throw new Error("expected workspace");
        await act(async () => {
          root.render(
            <WorkspaceView
              locale="en-US"
              presentation={presentation}
              ports={workspacePorts}
              windowFrame={{ platform: "linux", framed: false }}
              onPublication={vi.fn()}
              onRefresh={() => {
                currentGen = generation + 1;
                void renderAtGen(currentGen);
              }}
              onLocaleChange={vi.fn()}
            />,
          );
        });
      };

      await renderAtGen(generation);
      await openDetail();
      expect(container.textContent).toContain("1,200.00");

      await clickButton("Reprice");
      const priceInput = document.body.querySelector<HTMLInputElement>('[role="dialog"] input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(priceInput, "1250");
        priceInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        const previewBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Preview")!;
        previewBtn.click();
      });
      await act(async () => {
        const approveBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Confirm price change")!;
        approveBtn.click();
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });

      expect(container.textContent).toContain("Updated listing price for vault.io");
      expect(container.textContent).toContain("1,250.00");

      await act(async () => {
        const doneBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Done")!;
        doneBtn.click();
      });
      for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
      expect(container.textContent).toContain("1,250.00");
      expect(container.textContent).not.toContain("1,200.00");
    } finally {
      vi.useRealTimers();
    }
  });
});
