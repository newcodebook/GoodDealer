import {
  launchPlatformNames,
  type CanonicalDomainName,
  type MarketListing,
  type MarketplaceCurrency,
} from "@gooddealer/client-core";
import { formatMoney, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, BrandMotion, Button, CheckIcon, Dialog, Input, ProgressBar, RefreshCwIcon, SegmentedControl } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

import {
  approveReprice,
  currencyForRepriceTargets,
  marketPriceCents,
  parseRepriceCents,
  previewReprice,
  readReprice,
  repriceKey,
  repriceSettled,
  repriceTargets,
  type ListingRepricePorts,
  type RepriceItemState,
  type RepricePlan,
  type RepriceScope,
  type RepriceTarget,
} from "./listing-reprice";

type Phase = "edit" | "busy" | "review" | "running" | "settled";
type Notice = "invalid" | "whole_dollars" | "unchanged" | "preview_failed" | "approve_unknown" | null;

const currencyPrefix = (currency: MarketplaceCurrency): string => {
  switch (currency) {
    case "CNY":
      return "¥";
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "USD":
      return "$";
  }
};

const centsText = (locale: Locale, cents: number | null, currency: MarketplaceCurrency = "USD") => {
  if (cents === null) return "—";
  const digits = String(cents).padStart(3, "0");
  const exact = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
  const shown = formatMoney(locale, exact, currency);
  return shown === "—" ? `${currency} ${exact}` : shown;
};

/**
 * Domain detail's listing price change: previews a V2 `reprice_listings` plan across chosen
 * markets, approves once, and tracks workflow step status until every target settles.
 */
