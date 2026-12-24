// @vitest-environment happy-dom
import { parseConflictCenterViewModel, type ConflictCenterViewModel } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ConflictCenter } from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hash = "c".repeat(64);

function view(source: "active_local" | "local_continuation", kind: "field_conflict" | "delete_conflict" = "field_conflict"): ConflictCenterViewModel {
  const active = source === "active_local";
  return parseConflictCenterViewModel({
    schemaVersion: 1, kind: "conflict_center", readGeneration: 2, candidateSetVersion: 1,
    freshness: { source, serverRevision: 9, observedAt: "2026-08-20T06:02:00Z" },
    conflicts: [{
      candidateId: "c1", candidateKind: kind, entityDisplay: "north.capital", fieldDisplay: "BIN", group: "price", risk: "normal",
      note: "远端修改", baseValue: "<b>8,900.00</b>", localValue: "8,200.00", remoteValue: "8,450.00",
      comparisonServerRevision: 9, currentValueHash: hash, status: "pending",
      resolutionAdmission: active
        ? { state: "available", candidateId: "c1", expectedRevision: 9, expectedCandidateVersion: 1, expectedCurrentValueHash: hash, choices: kind === "delete_conflict" ? ["accept_remote"] : ["keep_local", "accept_remote"] }
        : { state: "unavailable" },
    }],
  });
}

describe("Conflict center", () => {
  it("renders Base / Local / Remote and offers exactly the admitted single choices", () => {
    const html = renderToStaticMarkup(<ConflictCenter locale="zh-CN" view={view("active_local")} onResolve={() => undefined} />);

    expect(html).toContain("编辑基线 Base");
    expect(html).toContain("保留本地");
    expect(html).toContain("接受平台");
    expect(html).toContain("1 项待裁决");
    expect(html).not.toContain("全部保留本地");
    expect(html).not.toContain("conflict-value--pickable");
  });

  it("renders hostile display values as text", () => {
    const html = renderToStaticMarkup(<ConflictCenter locale="zh-CN" view={view("active_local")} />);

    expect(html).toContain("&lt;b&gt;8,900.00&lt;/b&gt;");
  });

  it("limits delete conflicts to accepting the remote deletion", () => {
    const html = renderToStaticMarkup(<ConflictCenter locale="zh-CN" view={view("active_local", "delete_conflict")} onResolve={() => undefined} />);

    expect(html).not.toContain(">保留本地<");
    expect(html).toContain("只能接受平台删除");
  });

  it("explains instead of offering choices when the projection grants no resolution", () => {
    const html = renderToStaticMarkup(<ConflictCenter locale="zh-CN" view={view("local_continuation")} onResolve={() => undefined} />);

    expect(html).toContain("此设备当前不可裁决");
    expect(html).not.toContain(">接受平台<");
  });

  it("requires explicit confirmation before resolving high-risk or delete conflicts, locks across cards while resolving, and reloads review_stale items", async () => {
    const onResolve = vi.fn();
    const onRefresh = vi.fn();
    const multiView = parseConflictCenterViewModel({
      schemaVersion: 1,
      kind: "conflict_center",
      readGeneration: 2,
      candidateSetVersion: 1,
      freshness: { source: "active_local", serverRevision: 9, observedAt: "2026-08-20T06:02:00Z" },
      conflicts: [
        {
          candidateId: "c-high",
          candidateKind: "field_conflict",
          entityDisplay: "north.capital",
          fieldDisplay: "Nameserver",
          group: "dns",
          risk: "high",
          note: "NS 变更",
          baseValue: "ns1.old.test",
          localValue: "ns1.local.test",
          remoteValue: "ns1.remote.test",
          comparisonServerRevision: 9,
          currentValueHash: hash,
          status: "pending",
          resolutionAdmission: { state: "available", candidateId: "c-high", expectedRevision: 9, expectedCandidateVersion: 1, expectedCurrentValueHash: hash, choices: ["keep_local", "accept_remote"] },
        },
        {
          candidateId: "c-stale",
          candidateKind: "field_conflict",
          entityDisplay: "stale.test",
          fieldDisplay: "BIN",
          group: "price",
          risk: "normal",
          note: "旧快照",
          baseValue: "100",
          localValue: "120",
          remoteValue: "130",
          comparisonServerRevision: 8,
          currentValueHash: hash,
          status: "review_stale",
          resolutionAdmission: { state: "unavailable" },
        },
      ],
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<ConflictCenter locale="zh-CN" view={multiView} resolvingId={null} onResolve={onResolve} onRefresh={onRefresh} />);
      });

      const refreshBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "重新读取")!;
      await act(async () => { refreshBtn.click(); });
      expect(onRefresh).toHaveBeenCalledOnce();

      const keepLocalBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("保留本地"))!;
      await act(async () => { keepLocalBtn.click(); });
      expect(onResolve).not.toHaveBeenCalled();
      expect(container.textContent).toContain("确认高风险冲突裁决");

      const confirmBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "保留本地 · 确认裁决")!;
      expect(confirmBtn.disabled).toBe(true);
      const ackBox = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((el) =>
        el.labels?.[0]?.textContent?.includes("我已核对完整差异并确认执行该裁决"),
      )!;
      await act(async () => { ackBox.click(); });
      expect(confirmBtn.disabled).toBe(false);
      await act(async () => { confirmBtn.click(); });
      expect(onResolve).toHaveBeenCalledExactlyOnceWith("c-high", "keep_local");

      await act(async () => {
        root.render(<ConflictCenter locale="zh-CN" view={multiView} resolvingId="other-id" onResolve={onResolve} onRefresh={onRefresh} />);
      });
      const disabledRefreshBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent === "重新读取")!;
      const disabledKeepBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("保留本地"))!;
      expect(disabledRefreshBtn.disabled).toBe(true);
      expect(disabledKeepBtn.disabled).toBe(true);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
