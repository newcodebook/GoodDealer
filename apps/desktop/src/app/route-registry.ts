import {
  getPresentationCopy,
  type DesktopPresentation,
  type Locale,
} from "@gooddealer/i18n";

import { isAppRouteId, parseAppRoute, type AppRoute, type AppRouteId } from "./app-route";
import type { WorkspaceDesktopSurfaceKind } from "./desktop-surface";
import { parseDesktopSurface } from "./desktop-surface";
import { isWorkspaceDesktopSurface } from "./desktop-surface";

export interface AppRouteDefinition {
  readonly id: AppRouteId;
  readonly presentation: DesktopPresentation;
  readonly titleKey?: string;
  readonly allowedSurfaceKinds: readonly WorkspaceDesktopSurfaceKind[];
}

const workspaceSurfaceKinds = ["standby", "active"] as const;

export const appRouteRegistry = {
  "portfolio.list": route("portfolio.list", "assetLibrary"),
  "portfolio.detail": route("portfolio.detail", "domainDetail"),
  "renewals.desk": route("renewals.desk", "renewalDesk"),
  "sales.desk": route("sales.desk", "salesDesk"),
  "dns.health": route("dns.health", "dnsVerification"),
  platforms: route("platforms", "settings", "platformsTitle"),
  "operations.batch": route("operations.batch", "batchOperation"),
  "operations.manualTasks": route("operations.manualTasks", "manualTaskInbox"),
  "operations.history": route("operations.history", "operationHistory"),
  "sync.conflicts": route("sync.conflicts", "conflictCenter"),
  settings: route("settings", "settings"),
} as const satisfies Readonly<Record<AppRouteId, AppRouteDefinition>>;

function route(id: AppRouteId, presentation: DesktopPresentation, titleKey?: string): AppRouteDefinition {
  return { id, presentation, ...(titleKey === undefined ? {} : { titleKey }), allowedSurfaceKinds: workspaceSurfaceKinds };
}

export function getAppRouteLabel(locale: Locale, routeId: AppRouteId): string {
  const definition = appRouteRegistry[routeId];
  const copy = getPresentationCopy(locale, definition.presentation) as Readonly<Record<string, string>>;
  return copy[definition.titleKey ?? "title"] ?? copy["title"] ?? "";
}

/** Route eligibility is the intersection of an adjudicated surface and wired read capability. */
export function isAppRouteReachable(surfaceInput: unknown, routeId: unknown): boolean {
  const surface = parseDesktopSurface(surfaceInput);
  if (surface === null || !isAppRouteId(routeId)) return false;
  if (!isWorkspaceDesktopSurface(surface)) return false;
  const definition = appRouteRegistry[routeId];
  return (
    definition.allowedSurfaceKinds.includes(surface.kind) &&
    surface.availableRouteIds.includes(routeId) &&
    new Set(surface.availableRouteIds).size === surface.availableRouteIds.length
  );
}

export function resolveAppRoute(
  surfaceInput: unknown,
  requestedRouteInput: unknown,
): AppRoute | null {
  const surface = parseDesktopSurface(surfaceInput);
  if (surface === null) return null;
  if (!isWorkspaceDesktopSurface(surface)) return null;
  const requestedRoute = parseAppRoute(requestedRouteInput);
  if (requestedRoute !== null && isAppRouteReachable(surface, requestedRoute.id)) {
    return requestedRoute;
  }
  if (!isAppRouteReachable(surface, surface.defaultRouteId)) return null;
  return { id: surface.defaultRouteId };
}
