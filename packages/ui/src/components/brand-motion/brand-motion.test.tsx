import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BrandMotion, type BrandMotionVariant } from "../../index";

const expectedSubclasses: Readonly<Record<BrandMotionVariant, readonly string[]>> = {
  strike: ["disc", "detail", "flash", "shock", "sweep"],
  seam: ["half hl", "half hr", "seal"],
  ripple: ["r r3", "r r2", 'class="r"', "node"],
  spin: ['class="mk"'],
  gilt: ["sweep"],
  draw: ["solid", "ln"],
  unlock: ["kcore", "key", "kflash"],
  failover: ["glow", "goldL", "blueL", "blueR", "goldR", "tok"],
  active: ["ahalo", "apulse"],
};

describe("BrandMotion", () => {
  it("renders every brand variant with its canonical binding classes", () => {
    for (const [variant, selectors] of Object.entries(expectedSubclasses) as [BrandMotionVariant, readonly string[]][]) {
      const html = renderToStaticMarkup(<BrandMotion variant={variant} />);
      expect(html).toContain(`gd-brand-motion gd-${variant}`);
      expect(html).toContain(`data-brand-motion="${variant}"`);
      for (const selector of selectors) {
        expect(html, `${variant} should contain ${selector}`).toContain(selector);
      }
    }
  });

  it("applies playback modifiers for one-shot and paused states", () => {
    expect(renderToStaticMarkup(<BrandMotion variant="draw" play="once" />)).toContain("gd-motion--once");
    expect(renderToStaticMarkup(<BrandMotion variant="unlock" play="paused" />)).toContain("gd-motion--paused");
    expect(renderToStaticMarkup(<BrandMotion variant="ripple" />)).not.toContain("gd-motion--");
    for (const variant of ["strike", "seam", "unlock", "failover"] as const) {
      const html = renderToStaticMarkup(<BrandMotion variant={variant} play="once" />);
      expect(html).toContain(`gd-brand-motion gd-${variant} gd-motion--once`);
    }
    const motionCss = readFileSync(new URL("../../tokens/motion.css", import.meta.url), "utf8");
    const brandMotionCss = readFileSync(new URL("./brand-motion.css", import.meta.url), "utf8");
    for (const name of ["gd-strike-detail-once", "gd-seam-seal-once", "gd-unlock-turn-once", "gd-fo-goldR-once"]) {
      expect(motionCss).toContain(`@keyframes ${name}`);
      expect(brandMotionCss).toContain(name);
    }
  });

  it("exposes img semantics only when a label is provided and hides decorative SVGs", () => {
    const decorative = renderToStaticMarkup(<BrandMotion variant="unlock" />);
    expect(decorative).toContain('aria-hidden="true"');
    expect(decorative).not.toContain('role="img"');

    const labelled = renderToStaticMarkup(<BrandMotion variant="ripple" label="GoodDealer" />);
    expect(labelled).toContain('role="img"');
    expect(labelled).toContain('aria-label="GoodDealer"');
    expect(labelled).not.toContain('aria-hidden="true"');
  });

  it("isolates gradient defs IDs across sibling instances", () => {
    const html = renderToStaticMarkup(
      <>
        <BrandMotion variant="ripple" />
        <BrandMotion variant="ripple" />
      </>,
    );
    const ids = [...html.matchAll(/linearGradient id="([^"]+)"/gu)].map((match) => match[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});
