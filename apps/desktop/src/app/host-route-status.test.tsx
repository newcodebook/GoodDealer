// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HostRouteStatus } from "./host-route-status";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const copy = { loading: "Loading reads", loadFailed: "Read failed", retryRead: "Retry read" };

describe("Host route status", () => {
  it("shows loading without a retry control", () => {
    const onRetry = vi.fn();
    const html = renderToStaticMarkup(<HostRouteStatus state={{ kind: "loading" }} copy={copy} onRetry={onRetry} />);
    expect(html).toContain("Loading reads");
    expect(html).not.toContain("Retry read");
  });

  it.each([
    ["alone", undefined],
    ["above stale rows", "Last rows"],
  ])("offers a retry on failure %s that restarts the read exactly once per press", async (_, staleNote) => {
    const onRetry = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(<HostRouteStatus state={{ kind: "failed" }} copy={copy} onRetry={onRetry} {...(staleNote === undefined ? {} : { staleNote })} />);
    });
    expect(container.textContent).toContain("Read failed");
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Retry read");
    await act(async () => { button!.click(); });
    expect(onRetry).toHaveBeenCalledTimes(1);
    await act(async () => { root.unmount(); });
  });

  it("says the rows under a failure are stale only when the route keeps them", () => {
    const failed = { kind: "failed" } as const;
    expect(renderToStaticMarkup(<HostRouteStatus state={failed} copy={copy} onRetry={vi.fn()} />)).not.toContain("Last rows");
    expect(renderToStaticMarkup(<HostRouteStatus state={failed} copy={copy} onRetry={vi.fn()} staleNote="Last rows" />)).toContain("Last rows");
  });
});
