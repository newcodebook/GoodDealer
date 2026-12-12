// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseConflictCenterViewModel,
  parseBatchOperationsRead,
  parseDnsHealthRead,
  parseDomainDetailViewModel,
  parseSettingsRead,
  type AssetLibraryViewModel,
  type SyncSnapshotViewModel,
} from "@gooddealer/client-core";

import type { CloudflareConnectionStatus } from "../adapters/tauri";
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
const conflicts = parseConflictCenterViewModel({
  schemaVersion: 1, kind: "conflict_center", readGeneration: generation, candidateSetVersion: 8,
  freshness: { source: "active_local", serverRevision: 8, observedAt: "2026-09-20T00:00:00Z" },
  conflicts: [{
    candidateId: "c1", candidateKind: "field_conflict", entityDisplay: "vault.io", fieldDisplay: "BIN", group: "price", risk: "normal",
    note: "remote edit", baseValue: "4,000.00", localValue: "4,500.00", remoteValue: "4,200.00",
    comparisonServerRevision: 8, currentValueHash: hash, status: "pending",
    resolutionAdmission: { state: "available", candidateId: "c1", expectedRevision: 8, expectedCandidateVersion: 1, expectedCurrentValueHash: hash, choices: ["keep_local", "accept_remote"] },
  }],
});
const sync: SyncSnapshotViewModel = {
  schemaVersion: 1, source: "active_local", readGeneration: generation, transport: "reachable", blockedReason: null,
  activity: "idle", pendingMutationCount: 0, openConflictCount: 1, rejectedMutationCount: 0, recoveryRequired: false,
  appliedThroughServerRevision: 8, lastReplicationActivityAt: null, transportObservedAt: "2026-09-20T00:00:00Z",
};

const cloudflareStatus: CloudflareConnectionStatus = { schemaVersion: 1, state: "ready", connectionRef: "opaque", displayLabel: "Cloudflare", qualified: false, capturable: true, lastOperation: null, registrar: null, readGeneration: generation };
const settingsRead = parseSettingsRead({
  schemaVersion: 2, kind: "settings", readGeneration: generation, freshness,
  connections: [{ providerKind: "cloudflare", connectionLabel: "Cloudflare", lifecycleStatus: "active", validationStatus: "valid", credentialUseState: "active", lastValidatedAt: null, roles: [{ role: "dns", availability: "unavailable", unavailableReason: "qualification_pending" }] }],
  storageIntegrity: { malformedExpiries: 0, invalidRegistrarObservations: 0, rejectedDnsRows: 0, rejectedListings: 0, malformedOutboxRows: 0 },
});

