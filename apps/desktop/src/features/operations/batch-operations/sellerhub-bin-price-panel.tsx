import {
  sellerHubBinPricePreviewSchema,
  type SellerHubBinPricePlan, type SellerHubBinPricePort, type SellerHubBinPriceStatus,
  type SellerHubPort,
} from "@gooddealer/client-core";
import { formatDate, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Button, CheckIcon, Dialog, IconButton, Input, Panel, RefreshCwIcon, SegmentedControl, Select, Stepper, Textarea, XIcon } from "@gooddealer/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { applyPriceRule, parsePercentInput, type BatchPriceRule } from "../batch-edit/batch-edit-contract";
import { parseTargetPriceInput } from "../../portfolio";
import { BatchExecutionProgress } from "./batch-execution-progress";
import { formatCents, parseRows } from "./sellerhub-price-input";
import "./marketplace-batch.css";

interface DraftBinRow {
  readonly domain: string;
  readonly price: string;
}

function parseDraftRows(raw: string): DraftBinRow[] {
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const comma = line.indexOf(",");
      if (comma < 0) return { domain: line, price: "" };
      return { domain: line.slice(0, comma).trim(), price: line.slice(comma + 1).trim() };
    });
}

function serializeDraftRows(rows: readonly DraftBinRow[]): string {
  return rows.map((row) => `${row.domain},${row.price}`).join("\n");
}

function buildPriceRule(kind: "fixed" | "percent", rawInput: string): BatchPriceRule | null {
  const trimmed = rawInput.trim();
  if (trimmed === "") return null;
  if (kind === "fixed") {
    const amount = parseTargetPriceInput(trimmed);
    return amount === null ? null : { mode: "uniform", amount };
  }
  const direction = trimmed.startsWith("-") ? "decrease" : "increase";
  const magnitude = parsePercentInput(trimmed.replace(/^[+-]/u, ""));
  return magnitude === null ? null : { mode: "percent", direction, percent: magnitude };
}

type Copy = ReturnType<typeof getPresentationCopy<"batchOperation">>;
type Connections = Awaited<ReturnType<SellerHubPort["status"]>>["connections"];

const planText = (copy: Copy, plan: SellerHubBinPricePlan["state"]) => ({
  awaiting_approval: copy.sellerHubBinAwaiting, expired: copy.sellerHubBinExpired,
  executing: copy.sellerHubBinExecuting, completed: copy.sellerHubBinCompleted,
  partially_failed: copy.sellerHubBinPartiallyFailed,
})[plan];

