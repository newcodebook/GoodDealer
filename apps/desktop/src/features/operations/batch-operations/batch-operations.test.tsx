// @vitest-environment happy-dom
import { parseBatchOperationViewModel, projectBatchOperationList, type BatchOperationViewModel } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BatchDetail, BatchList, batchDetailMode, type BatchJobSummary } from "./index";
import { batchPhaseLabel } from "./batch-phase-badge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function batch(phase: BatchOperationViewModel["phase"], highRisk: boolean): BatchOperationViewModel {
  const actions = phase === "awaiting_approval" ? ["approve", "cancel"] : phase === "running" ? ["cancel"] : phase === "partially_failed" ? ["retry_failed"] : [];
  return parseBatchOperationViewModel({
    schemaVersion: 1,
    kind: "batch_operation",
    batchId: "b-1",
    planId: "p-1",
    planHash: "0".repeat(64),
    title: "批量改价",
    createdAt: "2026-08-20T06:02:00Z",
    source: "active_local",
    commandAdmission: "proven",
    phase,
    summary: {
      targetDomainCount: 3, platformCount: 1, requestOrFileCount: 3, automaticCount: 3, manualCount: 0,
      conflictCount: 0, unsupportedCount: 0, highRiskCount: highRisk ? 1 : 0,
      retryableCount: phase === "partially_failed" ? 1 : 0, outcomeUnknownCount: 0, estimatedDurationLabel: "约 1 分钟",
    },
    groups: [{ id: "g-1", platform: "Atom", account: "主账户", actionLabel: "修改价格", itemCount: 3, result: "planned" }],
    itemWindow: {
      totalItems: 3,
      startIndex: 0,
      items: [{
        id: "i-1", domain: "goldrail.com", platform: "注册商", account: "主账户", fieldLabel: "Nameserver",
        oldValue: "ns.spaceship.com", newValue: "cloudflare.com", sourceLabel: "迁移", risk: highRisk ? "high" : "standard",
        executionMode: "automatic", result: phase === "completed" ? "succeeded" : "planned", detail: null,
      }],
    },
    availableActions: actions,
  });
}