function ports(cloudflare: () => Promise<CloudflareConnectionStatus> = async () => cloudflareStatus): AuthoritativeWorkspacePorts {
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
    afternicDelist: { status: vi.fn(async () => ({ schemaVersion: 1 as const, controlledAcceptance: null, writeQualified: false, writeEntitled: false, executionAvailable: false, plans: [], detail: null })), preview: vi.fn(), approve: vi.fn() },
    afternicListingWrite: { status: vi.fn(async () => ({ schemaVersion: 1 as const, controlledAcceptance: null, writeQualified: false, writeEntitled: false, executionAvailable: false, plans: [], detail: null })), preview: vi.fn(), approve: vi.fn() },
    afternic: { status: vi.fn(async () => ({ schemaVersion: 1 as const, connections: [], controlledAcceptance: null, observeQualified: false, observeEntitled: false, capturable: false, laneState: "ready" as const, lastOperation: null })), connect: vi.fn(), refresh: vi.fn(), revoke: vi.fn() },
    cloudflare: { status: vi.fn(cloudflare), create: vi.fn(), activate: vi.fn(), refreshRegistrar: vi.fn(), retirementCandidates: vi.fn(async () => []), purge: vi.fn(), revoke: vi.fn() },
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

async function render(state: BusinessStatus["state"], capabilities: BusinessStatus["capabilities"], workspacePorts: AuthoritativeWorkspacePorts = ports(), onRunOnboarding = vi.fn(), readGeneration = generation) {
  const publication: AuthoritativeWorkspacePublication = {
    status: { schemaVersion: 2, state, capabilities, readGeneration } as BusinessStatus,
    portfolio, conflicts, sync,
  };
  const presentation = adjudicateDesktopPresentation(false, publication, "authenticated");
  if (presentation.view !== "workspace") throw new Error("expected a workspace");
  await act(async () => {
    root.render(
      <WorkspaceView locale="en-US" presentation={presentation} ports={workspacePorts} windowFrame={{ platform: "linux", framed: false }}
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
  ] as const)("composes the Afternic batch journey with the %s %j write gate", async (state, capabilities, writable) => {
    const workspacePorts = ports();
    vi.mocked(workspacePorts.afternicDelist.status).mockResolvedValue({
      schemaVersion: 1, controlledAcceptance: null, writeQualified: true, writeEntitled: true, executionAvailable: true, plans: [], detail: null,
    });
    vi.mocked(workspacePorts.afternicListingWrite.status).mockResolvedValue({
      schemaVersion: 1, controlledAcceptance: null, writeQualified: true, writeEntitled: true, executionAvailable: true, plans: [], detail: null,
    });
    await render(state, [...capabilities], workspacePorts);
    await clickButton("Batch operations");
    expect(workspacePorts.afternicListingWrite.status).toHaveBeenCalledWith({ schemaVersion: 1, planRef: null });
    expect(workspacePorts.afternic.status).toHaveBeenCalled();
    expect(container.textContent).toContain("Afternic");
    expect(container.querySelector('.afternic-listing-write textarea') !== null).toBe(writable);
    expect(container.querySelector('.afternic-delist textarea')).toBeNull();
    await clickButton("Delist");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(workspacePorts.afternicDelist.status).toHaveBeenCalledWith({ schemaVersion: 1, planRef: null });
    expect(container.querySelector('.afternic-delist textarea') !== null).toBe(writable);
    expect(container.querySelector('.afternic-listing-write textarea')).toBeNull();
    expect(workspacePorts.afternicDelist.preview).not.toHaveBeenCalled();
    expect(workspacePorts.afternicDelist.approve).not.toHaveBeenCalled();
    expect(workspacePorts.afternicListingWrite.preview).not.toHaveBeenCalled();
    expect(workspacePorts.afternicListingWrite.approve).not.toHaveBeenCalled();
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
  ] as const)("offers Bind Zone for %s %j only when writable", async (state, capabilities, writable) => {
    await render(state, [...capabilities]);
    await clickButton("DNS Verification");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("vault.io");
    expect(buttons().includes("Bind Zone")).toBe(writable);
  });

  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("platforms shows the Host's Cloudflare reason, no row action, and setup again only when writable for %s %j", async (state, capabilities, writable) => {
    const onRunOnboarding = vi.fn();
    await render(state, [...capabilities], ports(), onRunOnboarding);
    await clickButton("Platforms");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Cloudflare DNS is not qualified yet; connecting, observing, and revoking are unavailable.");
    for (const action of ["Connect", "Reauthorize", "Manage"]) expect(buttons().includes(action)).toBe(false);
    // Connecting and revoking go through setup, which applies its own Host gates on the card.
    expect(buttons().includes("Run setup again")).toBe(writable);
    if (writable) {
      await clickButton("Run setup again");
      expect(onRunOnboarding).toHaveBeenCalledOnce();
    }
  });

  it.each([
    ["active", ["local:read", "workspace:mutate"], true],
    ["active", ["local:read"], false],
    ["standby_read_only", ["local:read"], false],
    ["commercial_read_only", ["local:read"], false],
  ] as const)("only writable platforms reads cleanup targets for %s %j", async (state, capabilities, writable) => {
    const native = ports(async () => ({ ...cloudflareStatus, capturable: true }));
    vi.mocked(native.cloudflare.retirementCandidates).mockResolvedValue([{ connectionRef: "refused", displayLabel: "Refused Cloudflare", action: "retry_retirement" as const }]);
    await render(state, [...capabilities], native);
    await clickButton("Platforms");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(buttons().includes("Retry cleanup")).toBe(writable);
    expect(vi.mocked(native.cloudflare.retirementCandidates).mock.calls.length).toBe(writable ? 1 : 0);
    expect(native.cloudflare.purge).not.toHaveBeenCalled();
  });

  it("platforms keeps the revoke hint and reports an unreadable status as only that", async () => {
    await render("active", ["local:read", "workspace:mutate"], ports(async () => ({ ...cloudflareStatus, lastOperation: { kind: "revoke", outcome: "confirmed" } })));
    await clickButton("Platforms");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Also delete or roll the API token in Cloudflare.");

    await render("active", ["local:read", "workspace:mutate"], ports(async () => { throw new TypeError("invalid Cloudflare status"); }));
    await clickButton("Platforms");
    for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Unable to read Cloudflare status.");
    expect(container.textContent).not.toContain("not qualified yet");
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
  ] as const)("offers the onboarding Cloudflare connect for %s %j only when writable and qualified", async (state, capabilities, writable) => {
    for (const qualified of [true, false]) {
      const cfSubmit = vi.fn(async () => undefined);
      const workspacePorts: AuthoritativeWorkspacePorts = {
        ...ports(),
        cloudflareRegistrarAccount: {
          status: vi.fn(async () => ({
            schemaVersion: 1 as const,
            observeQualified: qualified,
            observeEntitled: true,
            dnsObserveQualified: qualified,
            dnsObserveEntitled: true,
            connectAvailable: qualified,
            capturable: true,
            laneState: "ready" as const,
            connections: [],
            lastOperation: null,
          })),
          submit: cfSubmit,
        },
      };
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
      expect(card?.disabled).toBe(!(writable && qualified));
      await act(async () => { card?.click(); });
      if (writable && qualified) {
        expect(document.body.textContent).toContain("Prepare to connect Cloudflare");
        const submitBtn = [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === "Open secure credential prompt");
        await act(async () => { submitBtn?.click(); });
        for (let index = 0; index < 3; index += 1) await act(async () => { await Promise.resolve(); });
        expect(cfSubmit).toHaveBeenCalledWith({ schemaVersion: 1, action: "connect", displayLabel: "Cloudflare" });
      } else {
        expect(cfSubmit).not.toHaveBeenCalled();
      }
      act(() => root.render(<></>));
    }
  });

  it("places portable backup under Settings -> About and Porkbun DNS tools under DNS & verification when writable", async () => {
    const onOpenBackup = vi.fn();
    const cid = "11111111-1111-4111-8111-111111111111";
    const porkbun = {
      status: vi.fn(async () => ({
        schemaVersion: 1 as const,
        observeQualified: true,
        observeEntitled: true,
        dnsObserve: { qualified: true, entitled: true },
        capturable: true,
        laneState: "ready" as const,
        connections: [{
          connectionId: cid,
          displayLabel: "Work Porkbun",
          state: "active" as const,
          scanPending: false,
          lastScan: { observed: 1, imported: 1, skipped: 0, completedAt: "2026-11-26T00:00:00Z" },
        }],
        lastOperation: null,
      })),
      submit: vi.fn(async () => undefined),
    };
    const workspacePorts = { ...ports(), porkbun };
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
    expect(container.textContent).toContain("Porkbun per-domain DNS & delegation");
    expect(buttons().includes("Read DNS records")).toBe(false);
    const route = container.querySelector(".dns-route")!;
    expect(route.firstElementChild?.classList.contains("dns-porkbun-tools")).toBe(true);
    await clickButton("Open tool");
    expect(buttons().includes("Read DNS records")).toBe(true);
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
      const plan = (state: "awaiting_approval" | "completed", itemState: "preview" | "changed") => ({
        schemaVersion: 1 as const, planId, connectionId: spaceshipId, connectionLabel: "Spaceship",
        state, planHash, expiresAt: "2026-12-30T00:00:00Z",
        items: [{ domain: "vault.io", priceCents: 125_000, previousPriceCents: 120_000, state: itemState, reason: null, retryAt: null }],
      });
      const workspacePorts: AuthoritativeWorkspacePorts = {
        ...basePorts,
        sellerhub: {
          status: vi.fn(async () => ({
            schemaVersion: 1 as const, observeQualified: true, observeEntitled: true, capturable: true,
            laneState: "ready" as const, lastOperation: null,
            connections: [{ connectionId: spaceshipId, displayLabel: "Spaceship", state: "active" as const, scanPending: false, lastScan: null }],
          })),
          submit: vi.fn(),
        },
        sellerhubBinPrice: {
          preview: vi.fn(async () => plan("awaiting_approval", "preview")),
          approve: vi.fn(async () => ({ schemaVersion: 1 as const, operationId: planId })),
          status: vi.fn(async () => {
            settledPrice = true;
            return { schemaVersion: 1 as const, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: plan("completed", "changed") };
          }),
        },
      };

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
