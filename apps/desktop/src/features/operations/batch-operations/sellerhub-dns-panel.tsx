import { type SellerHubDnsPort, type SellerHubDnsStatus } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Button, CheckIcon, RefreshCwIcon, Select } from "@gooddealer/ui";
import { useEffect, useId, useRef, useState } from "react";
import { BatchExecutionProgress } from "./batch-execution-progress";

export function SellerHubDnsPanel({ locale, port, parentPlanId, domains, readOnly }: {
  readonly locale: Locale;
  readonly port: SellerHubDnsPort;
  readonly parentPlanId: string;
  readonly domains: readonly string[];
  readonly readOnly: boolean;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const id = useId();
  const [selected, setSelected] = useState("");
  const [snapshot, setSnapshot] = useState<{ domain: string; status: SellerHubDnsStatus } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"preview" | "approve" | "read" | null>(null);
  const [refresh, setRefresh] = useState(0);
  const running = useRef(false);
  const scope = useRef(0);
  const pollRevision = useRef(0);
  const review = useRef<HTMLHeadingElement>(null);
  const focusReview = useRef(false);
  const domain = domains.includes(selected) ? selected : "";
  const status = snapshot?.domain === domain ? snapshot.status : null;
  const progress = status?.progress;
  const planId = progress?.plan.planId;
  const canAct = !readOnly && status?.canPrepare === true;

  useEffect(() => () => { scope.current += 1; }, [port, parentPlanId, domain, readOnly]);

  useEffect(() => {
    if (!domain) return;
    let live = true;
    let pending: ReturnType<typeof setTimeout>;
    const load = async () => {
      const revision = pollRevision.current;
      try {
        const view = await port.status({ schemaVersion: 1, parentPlanId, domain });
        if (live && !running.current && revision === pollRevision.current) {
          setSnapshot({ domain, status: view });
          setNotice(previous => previous === "read"
            || (previous === "approve" && view.progress && view.progress.phase !== "awaiting_approval")
            ? null : previous);
        }
      } catch {
        if (live && !running.current && revision === pollRevision.current) {
          setSnapshot(null);
          setNotice("read");
        }
      }
      if (live) pending = setTimeout(() => { void load(); }, 2500);
    };
    void load();
    return () => { live = false; clearTimeout(pending); };
  }, [domain, parentPlanId, port, refresh]);

  useEffect(() => {
    if (planId && focusReview.current) {
      focusReview.current = false;
      review.current?.focus();
    }
  }, [planId]);

  const run = async (action: "preview" | "approve") => {
    if (running.current || !domain || !canAct) return;
    const ticket = scope.current;
    running.current = true;
    pollRevision.current += 1;
    setBusy(true);
    setNotice(null);
    try {
      if (action === "preview") {
        const plan = await port.preview({ schemaVersion: 1, parentPlanId, domain });
        if (ticket === scope.current) {
          focusReview.current = true;
          setSnapshot({ domain, status: { schemaVersion: 1, canPrepare: true, progress: {
            plan, phase: "awaiting_approval",
            records: plan.owners.map(owner => ({ owner, state: "preview", reason: null })),
          } } });
        }
      } else if (progress?.phase === "awaiting_approval") {
        await port.approve({ schemaVersion: 1, planId: progress.plan.planId, planHash: progress.plan.planHash });
        if (ticket === scope.current) setSnapshot(null);
      }
    } catch {
      if (ticket === scope.current) {
        setNotice(action);
        if (action === "approve") setSnapshot(null);
      }
    } finally {
      running.current = false;
      pollRevision.current += 1;
      setBusy(false);
      setRefresh(value => value + 1);
    }
  };

  const message = notice === "preview" ? copy.sellerHubDnsPreviewFailed
    : notice === "approve" ? copy.sellerHubBinApproveUnknown
    : notice === "read" ? copy.sellerHubDnsReadFailed
    : busy ? copy.sellerHubDnsWorking
    : progress?.phase === "expired" ? copy.sellerHubBinExpired
    : progress?.phase === "paused" ? copy.sellerHubDnsPaused
    : progress?.phase === "executing" ? copy.sellerHubDnsChecking
    : progress?.phase === "completed" && progress.records.every(record => record.state === "succeeded")
      ? copy.sellerHubDnsAllPresent
    : status && !status.canPrepare && !progress ? copy.sellerHubDnsUnavailable
    : null;
  return <section aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`}>{copy.sellerHubDnsHeading}</h3>
    <form method="post" aria-labelledby={`${id}-heading`} className="marketplace-batch-form" onSubmit={event => {
      event.preventDefault();
      void run("preview");
    }}>
      <Select
        id={`${id}-domain`}
        name="domain"
        label={copy.sellerHubBinDomain}
        value={domain}
        required
        disabled={busy}
        onChange={event => {
          setSelected(event.target.value);
          setNotice(null);
        }}
        options={[
          { value: "", label: copy.sellerHubDnsChoose },
          ...domains.map(item => ({ value: item, label: item })),
        ]}
      />
      {canAct && <Button type="submit" variant="primary" disabled={busy}>{copy.sellerHubDnsPreview}</Button>}
    </form>
    <p role="status">{message}</p>
    {progress && <>
      <h4 ref={review} tabIndex={-1}>{copy.sellerHubDnsReview}</h4>
      {progress.phase === "executing" ? (
        <BatchExecutionProgress
          key={progress.plan.planId}
          locale={locale}
          label={copy.sellerHubDnsChecking}
          completed={progress.records.filter(record =>
            record.state === "succeeded" || record.state === "failed_final" || record.state === "cancelled").length}
          total={progress.records.length}
        />
      ) : null}
      <p>{copy.sellerHubDnsZone} · <bdi>{progress.plan.domain}</bdi> · <bdi>{progress.plan.dnsConnectionLabel}</bdi></p>
      <p>{copy.sellerHubDnsScope}</p>
      <ul>{progress.records.map((record, index) => {
        const label = record.reason === "delegation_mismatch" ? copy.sellerHubDnsDelegationMismatch
          : record.reason === "verification_option_changed" ? copy.sellerHubDnsOptionChanged
            : record.reason === "listing_verified" ? copy.sellerHubDnsListingVerified
              : record.reason === "scope_changed" ? copy.sellerHubDnsScopeChanged
                : record.state === "cancelled" ? copy.sellerHubDnsApprovalSuperseded
                  : record.state === "succeeded" ? copy.sellerHubDnsPresent
                    : record.state === "failed_final" ? copy.sellerHubDnsFailed
                      : record.state === "waiting_remote" || record.state === "running"
                        ? (progress.phase === "paused" ? copy.sellerHubDnsResultUnknown : copy.sellerHubDnsChecking)
                        : record.state === "queued" ? copy.sellerHubBinQueued
                          : null;
        const spinning = progress.phase !== "paused"
          && (record.state === "waiting_remote" || record.state === "running" || record.state === "queued");
        const tone = spinning ? "sync"
          : record.state === "succeeded" ? "success"
            : record.state === "failed_final" ? "danger" : "warning";
        return (
          <li key={`${record.owner}-${index}`}>
            {record.owner} · TXT
            {label ? (
              <>
                {" "}
                <Badge tone={tone} mono={false}>
                  {spinning ? <RefreshCwIcon size={11} className="gd-spin-icon" /> : record.state === "succeeded" ? <CheckIcon size={11} /> : null}
                  {label}
                </Badge>
              </>
            ) : null}
          </li>
        );
      })}</ul>
      {canAct && progress.phase === "awaiting_approval" &&
        <Button type="button" variant="primary" disabled={busy} onClick={() => { void run("approve"); }}>{copy.sellerHubDnsApprove}</Button>}
    </>}
  </section>;
}
