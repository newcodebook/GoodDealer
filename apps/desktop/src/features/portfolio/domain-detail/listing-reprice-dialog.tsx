import { launchPlatformNames, type CanonicalDomainName, type MarketListing } from "@gooddealer/client-core";
import { formatMoney, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Button, Dialog, Input, SegmentedControl } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

import {
  approveReprice, marketPriceCents, parseRepriceCents, previewReprice, readReprice, repriceKey, repriceSettled, repriceTargets,
  type ListingRepricePorts, type RepriceItemState, type RepricePlan, type RepriceScope, type RepriceTarget,
} from "./listing-reprice";

type Phase = "edit" | "busy" | "review" | "running" | "settled";
type Notice = "invalid" | "whole_dollars" | "unchanged" | "preview_failed" | "approve_unknown" | null;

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
  /** Called once when every approved market has a final outcome, so detail rereads its listings. */
  readonly onSettled: () => void;
}) {
  const copy = getPresentationCopy(locale, "domainDetail");
  const targets = repriceTargets(markets);
  const [scope, setScope] = useState<RepriceScope>(initialScope);
  const [input, setInput] = useState("");
  const [phase, setPhase] = useState<Phase>("edit");
  const [notice, setNotice] = useState<Notice>(null);
  const [plans, setPlans] = useState<readonly RepricePlan[]>([]);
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
    refused: copy.repriceRefused, expired: copy.repriceExpired,
  };

  // Approved plans are read back until each market reports a final outcome.
  useEffect(() => {
    if (phase !== "running") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await readReprice(portsRef.current, approved.current);
        if (stopped || !live.current) return;
        setPlans(next);
        if (repriceSettled(next)) { setPhase("settled"); settled.current(); return; }
      } catch { /* A failed read retries; the plans stay as last read. */ }
      if (!stopped && live.current) timer = setTimeout(() => { void poll(); }, 2500);
    };
    timer = setTimeout(() => { void poll(); }, 1000);
    return () => { stopped = true; clearTimeout(timer); };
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
      () => { if (live.current) setPhase("running"); },
      // Some approvals may have landed; reading back shows which markets moved.
      () => { if (live.current) { setNotice("approve_unknown"); setPhase("running"); } },
    );
  };

  // The Host keeps executing approved plans after the dialog closes; detail rereads what it has.
  const close = () => {
    if (phase === "running") settled.current();
    onClose();
  };

  const noticeText = notice === null ? null : {
    invalid: copy.invalidPrice, whole_dollars: copy.repriceWholeDollars, unchanged: copy.repriceUnchanged,
    preview_failed: copy.repricePreviewFailed, approve_unknown: copy.repriceApproveUnknown,
  }[notice];
  const editing = phase === "edit" || (phase === "busy" && plans.length === 0);

  const footer = editing ? (
    <>
      <Button onClick={onClose}>{copy.cancel}</Button>
      <Button variant="primary" disabled={phase === "busy" || chosen.length === 0} onClick={preview}>{copy.repricePreview}</Button>
    </>
  ) : phase === "review" || (phase === "busy" && plans.length > 0) ? (
    <>
      <Button onClick={onClose} disabled={phase === "busy"}>{copy.cancel}</Button>
      <Button variant="primary" disabled={phase === "busy"} onClick={approve}>{copy.repriceApprove}</Button>
    </>
  ) : <Button onClick={close}>{phase === "settled" ? copy.repriceClose : copy.repriceHide}</Button>;

  return (
    <Dialog open onClose={phase === "busy" ? undefined : close} title={`${copy.repriceTitle} · ${domain}`} width={480} footer={footer}>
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
            <span className="gd-t-meta">{copy.repriceHint}</span>
          </>
        ) : (
          <>
            <table className="domain-detail-reprice-table gd-t-body-2">
              <thead><tr><th scope="col">{copy.platform}</th><th scope="col">{copy.currentPrice}</th><th scope="col">{copy.proposedPrice}</th><th scope="col">{copy.status}</th></tr></thead>
              <tbody>{plans.map((plan) => (
                <tr key={repriceKey(plan)}>
                  <th scope="row">{platformName(plan)}</th>
                  <td>{centsText(locale, plan.previousCents)}</td>
                  <td>{centsText(locale, plan.nextCents)}</td>
                  <td>{stateText[plan.state]}</td>
                </tr>
              ))}</tbody>
            </table>
            {noticeText === null ? null : <p role="alert" className="gd-t-meta">{noticeText}</p>}
            <span className="gd-t-meta" role="status">{phase === "running" ? copy.repriceRunning : phase === "settled" ? copy.repriceSettledNote : copy.repriceReviewHint}</span>
          </>
        )}
      </div>
    </Dialog>
  );
}
