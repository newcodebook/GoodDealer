import {
  canonicalizeDomainName, sellerHubDelistPreviewRequestSchema, type SellerHubDelistPlan,
  type SellerHubDelistPort, type SellerHubDelistStatus, type SellerHubPort,
} from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Banner, Button, Panel, Select, Textarea } from "@gooddealer/ui";
import { useEffect, useId, useState } from "react";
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
        if (selectedPlanId === null && next.plan !== null) setSelectedPlanId(next.plan.planId);
      } catch {
        if (active) setNotice("read");
      }
      if (active) timer = setTimeout(() => { void load(); }, 2500);
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [connectionsPort, port, selectedPlanId]);
  const preview = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const input = sellerHubDelistPreviewRequestSchema.parse({ schemaVersion: 1, connectionId,
        domains: domains.split(/\r?\n/u).map(value => value.trim()).filter(Boolean).map(value => canonicalizeDomainName(value)) });
      const result = await port.preview(input);
      setSelectedPlanId(result.planId);
      setPlan({ ...result, state: "awaiting_approval", items: result.domains.map(domain => ({ domain, state: "awaiting_approval", reason: null, retryAt: null })) });
    } catch { setNotice("preview"); }
    finally { setBusy(false); }
  };
  const activeConnections = connections.filter(row => row.state === "active");
  const visiblePlan = plan ?? status?.plan ?? null;
  const approve = async () => {
    if (!visiblePlan) return;
    setBusy(true);
    setNotice(null);
    try {
      await port.approve({ schemaVersion: 1, planId: visiblePlan.planId, planHash: visiblePlan.planHash });
      setSelectedPlanId(visiblePlan.planId);
      setPlan(null);
      onChanged();
    } catch {
      // The approval may have committed before the reply was lost. Let the persisted
      // status become authoritative so a reopened view can show item-level reconciliation.
      setSelectedPlanId(visiblePlan.planId);
      setPlan(null);
      setNotice("approve");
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
    {!readOnly && !plan && status?.executionAvailable !== false && <form className="marketplace-batch-form" onSubmit={event => { event.preventDefault(); void preview(); }}>
      <label htmlFor={`${id}-connection`}>{copy.sellerHubDelistConnection}</label>
      <Select
        id={`${id}-connection`}
        name="connectionId"
        value={connectionId}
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
      <Textarea id={`${id}-domains`} name="domains" mono value={domains} onChange={event => setDomains(event.target.value)} required />
      <p>{copy.sellerHubDelistDomainsHint}</p>
      <Button type="submit" variant="primary" disabled={busy}>{copy.sellerHubDelistPreview}</Button>
    </form>}
    {!plan && status?.recent.length ? <div className="marketplace-batch-form">
      <label htmlFor={`${id}-history`}>{copy.sellerHubDelistRecent}</label>
      <Select
        id={`${id}-history`}
        name="historyPlanId"
        value={selectedPlanId ?? ""}
        disabled={busy}
        onChange={event => {
          setSelectedPlanId(event.target.value || null);
          setNotice(null);
        }}
        options={[
          { value: "", label: copy.sellerHubDelistChooseRecent },
          ...status.recent.map(item => ({ value: item.planId, label: `${item.connectionLabel} · ${item.planId.slice(-8)}` })),
        ]}
      />
    </div> : null}
    {visiblePlan && <div><p>{copy.sellerHubDelistSummary.replace("{count}", String(visiblePlan.items.length))} {phaseText[visiblePlan.state]}</p>
      <ul>{visiblePlan.items.map(item => <li key={item.domain}>{item.domain} · {itemText[item.state]}{item.reason ? ` · ${reasonText[item.reason]}` : ""}{item.retryAt ? ` · ${item.retryAt}` : ""}</li>)}</ul>
      {!readOnly && visiblePlan.state === "awaiting_approval" ? <>
      <Button type="button" variant="danger" onClick={() => void approve()} disabled={busy}>{copy.sellerHubDelistApprove}</Button>
      <Button type="button" onClick={() => { setPlan(null); setSelectedPlanId(null); setNotice(null); }} disabled={busy}>{copy.sellerHubDelistCancel}</Button>
      </> : null}
    </div>}
  </section></Panel>;
}
