// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DesktopShell, type DesktopShellStatus, type ShellWindowFrame } from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function status(overrides: Partial<DesktopShellStatus> = {}, sync: Partial<DesktopShellStatus["sync"]> = {}): DesktopShellStatus {
  return {
    sync: {
      transport: "reachable",
      blockedReason: null,
      activity: "idle",
      pendingMutationCount: 3,
      appliedThroughServerRevision: 8241,
      lastReplicationActivityAt: null,
      ...sync,
    },
    device: { name: "MacBook Pro", role: "active" },
    peerDevice: { name: "Mac mini", role: "standby" },
    leaseEpoch: 41,
    license: "annual",
    providerSummary: { providers: 4, accounts: 3 },
    ...overrides,
  };
}

function render(shellStatus: DesktopShellStatus, frame: ShellWindowFrame = { platform: "windows", framed: false }): string {
  return renderToStaticMarkup(
    <DesktopShell
      locale="zh-CN"
      title="域名管理"
      navigation={[
        { id: "assets", label: "资产", items: [{ id: "assets", label: "域名管理", icon: null }] },
        { id: "settings", placement: "end", items: [{ id: "settings", label: "设置", icon: null }] },
      ]}
      activeNavigationId="assets"
      status={shellStatus}
      windowFrame={frame}
    >
      <p>content</p>
    </DesktopShell>,
  );
}

describe("DesktopShell", () => {
  it("renders the native window, rail, command trigger, and composed content", () => {
    const html = render(status());

    expect(html).toContain("个人工作区 · 域名管理");
    expect(html).not.toContain("个人 Workspace");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("gd-navrail-section--end");
    expect(html).toContain("快速跳转页面或命令");
    expect(html).not.toContain("凭据本地加密");
    expect(html).not.toContain("永不上云");
    expect(html).toContain("<p>content</p>");
  });

  it("shows the sync ledger, unsynced count, and the Active device in the status bar", () => {
    const html = render(status());

    expect(html).toContain("已同步");
    expect(html).toContain("未同步");
    expect(html).not.toContain("rev 8,241");
    expect(html).not.toContain("Epoch 41");
    expect(html).toContain("gd-desktop-shell-pending");
    expect(html).toContain("MacBook Pro");
    expect(html).toContain("gd-desktop-shell-active");
  });

  it("labels Standby without the Active gold treatment", () => {
    const html = render(status({ device: { name: "MacBook Pro", role: "standby" }, peerDevice: null }));

    expect(html).toContain("备用只读");
    expect(html).not.toContain("gd-desktop-shell-active");
  });

  it("draws window controls and a drag region on Windows and Linux", () => {
    const html = render(status());

    expect(html).toContain("data-tauri-drag-region");
    expect(html).toContain('aria-label="最小化"');
    expect(html).toContain("gd-window--native");
  });

  it("leaves the controls to macOS traffic lights and reserves their inset", () => {
    const html = render(status(), { platform: "macos", framed: false });

    expect(html).not.toContain('aria-label="最小化"');
    expect(html).toContain("gd-desktop-shell-traffic");
    expect(html).not.toContain("<i>");
    expect(html).toContain("⌘K");
    expect(render(status())).toContain("Ctrl K");
  });

  it("reports transport problems instead of a healthy sync label", () => {
    expect(render(status({}, { transport: "offline" }))).toContain("设备断网");
    expect(render(status({}, { transport: "checking" }))).toContain("同步中");
  });

  it("states a frozen Standby calmly and keeps every other block an alarm", () => {
    const frozen = render(status({ device: { name: "MacBook Air", role: "standby" } }, { transport: "blocked", blockedReason: "standby" }));
    expect(frozen).toContain("已停止同步");
    expect(frozen).toContain("gd-statusdot-i--neutral");
    for (const claim of ["已同步", "同步中", "降级", "gd-statusdot-i--danger", "gd-statusdot--pulse"]) expect(frozen).not.toContain(claim);

    for (const blockedReason of ["authorization", "security", "recovery_required"] as const) {
      const blocked = render(status({}, { transport: "blocked", blockedReason }));
      expect(blocked).toContain("降级");
      expect(blocked).toContain("gd-statusdot-i--danger");
      expect(blocked).not.toContain("已停止同步");
    }
  });

  it("renders breadcrumb before the h1 page title in natural Parent / Current order", () => {
    const html = renderToStaticMarkup(
      <DesktopShell
        locale="zh-CN"
        title="kanban.ai"
        crumb="域名管理"
        onCrumbClick={() => undefined}
        navigation={[{ id: "assets", label: "资产", items: [{ id: "assets", label: "域名管理", icon: null }] }]}
        activeNavigationId="assets"
        status={status()}
        windowFrame={{ platform: "windows", framed: false }}
      >
        <p>detail</p>
      </DesktopShell>,
    );
    expect(html).toMatch(/域名管理.*\/.*<h1 class="gd-desktop-shell-title">kanban\.ai<\/h1>/u);
  });

  it("opens sync telemetry on trigger click and closes it on Escape", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <DesktopShell
            locale="zh-CN"
            title="域名管理"
            navigation={[{ id: "assets", label: "资产", items: [{ id: "assets", label: "域名管理", icon: null }] }]}
            activeNavigationId="assets"
            status={status()}
            windowFrame={{ platform: "windows", framed: false }}
          >
            <p>content</p>
          </DesktopShell>,
        );
      });
      expect(container.textContent).not.toContain("rev 8,241");
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="查看同步遥测与租约状态"]')!;
      await act(async () => { trigger.click(); });
      expect(container.textContent).toContain("rev 8,241");
      expect(container.textContent).toContain("Epoch 41");
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(container.textContent).not.toContain("Epoch 41");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("handles g+d route chords while ignoring keystrokes inside inputs and renders dismissable toasts", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onDomainsChord = vi.fn();
    const onDismissToast = vi.fn();
    try {
      await act(async () => {
        root.render(
          <DesktopShell
            locale="zh-CN"
            title="域名管理"
            navigation={[{ id: "assets", label: "资产", items: [{ id: "assets", label: "域名管理", icon: null }] }]}
            activeNavigationId="assets"
            status={status()}
            windowFrame={{ platform: "windows", framed: false }}
            shortcuts={{ "g+d": onDomainsChord }}
            toasts={[{ id: "t1", tone: "success", title: "已保存 kanban.ai 目标估值" }]}
            onDismissToast={onDismissToast}
          >
            <input aria-label="draft-input" />
          </DesktopShell>,
        );
      });

      const input = container.querySelector<HTMLInputElement>('input[aria-label="draft-input"]')!;
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
      });
      expect(onDomainsChord).not.toHaveBeenCalled();

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
      });
      expect(onDomainsChord).toHaveBeenCalledTimes(1);

      expect(container.textContent).toContain("已保存 kanban.ai 目标估值");
      const dismissBtn = container.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]')!;
      await act(async () => { dismissBtn.click(); });
      expect(onDismissToast).toHaveBeenCalledWith("t1");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

