// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeviceRuntimeView } from "./settings-contract";
import { SettingsPanel } from "./settings-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const devices: DeviceRuntimeView = {
  leaseEpoch: 42,
  devices: [
    { id: "mac", name: "MacBook Pro", self: true, state: "active", lastSeenLabel: "now" },
    { id: "mini", name: "Mac mini", self: false, state: "standby", lastSeenLabel: "08:30" },
  ],
  handoffTargetIds: ["mini"],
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

describe("Settings handoff dialog", () => {
  it.each([
    ["en-US", "Hand off execution", [
      "① Drain: This computer first uploads its unsynced changes, then stops acting.",
      "② Secure activation: Once Mac mini passes validation, the server gives it execution rights.",
      "③ Handoff complete: The execution rights number goes from 42 to 43, and this computer becomes a standby device.",
    ]],
    ["zh-CN", "移交执行权", [
      "① 排空：本机先上传未同步的更改，然后停止执行操作。",
      "② 正在安全激活：Mac mini 校验通过后，服务端向其授予执行权。",
      "③ 移交完成：执行权编号从 42 变为 43，本机转为待命设备。",
    ]],
  ] as const)("explains the three steps in plain words in %s", async (locale, action, expected) => {
    await act(async () => {
      root.render(
        <SettingsPanel
          locale={locale}
          initialSection="devices"
          devices={devices}
          onHandoff={vi.fn()}
          license={null}
          sync={null}
          about={{ version: null, dataDirectory: null, revisionBase: null, storageIntegrity: null }}
        />,
      );
    });
    const open = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === action);
    await act(async () => { open!.click(); });

    const steps = [...document.body.querySelectorAll(".settings-steps > span")].map((step) => step.textContent);
    expect(steps).toEqual(expected);
    expect(document.body.querySelector(".settings-dialog")?.textContent).not.toMatch(/Epoch|Lease|Outbox|Standby/u);
  });
});