describe("Batch operations presentation", () => {
  it("maps every phase to exactly one detail mode", () => {
    expect(batchDetailMode("awaiting_approval")).toBe("plan");
    expect(batchDetailMode("running")).toBe("run");
    expect(batchDetailMode("partially_failed")).toBe("result");
    expect(batchDetailMode("rolled_back")).toBe("result");
  });

  it("offers approval with exact counts only for an approvable plan", () => {
    const plan = renderToStaticMarkup(<BatchDetail locale="zh-CN" batch={batch("awaiting_approval", true)} onBack={() => undefined} onApprove={() => undefined} />);
    const running = renderToStaticMarkup(<BatchDetail locale="zh-CN" batch={batch("running", true)} onBack={() => undefined} onApprove={() => undefined} />);

    expect(plan).toContain("确认并开始执行");
    expect(plan).toContain("将提交");
    expect(plan).toContain("项高风险");
    expect(running).not.toContain("确认并开始执行");
    expect(running).toContain("RUNNING");
  });

  it("offers retry only when the Host admits it for a partial failure", () => {
    const partial = renderToStaticMarkup(<BatchDetail locale="zh-CN" batch={batch("partially_failed", false)} onBack={() => undefined} onRetryFailed={() => undefined} />);
    const done = renderToStaticMarkup(<BatchDetail locale="zh-CN" batch={batch("completed", false)} onBack={() => undefined} onRetryFailed={() => undefined} />);

    expect(partial).toContain("重试失败项");
    expect(done).not.toContain("重试失败项");
  });

  it("lists jobs with their phase and footer count", () => {
    const job: BatchJobSummary = {
      id: "b-1", title: "上架到 Atom", ruleLabel: "新建 Listing", targetCount: 512, platform: "Atom", account: "主账户",
      createdLabel: "今日 11:20", completedAt: "2026-08-20T12:00:00Z", phase: "completed", progressPercent: 100, highRisk: false, plannedCounts: null,
      resultCounts: { succeeded: 512, waitingRemote: 0, retryable: 0, outcomeUnknown: 0, manual: 0, failedFinal: 0 },
    };
    const html = renderToStaticMarkup(<BatchList locale="zh-CN" jobs={[job]} />);

    expect(html).toContain("上架到 Atom");
    expect(html).toContain("已完成");
    expect(html).toContain("共 1 个批次");
  });

  it("labels plans that never ran by their plan state, not an execution phase", () => {
    expect(batchPhaseLabel("zh-CN", "approved")).toBe("待确认执行");
    expect(batchPhaseLabel("zh-CN", "awaiting_approval")).toBe("计划待确认");
    expect(batchPhaseLabel("zh-CN", "expired")).toBe("已过期");
    expect(batchPhaseLabel("zh-CN", "queued")).toBe("排队中");
    expect(batchPhaseLabel("zh-CN", "running")).toBe("执行中");
    expect(batchDetailMode("approved")).toBe("plan");
  });

  it("renders a Host projection without a creation notice, invented labels or a detail affordance", () => {
    const view = projectBatchOperationList([{
      schemaVersion: 1, kind: "batch_operations", readGeneration: 1,
      freshness: { source: "active_local", readOnlyReason: null, serverRevision: 1, lastReplicationActivityAt: null, lastSuccessfulProviderObservationAt: null, canEdit: true },
      totalRows: 1,
      window: { startIndex: 0, size: 200, rows: [{
        title: "Nameserver change", operationKind: "dns_change", planPhase: "approved", operationPhase: "completed",
        riskLevel: "standard", itemCount: 1, targetCount: 1, createdAt: "2026-08-19T10:00:00Z", completedAt: "2026-08-20T12:00:00Z",
        providerKinds: [], planned: { automatic: 1, manual: 0, unsupported: 0, conflict: 0, excluded: 0, highRisk: 0 },
        results: { queued: 0, running: 0, succeeded: 1, waitingRemote: 0, manualActionRequired: 0, failedRetryable: 0, outcomeUnknown: 0, failedFinal: 0, cancelled: 0, rolledBack: 0 },
      }] },
    }]);
    const html = renderToStaticMarkup(
      <BatchList locale="zh-CN" jobs={view.items} creationAvailability={view.creationAvailability} today="2026-08-20" onCreateFromLibrary={() => undefined} />,
    );

    // The workbench above this list creates these batches, so the list must not deny it.
    expect(html).not.toContain("batch-list-notice");
    expect(html).not.toContain("暂不能创建");
    expect(html).not.toContain("去域名管理新建");
    expect(html).toContain("Nameserver change");
    const openable = renderToStaticMarkup(<BatchList locale="zh-CN" jobs={view.items} today="2026-08-20" onOpen={() => undefined} />);
    expect(openable.match(/<svg/gu)?.length ?? 0).toBeGreaterThan(html.match(/<svg/gu)?.length ?? 0);
    expect(html).not.toContain("点击行查看详情与执行");
    expect(openable).toContain("点击行查看详情与执行");
    expect(renderToStaticMarkup(<BatchList locale="zh-CN" jobs={view.items} today="2026-08-21" />)).toMatch(/今日完成[^]*?>0</u);
  });

  it("filters batch jobs case-insensitively by platform or title", async () => {
    const jobs: readonly BatchJobSummary[] = [
      {
        id: "b-1", title: "Afternic BIN update", ruleLabel: "Reprice", targetCount: 2, platform: "Afternic", account: "MainDesk",
        createdLabel: "11:20", completedAt: null, phase: "completed", progressPercent: 100, highRisk: false, plannedCounts: null, resultCounts: null,
      },
      {
        id: "b-2", title: "SellerHub delist", ruleLabel: "Remove", targetCount: 1, platform: "Spaceship", account: "Ops",
        createdLabel: "11:30", completedAt: null, phase: "completed", progressPercent: 100, highRisk: false, plannedCounts: null, resultCounts: null,
      },
    ];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<BatchList locale="zh-CN" jobs={jobs} />);
      });
      const search = container.querySelector<HTMLInputElement>("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "maindesk");
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const rows = container.querySelectorAll("tbody tr");
      expect(rows.length).toBe(1);
      expect(rows[0]?.textContent).toContain("Afternic BIN update");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
