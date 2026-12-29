import { invoke } from "@tauri-apps/api/core";
import {
  manualTaskRecheckRequestSchema,
  parseManualTaskRecheckResponse,
  parseWorkflowCapabilitiesCatalog,
  parseWorkflowPlanApproveResponse,
  parseWorkflowPlanCancelResponse,
  parseWorkflowPlanPreviewResponse,
  parseWorkflowPlanStatusResponse,
  workflowPlanApproveRequestSchema,
  workflowPlanCancelRequestSchema,
  workflowPlanPreviewRequestSchema,
  workflowPlanStatusRequestSchema,
  type WorkflowsPort,
} from "@gooddealer/client-core";

import { encodeV2WireJson, rethrowV2CommandError } from "./provider-connections";

/** Creates the narrow Tauri V2 adapter for capability descriptors, workflow DAG lifecycle, and manual rechecks. */
export function createWorkflowsPort(): WorkflowsPort {
  return {
    async readCapabilities() {
      try {
        return parseWorkflowCapabilitiesCatalog(await invoke<unknown>("workflow_capabilities_read"));
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async previewPlan(request) {
      const parsed = workflowPlanPreviewRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid workflow plan preview request");
      }
      try {
        const wire = await invoke<unknown>("workflow_plan_preview", encodeV2WireJson(parsed.data));
        return parseWorkflowPlanPreviewResponse(wire);
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async approvePlan(request) {
      const parsed = workflowPlanApproveRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid workflow plan approve request");
      }
      try {
        const wire = await invoke<unknown>("workflow_plan_approve", encodeV2WireJson(parsed.data));
        return parseWorkflowPlanApproveResponse(wire);
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async readStatus(request = {}) {
      const parsed = workflowPlanStatusRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid workflow plan status request");
      }
      try {
        const wire = await invoke<unknown>("workflow_plan_status", encodeV2WireJson(parsed.data));
        return parseWorkflowPlanStatusResponse(wire);
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async cancelPlan(planId) {
      const parsed = workflowPlanCancelRequestSchema.safeParse({
        schemaVersion: 2,
        planId,
      });
      if (!parsed.success) {
        throw new TypeError("invalid workflow plan cancel request");
      }
      try {
        const wire = await invoke<unknown>("workflow_plan_cancel", encodeV2WireJson(parsed.data));
        return parseWorkflowPlanCancelResponse(wire);
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async recheckManualTask(taskId) {
      const parsed = manualTaskRecheckRequestSchema.safeParse({
        schemaVersion: 2,
        taskId,
      });
      if (!parsed.success) {
        throw new TypeError("invalid manual task recheck request");
      }
      try {
        const wire = await invoke<unknown>("manual_task_recheck", encodeV2WireJson(parsed.data));
        return parseManualTaskRecheckResponse(wire);
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },
  };
}
