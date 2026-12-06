// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BatchWorkbench } from "./batch-workbench";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function clickButton(label: string) {
  const button = [...container.querySelectorAll("button")].find((node) => node.textContent?.includes(label));
  if (button === undefined) throw new Error(`missing button: ${label}`);
  act(() => { button.click(); });
}

describe("BatchWorkbench", () => {
  const basePanels = {
    afternic_update: <div>AFTERNIC_WRITE_PANEL</div>,
    afternic_delist: <div>AFTERNIC_DELIST_PANEL</div>,
    sellerhub_create: <div>SELLERHUB_CREATE_PANEL</div>,
    sellerhub_price: <div>SELLERHUB_PRICE_PANEL</div>,
    sellerhub_delist: <div>SELLERHUB_DELIST_PANEL</div>,
    atom_create: <div>ATOM_CREATE_PANEL</div>,
    atom_delist: <div>ATOM_DELIST_PANEL</div>,
    sedo_write: <div>SEDO_WRITE_PANEL</div>,
  };

  it("mounts only the selected provider action panel or history instead of stacking all panels", () => {
    act(() => {
      root.render(
        <BatchWorkbench
          locale="zh-CN"
          prefill={null}
          panels={basePanels}
          history={<div>HISTORY_LIST</div>}
          historyCount={3}
        />,
      );
    });

    expect(container.textContent).toContain("AFTERNIC_WRITE_PANEL");
    for (const hidden of ["AFTERNIC_DELIST_PANEL", "SELLERHUB_CREATE_PANEL", "ATOM_CREATE_PANEL", "ATOM_DELIST_PANEL", "SEDO_WRITE_PANEL", "HISTORY_LIST"]) {
      expect(container.textContent).not.toContain(hidden);
    }

    clickButton("批量下架");
    expect(container.textContent).toContain("AFTERNIC_DELIST_PANEL");
    expect(container.textContent).not.toContain("AFTERNIC_WRITE_PANEL");

    clickButton("Spaceship SellerHub");
    expect(container.textContent).toContain("SELLERHUB_CREATE_PANEL");
    clickButton("批量改价");
    expect(container.textContent).toContain("SELLERHUB_PRICE_PANEL");

    clickButton("Atom");
    expect(container.textContent).toContain("ATOM_CREATE_PANEL");
    clickButton("批量下架");
    expect(container.textContent).toContain("ATOM_DELIST_PANEL");

    clickButton("Sedo");
    expect(container.textContent).toContain("SEDO_WRITE_PANEL");
    expect(container.textContent).not.toContain("ATOM_DELIST_PANEL");

    clickButton("任务记录");
    expect(container.textContent).toContain("HISTORY_LIST");
    expect(container.textContent).not.toContain("SEDO_WRITE_PANEL");
  });

  it("omits unavailable providers and switches automatically when a prefill arrives", () => {
    act(() => {
      root.render(
        <BatchWorkbench
          locale="zh-CN"
          prefill={null}
          panels={{
            ...basePanels,
            sellerhub_create: null,
            sellerhub_price: null,
            sellerhub_delist: null,
            atom_create: null,
            atom_delist: null,
            sedo_write: null,
          }}
          history={<div>HISTORY_LIST</div>}
        />,
      );
    });

    expect(container.textContent).not.toContain("Spaceship SellerHub");
    expect(container.textContent).not.toContain("Atom");
    expect(container.textContent).not.toContain("Sedo");

    act(() => {
      root.render(
        <BatchWorkbench
          locale="zh-CN"
          prefill={{ panel: "sellerhub_price", text: "example.com,999", seq: 2 }}
          panels={basePanels}
          history={<div>HISTORY_LIST</div>}
        />,
      );
    });

    expect(container.textContent).toContain("SELLERHUB_PRICE_PANEL");
    expect(container.textContent).not.toContain("AFTERNIC_WRITE_PANEL");
  });
});
