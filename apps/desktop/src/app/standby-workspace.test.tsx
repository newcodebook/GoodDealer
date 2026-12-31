// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { getPresentationCopy, type Locale } from "@gooddealer/i18n";

import { createLocalBusinessPort, createLocalConflictPort, createLocalPortfolioPresentationPort, createLocalSyncStatusPort } from "../adapters/tauri";
import { adjudicateDesktopPresentation } from "./desktop-presentation";
import { readAuthoritativeWorkspacePublication, type AuthoritativeWorkspacePorts } from "./workspace-publication";
import { WorkspaceView } from "./workspace-view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What the Host serializes for a Standby device holding a replica with one open conflict. The
// Host pins these source and role facts in `desktop_local_host/sync_tests.rs`.
const wire: Record<string, unknown> = {
  local_business_status: { schemaVersion: 2, state: "standby_read_only", capabilities: ["local:read"], readGeneration: 0 },
  local_asset_library_read: {
    schemaVersion: 3, kind: "asset_library", readGeneration: 0,
    freshness: { source: "standby_cloud", readOnlyReason: "standby", serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: false },
    totalRows: 1, totalValue: null, expiringWithin60Days: 0, conflictCount: 1, listingCount: 0,
    window: { startIndex: 0, size: 25, rows: [{
      id: "example.test", domain: "example.test", tags: [], registrar: null, lifecycleStatus: "active", syncStatus: "conflicted",
      targetPrice: null, expiresOn: null, expiring: false, assetVersion: 1, registeredOn: null, listing: null,
    }] },
  },
  local_conflict_center_read: {
    schemaVersion: 2, kind: "conflict_center", readGeneration: 0, candidateSetVersion: 1,
    freshness: { source: "standby_cloud", serverRevision: 1, observedAt: "2026-12-31T09:04:20Z" },
    conflicts: [{
      candidateId: "conflict-1", candidateKind: "field_conflict", entityDisplay: "example.test", fieldPath: "note",
      localValue: "kept here", remoteValue: "changed elsewhere", currentValueHash: "1".repeat(64), comparisonServerRevision: 1,
      status: "pending", group: "sales_status", risk: "normal", resolutionAdmission: { state: "unavailable" },
    }],
  },
  local_sync_status: {
    schemaVersion: 1, source: "standby_cloud", readGeneration: 0, transport: "reachable", blockedReason: null, activity: "idle",
    pendingMutationCount: 1, openConflictCount: 1, rejectedMutationCount: 0, recoveryRequired: false,
    appliedThroughServerRevision: 1, lastReplicationActivityAt: null, transportObservedAt: "2026-09-21T14:13:20Z",
  },
};

const ports = {
  business: createLocalBusinessPort(),
  portfolio: createLocalPortfolioPresentationPort(),
  conflicts: createLocalConflictPort(),
  sync: createLocalSyncStatusPort(),
} as unknown as AuthoritativeWorkspacePorts;

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => {
    if (!Object.hasOwn(wire, command)) throw new Error(`unexpected command ${command}`);
    return structuredClone(wire[command]);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a Standby device with a local replica", () => {
  it.each(["en-US", "zh-CN"] as const)("opens its workspace read-only in %s", async (locale: Locale) => {
    const presentation = adjudicateDesktopPresentation(false, await readAuthoritativeWorkspacePublication(ports), "authenticated");
    if (presentation.view !== "workspace") throw new Error(`expected a workspace, got ${presentation.view}`);
    expect(presentation.surface.kind).toBe("standby");
    expect(presentation.readOnly).toBe("standby");

    await act(async () => {
      root.render(
        <WorkspaceView locale={locale} presentation={presentation} ports={ports} windowFrame={{ platform: "linux", framed: false }}
          onPublication={vi.fn()} onRefresh={vi.fn()} onLocaleChange={vi.fn()} onRunOnboarding={vi.fn()} />,
      );
    });
    expect(container.textContent).toContain("example.test");
    expect(container.textContent).toContain(getPresentationCopy(locale, "shell").standbyNotice);

    const conflictCopy = getPresentationCopy(locale, "conflictCenter");
    const buttons = () => [...container.querySelectorAll("button")];
    const open = buttons().find((button) => button.textContent?.includes(conflictCopy.title) || button.getAttribute("aria-label")?.includes(conflictCopy.title));
    if (open === undefined) throw new Error("conflict center entry not found");
    await act(async () => { open.click(); });
    expect(container.textContent).toContain("kept here");
    expect(container.textContent).toContain("changed elsewhere");
    expect(container.textContent).toContain(conflictCopy.admissionUnavailable);
    const labels = buttons().map((button) => button.textContent?.trim());
    expect(labels).not.toContain(conflictCopy.keepLocal);
    expect(labels).not.toContain(conflictCopy.acceptRemote);
  });

  it.each([["en-US", "Not syncing", "Synced"], ["zh-CN", "已停止同步", "已同步"]] as const)("says a frozen replica no longer syncs in %s", async (locale, frozen, synced) => {
    const sync = {
      ...structuredClone(wire["local_sync_status"]) as object,
      transport: "blocked", blockedReason: "standby", transportObservedAt: null,
    };
    invokeMock.mockImplementation(async (command: string) => command === "local_sync_status" ? sync : structuredClone(wire[command]));
    const presentation = adjudicateDesktopPresentation(false, await readAuthoritativeWorkspacePublication(ports), "authenticated");
    if (presentation.view !== "workspace") throw new Error(`expected a workspace, got ${presentation.view}`);
    await act(async () => {
      root.render(
        <WorkspaceView locale={locale} presentation={presentation} ports={ports} windowFrame={{ platform: "linux", framed: false }}
          onPublication={vi.fn()} onRefresh={vi.fn()} onLocaleChange={vi.fn()} onRunOnboarding={vi.fn()} />,
      );
    });
    const telemetry = container.querySelector(".gd-desktop-shell-telemetry-btn");
    expect(telemetry?.textContent).toBe(frozen);
    expect(telemetry?.textContent).not.toContain(synced);
  });

  it("refuses the publication when the Host offers a resolution on a Standby read", async () => {
    const read = structuredClone(wire["local_conflict_center_read"]) as { conflicts: { resolutionAdmission: unknown }[] };
    read.conflicts[0]!.resolutionAdmission = {
      state: "available", candidateId: "conflict-1", expectedRevision: 1, expectedCandidateVersion: 1,
      expectedCurrentValueHash: "1".repeat(64), choices: ["keep_local", "accept_remote"],
    };
    invokeMock.mockImplementation(async (command: string) => command === "local_conflict_center_read" ? read : structuredClone(wire[command]));
    await expect(readAuthoritativeWorkspacePublication(ports)).rejects.toThrow("invalid conflict center projection");
  });
});
