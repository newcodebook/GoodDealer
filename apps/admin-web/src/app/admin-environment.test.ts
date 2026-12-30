import { describe, expect, it } from "vitest";

import { adminEnvironmentLabelKey, parseAdminWebEnvironment } from "./admin-environment";

describe("parseAdminWebEnvironment", () => {
  it("accepts the three deployment targets", () => {
    expect(parseAdminWebEnvironment("development")).toBe("development");
    expect(parseAdminWebEnvironment("staging")).toBe("staging");
    expect(parseAdminWebEnvironment("production")).toBe("production");
  });

  it.each(["", "prod", "PRODUCTION", undefined, 1])("rejects %s", (value) => {
    expect(() => parseAdminWebEnvironment(value)).toThrow(TypeError);
  });

  it("maps every environment to its shell label key", () => {
    expect(adminEnvironmentLabelKey("development")).toBe("envDevelopment");
    expect(adminEnvironmentLabelKey("staging")).toBe("envStaging");
    expect(adminEnvironmentLabelKey("production")).toBe("envProduction");
  });
});
