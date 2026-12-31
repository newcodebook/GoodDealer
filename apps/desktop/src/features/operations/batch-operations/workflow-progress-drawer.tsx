import {
  launchPlatformNames,
  normalizeProviderRuntimeErrorCode,
  type OpenManualTaskRecord,
  type WorkflowPlanStatus,
  type WorkflowsPort,
} from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Banner, Button, DomainName, EmptyState, IconButton, ListChecksIcon, Panel, RefreshCwIcon, Tag } from "@gooddealer/ui";
import { useCallback, useEffect, useState } from "react";

import { manualTaskKindLabel, workflowReconcileReasonLabel, workflowStepKindLabel, workflowStepStatusLabel } from "../workflow-labels";
import { batchPhaseLabel } from "./batch-phase-badge";
import { manualTaskInstruction, workflowDomainCount, workflowPlanTitle } from "../workflow-text";
import "./workflow-progress-drawer.css";

export interface WorkflowProgressDrawerProps {
  readonly locale: Locale;
  readonly writable: boolean;
  readonly workflows: WorkflowsPort;
  readonly revision?: number;
  readonly activePlanId?: string | null;
  readonly onChanged?: () => void;
}

function stepTone(status: string): "success" | "warning" | "danger" | "sync" | "neutral" {
  switch (status) {
    case "succeeded":
      return "success";
    case "running":
    case "queued":
    case "waiting_remote":
      return "sync";
    case "manual_action_required":
    case "outcome_unknown":
    case "failed_retryable":
      return "warning";
    case "failed_final":
    case "blocked":
    case "cancelled":
    case "rolled_back":
      return "danger";
    default:
      return "neutral";
  }
}

function canCancelPlan(plan: WorkflowPlanStatus): boolean {
  if (
    plan.planPhase === "cancelled" ||
    plan.planPhase === "expired" ||
    plan.planPhase === "completed"
  ) {
    return false;
  }
  return (
    plan.operationPhase === null ||
    plan.operationPhase === "queued" ||
    plan.operationPhase === "running"
  );
}

/**
 * Live V2 DAG workflow tracker & inline manual task recheck panel (ADR-0036).
 * Refreshes automatically when `revision` (driven by `"desktop-workspace-updated"`) advances.
 */
