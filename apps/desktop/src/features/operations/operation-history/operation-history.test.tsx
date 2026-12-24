// @vitest-environment happy-dom
import { parseOperationHistoryViewModel, projectOperationHistory, type HistoryRead, type OperationHistoryViewModel } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { OperationHistory } from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type EntryInput = Record<string, unknown>;

function entry(id: string, overrides: EntryInput = {}): EntryInput {
  return {
    revisionId: id, revisionLabel: id.replace("rev-", ""), occurredAt: "2026-08-20T06:02:00Z", actorLabel: "MacBook Pro",
    scope: "batch", actionLabel: "批量改价", platformLabel: "Atom", itemCount: 3, state: "synced", risk: "standard",
    diffs: [{ entityLabel: "vault.io", fieldLabel: "BIN", oldValue: "3,000.00", newValue: "2,760.00" }],
    reversible: true, availableActions: ["plan_reversal"], lateExecution: null, ...overrides,
  };
}

function view(entries: readonly EntryInput[], selected: string, standby = false): OperationHistoryViewModel {
  return parseOperationHistoryViewModel({
    schemaVersion: 1, kind: "operation_history",
    source: standby ? "standby_cloud" : "active_local", commandAdmission: standby ? "unavailable" : "proven",
    selectedRevisionId: selected, totalRevisions: 3, changesToday: 3, pendingRevisionCount: 0,
    entries: standby ? entries.map((item) => ({ ...item, availableActions: [] })) : entries,
  });
}

describe("Operation history", () => {
  it("offers rollback for a reversible Revision and shows its field diffs", () => {
    const html = renderToStaticMarkup(<OperationHistory locale="zh-CN" view={view([entry("rev-8241")], "rev-8241")} onPlanReversal={() => undefined} />);

    expect(html).toContain("回滚此 Revision");
    expect(html).toContain("字段变更 · 示例 1 / 3");
    expect(html).toContain("vault.io");
  });

  it("never offers rollback for cloud pulls or late executions and explains late execution provenance", () => {
    const late = entry("rev-8233", {
      state: "late_execution", reversible: false, availableActions: [],
      lateExecution: { sourceDeviceLabel: "Mac mini", leaseEpoch: 40, receivedAt: "2026-08-19T08:41:00Z", evidenceLevel: "provider_observed" },
    });
    const html = renderToStaticMarkup(<OperationHistory locale="zh-CN" view={view([late], "rev-8233")} onPlanReversal={() => undefined} />);

    expect(html).not.toContain("回滚此 Revision");
    expect(html).toContain("Mac mini（Epoch 40）");
    expect(html).toContain("平台观测");
  });

  it("removes rollback from a Standby view", () => {
    const html = renderToStaticMarkup(<OperationHistory locale="zh-CN" view={view([entry("rev-8241")], "rev-8241", true)} onPlanReversal={() => undefined} />);

    expect(html).toContain("当前为只读视图");
    expect(html).not.toContain("回滚此 Revision");
  });

  it("renders the Host ledger read-only with sync outcomes, unknown previous values and a newest-only notice", () => {
    const read: HistoryRead = {
      schemaVersion: 1, kind: "history", readGeneration: 1,
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      totalRows: 2, pendingRows: 1, changesToday: 2,
      window: { startIndex: 0, size: 2, rows: [
        { localRevision: 9, entityId: "ledger.test", operation: "edit", committedAt: "2026-08-20T06:02:00Z", state: "conflicted", serverRevision: null,
          changes: [{ fieldPath: "note", value: "new note" }] },
        { localRevision: 8, entityId: "gone.test", operation: "delete", committedAt: "2026-08-20T06:01:00Z", state: "rejected", serverRevision: null, changes: [] },
      ] },
    };
    // A two-row window stands in for the newest revisions of a larger ledger.
    const projected = projectOperationHistory([read], {
      create: "添加资产", edit: "编辑资产", delete: "删除资产", actor: "本地工作区", platform: "资产库", empty: "（空）",
      fields: { note: "备注", portfolioId: "组合", tags: "标签", targetPrice: "目标价" },
    }, "rev-9");
    const html = renderToStaticMarkup(<OperationHistory locale="zh-CN" view={{ ...projected, totalRevisions: 900 }} onSelect={() => undefined} />);

    expect(html).toContain("冲突");
    expect(html).toContain("被拒绝");
    expect(html).toContain("删除资产 · gone.test");
    expect(html).toContain("new note");
    expect(html).toContain("显示最新 2 / 共 900 个 Revision");
    expect(html).toContain("当前变更账本暂仅支持查阅，回滚能力尚未开放。");
    expect(html).not.toContain("回滚此 Revision");
  });

  it("supports case-insensitive domain search and clickable domain links when onOpenAsset is supplied", async () => {
    const onOpenAsset = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <OperationHistory
            locale="zh-CN"
            view={view([
              entry("rev-8241"),
              entry("rev-8240", {
                platformLabel: "Spaceship",
                diffs: [{ entityLabel: "alpha.ai", fieldLabel: "BIN", oldValue: "1,000.00", newValue: "1,500.00" }],
              }),
            ], "rev-8241")}
            onOpenAsset={onOpenAsset}
          />,
        );
      });

      const search = container.querySelector<HTMLInputElement>("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "ALPHA.AI");
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const rows = container.querySelectorAll("tbody tr");
      expect(rows.length).toBe(1);
      expect(rows[0]?.textContent).toContain("rev 8240");

      const domainBtn = container.querySelector<HTMLButtonElement>(".gd-inline-link");
      expect(domainBtn?.textContent).toBe("vault.io");
      await act(async () => { domainBtn!.click(); });
      expect(onOpenAsset).toHaveBeenCalledExactlyOnceWith("vault.io");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