describe("Desktop shortcuts overview", () => {
  async function mount(children: ReactNode = null) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onNavigate = vi.fn();
    await act(async () => {
      root.render(
        <DesktopShell
          locale="en-US"
          title="Domains"
          navigation={[{ id: "assets", items: [{ id: "assets", label: "Domains", icon: null, shortcut: ["G", "D"] }, { id: "tasks", label: "Manual tasks", icon: null }] }]}
          activeNavigationId="assets"
          onNavigate={onNavigate}
          status={status()}
          windowFrame={{ platform: "windows", framed: false }}
          pageShortcuts={[{ keys: "I", label: "Toggle quick view" }]}
        >
          {children}
        </DesktopShell>,
      );
    });
    const press = async (target: EventTarget, key: string) => {
      await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    };
    return { container, press, unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
  }

  it("lists this page's keys and only the destinations that have one", async () => {
    const shell = await mount();
    expect(document.querySelector('[role="dialog"], dialog[open]')).toBeNull();
    await shell.press(document.body, "?");
    const dialog = document.querySelector('[role="dialog"], dialog[open]');
    expect(dialog?.textContent).toContain("Toggle quick view");
    expect(dialog?.textContent).toContain("Domains");
    expect(dialog?.textContent).not.toContain("Manual tasks");
    await shell.unmount();
  });

  it("leaves a question mark typed into a field alone", async () => {
    const shell = await mount(<input aria-label="Search" />);
    await shell.press(shell.container.querySelector('input[aria-label="Search"]')!, "?");
    expect(document.querySelector('[role="dialog"], dialog[open]')).toBeNull();
    await shell.unmount();
  });
});
