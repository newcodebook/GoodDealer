// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { runPortableBackup } from "../../adapters/tauri/portable-backup";
import { PortableBackupPage } from "./portable-backup-page";

vi.mock("../../adapters/tauri/portable-backup", () => ({ runPortableBackup: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("opens, exports and closes an independent backup from a signed-out page", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const port = vi.mocked(runPortableBackup);
  port.mockReset();
  const back = vi.fn();
  const viewId = "portable-0123456789abcdef0123456789abcdef";
  port.mockResolvedValueOnce({
    state: "opened",
    viewId,
    createdAt: "2026-11-20T00:00:00Z",
    rows: [{ entityId: "example.com", note: "archived", portfolioId: null, tags: ["owned"], targetPrice: null }],
    next: null,
    connections: [{ platform: "cloudflare", displayLabel: "Main CF", roles: ["dns", "registrar"], hasCredential: true }],
  }).mockResolvedValueOnce({ state: "export_saved" }).mockResolvedValueOnce({ state: "closed" });

  const click = (label: string) => {
    const button = Array.from(node.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === label);
    if (button === undefined) throw new Error(`missing button ${label}`);
    button.click();
  };
  try {
    await act(async () => root.render(<PortableBackupPage locale="en-US" windowFrame={{ platform: "windows", framed: false }} canCreate={false} onBack={back} />));
    expect(node.textContent).not.toContain("Create encrypted backup");
    expect(node.querySelector("input")).toBeNull();
    await act(async () => click("Open offline backup"));
    expect(node.textContent).toContain("Main CF");
    expect(node.textContent).toContain("Encrypted in backup");
    expect(node.textContent).toContain("example.com");
    expect(node.textContent).not.toContain("Preview import");
    expect(node.querySelector("input")).toBeNull();
    expect(port).toHaveBeenNthCalledWith(1, { action: "open", locale: "en-US" });
    await act(async () => click("Export as JSON"));
    expect(port).toHaveBeenNthCalledWith(2, { action: "export", viewId, locale: "en-US" });
    expect(node.querySelector('[role="status"]')?.textContent).toBe("The domain JSON file was saved.");
    await act(async () => click("Back"));
    expect(port).toHaveBeenNthCalledWith(3, { action: "close", viewId });
    expect(back).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    node.remove();
  }
});

it("previews an import and applies only the currently confirmed plan", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const port = vi.mocked(runPortableBackup);
  port.mockReset();
  const viewId = "portable-0123456789abcdef0123456789abcdef";
  const planId = "portable-import-0123456789abcdef0123456789abcdef";
  const preview = {
    state: "import_preview" as const,
    planId,
    additions: 1,
    filled: 0,
    restorableCredentials: 0,
    total: 2,
    rows: [
      { entityId: "kept.example", disposition: "preserve_existing" as const },
      { entityId: "new.example", disposition: "add" as const },
    ],
    next: null,
  };
  const merge = {
    ...preview,
    additions: 0,
    filled: 1,
    rows: [{
      entityId: "kept.example",
      disposition: "fill_missing_fields" as const,
      fill: { entityId: "kept.example", note: "restored note", portfolioId: null, tags: [], targetPrice: null },
    }],
  };
  port.mockResolvedValueOnce({
    state: "opened",
    viewId,
    createdAt: "2026-11-20T00:00:00Z",
    rows: [{ entityId: "new.example", note: "archived", portfolioId: null, tags: [], targetPrice: null }],
    next: null,
    connections: [],
  }).mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ state: "import_cancelled" })
    .mockResolvedValueOnce(merge)
    .mockResolvedValueOnce({ state: "import_applied", additions: 0, filled: 1 });

  const button = (label: string) => Array.from(node.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === label);
  const click = async (label: string) => {
    const control = button(label);
    if (control === undefined) throw new Error(`missing button ${label}`);
    await act(async () => control.click());
  };
  try {
    await act(async () => root.render(<PortableBackupPage locale="en-US" windowFrame={{ platform: "windows", framed: false }} canCreate onBack={vi.fn()} />));
    await click("Open offline backup");
    await click("Preview import");
    expect(node.textContent).toContain("1 of 2 backed-up domains can be added.");
    expect(node.textContent).toContain("Keep current workspace data");
    expect(document.activeElement).toBe(node.querySelector("h2"));
    expect(port).toHaveBeenCalledTimes(2);
    await click("Cancel import");
    expect(port).toHaveBeenLastCalledWith({ action: "cancel_import", planId });
    expect(button("Confirm import")).toBeUndefined();
    const fillBox = Array.from(node.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).at(1);
    await act(async () => fillBox?.click());
    await click("Preview import");
    expect(port).toHaveBeenLastCalledWith({ action: "preview_import", viewId, fillMissingFields: true, restoreProviderCredentials: false });
    expect(node.textContent).toContain("restored note");
    await click("Confirm import");
    expect(port).toHaveBeenLastCalledWith({ action: "apply_import", planId });
    expect(node.textContent).toContain("Added domains (0) and filled empty fields on existing domains (1).");
  } finally {
    await act(async () => root.unmount());
    node.remove();
  }
});

