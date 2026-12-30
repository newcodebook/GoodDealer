import { describe, expect, it } from "vitest";

import { ADMIN_LOCALE_KEY, initialAdminLocale, rememberAdminLocale } from "./admin-locale";

describe("initialAdminLocale", () => {
  it("uses the versioned storage key and prefers a remembered supported locale", () => {
    expect(ADMIN_LOCALE_KEY).toBe("gooddealer.admin.locale.v1");
    expect(initialAdminLocale({ getItem: (key) => (key === ADMIN_LOCALE_KEY ? "en-US" : null) }, ["zh-CN"])).toBe("en-US");
  });

  it("ignores an unsupported remembered value and matches navigator languages by primary subtag", () => {
    expect(initialAdminLocale({ getItem: () => "fr-FR" }, ["fr-FR", "en-GB"])).toBe("en-US");
    expect(initialAdminLocale(null, ["zh-TW"])).toBe("zh-CN");
  });

  it("falls back to the default locale when storage throws and no language matches", () => {
    expect(initialAdminLocale({ getItem: () => { throw new Error("blocked"); } }, ["de-DE"])).toBe("zh-CN");
  });
});

describe("rememberAdminLocale", () => {
  it("stores only the locale under ADMIN_LOCALE_KEY and tolerates blocked storage", () => {
    const writes: [string, string][] = [];
    rememberAdminLocale({ setItem: (key, value) => { writes.push([key, value]); } }, "en-US");
    expect(writes).toEqual([[ADMIN_LOCALE_KEY, "en-US"]]);
    expect(() => rememberAdminLocale({ setItem: () => { throw new Error("quota"); } }, "zh-CN")).not.toThrow();
  });
});