export function WorkflowProgressDrawer({
  locale,
  writable,
  workflows,
  revision,
  activePlanId = null,
  onChanged,
}: WorkflowProgressDrawerProps) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const [plans, setPlans] = useState<readonly WorkflowPlanStatus[]>([]);
  const [manualTasks, setManualTasks] = useState<readonly OpenManualTaskRecord[]>([]);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [busyCancelId, setBusyCancelId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ readonly tone: "success" | "warning"; readonly text: string } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await workflows.readStatus({ limit: 20 });
      setPlans(res.plans);
      setManualTasks(res.openManualTasks);
    } catch {
      /* Keep last observed workflow projection on transient read errors. */
    }
  }, [workflows]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, revision, activePlanId]);

  const handleCancel = async (planId: string) => {
    setBusyCancelId(planId);
    setNotice(null);
    try {
      await workflows.cancelPlan(planId);
      onChanged?.();
      await loadStatus();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setNotice({ tone: "warning", text: code ?? copy.workflowRecheckPending });
    } finally {
      setBusyCancelId(null);
    }
  };

  const handleRecheck = async (taskId: string) => {
    setBusyTaskId(taskId);
    setNotice(null);
    try {
      const resolved = await workflows.recheckManualTask(taskId);
      setNotice({
        tone: resolved ? "success" : "warning",
        text: resolved ? copy.workflowRecheckResolved : copy.workflowRecheckPending,
      });
      onChanged?.();
      await loadStatus();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setNotice({ tone: "warning", text: code ?? copy.workflowRecheckPending });
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <Panel
      title={copy.workflowDrawerTitle}
      actions={
        <IconButton size="sm" label={copy.retryRead} onClick={() => void loadStatus()}><RefreshCwIcon size={13} /></IconButton>
      }
    >
      <div className="wf-drawer">
        {notice ? <Banner tone={notice.tone} title={notice.text} /> : null}

        {plans.length === 0 ? (
          <EmptyState compact icon={<ListChecksIcon size={18} />} title={copy.workflowDrawerEmpty} description={copy.workflowDrawerEmptyHint} />
        ) : (
          plans.map((plan) => (
            <article
              key={plan.planId}
              className={`wf-drawer-plan${plan.planId === activePlanId ? " wf-drawer-plan--active" : ""}`}
            >
              <div className="wf-drawer-head">
                <div className="wf-drawer-title">
                  <strong>{workflowPlanTitle(locale, { ...plan, domainCount: workflowDomainCount(plan.steps) })}</strong>
                  <Tag>{launchPlatformNames[plan.primaryPlatform]}</Tag>
                  <Badge
                    tone={plan.workflowRiskLevel === "high" ? "danger" : "neutral"}
                    mono={false}
                  >
                    {plan.workflowRiskLevel === "high"
                      ? copy.workflowRiskHigh
                      : copy.workflowRiskStandard}
                  </Badge>
                  <Badge tone={stepTone(plan.operationPhase ?? plan.planPhase)} mono={false}>
                    {batchPhaseLabel(locale, plan.operationPhase ?? (plan.planPhase === "executing" ? "running" : plan.planPhase))}
                  </Badge>
                </div>

                {writable && canCancelPlan(plan) ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyCancelId === plan.planId}
                    onClick={() => void handleCancel(plan.planId)}
                  >
                    {copy.workflowCancelButton}
                  </Button>
                ) : null}
              </div>

              <div className="wf-drawer-steps">
                {plan.steps.map((step) => (
                  <div key={step.stepId} className="wf-drawer-step">
                    <div className="wf-drawer-step-main">
                      <span className="wf-drawer-mono">#{step.ordinal + 1}</span>
                      <span className="wf-drawer-mono"><DomainName domain={step.entityId} /></span>
                      <Tag>{launchPlatformNames[step.platform]}</Tag>
                      <span>{workflowStepKindLabel(locale, step.stepKind)}</span>
                      {step.dependsOnStepId ? (
                        <Tag>{copy.workflowDependsOn}</Tag>
                      ) : null}
                    </div>
                    <Badge tone={stepTone(step.effectiveStatus)} mono={false}>
                      {workflowStepStatusLabel(locale, step.effectiveStatus)}
                      {step.reconcileReason ? ` · ${workflowReconcileReasonLabel(locale, step.reconcileReason)}` : ""}
                    </Badge>
                  </div>
                ))}
              </div>
            </article>
          ))
        )}

        {manualTasks.length > 0 ? (
          <div className="wf-drawer-manual-list">
            <strong className="gd-t-label">{copy.workflowManualTasksHeader}</strong>
            {manualTasks.map((task) => (
              <div key={task.taskId} className="wf-drawer-manual-card">
                <div className="wf-drawer-manual-row">
                  <span className="wf-drawer-mono">
                    <DomainName domain={task.entityId} /> · {launchPlatformNames[task.platform]} · {manualTaskKindLabel(locale, task.taskKind)}
                  </span>
                  {writable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={busyTaskId === task.taskId}
                      icon={
                        busyTaskId === task.taskId ? (
                          <RefreshCwIcon size={12} className="gd-spin-icon" />
                        ) : undefined
                      }
                      onClick={() => void handleRecheck(task.taskId)}
                    >
                      {copy.workflowRecheckAction}
                    </Button>
                  ) : null}
                </div>
                <p className="gd-t-body-2">{manualTaskInstruction(locale, task)}</p>
                {task.verificationRecord ? (
                  <div className="wf-drawer-record">
                    TXT {task.verificationRecord.name} = {task.verificationRecord.value}
                  </div>
                ) : null}
                {task.targetNameservers.length > 0 ? (
                  <div className="wf-drawer-record">
                    NS: {task.targetNameservers.join(", ")}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