it("creates with optional credentials checkbox and restores vaulted connections including partial failures", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const port = vi.mocked(runPortableBackup);
  port.mockReset();
  const viewId = "portable-0123456789abcdef0123456789abcdef";
  const planId = "portable-import-0123456789abcdef0123456789abcdef";
  port
    .mockResolvedValueOnce({ state: "backup_saved" })
    .mockResolvedValueOnce({ state: "backup_saved" })
    .mockResolvedValueOnce({
      state: "opened",
      viewId,
      createdAt: "2026-12-25T00:00:00Z",
      rows: [],
      next: null,
      connections: [
        { platform: "cloudflare", displayLabel: "Main CF", roles: ["dns", "registrar"], hasCredential: true },
        { platform: "aliyun", displayLabel: "Ali", roles: ["registrar"], hasCredential: true },
      ],
    })
    .mockResolvedValueOnce({
      state: "import_preview",
      planId,
      additions: 0,
      filled: 0,
      restorableCredentials: 2,
      total: 0,
      rows: [],
      next: null,
    })
    .mockResolvedValueOnce({
      state: "import_applied",
      additions: 0,
      filled: 0,
      providerRestore: {
        restored: 1,
        alreadyConnected: 0,
        failed: [{ platform: "aliyun", displayLabel: "Ali", reason: "credential_rejected" }],
      },
    });

  const button = (label: string) => Array.from(node.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === label);
  const click = async (label: string) => {
    const control = button(label);
    if (control === undefined) throw new Error(`missing button ${label}`);
    await act(async () => control.click());
  };
  try {
    await act(async () => root.render(<PortableBackupPage locale="en-US" windowFrame={{ platform: "windows", framed: false }} canCreate onBack={vi.fn()} />));
    // Default checked -> includeProviderCredentials: true
    await click("Create encrypted backup");
    expect(port).toHaveBeenNthCalledWith(1, { action: "create", locale: "en-US", includeProviderCredentials: true });
    // Uncheck -> includeProviderCredentials: false
    const includeBox = node.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => includeBox?.click());
    await click("Create encrypted backup");
    expect(port).toHaveBeenNthCalledWith(2, { action: "create", locale: "en-US", includeProviderCredentials: false });

    await click("Open offline backup");
    await click("Preview import");
    expect(port).toHaveBeenNthCalledWith(4, { action: "preview_import", viewId, fillMissingFields: false, restoreProviderCredentials: true });
    expect(node.textContent).toContain("Includes vaulted platform connections (2)");
    expect(button("Confirm import")?.disabled).toBe(false);
    await click("Confirm import");
    const status = node.querySelector('[role="status"]')?.textContent ?? "";
    expect(status).toContain("Platform connections: restored 1, already connected 0.");
    expect(status).toContain("aliyun (Ali: credential_rejected)");
  } finally {
    await act(async () => root.unmount());
    node.remove();
  }
});
