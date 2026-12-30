import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DesignHost } from "./design-host";
import { designScreens } from "./design-screens";

const forbiddenTruthClaims = [
  "web_execution",
  "SIEM",
  "me-south-1",
  "Reset 2FA",
  "RETAINED",
  "Impersonate",
] as const;

describe("Admin Web design host", () => {
  it("lists all 12 screens once, marks all designed, and labels mock data", () => {
    const ids = designScreens().map((screen) => screen.id);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
    for (const id of [
      "access",
      "shell",
      "dashboard",
      "customers",
      "licenses",
      "revenue",
      "fleet",
      "infra",
      "audit",
      "support",
      "announcements",
      "config",
    ]) {
      expect(ids).toContain(id);
    }
    const markup = renderToStaticMarkup(<DesignHost initialScreenId="access" />);
    expect(markup).toContain("MOCK DATA · NOT PRODUCTION");
    expect(markup).not.toContain('type="password"');
    expect(markup).not.toContain("<form");
  });

  it("renders every screen variant in zh-CN and en-US without undefined or forbidden claims", () => {
    for (const screen of designScreens()) {
      expect(screen.status, screen.id).toBe("designed");
      if (screen.render === undefined) continue;
      for (const variant of screen.variants ?? [{ id: "default", label: "default" }]) {
        for (const locale of ["zh-CN", "en-US"] as const) {
          const markup = renderToStaticMarkup(
            <>
              {screen.render({
                variant: variant.id,
                locale,
                navigate: () => undefined,
                maintenance: false,
                onMaintenanceChange: () => undefined,
              })}
            </>,
          );
          expect(markup.length, `${screen.id}/${variant.id}/${locale}`).toBeGreaterThan(0);
          expect(markup, `${screen.id}/${variant.id}/${locale}`).not.toContain("undefined");
          for (const claim of forbiddenTruthClaims) {
            expect(markup, `${screen.id}/${variant.id}/${locale} forbidden:${claim}`).not.toContain(claim);
          }
        }
      }
    }
  });

  it("keeps Tier-3 danger actions disabled until acknowledged", () => {
    const renderVariant = (id: string, variant: string) => {
      const screen = designScreens().find((item) => item.id === id);
      return renderToStaticMarkup(
        <>
          {screen?.render?.({
            variant,
            locale: "en-US",
            navigate: () => undefined,
            maintenance: false,
            onMaintenanceChange: () => undefined,
          })}
        </>,
      );
    };
    expect(renderVariant("fleet", "revoke")).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*D-8794/u);
    expect(renderVariant("revenue", "refund")).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*TX-88211/u);
    expect(renderVariant("config", "confirm")).toMatch(/<button[^>]*disabled=""[^>]*>Enable maintenance mode/u);
  });
});
