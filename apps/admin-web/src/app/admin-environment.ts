export const adminWebEnvironments = ["development", "staging", "production"] as const;
export type AdminWebEnvironment = (typeof adminWebEnvironments)[number];

/** Strictly parses build-time deployment mode; unknown values fail the Vite build. */
export function parseAdminWebEnvironment(value: unknown): AdminWebEnvironment {
  if (value === "development" || value === "staging" || value === "production") {
    return value;
  }
  throw new TypeError(`Unsupported GOODDEALER_ADMIN_WEB_ENVIRONMENT: ${String(value)}`);
}

export function adminEnvironmentLabelKey(environment: AdminWebEnvironment): "envDevelopment" | "envStaging" | "envProduction" {
  switch (environment) {
    case "development": return "envDevelopment";
    case "staging": return "envStaging";
    case "production": return "envProduction";
  }
}
