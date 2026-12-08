import {
  atomStandardListingPreviewRequestSchema,
  canonicalizeDomainName,
  MAX_ATOM_STANDARD_WHOLE_USD,
  type AtomMarketplacePort,
  type AtomStandardListingPort,
  type AtomStandardListingStatus,
} from "@gooddealer/client-core";
import { formatMoney, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Button, CheckIcon, Panel, RefreshCwIcon, Select, Textarea } from "@gooddealer/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BatchExecutionProgress } from "./batch-execution-progress";
import "./marketplace-batch.css";

function parseWholeUsdRows(text: string) {
  return text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(line => {
    const comma = line.indexOf(",");
    if (comma < 1) throw new TypeError("missing whole USD price");
    const domain = canonicalizeDomainName(line.slice(0, comma).trim());
    const amount = /^([1-9][0-9]{0,7})$/u.exec(line.slice(comma + 1).trim());
    if (!amount) throw new TypeError("whole USD price required");
    const priceWholeUsd = Number(amount[1]);
    if (!Number.isSafeInteger(priceWholeUsd) || priceWholeUsd < 1 || priceWholeUsd > MAX_ATOM_STANDARD_WHOLE_USD) {
      throw new TypeError("price out of Atom Standard range");
    }
    return { domain, priceWholeUsd };
  });
}

function formatWholeUsd(locale: Locale, amount: number) {
  const display = formatMoney(locale, String(amount), "USD");
  return display === "—" ? `USD ${amount}` : display;
}