function PriceChanges({ locale, plan }: { readonly locale: Locale; readonly plan: SellerHubBinPricePlan }) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const itemText = {
    preview: copy.sellerHubBinAwaiting, queued: copy.sellerHubBinQueued,
    reconciling: copy.sellerHubBinReconciling, changed: copy.sellerHubBinChanged, refused: copy.sellerHubBinRefused,
  };
  const statusLabel = (item: SellerHubBinPricePlan["items"][number]) => {
    if (item.state !== "refused") return itemText[item.state];
    if (item.reason === "provider_rejected") return copy.sellerHubBinProviderRejected;
    if (item.reason === "reconciliation_expired") return copy.sellerHubBinReconciliationExpired;
    return copy.sellerHubBinRefused;
  };
  const statusBadge = (item: SellerHubBinPricePlan["items"][number]) => {
    const label = statusLabel(item);
    if (item.state === "queued" || item.state === "reconciling") {
      return <Badge tone="sync" mono={false}><RefreshCwIcon size={11} className="gd-spin-icon" />{label}</Badge>;
    }
    if (item.state === "changed") {
      return <Badge tone="success" mono={false}><CheckIcon size={11} />{label}</Badge>;
    }
    if (item.state === "refused") {
      return <Badge tone="danger" mono={false}>{label}</Badge>;
    }
    return <Badge tone="neutral" mono={false}>{label}</Badge>;
  };
  return <div className="marketplace-batch-table">
    <table>
      <caption>{plan.connectionLabel}</caption>
      <thead><tr>
        <th scope="col">{copy.sellerHubBinDomain}</th>
        <th scope="col">{copy.sellerHubBinPrevious}</th>
        <th scope="col">{copy.sellerHubBinNext}</th>
        <th scope="col">{copy.sellerHubBinResult}</th>
      </tr></thead>
      <tbody>{plan.items.map(item => <tr key={item.domain}>
        <th scope="row">{item.domain}</th>
        <td>{formatCents(locale, item.previousPriceCents)}</td>
        <td>{formatCents(locale, item.priceCents)}</td>
        <td>{statusBadge(item)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function SellerHubBinPricePanel({ locale, port, connectionsPort, readOnly, onChanged, initialText = "", onWorkspaceUpdated }: {
  /** Domains a sales-desk row action opened this panel with; the person still previews and approves. */
  readonly initialText?: string | undefined;
  readonly locale: Locale;
  readonly port: SellerHubBinPricePort;
  readonly connectionsPort: SellerHubPort;
  readonly readOnly: boolean;
  readonly onChanged: () => void;
  readonly onWorkspaceUpdated?: ((listener: () => void) => Promise<() => void>) | undefined;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const assetCopy = getPresentationCopy(locale, "assetLibrary");
  const id = useId();
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const [status, setStatus] = useState<SellerHubBinPriceStatus | null>(null);
  const [connections, setConnections] = useState<Connections>([]);
  const [connection, setConnection] = useState("");
  const [text, setText] = useState(initialText);
  const [inputMode, setInputMode] = useState<"text" | "table">("text");
  const [ruleKind, setRuleKind] = useState<"fixed" | "percent">("fixed");
  const [ruleInput, setRuleInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [review, setReview] = useState<SellerHubBinPricePlan | null>(null);
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"read_failed" | "preview_failed" | "approve_unknown" | null>(null);
  const [refresh, setRefresh] = useState(0);
  const action = useRef(0);
  const submitting = useRef(false);
  const plan = selected !== null && status?.plan?.planId !== selected ? null : status?.plan ?? null;
  const reviewCanApprove = review !== null && (plan === null || plan.planId !== review.planId || plan.state === "awaiting_approval");
  const mayEdit = !readOnly && status?.writeQualified === true && status.writeEntitled;
  const mayApprove = mayEdit && status?.executionAvailable === true;
  const boundary = useRef({ port, connectionsPort, readOnly });
  if (boundary.current.port !== port || boundary.current.connectionsPort !== connectionsPort || boundary.current.readOnly !== readOnly) {
    action.current += 1;
    boundary.current = { port, connectionsPort, readOnly };
  }
  useEffect(() => {
    setReview(null); setBusy(false);
    submitting.current = false;
    return () => { action.current += 1; };
  }, [port, connectionsPort, readOnly]);

  const lastProjection = useRef<string | null>(null);
  const triggerReadRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let rerun = false;
    const schedule = () => {
      if (!active) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, 2500);
    };
    const read = async () => {
      if (!active) return;
      if (inFlight) {
        rerun = true;
        return;
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      inFlight = true;
      try {
        do {
          rerun = false;
          try {
            const [next, connectionView] = await Promise.all([
              port.status({ schemaVersion: 1, planId: selected }), connectionsPort.status(),
            ]);
            if (!active) return;
            setStatus(next);
            const activeConnections = connectionView.connections.filter(row => row.state === "active");
            setConnections(activeConnections);
            setConnection(value => (
              activeConnections.some(row => row.connectionId === value)
                ? value
                : activeConnections.length === 1
                  ? activeConnections[0]!.connectionId
                  : ""
            ));
            setNotice(previous => previous === "read_failed" ? null : previous);
            const projection = JSON.stringify({
              recent: next.recent,
              connections: connectionView.connections.map(row => [row.connectionId, row.scanPending, row.lastScan?.completedAt ?? null]),
            });
            if (lastProjection.current !== null && lastProjection.current !== projection) changed.current();
            lastProjection.current = projection;
          } catch {
            if (!active) return;
            setStatus(null); setConnections([]); setNotice("read_failed");
          }
        } while (rerun && active);
      } finally {
        inFlight = false;
      }
      schedule();
    };
    triggerReadRef.current = () => { void read(); };
    void read();
    return () => {
      active = false;
      triggerReadRef.current = () => undefined;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [port, connectionsPort, selected, refresh]);

  useEffect(() => {
    if (onWorkspaceUpdated === undefined) return;
    let active = true;
    let dispose: (() => void) | undefined;
    void onWorkspaceUpdated(() => {
      if (active) triggerReadRef.current();
    }).then((unlisten) => {
      if (active) dispose = unlisten;
      else unlisten();
    }).catch(() => undefined);
    return () => {
      active = false;
      dispose?.();
    };
  }, [onWorkspaceUpdated]);

  const edit = () => { setEdited(true); setInvalid(false); setNotice(null); };
  const run = async (job: (ticket: number) => Promise<void>, failure: typeof notice) => {
    if (submitting.current) return;
    const ticket = ++action.current;
    submitting.current = true;
    setBusy(true); setNotice(null);
    try { await job(ticket); }
    catch { if (ticket === action.current) setNotice(failure); }
    finally {
      if (ticket === action.current) {
        submitting.current = false; setBusy(false); setRefresh(value => value + 1);
      }
    }
  };

  const preview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mayEdit || submitting.current) return;
    try {
      const request = sellerHubBinPricePreviewSchema.parse({ schemaVersion: 1, connectionId: connection, items: parseRows(text) });
      void run(async ticket => {
        const draft = await port.preview(request);
        if (ticket !== action.current) return;
        setSelected(draft.planId); setEdited(false); setReview(draft);
      }, "preview_failed");
    } catch {
      setInvalid(true);
      document.getElementById(`${id}-rows`)?.focus();
    }
  };

  const approve = (approved: SellerHubBinPricePlan) => {
    if (!mayApprove || edited) return;
    void run(async ticket => {
      await port.approve({ schemaVersion: 1, planId: approved.planId, planHash: approved.planHash });
      if (ticket === action.current) changed.current();
    }, "approve_unknown");
  };

  const noticeText = notice === "read_failed" ? copy.sellerHubBinLoadFailed
    : notice === "preview_failed" ? copy.sellerHubBinPreviewFailed
      : notice === "approve_unknown" ? copy.sellerHubBinApproveUnknown : null;

  const activeStep = plan !== null && (plan.state === "executing" || plan.state === "completed" || plan.state === "partially_failed")
    ? 2
    : review !== null || (plan?.state === "awaiting_approval" && !edited)
      ? 1
      : 0;
  const planConnectionSyncing = plan !== null && connections.some(row => row.connectionId === plan.connectionId && row.scanPending);
  const planSyncingListings = plan !== null
    && (plan.state === "completed" || plan.state === "partially_failed")
    && plan.items.some(item => item.state === "changed")
    && planConnectionSyncing;
  const showLiveProgress = plan !== null && (plan.state === "executing" || planSyncingListings);
  const binDoneCount = plan === null ? 0 : plan.items.filter(item => item.state === "changed" || item.state === "refused").length;
  const parsedDrafts = parseDraftRows(text);
  const tableRows: readonly DraftBinRow[] = parsedDrafts.length === 0 ? [{ domain: "", price: "" }] : parsedDrafts;
  const validRule = buildPriceRule(ruleKind, ruleInput);
  const hasDraftTargets = parsedDrafts.some((row) => row.domain !== "");
  const canApplyRule = !busy && validRule !== null && hasDraftTargets;

  const applyRule = () => {
    if (validRule === null) return;
    const rows = parseDraftRows(text).filter((row) => row.domain !== "" || row.price !== "");
    if (rows.length === 0) return;
    const updated = rows.map((row, index) => {
      const current = parseTargetPriceInput(row.price);
      const next = applyPriceRule(
        {
          id: row.domain || `row-${index}`,
          domain: row.domain,
          targetPrice: current === null ? null : { currency: "USD", amount: current },
        },
        validRule,
      );
      return { domain: row.domain, price: next ?? row.price };
    });
    setText(serializeDraftRows(updated));
    edit();
  };

  const updateTableRow = (index: number, patch: Partial<DraftBinRow>) => {
    const nextRows = tableRows.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row);
    setText(serializeDraftRows(nextRows));
    edit();
  };

  const removeTableRow = (index: number) => {
    if (parsedDrafts.length <= 1) {
      setText("");
      edit();
      return;
    }
    setText(serializeDraftRows(parsedDrafts.filter((_, rowIndex) => rowIndex !== index)));
    edit();
  };

  return <Panel><div className="marketplace-batch">
    <h2 id={`${id}-title`}>{copy.sellerHubBinTitle}</h2>
    <Stepper
      activeIndex={activeStep}
      label={copy.stepperLabel}
      items={[
        { key: "prepare", label: copy.stepPrepare },
        { key: "review", label: copy.stepReview },
        { key: "execute", label: copy.stepExecute },
      ]}
    />
    <p role="status">{noticeText ?? (plan ? planText(copy, plan.state) : null)}</p>
    {status && !mayEdit && !readOnly && <p>{copy.sellerHubBinUnavailable}</p>}
    {mayEdit && connections.length === 0 && <p>{copy.sellerHubBinConnectFirst}</p>}
    {mayEdit && connections.length > 0 && <form className="marketplace-batch-form" aria-labelledby={`${id}-title`} onSubmit={preview}>
      <label htmlFor={`${id}-connection`}>{copy.sellerHubBinConnection}</label>
      <Select
        id={`${id}-connection`}
        name="connection"
        value={connection}
        required
        disabled={busy}
        onChange={event => { setConnection(event.target.value); edit(); }}
        options={[
          { value: "", label: copy.sellerHubBinSelectConnection },
          ...connections.map(row => {
            const dup = connections.filter(other => other.displayLabel === row.displayLabel).length > 1;
            return { value: row.connectionId, label: dup ? `${row.displayLabel} · ${row.connectionId.slice(-8)}` : row.displayLabel };
          }),
        ]}
      />
      <div className="marketplace-batch-toolbar">
        <label htmlFor={`${id}-rows`}>{copy.sellerHubBinRows}</label>
        <SegmentedControl
          value={inputMode}
          onChange={setInputMode}
          label={copy.modeText}
          items={[
            { value: "text", label: copy.modeText },
            { value: "table", label: copy.modeTable },
          ]}
        />
      </div>
      <div className="marketplace-batch-rulebar">
        <Select
          size="sm"
          aria-label={copy.ruleKindLabel}
          value={ruleKind}
          disabled={busy}
          onChange={(event) => {
            const next = event.currentTarget.value;
            if (next === "fixed" || next === "percent") setRuleKind(next);
          }}
          options={[
            { value: "fixed", label: copy.ruleFixed },
            { value: "percent", label: copy.rulePercent },
          ]}
        />
        <Input
          size="sm"
          value={ruleInput}
          disabled={busy}
          aria-label={ruleKind === "fixed" ? copy.ruleFixedValue : copy.rulePercentValue}
          placeholder={ruleKind === "fixed" ? copy.ruleFixedValue : copy.rulePercentValue}
          onChange={(event) => setRuleInput(event.currentTarget.value)}
        />
        <Button type="button" size="sm" disabled={!canApplyRule} onClick={applyRule}>
          {copy.ruleApply}
        </Button>
      </div>
      {inputMode === "text" ? (
        <>
          <p id={`${id}-hint`}>{copy.sellerHubBinRowsHint}</p>
          <Textarea id={`${id}-rows`} name="targets" mono value={text} required disabled={busy} autoCorrect="off"
            autoCapitalize="none" spellCheck={false} maxLength={140_000} aria-invalid={invalid || undefined}
            aria-describedby={`${id}-hint${invalid ? ` ${id}-invalid` : ""}`}
            onChange={event => { setText(event.target.value); edit(); }} />
        </>
      ) : (
        <div className="marketplace-batch-table marketplace-batch-editor-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{copy.sellerHubBinDomain}</th>
                <th scope="col">{copy.sellerHubBinNext}</th>
                <th scope="col">{copy.sellerHubBinActions}</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row, index) => (
                <tr key={index}>
                  <td>
                    <Input
                      size="sm"
                      aria-label={`${copy.sellerHubBinDomain} ${index + 1}`}
                      value={row.domain}
                      disabled={busy}
                      onChange={(event) => updateTableRow(index, { domain: event.currentTarget.value })}
                    />
                  </td>
                  <td>
                    <Input
                      size="sm"
                      aria-label={`${copy.sellerHubBinNext} ${index + 1}`}
                      value={row.price}
                      disabled={busy}
                      onChange={(event) => updateTableRow(index, { price: event.currentTarget.value })}
                    />
                  </td>
                  <td>
                    <IconButton size="sm" label={copy.sellerHubBinRemoveRow} disabled={busy} onClick={() => removeTableRow(index)}>
                      <XIcon size={12} />
                    </IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="marketplace-batch-editor-add">
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => {
                setText(serializeDraftRows([...tableRows, { domain: "", price: "" }]));
                edit();
              }}
            >
              {assetCopy.addDomain}
            </Button>
          </div>
        </div>
      )}
      {invalid && <p id={`${id}-invalid`} role="alert">{copy.sellerHubBinInvalid}</p>}
      <Button type="submit" variant="primary" disabled={busy}>{copy.sellerHubBinPreview}</Button>
    </form>}
    {status && status.recent.length > 0 && <div className="marketplace-batch-form">
      <label htmlFor={`${id}-recent`}>{copy.sellerHubBinRecent}</label>
      <Select
        id={`${id}-recent`}
        value={plan && status.recent.some(row => row.planId === plan.planId) ? plan.planId : ""}
        onChange={event => { setSelected(event.target.value || null); setEdited(false); setReview(null); }}
        disabled={busy}
        options={[
          { value: "", label: copy.sellerHubBinRecent },
          ...status.recent.map(row => ({
            value: row.planId,
            label: `${row.connectionLabel} · ${formatDate(locale, new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })} · ${planText(copy, row.state)}`,
          })),
        ]}
      />
    </div>}
    {showLiveProgress && plan && (
      <BatchExecutionProgress
        key={plan.planId}
        locale={locale}
        label={planSyncingListings ? copy.batchSyncingListings : planText(copy, plan.state)}
        completed={binDoneCount}
        total={plan.items.length}
        syncing={planSyncingListings}
      />
    )}
    {plan && <PriceChanges locale={locale} plan={plan} />}
    {plan?.state === "awaiting_approval" && mayApprove && !edited
      && <Button type="button" disabled={busy} onClick={() => setReview(plan)}>{copy.sellerHubBinReview}</Button>}
    <Dialog
      open={review !== null}
      onClose={() => setReview(null)}
      title={copy.sellerHubBinReview}
      width={640}
      closeLabel={copy.sellerHubBinCancel}
      footer={(
        <>
          <Button type="button" onClick={() => setReview(null)}>{copy.sellerHubBinCancel}</Button>
          <Button
            type="button"
            variant="primary"
            disabled={!mayApprove || busy || edited || !reviewCanApprove}
            onClick={() => {
              const approved = review;
              setReview(null);
              if (approved && reviewCanApprove) approve(approved);
            }}
          >
            {copy.sellerHubBinApprove}
          </Button>
        </>
      )}
    >
      {review ? <PriceChanges locale={locale} plan={review} /> : null}
    </Dialog>
  </div></Panel>;
}
