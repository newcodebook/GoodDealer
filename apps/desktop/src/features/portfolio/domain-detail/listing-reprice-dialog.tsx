import { launchPlatformNames, type CanonicalDomainName, type MarketListing } from "@gooddealer/client-core";
import { formatMoney, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, BrandMotion, Button, CheckIcon, Dialog, Input, ProgressBar, RefreshCwIcon, SegmentedControl } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

import {
  approveReprice, marketPriceCents, parseRepriceCents, previewReprice, readReprice, repriceKey, repriceSettled, repriceSyncing, repriceTargets,
  type ListingRepricePorts, type RepriceItemState, type RepricePlan, type RepriceScope, type RepriceTarget,
} from "./listing-reprice";

type Phase = "edit" | "busy" | "review" | "running" | "settled";
type Notice = "invalid" | "whole_dollars" | "unchanged" | "preview_failed" | "approve_unknown" | null;
const MAX_SYNC_WAIT_POLLS = 6;

const centsText = (locale: Locale, cents: number | null) => {
  if (cents === null) return "—";
  const digits = String(cents).padStart(3, "0");
  const exact = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
  const shown = formatMoney(locale, exact, "USD");
  return shown === "—" ? `USD ${exact}` : shown;
};

/**
 * Domain detail's listing price change: one price on every market or on one, previewed against
 * each market's own connection, approved once, then read back until every market settles.
 */
