import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  Badge,
  Button,
  ChevronRightIcon,
  Input,
  MetricStrip,
  ProgressBar,
  SearchIcon,
  Select,
  Table,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { shellTableLabels } from "../../../app-shell";
import { useState } from "react";

import { batchDetailMode, batchPhaseTone, type BatchJobSummary, type BatchPhase } from "./batch-operations-contract";
import { BatchPhaseBadge, batchPhaseLabel } from "./batch-phase-badge";
import "./batch-operations.css";

export interface BatchListProps {
  readonly locale: Locale;
  readonly jobs: readonly BatchJobSummary[];
  readonly onOpen?: (id: string) => void;
  readonly onCreateFromLibrary?: () => void;
  /** "unavailable" until an operation capability is qualified; the list then explains why. */
  readonly creationAvailability?: "available" | "unavailable";
  /** ISO date the "completed today" count is measured from; defaults to today. */
  readonly today?: string;
}

function localIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

type PhaseFilter = "all" | "plan" | "running" | "completed" | "partially_failed" | "rolled_back";

function matchesFilter(phase: BatchPhase, filter: PhaseFilter): boolean {
  if (filter === "all") return true;
  if (filter === "plan") return batchDetailMode(phase) === "plan";
  if (filter === "running") return batchDetailMode(phase) === "run";
  return phase === filter;
}

