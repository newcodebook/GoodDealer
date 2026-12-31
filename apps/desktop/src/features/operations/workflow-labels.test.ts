import { describe, expect, it } from "vitest";

import { manualTaskCapabilityLabel, manualTaskKindLabel, workflowReconcileReasonLabel, workflowStepKindLabel, workflowStepStatusLabel } from "./workflow-labels";

describe("Workflow labels", () => {
  it("names steps, statuses and reasons in the person's language", () => {
    expect(workflowStepKindLabel("zh-CN", "registrar_nameserver_update")).toBe("修改 Nameserver");
    expect(workflowStepKindLabel("en-US", "marketplace_listing_reprice")).toBe("Change price");
    expect(workflowStepStatusLabel("zh-CN", "manual_action_required")).toBe("需人工");
    expect(workflowReconcileReasonLabel("en-US", "provider_rejected")).toBe("Rejected by the platform");
    expect(manualTaskKindLabel("zh-CN", "nameserver_switch")).toBe("修改 Nameserver");
  });

  it("keeps a capability token it does not know instead of naming a different operation", () => {
    expect(manualTaskCapabilityLabel("en-US", "registrar_nameserver_update")).toBe("Update nameservers");
    expect(manualTaskCapabilityLabel("en-US", "registrar_transfer_out")).toBe("registrar_transfer_out");
    expect(manualTaskCapabilityLabel("en-US", "constructor")).toBe("constructor");
  });
});
