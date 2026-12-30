import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { getAdminCopy } from "./admin-copy";
import { adminPresentations } from "./admin-copy-types";
import {
  adminPresentationCopyInventory,
  reconciledAdminExactBrandCopyKeyCount,
  reconciledAdminLocaleKeyCount,
  reconciledAdminPresentationCount,
} from "./admin-presentation-inventory";
import { enUSAdmin } from "./locales/admin-en-us";
import { zhCNAdmin } from "./locales/admin-zh-cn";

describe("Admin Web copy", () => {
  it("keeps locale keys complete and reconciles character-exact brand copy", () => {
    let localeKeyCount = 0;
    let exactBrandCopyKeyCount = 0;
    expect(adminPresentations.length).toBe(reconciledAdminPresentationCount);
    for (const presentation of adminPresentations) {
      const zhKeys = Object.keys(zhCNAdmin[presentation]);
      const inventory = adminPresentationCopyInventory[presentation];
      const source = readFileSync(
        resolve(import.meta.dirname, "../../../brand/ui_kits/admin-web", inventory.source),
        "utf8",
      );
      const exactKeys = Object.values(zhCNAdmin[presentation]).filter((value) => value.length >= 3 && source.includes(value));
      expect(Object.keys(enUSAdmin[presentation]), presentation).toEqual(zhKeys);
      expect(zhKeys.length, presentation).toBe(inventory.localeKeyCount);
      expect(exactKeys.length, presentation).toBe(inventory.exactBrandCopyKeys);
      localeKeyCount += zhKeys.length;
      exactBrandCopyKeyCount += exactKeys.length;
    }
    expect(localeKeyCount).toBe(reconciledAdminLocaleKeyCount);
    expect(exactBrandCopyKeyCount).toBe(reconciledAdminExactBrandCopyKeyCount);
  });

  it("rejects unknown presentations and locales", () => {
    expect(() => getAdminCopy("zh-CN", "unknown" as never)).toThrow(TypeError);
    expect(() => getAdminCopy("fr-FR" as never, "adminShell")).toThrow();
  });

  it("excludes forbidden kit claims across all admin presentations", () => {
    const serialized = JSON.stringify([zhCNAdmin, enUSAdmin]);
    for (const forbidden of [
      "web_execution",
      "网页端执行",
      "以客户身份查看",
      "Sunset",
      "RETAINED",
      "LocalContinuation",
      "iPhone",
      "iPad",
      "PayPal",
      "短信验证码",
      "重置 2FA",
      "默认试用",
      "免费体验",
      "试用中",
      "永久买断",
      "SIEM",
      "Afternic 回调",
      "创建安全结账链接",
      "最长 24 小时",
      "At most 24 hours",
    ]) {
      expect(serialized, forbidden).not.toContain(forbidden);
    }
    expect(serialized).not.toMatch(/(?<!不提供)免费试用/u);
    expect(serialized).not.toMatch(/(?<!No )free trial/iu);
  });
});
