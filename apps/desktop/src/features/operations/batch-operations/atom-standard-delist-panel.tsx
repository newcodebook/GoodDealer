import {
  atomStandardDelistPreviewRequestSchema, canonicalizeDomainName, type AtomMarketplacePort,
  type AtomStandardDelistPort, type AtomStandardDelistPreview, type AtomStandardDelistStatus,
} from "@gooddealer/client-core";
import { formatDate, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Button, Dialog, Panel, RefreshCwIcon, Select, Textarea } from "@gooddealer/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BatchExecutionProgress } from "./batch-execution-progress";
import "./marketplace-batch.css";

type Review = Pick<AtomStandardDelistPreview, "planId" | "planHash" | "connectionId" | "domains">;
type Connections = Awaited<ReturnType<AtomMarketplacePort["status"]>>["connections"];
type Notice = "load" | "preview" | "approve" | null;

export function AtomStandardDelistPanel({ locale, port, connectionsPort, readOnly, initialText = "", onChanged }: {
  /** Domains a sales-desk row action opened this panel with; the person still previews and approves. */
  readonly initialText?: string | undefined;
  readonly locale: Locale;
  readonly port: AtomStandardDelistPort;
  readonly connectionsPort: AtomMarketplacePort;
  readonly readOnly: boolean;
  readonly onChanged?: () => void;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const id = useId();
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const previousPlan = useRef<{ planId: string; state: string } | null>(null);
  const [status, setStatus] = useState<AtomStandardDelistStatus | null>(null);
  const [connections, setConnections] = useState<Connections>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [text, setText] = useState(initialText);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [edited, setEdited] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [refresh, setRefresh] = useState(0);
  const inFlight = useRef(false);
  const actionEpoch = useRef(0);
  const available = !readOnly && status?.executionAvailable === true;
  const plan = selected === null || selected === status?.plan?.planId ? status?.plan : null;

  useEffect(() => {
    setReview(null);
    setBusy(false);
    inFlight.current = false;
    return () => { actionEpoch.current += 1; };
  }, [port, connectionsPort, readOnly]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try {
        const [next, marketplace] = await Promise.all([
          port.status({ schemaVersion: 1, planId: selected }), connectionsPort.status(),
        ]);
        if (!active) return;
        setStatus(next);
        const eligibleConnections = marketplace.connections.filter(entry =>
          entry.state === "active" && (entry.lastScan?.standardReview?.observed ?? 0) > 0);
        setConnections(eligibleConnections);
        setConnectionId(value => (
          eligibleConnections.some(entry => entry.connectionId === value)
            ? value
            : eligibleConnections.length === 1
              ? eligibleConnections[0]!.connectionId
              : ""
        ));
        setNotice(previous => previous === "load" ? null : previous);
      } catch {
        if (active) {
          setStatus(null);
          setNotice(previous => previous ?? "load");
        }
      } finally {
        if (active) timer = setTimeout(() => { void update(); }, 2500);
      }
    };
    void update();
    return () => { active = false; clearTimeout(timer); };
  }, [port, connectionsPort, selected, refresh]);

  useEffect(() => {
    if (plan && previousPlan.current && previousPlan.current.planId === plan.planId
      && previousPlan.current.state === "executing"
      && plan.state !== "executing" && plan.state !== "awaiting_approval") {
      changed.current?.();
    }
    previousPlan.current = plan ? { planId: plan.planId, state: plan.state } : null;
  }, [plan?.planId, plan?.state]);

  async function run(action: (ticket: number) => Promise<void>, failure: Notice) {
    if (inFlight.current) return;
    inFlight.current = true;
    const ticket = ++actionEpoch.current;
    setBusy(true);
    setNotice(null);
    try {
      await action(ticket);
    } catch {
      if (ticket === actionEpoch.current) setNotice(failure);
    } finally {
      if (ticket === actionEpoch.current) {
        inFlight.current = false;
        setBusy(false);
        setRefresh(value => value + 1);
      }
    }
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available) return;
    void run(async ticket => {
      const domains = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
        .map(domain => canonicalizeDomainName(domain));
      const request = atomStandardDelistPreviewRequestSchema.parse({ schemaVersion: 1, connectionId, domains });
      const result = await port.preview(request);
      if (ticket === actionEpoch.current) {
        setSelected(result.planId);
        setEdited(false);
        setReview(result);
      }
    }, "preview");
  }

  const error = notice === "load" ? copy.atomDelistLoadFailed
    : notice === "preview" ? copy.atomDelistPreviewFailed
    : notice === "approve" ? copy.atomDelistApproveUnknown : null;
  const mayReview = available && !edited && !busy;
  const mayConfirm = mayReview && review != null
    && (plan?.planId !== review.planId || plan.state === "awaiting_approval");
  const itemText = {
    awaiting_approval: copy.sellerHubBinAwaiting, expired: copy.sellerHubBinExpired,
    queued: copy.sellerHubBinQueued, outcome_unknown: copy.atomDelistUnknown, failed_final: copy.atomDelistRefused,
  };

  const itemBadge = (state: keyof typeof itemText) => {
    const spinning = state === "queued" || state === "outcome_unknown";
    const tone = spinning ? "sync"
      : state === "failed_final" || state === "expired" ? "danger" : "neutral";
    return (
      <Badge tone={tone} mono={false}>
        {spinning ? <RefreshCwIcon size={11} className="gd-spin-icon" /> : null}
        {itemText[state]}
      </Badge>
    );
  };
  const retryTime = (iso: string) => formatDate(locale, Date.parse(iso), {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  return <Panel><div className="marketplace-batch">
    <h2 id={`${id}-title`}>{copy.atomDelistTitle}</h2>
    <p role="status">{error ?? (status && !available && !readOnly ? copy.atomDelistUnavailable : null)}</p>
    {available && connections.length === 0 && <p>{copy.atomDelistConnectFirst}</p>}
    {!readOnly && connections.length > 0 && <form className="marketplace-batch-form" aria-labelledby={`${id}-title`} onSubmit={preview}>
      <label htmlFor={`${id}-connection`}>{copy.atomDelistConnection}</label>
      <Select
        required
        id={`${id}-connection`}
        value={connectionId}
        disabled={busy || !available}
        onChange={event => { setConnectionId(event.target.value); setEdited(true); }}
        options={[
          { value: "", label: copy.atomDelistSelectConnection },
          ...connections.map(row => {
            const dup = connections.filter(other => other.displayLabel === row.displayLabel).length > 1;
            const label = dup ? `${row.displayLabel} · ${row.connectionId.slice(0, 8)}` : row.displayLabel;
            return { value: row.connectionId, label: `${label} · ${row.lastScan?.standardReview?.observed} Standard` };
          }),
        ]}
      />
      <label htmlFor={`${id}-domains`}>{copy.atomDelistDomains}</label>
      <p id={`${id}-hint`}>{copy.atomDelistDomainsHint}</p>
      <Textarea id={`${id}-domains`} mono aria-describedby={`${id}-hint`} aria-invalid={notice === "preview"}
        value={text} required maxLength={127_000} disabled={busy || !available} spellCheck={false}
        onChange={event => { setText(event.target.value); setEdited(true); setNotice(null); }} />
      <Button type="submit" variant="primary" disabled={busy || !available}>{copy.atomDelistPreview}</Button>
    </form>}
    {status && status.recent.length > 0 && <div className="marketplace-batch-form">
      <label htmlFor={`${id}-recent`}>{copy.atomDelistRecent}</label>
      <Select
        id={`${id}-recent`}
        value={selected ?? plan?.planId ?? ""}
        disabled={busy}
        onChange={event => { setSelected(event.target.value || null); setEdited(false); setNotice(null); }}
        options={[
          { value: "", label: copy.atomDelistRecent },
          ...status.recent.map(row => ({
            value: row.planId,
            label: `${row.connectionLabel} · ${formatDate(locale, new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })} · ${row.planId.slice(0, 8)}`,
          })),
        ]}
      />
    </div>}
    {plan?.state === "executing" ? (
      <BatchExecutionProgress
        key={plan.planId}
        locale={locale}
        label={copy.sellerHubDelistExecuting}
        completed={plan.items.filter(item => item.state === "failed_final" || item.state === "expired").length}
        total={plan.items.length}
      />
    ) : null}
    {plan && <div className="marketplace-batch-table"><table aria-labelledby={`${id}-title`}>
      <thead><tr><th scope="col">{copy.sellerHubBinDomain}</th><th scope="col">{copy.sellerHubBinResult}</th></tr></thead>
      <tbody>{plan.items.map(item => <tr key={item.domain}>
        <th scope="row">{item.domain}</th>
        <td>
          {itemBadge(item.state)}
          {item.reason === "postcondition_pending" && <p>{copy.atomDelistPresent}</p>}
          {item.reason === "read_failed" && <p>{item.state === "queued" ? copy.atomDelistQueuedRead : copy.atomDelistReadFailed}</p>}
          {item.retryAt !== null && <p>{copy.afternicDelistNextRead} {retryTime(item.retryAt)}</p>}
        </td>
      </tr>)}</tbody>
    </table></div>}
    {plan?.state === "awaiting_approval" && mayReview && <Button type="button" onClick={() => setReview({
      ...plan, domains: plan.items.map(item => item.domain),
    })}>{copy.atomDelistReview}</Button>}
    <Dialog
      open={review !== null}
      onClose={() => setReview(null)}
      title={copy.atomDelistReview}
      width={560}
      danger
      closeLabel={copy.sellerHubBinCancel}
      footer={(
        <>
          <Button type="button" onClick={() => setReview(null)}>{copy.sellerHubBinCancel}</Button>
          <Button
            type="button"
            variant="danger"
            disabled={!mayConfirm}
            onClick={() => {
              const current = review;
              setReview(null);
              if (current && mayConfirm) {
                void run(async () => {
                  await port.approve({ schemaVersion: 1, planId: current.planId, planHash: current.planHash });
                  changed.current?.();
                }, "approve");
              }
            }}
          >
            {copy.atomDelistApprove}
          </Button>
        </>
      )}
    >
      {review && (
        <>
          <p>{connections.find(c => c.connectionId === review.connectionId)?.displayLabel ?? copy.atomDelistConnection} · {review.connectionId.slice(0, 8)}</p>
          <ul>{review.domains.map(domain => <li key={domain}>{domain}</li>)}</ul>
        </>
      )}
    </Dialog>
  </div></Panel>;
}