export function AtomStandardListingPanel({ locale, port, connectionsPort, readOnly, onChanged, initialText = "" }: {
  readonly initialText?: string | undefined;
  readonly locale: Locale;
  readonly port: AtomStandardListingPort;
  readonly connectionsPort: AtomMarketplacePort;
  readonly readOnly: boolean;
  readonly onChanged?: () => void;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const id = useId();
  const rows = useRef<HTMLTextAreaElement>(null);
  const review = useRef<HTMLHeadingElement>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const submitting = useRef(false);
  const scope = useRef(0);
  const boundary = useRef({ port, connectionsPort, readOnly });
  if (boundary.current.port !== port || boundary.current.connectionsPort !== connectionsPort || boundary.current.readOnly !== readOnly) {
    scope.current += 1;
    boundary.current = { port, connectionsPort, readOnly };
  }
  const [status, setStatus] = useState<AtomStandardListingStatus | null>(null);
  const [connections, setConnections] = useState<Awaited<ReturnType<AtomMarketplacePort["status"]>>["connections"]>([]);
  const [connection, setConnection] = useState("");
  const [text, setText] = useState(initialText);
  const [selected, setSelected] = useState<string | null>(null);
  const [autoSelect, setAutoSelect] = useState(true);
  const [edited, setEdited] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState<"read" | "preview" | "approve" | null>(null);

  useEffect(() => {
    setBusy(false);
    setStatus(null);
    setConnections([]);
    setSelected(null);
    setAutoSelect(true);
    setEdited(false);
    submitting.current = false;
    return () => { scope.current += 1; };
  }, [port, connectionsPort, readOnly]);

  const projection = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const [view, inventory] = await Promise.all([
          port.status({ schemaVersion: 1, planId: selected }),
          connectionsPort.status(),
        ]);
        if (!active) return;
        setStatus(view);
        const activeConnections = inventory.connections.filter(
          entry => entry.state === "active" && entry.lastScan !== null,
        );
        setConnections(activeConnections);
        setConnection(value => (
          activeConnections.some(entry => entry.connectionId === value)
            ? value
            : activeConnections.length === 1
              ? activeConnections[0]!.connectionId
              : ""
        ));
        setNotice(previous => previous === "read" ? null : previous);
        if (autoSelect && view.recent[0]) {
          setAutoSelect(false);
          setSelected(view.recent[0].planId);
        }
        const current = JSON.stringify(view.plan?.items ?? []);
        if (projection.current !== null && projection.current !== current) changed.current?.();
        projection.current = current;
      } catch {
        if (!active) return;
        setStatus(null);
        setConnections([]);
        setNotice("read");
      }
      if (active) timer = setTimeout(() => { void read(); }, 2500);
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [port, connectionsPort, selected, autoSelect, refresh]);

  const plan = status?.plan?.planId === selected ? status?.plan ?? null : null;
  const mayPreview = !readOnly && status?.writeQualified === true && status.writeEntitled;
  const mayApprove = mayPreview && status?.executionAvailable === true && !edited && plan?.state === "awaiting_approval";
  const focusPreview = useRef(false);
  useEffect(() => {
    if (plan && focusPreview.current) {
      focusPreview.current = false;
      review.current?.focus();
    }
  }, [plan]);

  const run = async (action: (ticket: number) => Promise<void>, failure: "preview" | "approve") => {
    if (submitting.current) return;
    const ticket = ++scope.current;
    submitting.current = true;
    setBusy(true);
    setNotice(null);
    try { await action(ticket); }
    catch { if (ticket === scope.current) setNotice(failure); }
    finally {
      if (ticket === scope.current) {
        submitting.current = false;
        setBusy(false);
        setRefresh(version => version + 1);
      }
    }
  };

  const preview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mayPreview || submitting.current) return;
    try {
      const input = atomStandardListingPreviewRequestSchema.parse({
        schemaVersion: 1,
        connectionId: connection,
        items: parseWholeUsdRows(text),
      });
      setInvalid(false);
      void run(async ticket => {
        const saved = await port.preview(input);
        if (ticket !== scope.current) return;
        setAutoSelect(false);
        setEdited(false);
        focusPreview.current = true;
        setSelected(saved.planId);
      }, "preview");
    } catch {
      setInvalid(true);
      rows.current?.focus();
    }
  };

  const phaseText = {
    awaiting_approval: copy.sellerHubBinAwaiting,
    expired: copy.sellerHubBinExpired,
    executing: copy.atomListingExecuting,
    completed: copy.sellerHubCreateCompleted,
    partially_failed: copy.atomDelistRefused,
  };
  const itemText = {
    awaiting_approval: copy.sellerHubBinAwaiting,
    expired: copy.sellerHubBinExpired,
    queued: copy.sellerHubBinQueued,
    reconciling: copy.sellerHubCreateReconciling,
    verification_pending: copy.atomListingVerificationPending,
    terms_unconfirmed: copy.atomListingTermsUnconfirmed,
    state_blocked: copy.atomListingStateBlocked,
    read_failed: copy.atomDelistReadFailed,
    listed: copy.atomListingListed,
    failed_final: copy.atomDelistRefused,
  };
  const message = notice === "read" ? copy.atomListingLoadFailed
    : notice === "preview" ? copy.atomListingPreviewFailed
      : notice === "approve" ? copy.sellerHubBinApproveUnknown
        : plan ? phaseText[plan.state] : null;

  return <Panel><div className="marketplace-batch">
    <h2 id={`${id}-title`}>{copy.atomListingTitle}</h2>
    <p role="status">{message}</p>
    {status && !mayPreview && !readOnly && <p>{copy.atomListingUnavailable}</p>}
    {mayPreview && connections.length === 0 && <p>{copy.atomListingConnectFirst}</p>}
    {mayPreview && connections.length > 0 && <form method="post" className="marketplace-batch-form" aria-labelledby={`${id}-title`} onSubmit={preview}>
      <label htmlFor={`${id}-connection`}>{copy.atomDelistConnection}</label>
      <Select
        id={`${id}-connection`}
        name="connection"
        value={connection}
        required
        disabled={busy}
        onChange={event => { setConnection(event.target.value); setEdited(true); }}
        options={[
          { value: "", label: copy.atomDelistSelectConnection },
          ...connections.map(row => {
            const dup = connections.filter(other => other.displayLabel === row.displayLabel).length > 1;
            return { value: row.connectionId, label: dup ? `${row.displayLabel} · ${row.connectionId.slice(-8)}` : row.displayLabel };
          }),
        ]}
      />
      <label htmlFor={`${id}-rows`}>{copy.sellerHubCreateRows}</label>
      <p id={`${id}-hint`}>{copy.atomListingRowsHint}</p>
      <Textarea ref={rows} id={`${id}-rows`} name="targets" mono required disabled={busy} value={text} maxLength={140_000}
        autoCorrect="off" autoCapitalize="none" spellCheck={false} aria-invalid={invalid}
        aria-describedby={`${id}-hint${invalid ? ` ${id}-input-error` : ""}`}
        onChange={event => { setText(event.target.value); setEdited(true); setInvalid(false); }} />
      {invalid && <p id={`${id}-input-error`}>{copy.atomListingPriceInvalid}</p>}
      <Button type="submit" variant="primary" disabled={busy}>{copy.atomListingPreview}</Button>
    </form>}
    {status && status.recent.length > 0 && <div className="marketplace-batch-form">
      <label htmlFor={`${id}-history`}>{copy.atomListingRecent}</label>
      <Select
        id={`${id}-history`}
        value={selected ?? ""}
        disabled={busy}
        onChange={event => {
          setAutoSelect(false); setSelected(event.target.value || null); setEdited(false); setNotice(null);
        }}
        options={[
          { value: "", label: copy.atomListingRecent },
          ...status.recent.map(row => ({
            value: row.planId,
            label: `${row.connectionLabel} · ${row.count} · ${row.planId.slice(-8)}`,
          })),
        ]}
      />
    </div>}
    {plan && <>
      <h3 ref={review} tabIndex={-1}>{copy.atomListingReview}</h3>
      {plan.state === "executing" && (
        <BatchExecutionProgress
          key={plan.planId}
          locale={locale}
          label={phaseText[plan.state]}
          completed={plan.items.filter(item => item.state === "listed" || item.state === "failed_final").length}
          total={plan.items.length}
        />
      )}
      <p>{copy.atomListingTerms}</p>
      <div className="marketplace-batch-table"><table>
        <caption>{connections.find(c => c.connectionId === plan.connectionId)?.displayLabel ?? copy.atomDelistConnection} · {plan.connectionId.slice(-8)}</caption>
        <thead><tr>
          <th scope="col">{copy.sellerHubBinDomain}</th>
          <th scope="col">{copy.sellerHubCreateRows}</th>
          <th scope="col">{copy.sellerHubBinResult}</th>
        </tr></thead>
        <tbody>{plan.items.map(item => {
          const spinning = item.state === "queued" || item.state === "reconciling" || item.state === "verification_pending";
          const tone = spinning ? "sync"
            : item.state === "listed" ? "success"
              : item.state === "failed_final" || item.state === "expired" ? "danger"
                : item.state === "terms_unconfirmed" || item.state === "state_blocked" || item.state === "read_failed" ? "warning"
                  : "neutral";
          return <tr key={item.domain}>
            <th scope="row">{item.domain}</th>
            <td>{formatWholeUsd(locale, item.priceWholeUsd)}</td>
            <td>
              <Badge tone={tone} mono={false}>
                {spinning ? <RefreshCwIcon size={11} className="gd-spin-icon" /> : item.state === "listed" ? <CheckIcon size={11} /> : null}
                {itemText[item.state]}
              </Badge>
            </td>
          </tr>;
        })}</tbody>
      </table></div>
      {mayApprove && <Button type="button" variant="primary" disabled={busy} onClick={() => {
        void run(async ticket => {
          await port.approve({ schemaVersion: 1, planId: plan.planId, planHash: plan.planHash });
          if (ticket === scope.current) changed.current?.();
        }, "approve");
      }}>{copy.atomListingApprove}</Button>}
    </>}
  </div></Panel>;
}
