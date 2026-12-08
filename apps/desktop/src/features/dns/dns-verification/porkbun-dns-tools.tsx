import { canonicalizeDomainName, type CanonicalDomainName, type PorkbunRegistrarPort, type PorkbunRegistrarStatus } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Banner, Button, Input, Panel, RefreshCwIcon, Select } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

import "./dns-verification.css";

export interface PorkbunDnsToolsProps {
  readonly locale: Locale;
  readonly port: PorkbunRegistrarPort;
  readonly writable: boolean;
  readonly onObserved: () => void;
  readonly defaultCollapsed?: boolean;
}

/**
 * Per-domain Porkbun DNS record & registry delegation observation panel (ADR-0035).
 * Lives at the top of DNS Verification as a collapsible tool bar beside DNS health.
 */
export function PorkbunDnsTools({ locale, port, writable, onObserved, defaultCollapsed = false }: PorkbunDnsToolsProps) {
  const copy = getPresentationCopy(locale, "dnsVerification");
  const [status, setStatus] = useState<PorkbunRegistrarStatus | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [domain, setDomain] = useState("");
  const [pending, setPending] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState(!defaultCollapsed);

  const generation = useRef(0);
  const observedRef = useRef(onObserved);
  observedRef.current = onObserved;
  const awaitingResult = useRef(false);

  useEffect(() => {
    const ticket = ++generation.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await port.status();
        if (ticket !== generation.current) return;
        setStatus(next);
        const active = next.connections.filter((conn) => conn.state === "active");
        if (active.length > 0 && !active.some((conn) => conn.connectionId === selectedId)) {
          setSelectedId(active[0]!.connectionId);
        }
        if (next.laneState === "busy" || next.laneState === "recovering") {
          setExpanded(true);
          timer = setTimeout(() => { void load(); }, 1000);
        } else if (awaitingResult.current) {
          awaitingResult.current = false;
          if (
            next.lastOperation?.outcome === "confirmed" ||
            next.lastOperation?.outcome === "answered_elsewhere"
          ) {
            observedRef.current();
          }
        }
      } catch {
        if (ticket === generation.current) setStatus(null);
      }
    };
    void load();
    return () => {
      generation.current += 1;
      clearTimeout(timer);
    };
  }, [port, tick, selectedId]);

  if (!writable || status === null) return null;
  const activeConnections = status.connections.filter((conn) => conn.state === "active");
  if (activeConnections.length === 0) return null;

  const targetId = activeConnections.some((conn) => conn.connectionId === selectedId)
    ? selectedId
    : activeConnections[0]!.connectionId;
  const busy = pending || status.laneState === "busy" || status.laneState === "recovering";
  const ready = status.laneState === "ready" && !pending;
  const canReadDns = ready && status.dnsObserve.qualified && status.dnsObserve.entitled;
  const canReadDelegation = ready && status.observeQualified && status.observeEntitled;

  let canonicalDomain: CanonicalDomainName | null = null;
  try {
    if (domain.trim() !== "") canonicalDomain = canonicalizeDomainName(domain.trim());
  } catch {
    canonicalDomain = null;
  }

  const submit = (action: "observe-dns" | "observe-delegation") => {
    if (!writable || pending || canonicalDomain === null) return;
    setExpanded(true);
    setPending(true);
    setSubmitFailed(false);
    awaitingResult.current = true;
    const ticket = generation.current;
    void port.submit({ schemaVersion: 1, action, connectionId: targetId, domain: canonicalDomain })
      .then(
        () => {
          if (ticket === generation.current) {
            setStatus((cur) => (cur ? { ...cur, laneState: "busy" } : cur));
          }
        },
        () => {
          if (ticket === generation.current) {
            awaitingResult.current = false;
            setSubmitFailed(true);
          }
        },
      )
      .finally(() => {
        if (ticket === generation.current) {
          setPending(false);
          setTick((v) => v + 1);
        }
      });
  };

  const outcomeMessage = (() => {
    if (submitFailed) return copy.porkbunToolsFailed;
    if (busy || status.lastOperation === null) return null;
    const { kind, outcome } = status.lastOperation;
    if (kind === "porkbun_dns_observe") {
      const map: Partial<Record<string, string>> = {
        confirmed: copy.porkbunToolsDnsConfirmed,
        answered_elsewhere: copy.porkbunToolsDnsAnsweredElsewhere,
        api_access_disabled: copy.porkbunToolsApiAccessDisabled,
        not_in_account: copy.porkbunToolsNotInAccount,
        domain_not_active: copy.porkbunToolsDomainNotActive,
        unqualified: copy.porkbunToolsDnsQualification,
        local_operation_blocked: copy.porkbunToolsDnsBlocked,
        provider_response_rejected: copy.porkbunToolsDnsInvalidResponse,
      };
      return map[outcome] ?? copy.porkbunToolsFailed;
    }
    if (kind === "porkbun_delegation_observe") {
      const map: Partial<Record<string, string>> = {
        confirmed: copy.porkbunToolsDelegationConfirmed,
        api_access_disabled: copy.porkbunToolsApiAccessDisabled,
        not_in_account: copy.porkbunToolsNotInAccount,
        domain_not_active: copy.porkbunToolsDomainNotActive,
        local_operation_blocked: copy.porkbunToolsDelegationBlocked,
        provider_response_rejected: copy.porkbunToolsDelegationInvalidResponse,
      };
      return map[outcome] ?? copy.porkbunToolsFailed;
    }
    return null;
  })();

  return (
    <div className={`dns-porkbun-tools${expanded ? "" : " dns-porkbun-tools--collapsed"}`}>
      <Panel
        title={copy.porkbunToolsTitle}
        flush={!expanded}
        actions={(
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? copy.porkbunToolsCollapse : copy.porkbunToolsExpand}
          </Button>
        )}
      >
        {expanded ? (
          <>
            <p className="gd-t-meta">{copy.porkbunToolsHelp}</p>
            {!status.dnsObserve.entitled ? <p className="gd-t-meta">{copy.porkbunToolsDnsEntitlement}</p> : null}
            {!status.dnsObserve.qualified ? <p className="gd-t-meta">{copy.porkbunToolsDnsQualification}</p> : null}
            {!status.observeEntitled ? <p className="gd-t-meta">{copy.porkbunToolsDelegationEntitlement}</p> : null}
            {!status.observeQualified ? <p className="gd-t-meta">{copy.porkbunToolsDelegationQualification}</p> : null}
            {busy ? <p role="status" className="gd-t-meta">{copy.porkbunToolsBusy}</p> : null}
            {outcomeMessage ? (
              <Banner
                tone={!submitFailed && status.lastOperation?.outcome === "confirmed" ? "success" : "warning"}
                title={outcomeMessage}
              />
            ) : null}
            <form className="dns-porkbun-row" onSubmit={(event) => { event.preventDefault(); submit("observe-dns"); }}>
              {activeConnections.length > 1 ? (
                <Select
                  size="sm"
                  label={copy.porkbunToolsConnection}
                  value={targetId}
                  options={activeConnections.map((conn) => {
                    const dup = activeConnections.filter((other) => other.displayLabel === conn.displayLabel).length > 1;
                    return {
                      value: conn.connectionId,
                      label: dup ? `${conn.displayLabel} · ${conn.connectionId.slice(0, 8)}` : conn.displayLabel,
                    };
                  })}
                  onChange={(event) => setSelectedId(event.currentTarget.value)}
                />
              ) : null}
              <Input
                size="sm"
                mono
                label={copy.porkbunToolsDomain}
                placeholder="example.com"
                value={domain}
                disabled={!canReadDns && !canReadDelegation}
                onChange={(event) => setDomain(event.currentTarget.value)}
              />
              <Button
                type="submit"
                size="sm"
                disabled={!canReadDns || canonicalDomain === null}
                icon={busy ? <RefreshCwIcon size={12} className="gd-spin-icon" /> : undefined}
              >
                {copy.porkbunToolsReadDns}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!canReadDelegation || canonicalDomain === null}
                icon={busy ? <RefreshCwIcon size={12} className="gd-spin-icon" /> : undefined}
                onClick={() => submit("observe-delegation")}
              >
                {copy.porkbunToolsReadDelegation}
              </Button>
            </form>
          </>
        ) : null}
      </Panel>
    </div>
  );
}
