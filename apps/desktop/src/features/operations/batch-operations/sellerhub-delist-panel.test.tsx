// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SellerHubDelistPlan, SellerHubDelistPort, SellerHubPort } from "@gooddealer/client-core";
import { SellerHubDelistPanel } from "./sellerhub-delist-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const connectionId = "bb000000-0000-4000-8000-000000000001";
const planId = "bb000000-0000-4000-8000-000000000002";
const planHash = "b".repeat(64);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function plan(state: SellerHubDelistPlan["state"] = "awaiting_approval"): SellerHubDelistPlan {
  return {
    planId, planHash, connectionId, expiresAt: "2026-11-20T01:15:00Z", state,
    items: [{ domain: "example.test", state: state === "awaiting_approval" ? "awaiting_approval" : "outcome_unknown", reason: state === "partially_failed" ? "postcondition_pending" : null, retryAt: null }],
  };
}

function ports(options: { previewFails?: boolean; approveFails?: boolean; saved?: SellerHubDelistPlan } = {}) {
  let saved = options.saved ?? null;
  const delist: SellerHubDelistPort = {
    preview: vi.fn(async () => {
      if (options.previewFails) throw new Error("preview failed");
      return { schemaVersion: 1 as const, connectionId, planId, planHash, expiresAt: "2026-11-20T01:15:00Z", domains: ["example.test"] };
    }),
    approve: vi.fn(async () => {
      if (options.approveFails) throw new Error("approval unknown");
      saved = plan("executing");
      return { schemaVersion: 1 as const, operationId: "bb000000-0000-4000-8000-000000000003" };
    }),
    status: vi.fn(async (request) => ({
      schemaVersion: 1 as const, executionAvailable: true,
      recent: saved ? [{ planId, connectionLabel: "SellerHub", createdAt: "2026-11-20T00:00:00Z" }] : [],
      plan: request.planId === planId ? saved : null,
    })),
  };
  const connections: SellerHubPort = {
    status: vi.fn(async () => ({ schemaVersion: 1 as const, observeQualified: true, observeEntitled: true, capturable: true,
      laneState: "ready" as const, connections: [{ connectionId, displayLabel: "SellerHub", state: "active" as const, scanPending: false, lastScan: null }], lastOperation: null })),
    submit: vi.fn(),
  };
  return { delist, connections };
}

async function mount(value: ReturnType<typeof ports>, readOnly = false) {
  await act(async () => root.render(<SellerHubDelistPanel locale="en-US" port={value.delist} connectionsPort={value.connections} readOnly={readOnly} onChanged={vi.fn()} />));
}

async function fillAndPreview() {
  const select = container.querySelector<HTMLSelectElement>('select[name="connectionId"]')!;
  const domains = container.querySelector<HTMLTextAreaElement>('textarea[name="domains"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, connectionId);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(domains, "example.test");
    domains.dispatchEvent(new Event("input", { bubbles: true }));
    domains.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it("keeps the approved plan visible when the approval result is unknown", async () => {
  const value = ports({ approveFails: true });
  await mount(value);
  await fillAndPreview();
  expect(container.textContent).toContain("example.test");
  await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Confirm removals")?.click());
  expect(value.delist.approve).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("confirmation outcome is unknown");
  expect(container.textContent).toContain("example.test");
});

it("reopens a saved plan from history and shows item-level reconciliation state", async () => {
  const value = ports({ saved: plan("partially_failed") });
  await mount(value);
  const history = container.querySelector<HTMLSelectElement>('select[name="historyPlanId"]')!;
  expect(history.options[0]?.textContent).toBe("Select a recent plan");
  expect(container.textContent).not.toContain("选择历史计划");
  await act(async () => {
    history.value = planId;
    history.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(value.delist.status).toHaveBeenLastCalledWith({ schemaVersion: 1, planId });
  expect(container.textContent).toContain("SellerHub still reports this listing");
  expect(container.textContent).toContain("example.test");
});

it("reports preview failure without an unhandled rejection", async () => {
  const value = ports({ previewFails: true });
  await mount(value);
  await fillAndPreview();
  expect(container.textContent).toContain("Could not create the removal preview");
});

it("warns when no active SellerHub connection exists and approves an awaiting plan restored from status", async () => {
  const emptyConnections = ports();
  emptyConnections.connections.status = vi.fn(async () => ({
    schemaVersion: 1 as const,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready" as const,
    connections: [],
    lastOperation: null,
  }));
  await mount(emptyConnections);
  expect(container.textContent).toContain("No active SellerHub connection yet.");

  const restored = ports({ saved: plan("awaiting_approval") });
  await mount(restored);
  const history = container.querySelector<HTMLSelectElement>('select[name="historyPlanId"]')!;
  await act(async () => {
    history.value = planId;
    history.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("example.test");
  await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Confirm removals")?.click());
  expect(restored.delist.approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId, planHash });
});

it("renders live progress when executing, keeps Cancel dismissed across polls, and formats retryAt without raw ISO strings", async () => {
  vi.useFakeTimers();
  try {
    const retryIso = "2026-11-20T01:30:00Z";
    const savedPlan: SellerHubDelistPlan = {
      planId,
      planHash,
      connectionId,
      expiresAt: "2026-11-20T01:15:00Z",
      state: "executing",
      items: [{ domain: "example.test", state: "outcome_unknown", reason: "postcondition_pending", retryAt: retryIso }],
    };
    const awaitingPlan: SellerHubDelistPlan = { ...plan("awaiting_approval") };
    const value = ports({ saved: awaitingPlan });
    value.delist.status = vi.fn(async (request) => ({
      schemaVersion: 1 as const,
      executionAvailable: true,
      recent: [{ planId, connectionLabel: "SellerHub", createdAt: "2026-11-20T00:00:00Z" }],
      plan: request.planId === null || request.planId === planId ? awaitingPlan : null,
    }));
    await mount(value);
    const cancelBtn = [...container.querySelectorAll("button")].find(btn => btn.textContent === "Cancel")!;
    await act(async () => { cancelBtn.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(container.textContent).not.toContain("Remove 1 SellerHub listings.");

    const executingPorts = ports({ saved: savedPlan });
    await mount(executingPorts);
    const history = container.querySelector<HTMLSelectElement>('select[name="historyPlanId"]')!;
    await act(async () => {
      history.value = planId;
      history.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("progress")).not.toBeNull();
    expect(container.querySelector(".gd-spin-icon")).not.toBeNull();
    expect(container.textContent).not.toContain(retryIso);
  } finally {
    vi.useRealTimers();
  }
});