export function ListingRepriceDialog({
  locale,
  domain,
  markets,
  scope: initialScope,
  ports,
  onClose,
  onSettled,
}: {
  readonly locale: Locale;
  readonly domain: CanonicalDomainName;
  readonly markets: readonly MarketListing[];
  readonly scope: RepriceScope;
  readonly ports: ListingRepricePorts;
  readonly onClose: () => void;
  readonly onSettled: (plans: readonly RepricePlan[]) => void;
}) {
  const copy = getPresentationCopy(locale, "domainDetail");
  const targets = repriceTargets(markets);
  const [scope, setScope] = useState<RepriceScope>(initialScope);
  const [input, setInput] = useState("");
  const [phase, setPhase] = useState<Phase>("edit");
  const [notice, setNotice] = useState<Notice>(null);
  const [plans, setPlans] = useState<readonly RepricePlan[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const live = useRef(true);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const approved = useRef(plans);
  approved.current = plans;
  const portsRef = useRef(ports);
  portsRef.current = ports;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const chosen: readonly RepriceTarget[] =
    scope === "all" ? targets : targets.filter((target) => repriceKey(target) === scope);
  const marketOf = (target: RepriceTarget) =>
    markets.find((market) => repriceKey(market) === repriceKey(target));
  const activeCurrency = currencyForRepriceTargets(chosen, markets);
  const platformName = (target: RepriceTarget) => {
    const label = launchPlatformNames[target.marketplace];
    const multi = targets.filter((item) => item.marketplace === target.marketplace).length > 1;
    return multi ? `${label} · ${target.connectionId.slice(0, 8)}` : label;
  };
  const stateText: Record<RepriceItemState, string> = {
    preview: copy.repriceAwaiting,
    pending: copy.repricePending,
    changed: copy.repriceChanged,
    refused: copy.repriceRefused,
    unconfirmed: copy.repriceUnconfirmed,
    expired: copy.repriceExpired,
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

  useEffect(() => {
    if (phase !== "running") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
      try {
        do {
          rerun = false;
          try {
            const next = await readReprice(portsRef.current, approved.current);
            if (stopped || !live.current) return;
            setPlans(next);
            if (repriceSettled(next)) {
              settledDone = true;
              setPhase("settled");
              settled.current(next);
              return;
            }
          } catch {
            /* Keep polling on transient read failure. */
          }
        } while (rerun && !stopped && live.current);
      } finally {
        inFlight = false;
      }
      scheduleNext(2000);
    };

    scheduleNext(900);
    if (portsRef.current.onWorkspaceUpdated !== undefined) {
      void portsRef.current
        .onWorkspaceUpdated(() => {
          if (stopped || !live.current || settledDone) return;
          void triggerPoll();
        })
        .then((dispose) => {
          if (stopped) dispose();
          else disposeListener = dispose;
        })
        .catch(() => undefined);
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
    const changing = chosen.filter((target) => marketPriceCents(marketOf(target), activeCurrency) !== cents);
    if (changing.length === 0) {
      setNotice("unchanged");
      return;
    }
    setPhase("busy");
    setNotice(null);
    void previewReprice(ports, domain, changing, cents, markets, activeCurrency).then(
      (next) => {
        if (live.current) {
          setPlans(next);
          setPhase("review");
        }
      },
      () => {
        if (live.current) {
          setPhase("edit");
          setNotice("preview_failed");
        }
      },
    );
  };

  const approve = () => {
    setPhase("busy");
    setNotice(null);
    void approveReprice(ports, plans).then(
      () => {
        if (!live.current) return;
        setPlans((current) =>
          current.map((plan) => (plan.state === "preview" ? { ...plan, state: "pending" } : plan)),
        );
        setPhase("running");
      },
      () => {
        if (live.current) {
          setNotice("approve_unknown");
          setPhase("running");
        }
      },
    );
  };

  const noticeText =
    notice === null
      ? null
      : {
          invalid: copy.invalidPrice,
          whole_dollars: copy.repriceWholeDollars,
          unchanged: copy.repriceUnchanged,
          preview_failed: copy.repricePreviewFailed,
          approve_unknown: copy.repriceApproveUnknown,
        }[notice];
  const editing = phase === "edit" || (phase === "busy" && plans.length === 0);
  const submittingApprove = phase === "busy" && plans.length > 0;
  const settledCount = plans.filter((plan) => plan.state !== "pending" && plan.state !== "preview").length;
  const allChanged = plans.length > 0 && plans.every((plan) => plan.state === "changed");
  const statusHeadline = submittingApprove ? copy.repriceSubmitting : copy.repriceRunning;

  const renderStateBadge = (state: RepriceItemState) => {
    if (state === "pending") {
      return (
        <Badge tone="sync" mono={false}>
          <RefreshCwIcon size={11} className="gd-spin-icon" />
          {stateText.pending}
        </Badge>
      );
    }
    if (state === "changed") {
      return (
        <Badge tone="success" mono={false}>
          <CheckIcon size={11} />
          {stateText.changed}
        </Badge>
      );
    }
    if (state === "refused" || state === "expired") {
      return (
        <Badge tone="danger" mono={false}>
          {stateText[state]}
        </Badge>
      );
    }
    if (state === "unconfirmed") {
      return (
        <Badge tone="warning" mono={false}>
          {stateText.unconfirmed}
        </Badge>
      );
    }
    return (
      <Badge tone="neutral" mono={false}>
        {stateText.preview}
      </Badge>
    );
  };

  const footer = editing ? (
    <>
      <Button onClick={onClose} disabled={phase === "busy"}>
        {copy.cancel}
      </Button>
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
      <Button variant="primary" onClick={approve}>
        {copy.repriceApprove}
      </Button>
    </>
  ) : submittingApprove ? (
    <>
      <Button onClick={onClose} disabled>
        {copy.cancel}
      </Button>
      <Button variant="primary" disabled icon={<RefreshCwIcon size={13} className="gd-spin-icon" />}>
        {copy.repriceApprove}
      </Button>
    </>
  ) : (
    <Button {...(phase === "settled" ? { variant: "primary" as const } : {})} onClick={onClose}>
      {phase === "settled" ? copy.repriceClose : copy.repriceHide}
    </Button>
  );

  return (
    <Dialog
      open
      onClose={phase === "busy" ? undefined : onClose}
      title={`${copy.repriceTitle} · ${domain}`}
      width={500}
      footer={footer}
    >
      <div className="domain-detail-price">
        {editing ? (
          <>
            {targets.length > 1 ? (
              <SegmentedControl<RepriceScope>
                label={copy.repriceScope}
                value={scope}
                onChange={(next) => {
                  setScope(next);
                  setNotice(null);
                }}
                items={[
                  { value: "all", label: copy.repriceAll },
                  ...targets.map((target) => ({
                    value: repriceKey(target),
                    label: platformName(target),
                  })),
                ]}
              />
            ) : null}
            <ul className="domain-detail-reprice-list gd-t-body-2">
              {chosen.map((target) => {
                const market = marketOf(target);
                const rawCurrency = market?.askingPrice?.currency;
                const rowCurrency: MarketplaceCurrency =
                  rawCurrency === "CNY" ||
                  rawCurrency === "EUR" ||
                  rawCurrency === "GBP" ||
                  rawCurrency === "USD"
                    ? rawCurrency
                    : activeCurrency;
                return (
                  <li key={repriceKey(target)}>
                    <span>{platformName(target)}</span>
                    <span className="domain-detail-code domain-detail-code--faint">
                      {copy.currentPrice} {centsText(locale, marketPriceCents(market, rowCurrency), rowCurrency)}
                    </span>
                  </li>
                );
              })}
            </ul>
            <Input
              mono
              prefix={currencyPrefix(activeCurrency)}
              aria-label={copy.proposedPrice}
              inputMode="decimal"
              value={input}
              autoFocus
              disabled={phase === "busy"}
              onChange={(event) => {
                setInput(event.currentTarget.value);
                setNotice(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && phase === "edit") preview();
              }}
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
              <thead>
                <tr>
                  <th scope="col">{copy.platform}</th>
                  <th scope="col">{copy.currentPrice}</th>
                  <th scope="col">{copy.proposedPrice}</th>
                  <th scope="col">{copy.status}</th>
                </tr>
              </thead>
              <tbody>
                {plans.map((plan) => (
                  <tr
                    key={repriceKey(plan)}
                    className={plan.state === "pending" ? "domain-detail-reprice-row--pending" : undefined}
                  >
                    <th scope="row">{platformName(plan)}</th>
                    <td>{centsText(locale, plan.previousCents, plan.currency)}</td>
                    <td>{centsText(locale, plan.nextCents, plan.currency)}</td>
                    <td>{renderStateBadge(plan.state)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {noticeText === null ? null : (
              <p role="alert" className="gd-t-meta">
                {noticeText}
              </p>
            )}
            {submittingApprove || phase === "running" ? (
              <div className="domain-detail-reprice-live">
                <BrandMotion variant="ripple" size={36} play="loop" />
                <div className="domain-detail-reprice-live-body">
                  <span className="gd-t-body-2" role="status" aria-live="polite">
                    {statusHeadline}
                  </span>
                  <ProgressBar
                    indeterminate={submittingApprove || settledCount === 0}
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
                <span className="gd-t-meta" role="status">
                  {copy.repriceSettledNote}
                </span>
              </div>
            ) : (
              <span className="gd-t-meta" role="status">
                {copy.repriceReviewHint}
              </span>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
