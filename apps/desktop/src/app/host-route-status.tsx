import { AlertTriangleIcon, Banner, Button, EmptyState, TableSkeleton } from "@gooddealer/ui";

import type { HostRouteReadState } from "./host-route-read";

export interface HostRouteStatusCopy {
  readonly loading: string;
  readonly loadFailed: string;
  readonly retryRead: string;
}

/** Every windowed Host route opens on a ledger; its columns are the route's own, so these stay unnamed. */
const placeholderColumns = ["a", "b", "c", "d", "e"].map((key) => ({ key }));

/**
 * Loading and failure presentation shared by the windowed Host routes; retry restarts the read.
 * `staleNote` is for a route that keeps showing its last result under the failure, whose rows and
 * counts no longer match the page or search the person asked for; without it nothing else is on
 * screen, so the failure takes the page.
 */
export function HostRouteStatus({ state, copy, onRetry, staleNote }: {
  readonly state: HostRouteReadState<unknown>;
  readonly copy: HostRouteStatusCopy;
  readonly onRetry: () => void;
  readonly staleNote?: string;
}) {
  if (state.kind === "loading") return <TableSkeleton label={copy.loading} columns={placeholderColumns} rows={14} />;
  const retry = <Button size="sm" onClick={onRetry}>{copy.retryRead}</Button>;
  if (staleNote !== undefined) return <Banner tone="danger" title={copy.loadFailed} actions={retry}>{staleNote}</Banner>;
  return <EmptyState role="alert" tone="danger" icon={<AlertTriangleIcon size={18} />} title={copy.loadFailed} actions={retry} />;
}
