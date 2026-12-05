import { type SellerHubDnsPort, type SellerHubDnsPreview, type SellerHubDnsStatus } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Button } from "@gooddealer/ui";
import { useEffect, useId, useRef, useState } from "react";

type DomainView = {
  readonly domain: string;
  readonly status: SellerHubDnsStatus;
};

function previewStatus(preview: SellerHubDnsPreview): SellerHubDnsStatus {
  return {
    schemaVersion: 1,
    canPrepare: true,
    progress: {
      plan: preview,
      phase: "awaiting_approval",
      records: preview.owners.map(owner => ({ owner, state: "preview", reason: null })),
    },
  };
}

function requiresPreview(view: DomainView): boolean {
  const progress = view.status.progress;
  if (progress === null) return true;
  if (progress.phase === "expired") return true;
  return progress.phase === "completed"
    && progress.records.some(record => record.state === "failed_final"
      || (record.state === "cancelled" && record.reason !== "listing_verified"));
}

export function SellerHubDnsBatchPanel({ locale, port, parentPlanId, domains, readOnly }: {
  readonly locale: Locale;
  readonly port: SellerHubDnsPort;
  readonly parentPlanId: string;
  readonly domains: readonly string[];
  readonly readOnly: boolean;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const id = useId();
  const scope = useRef(0);
  const running = useRef(false);
  const [views, setViews] = useState<readonly DomainView[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"preview" | "approve" | "read" | null>(null);
  const [refresh, setRefresh] = useState(0);
  const requestedDomains = [...new Set(domains)].sort();

  useEffect(() => {
    scope.current += 1;
    setViews([]);
    setNotice(null);
  }, [parentPlanId, port, readOnly, requestedDomains.join("\u0000")]);

  useEffect(() => {
    if (requestedDomains.length === 0) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await Promise.all(requestedDomains.map(async domain => ({
          domain,
          status: await port.status({ schemaVersion: 1, parentPlanId, domain }),
        })));
        if (!active || running.current) return;
        setViews(next);
        setNotice(previous => previous === "read" ? null : previous);
      } catch {
        if (active && !running.current) {
          setViews([]);
          setNotice("read");
        }
      }
      if (active) timer = setTimeout(() => { void load(); }, 2500);
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [parentPlanId, port, refresh, requestedDomains.join("\u0000")]);

  const pendingDomains = views.filter(requiresPreview);
  const pendingReady = pendingDomains.length > 0
    && pendingDomains.every(view => view.status.canPrepare);
  const awaitingApproval = views.filter(view => view.status.progress?.phase === "awaiting_approval");
  const allHaveProgress = views.length === requestedDomains.length
    && views.every(view => view.status.progress !== null);
  const needsPreparation = pendingDomains.length > 0;
  const awaitingApprovalReady = awaitingApproval.length > 0
    && awaitingApproval.every(view => view.status.canPrepare);
  const canPreview = !readOnly && pendingReady;
  const canApprove = !readOnly && allHaveProgress && awaitingApprovalReady;

  const preview = async () => {
    if (running.current || !canPreview) return;
    const ticket = ++scope.current;
    running.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const results = await Promise.all(pendingDomains.map(async ({ domain }) => ({
        domain,
        preview: await port.preview({ schemaVersion: 1, parentPlanId, domain }),
      })));
      if (ticket !== scope.current) return;
      const byDomain = new Map(results.map(result => [result.domain, previewStatus(result.preview)]));
      setViews(current => current.map(view => ({
        domain: view.domain,
        status: byDomain.get(view.domain) ?? view.status,
      })));
    } catch {
      if (ticket === scope.current) setNotice("preview");
    } finally {
      if (ticket === scope.current) {
        running.current = false;
        setBusy(false);
        setRefresh(value => value + 1);
      }
    }
  };

  const approve = async () => {
    if (running.current || !canApprove) return;
    const ticket = ++scope.current;
    running.current = true;
    setBusy(true);
    setNotice(null);
    const results = await Promise.allSettled(awaitingApproval.map(({ status }) => {
      const plan = status.progress!;
      return Promise.resolve().then(() => port.approve({
        schemaVersion: 1,
        planId: plan.plan.planId,
        planHash: plan.plan.planHash,
      }));
    }));
    if (ticket === scope.current && results.some(result => result.status === "rejected")) {
      setNotice("approve");
    }
    if (ticket === scope.current) {
      running.current = false;
      setBusy(false);
      setRefresh(value => value + 1);
    }
  };

  const message = notice === "preview" ? copy.sellerHubDnsPreviewFailed
    : notice === "approve" ? copy.sellerHubBinApproveUnknown
    : notice === "read" ? copy.sellerHubDnsReadFailed
    : busy ? copy.sellerHubDnsWorking
    : views.some(view => view.status.progress?.phase === "paused") ? copy.sellerHubDnsPaused
    : views.some(view => view.status.progress?.phase === "expired") ? copy.sellerHubBinExpired
    : !pendingReady && needsPreparation && views.length === requestedDomains.length ? copy.sellerHubDnsUnavailable
    : null;

  return <section aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`}>{copy.sellerHubDnsHeading}</h3>
    <p role="status">{message}</p>
    {canPreview && <Button type="button" disabled={busy} onClick={() => { void preview(); }}>
      {copy.sellerHubDnsPreview}
    </Button>}
    {views.length < requestedDomains.length && !busy && <p>{copy.sellerHubDnsReadFailed}</p>}
    {views.map(view => {
      const progress = view.status.progress;
      if (!progress) return <p key={view.domain}>{view.domain}</p>;
      return <article key={view.domain} aria-labelledby={`${id}-${view.domain}-heading`}>
        <h4 id={`${id}-${view.domain}-heading`}>{view.domain}</h4>
        <p>{copy.sellerHubDnsZone} · <bdi>{progress.plan.dnsConnectionLabel}</bdi></p>
        <p>{copy.sellerHubDnsScope}</p>
        <ul>{progress.records.map((record, index) => <li key={`${record.owner}-${index}`}>
          {record.owner} · TXT
          {record.reason === "delegation_mismatch" ? ` · ${copy.sellerHubDnsDelegationMismatch}`
            : record.reason === "verification_option_changed" ? ` · ${copy.sellerHubDnsOptionChanged}`
            : record.reason === "scope_changed" ? ` · ${copy.sellerHubDnsScopeChanged}`
            : record.state === "cancelled" ? ` · ${copy.sellerHubDnsApprovalSuperseded}`
            : record.state === "succeeded" ? ` · ${copy.sellerHubDnsPresent}`
            : record.state === "waiting_remote" || record.state === "running"
              ? ` · ${copy.sellerHubDnsChecking}`
            : record.state === "queued" ? ` · ${copy.sellerHubBinQueued}`
            : null}
        </li>)}</ul>
      </article>;
    })}
    {canApprove && <Button type="button" variant="primary" disabled={busy} onClick={() => { void approve(); }}>
      {copy.sellerHubDnsApprove}
    </Button>}
  </section>;
}
