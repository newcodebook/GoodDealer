import { describe, expect, it } from "vitest";

import {
  adminBoundaryCopy,
  adminBoundaryPresentations,
  defaultLocale,
  getAdminBoundaryCopy,
  isAdminBoundaryPresentation,
  parseAdminBoundaryPresentation,
} from "./admin-boundary-entry";
import { enUSAdminBoundary } from "./locales/admin-boundary-en-us";
import { zhCNAdminBoundary } from "./locales/admin-boundary-zh-cn";

describe("Admin Web boundary entry", () => {
  it("exposes defaultLocale and only the two production boundary presentations", () => {
    expect(defaultLocale).toBe("zh-CN");
    expect(adminBoundaryPresentations).toEqual([
      "adminShell",
      "adminAccess",
    ]);
    expect(adminBoundaryCopy["zh-CN"]).toBe(zhCNAdminBoundary);
    expect(adminBoundaryCopy["en-US"]).toBe(enUSAdminBoundary);
    expect(getAdminBoundaryCopy("zh-CN", "adminShell")).toBe(zhCNAdminBoundary.adminShell);
    expect(getAdminBoundaryCopy("en-US", "adminAccess")).toBe(enUSAdminBoundary.adminAccess);
    for (const presentation of adminBoundaryPresentations) {
      expect(isAdminBoundaryPresentation(presentation)).toBe(true);
      expect(parseAdminBoundaryPresentation(presentation)).toBe(presentation);
    }
  });

  it("excludes internal disclosure strings and noLoginNote from the unauthenticated gate copy", () => {
    const serialized = JSON.stringify([zhCNAdminBoundary.adminAccess, enUSAdminBoundary.adminAccess]);
    for (const forbidden of [
      "gd_staff_session",
      "admin:boundary:read",
      "@gooddealer/protocol/admin",
      "admin-http",
      "noLoginNote",
    ]) {
      expect(serialized, forbidden).not.toContain(forbidden);
    }
    expect("noLoginNote" in zhCNAdminBoundary.adminAccess).toBe(false);
    expect("noLoginNote" in enUSAdminBoundary.adminAccess).toBe(false);
  });

  it("rejects console presentations, account presentations, and invalid locales", () => {
    for (const forbidden of [
      "adminDashboard",
      "adminCustomers",
      "adminLicenses",
      "adminFleet",
      "adminRevenue",
      "adminInfra",
      "adminSupport",
      "adminAudit",
      "adminConfig",
      "adminAnnouncements",
      "accountShell",
      "signIn",
    ]) {
      expect(isAdminBoundaryPresentation(forbidden), forbidden).toBe(false);
      expect(() => parseAdminBoundaryPresentation(forbidden), forbidden).toThrow(TypeError);
      expect(() => getAdminBoundaryCopy("zh-CN", forbidden as never), forbidden).toThrow(TypeError);
    }
    expect(() => getAdminBoundaryCopy("fr-FR" as never, "adminAccess")).toThrow(RangeError);
  });
});
