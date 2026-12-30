import { describe, expect, it } from "vitest";

import {
  accountBoundaryCopy,
  accountBoundaryPresentations,
  defaultLocale,
  getAccountBoundaryCopy,
  isAccountBoundaryPresentation,
  parseAccountBoundaryPresentation,
} from "./account-boundary-entry";
import { enUSAccountBoundary } from "./locales/account-boundary-en-us";
import { zhCNAccountBoundary } from "./locales/account-boundary-zh-cn";

describe("Account Web boundary entry", () => {
  it("exposes defaultLocale and only the three production boundary presentations", () => {
    expect(defaultLocale).toBe("zh-CN");
    expect(accountBoundaryPresentations).toEqual([
      "accountShell",
      "accountAccess",
      "accountLicense",
    ]);
    expect(accountBoundaryCopy["zh-CN"]).toBe(zhCNAccountBoundary);
    expect(accountBoundaryCopy["en-US"]).toBe(enUSAccountBoundary);
    expect(getAccountBoundaryCopy("zh-CN", "accountShell")).toBe(zhCNAccountBoundary.accountShell);
    expect(getAccountBoundaryCopy("en-US", "accountAccess")).toBe(enUSAccountBoundary.accountAccess);
    expect(getAccountBoundaryCopy("en-US", "accountLicense")).toBe(enUSAccountBoundary.accountLicense);
    for (const presentation of accountBoundaryPresentations) {
      expect(isAccountBoundaryPresentation(presentation)).toBe(true);
      expect(parseAccountBoundaryPresentation(presentation)).toBe(presentation);
    }
  });

  it("rejects console presentations, desktop presentations, and invalid locales", () => {
    for (const forbidden of [
      "accountDevices",
      "accountBilling",
      "accountSecurity",
      "accountCloudData",
      "accountSettings",
      "accountDownload",
      "adminShell",
      "signIn",
    ]) {
      expect(isAccountBoundaryPresentation(forbidden), forbidden).toBe(false);
      expect(() => parseAccountBoundaryPresentation(forbidden), forbidden).toThrow(TypeError);
      expect(() => getAccountBoundaryCopy("zh-CN", forbidden as never), forbidden).toThrow(TypeError);
    }
    expect(() => getAccountBoundaryCopy("fr-FR" as never, "accountAccess")).toThrow(RangeError);
  });
});
