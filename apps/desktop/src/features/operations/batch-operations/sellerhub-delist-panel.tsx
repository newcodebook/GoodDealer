import {
  canonicalizeDomainName, sellerHubDelistPreviewRequestSchema, type SellerHubDelistPlan,
  type SellerHubDelistPort, type SellerHubDelistStatus, type SellerHubPort,
} from "@gooddealer/client-core";
import { formatDate, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Banner, Button, CheckIcon, Panel, RefreshCwIcon, Select, Textarea } from "@gooddealer/ui";
import { useEffect, useId, useState } from "react";
import { BatchExecutionProgress } from "./batch-execution-progress";
import "./marketplace-batch.css";

export function SellerHubDelistPanel({ locale, port, connectionsPort, readOnly, onChanged, initialText = "" }: {
  /** Domains a sales-desk row action opened this panel with; the person still previews and approves. */
  readonly initialText?: string | undefined;
  readonly locale: Locale;
  readonly port: SellerHubDelistPort;
  readonly connectionsPort: SellerHubPort;
  readonly readOnly: boolean;
  readonly onChanged: () => void;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const id = useId();
  const [status, setStatus] = useState<SellerHubDelistStatus | null>(null);
  const [connections, setConnections] = useState<Awaited<ReturnType<SellerHubPort["status"]>>["connections"]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [domains, setDomains] = useState(initialText);
  const [plan, setPlan] = useState<SellerHubDelistPlan | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [autoSelect, setAutoSelect] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"preview" | "approve" | "read" | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const [next, provider] = await Promise.all([
          port.status({ schemaVersion: 1, planId: selectedPlanId }),
          connectionsPort.status(),
        ]);
        if (!active) return;
        setStatus(next);
        const activeConnections = provider.connections.filter(row => row.state === "active");
        setConnections(provider.connections);
        setConnectionId(value => (
          activeConnections.some(row => row.connectionId === value)
            ? value
            : activeConnections.length === 1
              ? activeConnections[0]!.connectionId
              : ""
        ));
        setNotice(previous => previous === "read" ? null : previous);
        if (autoSelect && selectedPlanId === null && next.plan !== null) {
          setAutoSelect(false);
          setSelectedPlanId(next.plan.planId);
        }
        if (next.plan !== null && next.plan.planId === selectedPlanId) {
          setPlan((current) => (current && current.planId === next.plan!.planId && next.plan!.state === "awaiting_approval" && current.state === "executing" ? current : null));
        }
      } catch {
        if (active) setNotice("read");
      }
      if (active) timer = setTimeout(() => { void load(); }, 2500);
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [connectionsPort, port, selectedPlanId, autoSelect, refresh]);
  const preview = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const input = sellerHubDelistPreviewRequestSchema.parse({ schemaVersion: 1, connectionId,
        domains: domains.split(/\r?\n/u).map(value => value.trim()).filter(Boolean).map(value => canonicalizeDomainName(value)) });
      const result = await port.preview(input);
      setAutoSelect(false);
      setSelectedPlanId(result.planId);
      setPlan({ ...result, state: "awaiting_approval", items: result.domains.map(domain => ({ domain, state: "awaiting_approval", reason: null, retryAt: null })) });
    } catch { setNotice("preview"); }
    finally { setBusy(false); }
  };
  const activeConnections = connections.filter(row => row.state === "active");
  const visiblePlan = plan ?? (selectedPlanId !== null && status?.plan?.planId === selectedPlanId ? status.plan : null);
  const approve = async () => {
    if (!visiblePlan) return;
    setBusy(true);
    setNotice(null);
    try {
      await port.approve({ schemaVersion: 1, planId: visiblePlan.planId, planHash: visiblePlan.planHash });
      setAutoSelect(false);
      setSelectedPlanId(visiblePlan.planId);
      setPlan({
        ...visiblePlan,
        state: "executing",
        items: visiblePlan.items.map(item => ({ ...item, state: "queued" })),
      });
      setRefresh(value => value + 1);
      onChanged();
    } catch {
      // The approval may have committed before the reply was lost. Let the persisted
      // status become authoritative so a reopened view can show item-level reconciliation.
      setAutoSelect(false);
      setSelectedPlanId(visiblePlan.planId);
      setPlan(null);
      setNotice("approve");
      setRefresh(value => value + 1);
    }
    finally { setBusy(false); }
  };
  const phaseText = {
    awaiting_approval: copy.sellerHubDelistAwaiting,
    expired: copy.sellerHubDelistExpired,
    executing: copy.sellerHubDelistExecuting,
    completed: copy.sellerHubDelistCompleted,
    partially_failed: copy.sellerHubDelistPartiallyFailed,
  } as const;
  const itemText = {
    awaiting_approval: copy.sellerHubDelistAwaiting,
    queued: copy.sellerHubDelistQueued,
    outcome_unknown: copy.sellerHubDelistUnknown,
    removed: copy.sellerHubDelistRemoved,
    failed_final: copy.sellerHubDelistFailed,
  } as const;
  const reasonText = {
    read_failed: copy.sellerHubDelistReadFailed,
    postcondition_pending: copy.sellerHubDelistPresent,
    precondition_changed: copy.sellerHubDelistPreconditionChanged,
    connection_changed: copy.sellerHubDelistConnectionChanged,
    provider_state_blocked: copy.sellerHubDelistProviderBlocked,
  } as const;
  const retryTime = (iso: string) => formatDate(locale, Date.parse(iso), {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const itemBadge = (state: keyof typeof itemText) => {
    const spinning = state === "queued" || state === "outcome_unknown";
    const tone = spinning ? "sync"
      : state === "removed" ? "success"
        : state === "failed_final" ? "danger" : "neutral";
    return (
      <Badge tone={tone} mono={false}>
        {spinning ? <RefreshCwIcon size={11} className="gd-spin-icon" /> : state === "removed" ? <CheckIcon size={11} /> : null}
        {itemText[state]}
      </Badge>
    );
  };
  const message = notice === "preview" ? copy.sellerHubDelistPreviewFailed
    : notice === "approve" ? copy.sellerHubDelistApproveUnknown
    : notice === "read" ? copy.sellerHubDelistLoadFailed
    : status?.executionAvailable === false ? copy.sellerHubDelistUnavailable
    : null;
  return <Panel><section className="marketplace-batch" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>{copy.sellerHubDelistTitle}</h2>
    <p role="status">{message}</p>
    {!readOnly && status !== null && status.executionAvailable !== false && activeConnections.length === 0 ? (
      <Banner tone="warning" title={copy.sellerHubDelistConnectFirst} />
    ) : null}
    {!readOnly && (!plan || plan.state !== "awaiting_approval") && status?.executionAvailable !== false && <form className="marketplace-batch-form" onSubmit={event => { event.preventDefault(); void preview(); }}>
      <label htmlFor={`${id}-connection`}>{copy.sellerHubDelistConnection}</label>
      <Select
        id={`${id}-connection`}
        name="connectionId"
        value={connectionId}
        disabled={busy}
        onChange={event => setConnectionId(event.target.value)}
        required
        options={[
          { value: "", label: copy.sellerHubDelistChooseConnection },
          ...activeConnections.map(connection => {
            const dup = activeConnections.filter(other => other.displayLabel === connection.displayLabel).length > 1;
            return { value: connection.connectionId, label: dup ? `${connection.displayLabel} · ${connection.connectionId.slice(0, 8)}` : connection.displayLabel };
          }),
        ]}
      />
      <label htmlFor={`${id}-domains`}>{copy.sellerHubDelistDomains}</label>
      <Textarea id={`${id}-domains`} name="domains" mono value={domains} disabled={busy} onChange={event => setDomains(event.target.value)} required />
      <p>{copy.sellerHubDelistDomainsHint}</p>
      <Button type="submit" variant="primary" disabled={busy}>{copy.sellerHubDelistPreview}</Button>
    </form>}
    {(!plan || plan.state !== "awaiting_approval") && status?.recent.length ? <div className="marketplace-batch-form">
      <label htmlFor={`${id}-history`}>{copy.sellerHubDelistRecent}</label>
      <Select
        id={`${id}-history`}
        name="historyPlanId"
        value={selectedPlanId ?? ""}
        disabled={busy}
        onChange={event => {
          setAutoSelect(false);
          setPlan(null);
          setSelectedPlanId(event.target.value || null);
          setNotice(null);
        }}
        options={[
          { value: "", label: copy.sellerHubDelistChooseRecent },
          ...status.recent.map(item => ({ value: item.planId, label: `${item.connectionLabel} · ${item.planId.slice(-8)}` })),
        ]}
      />
    </div> : null}
    {visiblePlan && <div className="marketplace-batch-form">
      <p>{copy.sellerHubDelistSummary.replace("{count}", String(visiblePlan.items.length))} {phaseText[visiblePlan.state]}</p>
      {visiblePlan.state === "executing" ? (
        <BatchExecutionProgress
          key={visiblePlan.planId}
          locale={locale}
          label={phaseText[visiblePlan.state]}
          completed={visiblePlan.items.filter(item => item.state === "removed" || item.state === "failed_final").length}
          total={visiblePlan.items.length}
        />
      ) : null}
      <div className="marketplace-batch-table">
        <table>
          <thead>
            <tr>
              <th scope="col">{copy.sellerHubBinDomain}</th>
              <th scope="col">{copy.sellerHubBinResult}</th>
            </tr>
          </thead>
          <tbody>
            {visiblePlan.items.map(item => (
              <tr key={item.domain}>
                <th scope="row">{item.domain}</th>
                <td>
                  {itemBadge(item.state)}
                  {item.reason ? ` · ${reasonText[item.reason]}` : ""}
                  {item.retryAt ? ` · ${retryTime(item.retryAt)}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && visiblePlan.state === "awaiting_approval" ? <div className="marketplace-batch-toolbar">
        <Button type="button" variant="danger" onClick={() => void approve()} disabled={busy}>{copy.sellerHubDelistApprove}</Button>
        <Button type="button" onClick={() => { setAutoSelect(false); setPlan(null); setSelectedPlanId(null); setNotice(null); }} disabled={busy}>{copy.sellerHubDelistCancel}</Button>
      </div> : null}
    </div>}
  </section></Panel>;
}
