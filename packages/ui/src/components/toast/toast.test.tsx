import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ToastRegion } from "./toast";

describe("ToastRegion", () => {
  it("renders nothing when the toast queue is empty", () => {
    expect(renderToStaticMarkup(<ToastRegion items={[]} label="Notifications" />)).toBe("");
  });

  it("renders semantic status and alert roles with optional dismiss controls", () => {
    const html = renderToStaticMarkup(
      <ToastRegion
        label="Notifications"
        dismissLabel="Dismiss"
        onDismiss={vi.fn()}
        items={[
          { id: "1", tone: "success", title: "Saved example.com", detail: "Synced locally" },
          { id: "2", tone: "danger", title: "Sync error" },
        ]}
      />,
    );

    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Notifications"');
    expect(html).toContain("gd-toast--success");
    expect(html).toContain("gd-toast--danger");
    expect(html).toContain('role="status"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Saved example.com");
    expect(html).toContain("Synced locally");
    expect(html).toContain('aria-label="Dismiss"');
  });
});