export function ListingRepriceDialog({ locale, domain, markets, scope: initialScope, ports, onClose, onSettled }: {
  readonly locale: Locale;
  readonly domain: CanonicalDomainName;
  readonly markets: readonly MarketListing[];
  readonly scope: RepriceScope;
  readonly ports: ListingRepricePorts;
  readonly onClose: () => void;
  /** Called once when every approved market has a final outcome (and follow-up scan sync completes). */
  readonly onSettled: (plans: readonly RepricePlan[]) => void;
}) {
  const copy = getPresentationCopy(locale, "domainDetail");
  const targets = repriceTargets(markets);
  const [scope, setScope] = useState<RepriceScope>(initialScope);
  const [input, setInput] = useState("");
  const [phase, setPhase] = useState<Phase>("edit");
  const [notice, setNotice] = useState<Notice>(null);
  const [plans, setPlans] = useState<readonly RepricePlan[]>([]);
  const [syncingListings, setSyncingListings] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const live = useRef(true);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const approved = useRef(plans);
  approved.current = plans;
  // Routes pass the ports as a fresh object each render; polling must not restart with them.
  const portsRef = useRef(ports);
  portsRef.current = ports;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const chosen: readonly RepriceTarget[] = scope === "all" ? targets : targets.filter((target) => repriceKey(target) === scope);
  const marketOf = (target: RepriceTarget) => markets.find((market) => repriceKey(market) === repriceKey(target));
  const platformName = (target: RepriceTarget) => {
    const label = launchPlatformNames[target.marketplace];
    const multi = targets.filter((item) => item.marketplace === target.marketplace).length > 1;
    return multi ? `${label} · ${target.connectionId.slice(0, 8)}` : label;
  };
  const stateText: Record<RepriceItemState, string> = {
    preview: copy.repriceAwaiting, pending: copy.repricePending, changed: copy.repriceChanged,
    refused: copy.repriceRefused, unconfirmed: copy.repriceUnconfirmed, expired: copy.repriceExpired,
  };

  useEffect(() => {
    if (phase !== "running") {
      setElapsedSeconds(0);
      return;
    }
    setElapsedSeconds(0);
    const timer = setInterval(() => {
      if (live.current) setElapsedSeconds((value) => value + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // Approved plans are read back via push events or fallback timers until each market and scan settle.
  useEffect(() => {
    if (phase !== "running") {
      setSyncingListings(false);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let syncWaitPolls = 0;
    let inFlight = false;
    let rerun = false;
    let settledDone = false;
    let disposeListener: (() => void) | undefined;
    const scheduleNext = (delayMs: number) => {
      if (stopped || !live.current || settledDone) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void triggerPoll();
      }, delayMs);
    };
    const triggerPoll = async () => {
      if (stopped || !live.current || settledDone) return;
      if (inFlight) {
        rerun = true;
        return;
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      inFlight = true;
      let delayMs = 2500;
      try {
        do {
          rerun = false;
          try {
            const next = await readReprice(portsRef.current, approved.current);
            if (stopped || !live.current) return;
            setPlans(next);
            if (repriceSettled(next)) {
              const stillSyncing = syncWaitPolls < MAX_SYNC_WAIT_POLLS
                && await repriceSyncing(portsRef.current, next);
              if (stopped || !live.current) return;
              if (stillSyncing) {
                setSyncingListings(true);
                syncWaitPolls += 1;
                delayMs = 1200;
              } else {
                settledDone = true;
                setSyncingListings(false);
                setPhase("settled");
                settled.current(next);
                return;
              }
            } else {
              setSyncingListings(false);
              delayMs = 2500;
            }
          } catch {
            /* A failed read retries; the plans stay as last read. */
            delayMs = 2500;
          }
        } while (rerun && !stopped && live.current);
      } finally {
        inFlight = false;
      }
      scheduleNext(delayMs);
    };
    scheduleNext(1000);
    if (portsRef.current.onWorkspaceUpdated !== undefined) {
      void portsRef.current.onWorkspaceUpdated(() => {
        if (stopped || !live.current || settledDone) return;
        void triggerPoll();
      }).then((dispose) => {
        if (stopped) dispose();
        else disposeListener = dispose;
      }).catch(() => undefined);
    }
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      disposeListener?.();
    };
  }, [phase]);

  const preview = () => {
    const cents = parseRepriceCents(input, chosen);
    if (cents === null) {
      setNotice(parseRepriceCents(input, []) !== null ? "whole_dollars" : "invalid");
      return;
    }
    // A market already at this price needs no write; its plan would be refused as unchanged.
    const changing = chosen.filter((target) => marketPriceCents(marketOf(target)) !== cents);
    if (changing.length === 0) { setNotice("unchanged"); return; }
    setPhase("busy"); setNotice(null);
    void previewReprice(ports, domain, changing, cents).then(
      (next) => { if (live.current) { setPlans(next); setPhase("review"); } },
      () => { if (live.current) { setPhase("edit"); setNotice("preview_failed"); } },
    );
  };

  const approve = () => {
    setPhase("busy"); setNotice(null);
    void approveReprice(ports, plans).then(
      () => {
        if (!live.current) return;
        setPlans((current) => current.map((plan) => (plan.state === "preview" ? { ...plan, state: "pending" } : plan)));
        setPhase("running");
      },
      // Some approvals may have landed; reading back shows which markets moved.
      () => { if (live.current) { setNotice("approve_unknown"); setPhase("running"); } },
    );
  };

  // The Host keeps executing approved plans after the dialog closes; detail refreshes on close without claiming success prematurely.
  const close = () => {
    onClose();
  };

  const noticeText = notice === null ? null : {
    invalid: copy.invalidPrice, whole_dollars: copy.repriceWholeDollars, unchanged: copy.repriceUnchanged,
    preview_failed: copy.repricePreviewFailed, approve_unknown: copy.repriceApproveUnknown,
  }[notice];
  const editing = phase === "edit" || (phase === "busy" && plans.length === 0);
  const submittingApprove = phase === "busy" && plans.length > 0;
  const settledCount = plans.filter((plan) => plan.state !== "pending" && plan.state !== "preview").length;
  const allChanged = plans.length > 0 && plans.every((plan) => plan.state === "changed");
  const statusHeadline = submittingApprove
    ? copy.repriceSubmitting
    : syncingListings
      ? copy.repriceSyncing
      : copy.repriceRunning;

  const renderStateBadge = (state: RepriceItemState) => {
    if (state === "pending") {
      return <Badge tone="sync" mono={false}><RefreshCwIcon size={11} className="gd-spin-icon" />{stateText.pending}</Badge>;
    }
    if (state === "changed") {
      return <Badge tone="success" mono={false}><CheckIcon size={11} />{stateText.changed}</Badge>;
    }
    if (state === "refused" || state === "expired") {
      return <Badge tone="danger" mono={false}>{stateText[state]}</Badge>;
    }
    if (state === "unconfirmed") {
      return <Badge tone="warning" mono={false}>{stateText.unconfirmed}</Badge>;
    }
    return <Badge tone="neutral" mono={false}>{stateText.preview}</Badge>;
  };

  const footer = editing ? (
    <>
      <Button onClick={onClose} disabled={phase === "busy"}>{copy.cancel}</Button>
      <Button
        variant="primary"
        disabled={phase === "busy" || chosen.length === 0}
        {...(phase === "busy" ? { icon: <RefreshCwIcon size={13} className="gd-spin-icon" /> } : {})}
        onClick={preview}
      >
        {copy.repricePreview}
      </Button>
    </>
  ) : phase === "review" ? (
    <>
      <Button onClick={onClose}>{copy.cancel}</Button>
      <Button variant="primary" onClick={approve}>{copy.repriceApprove}</Button>
    </>
  ) : submittingApprove ? (
    <>
      <Button onClick={onClose} disabled>{copy.cancel}</Button>
      <Button variant="primary" disabled icon={<RefreshCwIcon size={13} className="gd-spin-icon" />}>{copy.repriceApprove}</Button>
    </>
  ) : (
    <Button {...(phase === "settled" ? { variant: "primary" as const } : {})} onClick={close}>
      {phase === "settled" ? copy.repriceClose : copy.repriceHide}
    </Button>
  );

  return (
    <Dialog open onClose={phase === "busy" ? undefined : close} title={`${copy.repriceTitle} · ${domain}`} width={500} footer={footer}>
      <div className="domain-detail-price">
        {editing ? (
          <>
            {targets.length > 1 ? (
              <SegmentedControl<RepriceScope>
                label={copy.repriceScope}
                value={scope}
                onChange={(next) => { setScope(next); setNotice(null); }}
                items={[{ value: "all", label: copy.repriceAll }, ...targets.map((target) => ({ value: repriceKey(target), label: platformName(target) }))]}
              />
            ) : null}
            <ul className="domain-detail-reprice-list gd-t-body-2">
              {chosen.map((target) => (
                <li key={repriceKey(target)}>
                  <span>{platformName(target)}</span>
                  <span className="domain-detail-code domain-detail-code--faint">{copy.currentPrice} {centsText(locale, marketPriceCents(marketOf(target)))}</span>
                </li>
              ))}
            </ul>
            <Input
              mono
              prefix="$"
              aria-label={copy.proposedPrice}
              inputMode="decimal"
              value={input}
              autoFocus
              disabled={phase === "busy"}
              onChange={(event) => { setInput(event.currentTarget.value); setNotice(null); }}
              onKeyDown={(event) => { if (event.key === "Enter" && phase === "edit") preview(); }}
              {...(noticeText === null ? {} : { error: noticeText })}
            />
            {phase === "busy" ? (
              <div className="domain-detail-reprice-previewing" role="status" aria-live="polite">
                <div className="domain-detail-reprice-previewing-row">
                  <RefreshCwIcon size={14} className="gd-spin-icon" />
                  <span className="gd-t-meta">{copy.repricePreviewing}</span>
                </div>
                <ProgressBar indeterminate height={4} tone="sync" label={copy.repricePreviewing} />
              </div>
            ) : (
              <span className="gd-t-meta">{copy.repriceHint}</span>
            )}
          </>
        ) : (
          <>
            <table className="domain-detail-reprice-table gd-t-body-2">
              <thead><tr><th scope="col">{copy.platform}</th><th scope="col">{copy.currentPrice}</th><th scope="col">{copy.proposedPrice}</th><th scope="col">{copy.status}</th></tr></thead>
              <tbody>{plans.map((plan) => (
                <tr key={repriceKey(plan)} className={plan.state === "pending" ? "domain-detail-reprice-row--pending" : undefined}>
                  <th scope="row">{platformName(plan)}</th>
                  <td>{centsText(locale, plan.previousCents)}</td>
                  <td>{centsText(locale, plan.nextCents)}</td>
                  <td>{renderStateBadge(plan.state)}</td>
                </tr>
              ))}</tbody>
            </table>
            {noticeText === null ? null : <p role="alert" className="gd-t-meta">{noticeText}</p>}
            {submittingApprove || phase === "running" ? (
              <div className="domain-detail-reprice-live">
                <BrandMotion variant="ripple" size={36} play="loop" />
                <div className="domain-detail-reprice-live-body">
                  <span className="gd-t-body-2" role="status" aria-live="polite">{statusHeadline}</span>
                  <ProgressBar
                    indeterminate={submittingApprove || syncingListings || settledCount === 0}
                    value={settledCount}
                    max={Math.max(1, plans.length)}
                    height={5}
                    tone="sync"
                    label={statusHeadline}
                  />
                  {phase === "running" ? (
                    <span className="gd-t-meta">
                      {copy.repriceProgressMeta
                        .replace("{done}", String(settledCount))
                        .replace("{total}", String(plans.length))
                        .replace("{seconds}", String(elapsedSeconds))}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : phase === "settled" ? (
              <div className="domain-detail-reprice-settled">
                {allChanged ? <BrandMotion variant="strike" size={30} play="once" /> : null}
                <span className="gd-t-meta" role="status">{copy.repriceSettledNote}</span>
              </div>
            ) : (
              <span className="gd-t-meta" role="status">{copy.repriceReviewHint}</span>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
