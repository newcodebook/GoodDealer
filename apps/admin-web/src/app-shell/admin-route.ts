/**
 * All Admin Web routes. Only `boundary` has a registered Cloud endpoint today; operator console
 * business screens live exclusively inside visual-fixtures until their staff routes exist.
 */
export const adminRouteIds = [
  "boundary",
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
] as const;

export type AdminRouteId = (typeof adminRouteIds)[number];

export const productionAdminRouteIds = ["boundary"] as const satisfies readonly AdminRouteId[];

export function isAdminRouteId(value: unknown): value is AdminRouteId {
  return typeof value === "string" && (adminRouteIds as readonly string[]).includes(value);
}
