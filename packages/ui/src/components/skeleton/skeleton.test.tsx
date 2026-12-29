import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Skeleton } from "./skeleton";

describe("Skeleton", () => {
  it("renders an aria-hidden placeholder bar by default", () => {
    const html = renderToStaticMarkup(<Skeleton width={160} height={18} />);

    expect(html).toContain("gd-skeleton");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("width:160px");
    expect(html).toContain("height:18px");
  });

  it("renders stacked bars with accessible loading semantics when label is supplied", () => {
    const html = renderToStaticMarkup(<Skeleton lines={3} label="Loading assets" />);

    expect(html).toContain("gd-skeleton-stack");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading assets"');
    expect(html.match(/gd-skeleton"/gu)).toHaveLength(3);
  });
});
