// @vitest-environment happy-dom
import { type SellerHubDnsPort, type SellerHubDnsStatus } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SellerHubDnsPanel } from "./sellerhub-dns-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows the saved TXT scope, confirms once, and reloads a lost approval response", async () => {
  const parentPlanId = "bb000000-0000-4000-8000-000000000002";
  const domain = "example.test";
  const plan = {
    schemaVersion: 1 as const, parentPlanId, domain,
    planId: "bb000000-0000-4000-8000-000000000003",
    planHash: "b".repeat(64),
    dnsConnectionLabel: "Primary Cloudflare DNS",
    expiresAt: "2026-11-20T01:15:00Z",
    owners: ["_proof.example.test", "example.test"],
  };
  let progress: SellerHubDnsStatus["progress"] = null;
  const preview = vi.fn(async () => {
    progress = { plan, phase: "awaiting_approval", records: plan.owners.map(owner => ({
      owner, state: "preview", reason: null,
    })) };
    return plan;
  });
  const claimed: NonNullable<SellerHubDnsStatus["progress"]> = {
    plan, phase: "executing", records: plan.owners.map(owner => ({
      owner, state: "waiting_remote", reason: "dispatch_outcome_unknown",
    })),
  };
  const approve = vi.fn(async () => {
    progress = claimed;
    throw new Error("lost Native reply");
  });
  const port: SellerHubDnsPort = { preview, approve, status: async () => ({
    schemaVersion: 1, canPrepare: !progress || progress.phase === "awaiting_approval", progress,
  }) };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (readOnly: boolean, currentPort = port) => act(async () => {
    root.render(<SellerHubDnsPanel locale="en-US" port={currentPort} parentPlanId={parentPlanId} domains={[domain]} readOnly={readOnly} />);
  });
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find(entry => entry.textContent === label);
  try {
    await render(false);
    await act(async () => {
      const select = container.querySelector("select")!;
      select.value = domain;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { button("Preview DNS verification")?.click(); });
    expect(preview).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, parentPlanId, domain });
    expect(container.textContent).toContain("_proof.example.test");
    expect(container.textContent).toContain("Primary Cloudflare DNS");
    expect(document.activeElement?.textContent).toBe("Review TXT records");
    await act(async () => {
      const consent = button("Confirm TXT publication");
      consent?.click();
      consent?.click();
    });
    expect(approve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 1, planId: plan.planId, planHash: plan.planHash });
    expect(container.textContent).toContain("Checking Cloudflare DNS");
    expect(button("Confirm TXT publication")).toBeUndefined();
    progress = { ...claimed, phase: "paused" };
    await render(true, { ...port });
    expect(container.textContent).toContain("_proof.example.test");
    expect(container.textContent).toContain("DNS verification is paused");
    expect(container.textContent).toContain("Publication unconfirmed");
    expect(button("Preview DNS verification")).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