/** Batch job list: phase ribbon, search and phase filter, and one row per orchestrated batch. */
export function BatchList({ locale, jobs, onOpen, onCreateFromLibrary, creationAvailability = "available", today = localIsoDate(new Date()) }: BatchListProps) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PhaseFilter>("all");
  const count = (predicate: (job: BatchJobSummary) => boolean) => jobs.filter(predicate).length;
  const running = count((job) => batchDetailMode(job.phase) === "run");
  const planned = count((job) => batchDetailMode(job.phase) === "plan");
  // Completion is a UTC instant; "today" is the viewer's local calendar day.
  const completed = count((job) => job.phase === "completed" && job.completedAt !== null && localIsoDate(new Date(job.completedAt)) === today);
  const partial = count((job) => job.phase === "partially_failed");
  const rolledBack = count((job) => job.phase === "rolled_back");
  const needle = query.trim().toLowerCase();
  const rows = jobs.filter((job) => matchesFilter(job.phase, filter)
    && (needle === ""
      || job.title.toLowerCase().includes(needle)
      || (job.ruleLabel?.toLowerCase().includes(needle) ?? false)
      || (job.platform?.toLowerCase().includes(needle) ?? false)
      || (job.account?.toLowerCase().includes(needle) ?? false)));
  // Facts the Host does not record render as a dash, never as invented labels.
  const dash = <span className="batch-faint">—</span>;

  const filters: readonly { readonly value: PhaseFilter; readonly label: string }[] = [
    { value: "all", label: copy.allStatuses },
    { value: "plan", label: copy.planned },
    { value: "running", label: copy.running },
    { value: "completed", label: copy.completed },
    { value: "partially_failed", label: copy.partiallyFailed },
    { value: "rolled_back", label: copy.rolledBack },
  ];

  const columns: TableColumn<BatchJobSummary>[] = [
    {
      key: "title",
      label: copy.batch,
      priority: "essential",
      render: (job) => (
        <span className="batch-two-line">
          <span className="batch-two-line-primary">{job.title}</span>
          {job.ruleLabel === null ? null : <span className="batch-two-line-secondary">{job.ruleLabel}</span>}
        </span>
      ),
    },
    { key: "targetCount", label: copy.target, numeric: true, width: 72, render: (job) => <span className="batch-mono">{formatNumber(locale, job.targetCount)}</span> },
    {
      key: "platform",
      label: copy.platformAccount,
      width: 124,
      priority: "secondary",
      render: (job) => (
        job.platform === null ? dash : (
          <span className="batch-two-line">
            <span>{job.platform}</span>
            {job.account === null ? null : <span className="batch-two-line-secondary">{job.account}</span>}
          </span>
        )
      ),
    },
    { key: "createdLabel", label: copy.created, width: 84, muted: true, priority: "supplementary" },
    { key: "phase", label: copy.status, width: 116, render: (job) => <BatchPhaseBadge locale={locale} phase={job.phase} /> },
    {
      key: "progress",
      label: copy.progress,
      width: 124,
      render: (job) => {
        const mode = batchDetailMode(job.phase);
        if (mode === "plan") return <span className="batch-pending">{copy.awaitingExecution}</span>;
        if (job.phase === "rolled_back" || job.phase === "cancelled" || job.phase === "expired") return <span className="batch-faint">{batchPhaseLabel(locale, job.phase)}</span>;
        const tone = batchPhaseTone(job.phase);
        return (
          <span className="batch-progress">
            <span className="batch-progress-bar"><ProgressBar segments={[{ value: job.progressPercent, tone: tone === "neutral" ? "sync" : tone }]} height={5} /></span>
            <span className={`batch-mono batch-progress-value${mode === "run" ? " batch-progress-value--live" : ""}`}>{job.progressPercent}%</span>
          </span>
        );
      },
    },
    {
      key: "result",
      label: copy.result,
      width: 164,
      priority: "secondary",
      render: (job) => {
        if (job.plannedCounts !== null && batchDetailMode(job.phase) === "plan") {
          return <span className="batch-faint">{copy.automaticLabel} {job.plannedCounts.automatic} · {copy.manualLabel} {job.plannedCounts.manual} · {copy.conflict} {job.plannedCounts.conflict}</span>;
        }
        if (job.resultCounts === null) return dash;
        const chips = ([
          ["success", job.resultCounts.succeeded],
          ["warning", job.resultCounts.manual],
          ["danger", job.resultCounts.retryable + job.resultCounts.outcomeUnknown],
        ] as const).filter(([, value]) => value > 0);
        return (
          <span className="batch-result-chips">
            {chips.map(([tone, value]) => <span key={tone}><i className={`batch-dot batch-dot--${tone}`} />{formatNumber(locale, value)}</span>)}
          </span>
        );
      },
    },
    {
      key: "risk",
      label: copy.risk,
      width: 92,
      render: (job) => job.highRisk ? <Badge tone="danger" mono={false}>{copy.highRisk}</Badge> : dash,
    },
    // Rows only show an open affordance when a detail view exists for them.
    ...(onOpen === undefined ? [] : [{ key: "open", label: "", width: 34, align: "right" as const, render: () => <ChevronRightIcon size={14} className="batch-faint" /> }]),
  ];

  return (
    <section className="batch-list" aria-label={copy.title}>
      <MetricStrip
        label={copy.title}
        metrics={[
          { key: "running", label: copy.running, value: running, tone: running > 0 ? "blue" : "muted", ...(running > 0 ? { meta: copy.liveProgress } : {}) },
          { key: "planned", label: copy.awaitingConfirmation, value: planned, tone: planned > 0 ? "warning" : "muted", ...(planned > 0 ? { meta: copy.awaitingExecution } : {}) },
          { key: "completed", label: copy.completedToday, value: completed, tone: completed > 0 ? "success" : "muted" },
          { key: "partial", label: copy.partiallyFailed, value: partial, tone: partial > 0 ? "danger" : "muted", ...(partial > 0 ? { meta: copy.failuresPending } : {}) },
          { key: "rolledBack", label: copy.rolledBack, value: rolledBack, tone: "muted" },
        ]}
      />
      <Toolbar
        region
        label={copy.title}
        left={(
          <>
            <Input size="sm" prefix={<SearchIcon size={13} />} placeholder={copy.searchPlaceholder} aria-label={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
            <Select
              size="sm"
              aria-label={copy.status}
              options={filters.map((item) => ({ value: item.value, label: item.label }))}
              value={filter}
              onChange={(event) => {
                const next = filters.find((item) => item.value === event.currentTarget.value);
                if (next !== undefined) setFilter(next.value);
              }}
            />
          </>
        )}
        right={onCreateFromLibrary === undefined || creationAvailability === "unavailable" ? null : <Button size="sm" variant="primary" onClick={onCreateFromLibrary}>{copy.createFromLibrary}</Button>}
      />
      {creationAvailability === "unavailable" ? <p className="batch-list-notice gd-t-meta">{copy.creationUnavailable}</p> : null}
      <div className="batch-list-body">
        <Table<BatchJobSummary>
          {...shellTableLabels(locale)}
          label={copy.title}
          density="regular"
          rowKey="id"
          columns={columns}
          rows={rows}
          maxHeight="100%"
          bpSecondary={860}
          bpSupplementary={980}
          emptyText={copy.empty}
          {...(onOpen === undefined ? {} : { onRowClick: (job: BatchJobSummary) => onOpen(job.id) })}
          footer={<span className="gd-t-meta">{(onOpen === undefined ? copy.listFooterReadOnly : copy.listFooter).replace("{count}", formatNumber(locale, rows.length))}</span>}
        />
      </div>
    </section>
  );
}
