import {
  canonicalizeDomainName,
  MAX_SEDO_BATCH_ITEMS,
  SEDO_CURRENCIES,
  sedoListingWritePreviewRequestSchema,
  type SedoCurrency,
  type SedoListingWritePort,
  type SedoListingWriteStatus,
  type SedoListingWriteTerms,
  type SedoMarketplacePort,
  type SedoWriteAction,
} from "@gooddealer/client-core";
import { formatMoney, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Button, Callout, Checkbox, CheckIcon, Input, Panel, RefreshCwIcon, SegmentedControl, Select, Textarea } from "@gooddealer/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BatchExecutionProgress } from "./batch-execution-progress";
import "./marketplace-batch.css";

function parseDecimalCents(raw: string): number {
  const match = /^([0-9]{1,12})(?:\.([0-9]{1,2}))?$/u.exec(raw.trim());
  if (!match) throw new TypeError("invalid decimal money amount");
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 1) throw new TypeError("money amount out of range");
  return cents;
}

function centsToDecimal(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rem = cents % 100;
  return rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, "0")}`;
}

function parseSedoRows(options: {
  readonly action: SedoWriteAction;
  readonly forSale: boolean;
  readonly fixedPrice: boolean;
  readonly currency: SedoCurrency;
  readonly domainLanguage: string;
  readonly text: string;
}) {
  const { action, forSale, fixedPrice, currency, domainLanguage, text } = options;
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > MAX_SEDO_BATCH_ITEMS) {
    throw new TypeError("expected 1..50 Sedo target rows");
  }
  const normalizedLang = domainLanguage.trim().toLowerCase();
  if (action === "domain_insert" && !/^[a-z]{2}$/u.test(normalizedLang)) {
    throw new TypeError("2-letter lowercase domain language is required for DomainInsert");
  }
  if (action === "domain_edit" && normalizedLang.length > 0 && !/^[a-z]{2}$/u.test(normalizedLang)) {
    throw new TypeError("2-letter lowercase domain language required when provided");
  }
  return lines.map(line => {
    const parts = line.split(",").map(part => part.trim());
    const domain = canonicalizeDomainName(parts[0] ?? "");
    if (action === "domain_delete") {
      if (parts.slice(1).some(part => part.length > 0)) throw new TypeError("domain_delete takes domain only");
      return { domain };
    }
    if (!forSale) {
      if (parts.slice(1).some(part => part.length > 0)) throw new TypeError("not-for-sale row takes domain only");
      return {
        domain,
        forSale: false,
        fixedPrice: false,
        priceCents: null,
        minimumPriceCents: null,
        currency,
        domainLanguage: action === "domain_insert" ? normalizedLang : (normalizedLang || null),
      };
    }
    if (parts.length > 3) throw new TypeError("too many columns in Sedo row");
    const priceCents = parts[1] && parts[1].length > 0 ? parseDecimalCents(parts[1]) : null;
    const minimumPriceCents = parts[2] && parts[2].length > 0 ? parseDecimalCents(parts[2]) : null;
    if (fixedPrice && priceCents === null) {
      throw new TypeError("fixed price listing requires price");
    }
    return {
      domain,
      forSale: true,
      fixedPrice,
      priceCents,
      minimumPriceCents,
      currency,
      domainLanguage: action === "domain_insert" ? normalizedLang : (normalizedLang || null),
    };
  });
}

function formatTermsSummary(
  locale: Locale,
  copy: ReturnType<typeof getPresentationCopy<"batchOperation">>,
  terms: SedoListingWriteTerms,
): string {
  if (terms.action === "domain_delete") return copy.sedoListingWriteActionDelete;
  const fmt = (cents: number | null) => {
    if (cents === null) return "—";
    const amount = centsToDecimal(cents);
    const display = formatMoney(locale, amount, terms.currency);
    return display === "—" ? `${terms.currency} ${amount}` : display;
  };
  if (!terms.forSale) return copy.sedoListingWriteModeNotForSale;
  const mode = terms.fixedPrice ? copy.sedoListingWriteModeBin : copy.sedoListingWriteModeOffer;
  return `${mode} · ${fmt(terms.priceCents)} / ${copy.sedoListingWriteMinimumLabel} ${fmt(terms.minimumPriceCents)}`;
}

export function SedoListingWritePanel({ locale, port, connectionsPort, readOnly, onChanged, initialText = "" }: {
  readonly initialText?: string | undefined;
  readonly locale: Locale;
  readonly port: SedoListingWritePort;
  readonly connectionsPort: SedoMarketplacePort;
  readonly readOnly: boolean;
  readonly onChanged?: () => void;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const id = useId();
  const rowsRef = useRef<HTMLTextAreaElement>(null);
  const reviewRef = useRef<HTMLHeadingElement>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const submitting = useRef(false);
  const scope = useRef(0);
  const boundary = useRef({ port, connectionsPort, readOnly });
  if (boundary.current.port !== port || boundary.current.connectionsPort !== connectionsPort || boundary.current.readOnly !== readOnly) {
    scope.current += 1;
    boundary.current = { port, connectionsPort, readOnly };
  }

  const [status, setStatus] = useState<SedoListingWriteStatus | null>(null);
  const [connections, setConnections] = useState<Awaited<ReturnType<SedoMarketplacePort["status"]>>["connections"]>([]);
  const [connection, setConnection] = useState("");
  const [action, setAction] = useState<SedoWriteAction>("domain_insert");
  const [currency, setCurrency] = useState<SedoCurrency>("EUR");
  const [forSale, setForSale] = useState(true);
  const [fixedPrice, setFixedPrice] = useState(true);
  const [domainLanguage, setDomainLanguage] = useState("en");
  const [parkingAck, setParkingAck] = useState(false);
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
      reviewRef.current?.focus();
    }
  }, [plan]);

  const run = async (task: (ticket: number) => Promise<void>, failure: "preview" | "approve") => {
    if (submitting.current) return;
    const ticket = ++scope.current;
    submitting.current = true;
    setBusy(true);
    setNotice(null);
    try { await task(ticket); }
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
      const parsedItems = parseSedoRows({
        action,
        forSale,
        fixedPrice: forSale && fixedPrice,
        currency,
        domainLanguage,
        text,
      });
      const input = sedoListingWritePreviewRequestSchema.parse({
        schemaVersion: 1,
        connectionId: connection,
        action,
        parkingDisclosureAcknowledged: action === "domain_insert" ? parkingAck : false,
        items: parsedItems,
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
      rowsRef.current?.focus();
    }
  };

  const phaseText = {
    awaiting_approval: copy.sellerHubBinAwaiting,
    expired: copy.sellerHubBinExpired,
    executing: copy.sedoListingWriteExecuting,
    completed: copy.sellerHubCreateCompleted,
    partially_failed: copy.atomDelistRefused,
  };
  const itemText = {
    awaiting_approval: copy.sellerHubBinAwaiting,
    expired: copy.sellerHubBinExpired,
    queued: copy.sellerHubBinQueued,
    reconciling: copy.sellerHubCreateReconciling,
    pending_review: copy.sedoListingWritePendingReview,
    different: copy.sedoListingWriteDifferent,
    read_failed: copy.atomDelistReadFailed,
    matched: copy.sedoListingWriteMatched,
    failed_final: copy.atomDelistRefused,
  };
  const actionLabel: Record<SedoWriteAction, string> = {
    domain_insert: copy.sedoListingWriteActionInsert,
    domain_edit: copy.sedoListingWriteActionEdit,
    domain_delete: copy.sedoListingWriteActionDelete,
  };
  const message = notice === "read" ? copy.sedoListingWriteLoadFailed
    : notice === "preview" ? copy.sedoListingWritePreviewFailed
      : notice === "approve" ? copy.sellerHubBinApproveUnknown
        : plan ? phaseText[plan.state] : null;
  const rowsHint = action === "domain_insert"
    ? copy.sedoListingWriteRowsHintInsert
    : action === "domain_edit"
      ? copy.sedoListingWriteRowsHintEdit
      : copy.sedoListingWriteRowsHintDelete;

  return <Panel><div className="marketplace-batch">
    <h2 id={`${id}-title`}>{copy.sedoListingWriteTitle}</h2>
    <p role="status">{message}</p>
    {status && !mayPreview && !readOnly && <p>{copy.sedoListingWriteUnavailable}</p>}
    {mayPreview && connections.length === 0 && <p>{copy.sedoListingWriteConnectFirst}</p>}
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
      <SegmentedControl
        label={copy.sedoListingWriteActionLabel}
        value={action}
        onChange={next => {
          setAction(next);
          if (next === "domain_delete") setText(current => current.replace(/,\s*$/gmu, ""));
          setParkingAck(false);
          setInvalid(false);
          setEdited(true);
        }}
        items={[
          { value: "domain_insert", label: copy.sedoListingWriteActionInsert, disabled: busy },
          { value: "domain_edit", label: copy.sedoListingWriteActionEdit, disabled: busy },
          { value: "domain_delete", label: copy.sedoListingWriteActionDelete, disabled: busy },
        ]}
      />
      {action !== "domain_delete" && <>
        <label htmlFor={`${id}-currency`}>{copy.sedoListingWriteCurrencyLabel}</label>
        <Select
          id={`${id}-currency`}
          name="currency"
          value={currency}
          disabled={busy}
          onChange={event => { setCurrency(event.target.value as SedoCurrency); setEdited(true); }}
          options={SEDO_CURRENCIES.map(code => ({ value: code, label: code }))}
        />
        <Checkbox
          id={`${id}-forsale`}
          checked={forSale}
          disabled={busy}
          label={copy.sedoListingWriteForSaleLabel}
          onChange={event => {
            const checked = event.target.checked;
            setForSale(checked);
            if (!checked) {
              setFixedPrice(false);
              setText(current => current.replace(/,\s*$/gmu, ""));
            }
            setEdited(true);
          }}
        />
        <Checkbox
          id={`${id}-fixed`}
          checked={forSale && fixedPrice}
          disabled={busy || !forSale}
          label={copy.sedoListingWriteFixedPriceLabel}
          onChange={event => { setFixedPrice(event.target.checked); setEdited(true); }}
        />
        <Input
          id={`${id}-language`}
          label={copy.sedoListingWriteLanguageLabel}
          value={domainLanguage}
          maxLength={2}
          disabled={busy}
          required={action === "domain_insert"}
          onChange={event => { setDomainLanguage(event.target.value); setEdited(true); setInvalid(false); }}
        />
      </>}
      {action === "domain_insert" && <>
        <Callout tone="warning">{copy.sedoListingWriteParkingDisclosure}</Callout>
        <Checkbox
          id={`${id}-parking-ack`}
          checked={parkingAck}
          required
          disabled={busy}
          label={copy.sedoListingWriteParkingAcknowledge}
          onChange={event => { setParkingAck(event.target.checked); setEdited(true); setInvalid(false); }}
        />
      </>}
      <label htmlFor={`${id}-rows`}>{copy.sellerHubCreateRows}</label>
      <p id={`${id}-hint`}>{rowsHint}</p>
      <Textarea
        ref={rowsRef}
        id={`${id}-rows`}
        name="targets"
        mono
        required
        disabled={busy}
        value={text}
        maxLength={32_000}
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={`${id}-hint${invalid ? ` ${id}-input-error` : ""}`}
        onChange={event => { setText(event.target.value); setEdited(true); setInvalid(false); }}
      />
      {invalid && <p id={`${id}-input-error`}>{copy.sedoListingWriteInputInvalid}</p>}
      <Button
        type="submit"
        variant="primary"
        disabled={busy || (action === "domain_insert" && !parkingAck)}
      >
        {copy.sedoListingWritePreview}
      </Button>
    </form>}
    {status && status.recent.length > 0 && <div className="marketplace-batch-form">
      <label htmlFor={`${id}-history`}>{copy.sedoListingWriteRecent}</label>
      <Select
        id={`${id}-history`}
        value={selected ?? ""}
        disabled={busy}
        onChange={event => {
          setAutoSelect(false); setSelected(event.target.value || null); setEdited(false); setNotice(null);
        }}
        options={[
          { value: "", label: copy.sedoListingWriteRecent },
          ...status.recent.map(row => ({
            value: row.planId,
            label: `${row.connectionLabel} · ${actionLabel[row.action]} · ${row.count} · ${row.planId.slice(-8)}`,
          })),
        ]}
      />
    </div>}
    {plan && <>
      <h3 ref={reviewRef} tabIndex={-1}>{copy.sedoListingWriteReview}</h3>
      {plan.state === "executing" && (
        <BatchExecutionProgress
          key={plan.planId}
          locale={locale}
          label={phaseText[plan.state]}
          completed={plan.items.filter(item => item.state === "matched" || item.state === "failed_final").length}
          total={plan.items.length}
        />
      )}
      <p>{copy.sedoListingWriteTerms}</p>
      <div className="marketplace-batch-table"><table>
        <caption>{connections.find(c => c.connectionId === plan.connectionId)?.displayLabel ?? copy.atomDelistConnection} · {plan.connectionId.slice(-8)}</caption>
        <thead><tr>
          <th scope="col">{copy.sellerHubBinDomain}</th>
          <th scope="col">{copy.sellerHubCreateRows}</th>
          <th scope="col">{copy.sellerHubBinResult}</th>
        </tr></thead>
        <tbody>{plan.items.map(item => {
          const label = item.state === "failed_final" && item.reason === "provider_rejected" ? copy.sedoListingWriteProviderRejected : itemText[item.state];
          const spinning = item.state === "queued" || item.state === "reconciling" || item.state === "pending_review";
          const tone = spinning ? "sync"
            : item.state === "matched" ? "success"
              : item.state === "failed_final" || item.state === "expired" ? "danger"
                : item.state === "different" || item.state === "read_failed" ? "warning"
                  : "neutral";
          return <tr key={item.terms.domain}>
            <th scope="row">{item.terms.domain}</th>
            <td>{formatTermsSummary(locale, copy, item.terms)}</td>
            <td>
              <Badge tone={tone} mono={false}>
                {spinning ? <RefreshCwIcon size={11} className="gd-spin-icon" /> : item.state === "matched" ? <CheckIcon size={11} /> : null}
                {label}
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
      }}>{copy.sedoListingWriteApprove}</Button>}
    </>}
  </div></Panel>;
}
