// @vitest-environment happy-dom
import type { ProviderConnectionRecord, ProviderConnectionsPort } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderCommandError } from "../../adapters/tauri";
import { ConnectionsHub } from "./connections-hub";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONN_CF = "11111111-1111-4111-8111-111111111111";
const INC_CF = "22222222-2222-4222-8222-222222222222";
const FP_CF = "a".repeat(64);

function cfConnection(overrides: Partial<ProviderConnectionRecord> = {}): ProviderConnectionRecord {
  return {
    connectionId: CONN_CF,
    connectionIncarnationId: INC_CF,
    platform: "cloudflare",
    displayLabel: "Main Cloudflare",
    roles: ["registrar", "dns"],
    grantedCapabilities: ["cloudflare:registrar:observe", "cloudflare:dns:write"],
    credentialGeneration: 1,
    credentialUseState: "active",
    lifecycleStatus: "active",
    validationStatus: "valid",
    accountFingerprint: FP_CF,
    credentialProof: null,
    lastValidatedAt: "2026-12-12T05:00:00Z",
    activeCredentialChangedAt: "2026-12-12T05:00:00Z",
    purgedAt: null,
    ...overrides,
  };
}

function makePort(connections: ProviderConnectionRecord[] = []): ProviderConnectionsPort {
  return {
    status: vi.fn(async () => ({
      schemaVersion: 2 as const,
      laneState: "ready" as const,
      connections,
      lastOperation: null,
      captureSupported: true,
      readGeneration: 10,
    })),
    connect: vi.fn(async (req) => cfConnection({ platform: req.platform, displayLabel: req.displayLabel ?? req.platform })),
    rotate: vi.fn(async (req) =>
      cfConnection({ connectionId: req.connectionId, credentialGeneration: 2, displayLabel: req.displayLabel ?? "Main Cloudflare" }),
    ),
    refresh: vi.fn(async () => 1),
    revoke: vi.fn(async (req) => cfConnection({ connectionId: req.connectionId, lifecycleStatus: "revoked", credentialUseState: "revoked" })),
    observeDomain: vi.fn(async () => true),
  };
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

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

describe("Unified ConnectionsHub", () => {
  it("renders unified multi-role Cloudflare card with generation badge and supports in-place credential rotation", async () => {
    const port = makePort([cfConnection()]);
    const onChanged = vi.fn();

    await act(async () => {
      root.render(
        <ConnectionsHub
          locale="en-US"
          writable
          providerConnections={port}
          onChanged={onChanged}
        />,
      );
    });
    await settle();

    expect(container.textContent).toContain("Main Cloudflare");
    expect(container.textContent).toContain("Credential gen v1");
    expect(container.textContent).toContain("cloudflare:dns:write");
    expect(container.textContent).toContain("cloudflare:registrar:observe");

    const rotateBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.includes("Rotate / Upgrade Credential"),
    )!;
    await act(async () => {
      rotateBtn.click();
    });
    await settle();

    const openCaptureBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.includes("Open secure credential prompt"),
    )!;
    await act(async () => {
      openCaptureBtn.click();
    });
    await settle();

    expect(port.rotate).toHaveBeenCalledWith({
      connectionId: CONN_CF,
      displayLabel: "Main Cloudflare",
    });
    expect(document.body.textContent).toContain("Credential gen v2");
    expect(onChanged).toHaveBeenCalled();
  });

  it("shows cross-account recovery warning on credential_account_mismatch during rotation", async () => {
    const port = makePort([cfConnection()]);
    (port.rotate as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ProviderCommandError("credential_account_mismatch"),
    );

    await act(async () => {
      root.render(
        <ConnectionsHub
          locale="en-US"
          writable
          providerConnections={port}
          onChanged={vi.fn()}
        />,
      );
    });
    await settle();

    expect(container.textContent).toContain("Main Cloudflare");
    const rotateBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.includes("Rotate / Upgrade Credential"),
    )!;
    await act(async () => {
      rotateBtn.click();
    });
    await settle();

    const openCaptureBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.includes("Open secure credential prompt"),
    )!;
    await act(async () => {
      openCaptureBtn.click();
    });
    await settle();

    expect(document.body.textContent).toContain("different external account");
  });

  it("polls provider status while laneState is recovering and enables Connect once ready", async () => {
    vi.useFakeTimers();
    try {
      const status = vi
        .fn()
        .mockResolvedValueOnce({
          schemaVersion: 2 as const,
          laneState: "recovering" as const,
          connections: [],
          lastOperation: null,
          captureSupported: true,
          readGeneration: 10,
        })
        .mockResolvedValue({
          schemaVersion: 2 as const,
          laneState: "ready" as const,
          connections: [],
          lastOperation: null,
          captureSupported: true,
          readGeneration: 11,
        });
      const port: ProviderConnectionsPort = { ...makePort([]), status };

      await act(async () => {
        root.render(
          <ConnectionsHub
            locale="en-US"
            writable
            providerConnections={port}
            onChanged={vi.fn()}
          />,
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const connectBtnBefore = () =>
        [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
          btn.textContent?.trim() === "Connect",
        )!;
      expect(connectBtnBefore().disabled).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(status).toHaveBeenCalledTimes(2);
      expect(connectBtnBefore().disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
