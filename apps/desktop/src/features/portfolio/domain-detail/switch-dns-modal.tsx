import {
  launchPlatformNames,
  normalizeProviderRuntimeErrorCode,
  type CanonicalDomainName,
  type DnsProviderCapabilityDescriptor,
  type ImplementedProviderPlatform,
  type WorkflowPlanPreview,
  type WorkflowPlanPreviewStep,
  type WorkflowsPort,
} from "@gooddealer/client-core";
import { getPresentationCopy, type DesktopCopy, type Locale } from "@gooddealer/i18n";
import { Badge, Banner, Button, Checkbox, Dialog, Input, RefreshCwIcon, Select } from "@gooddealer/ui";
import { useEffect, useState } from "react";

import "./switch-dns-modal.css";

export interface SwitchDnsModalProps {
  readonly locale: Locale;
  readonly domain: CanonicalDomainName;
  readonly workflows: WorkflowsPort;
  readonly onClose: () => void;
  readonly onApproved: (planId: string) => void;
}

function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => String(values[key] ?? match));
}

type DomainDetailCopy = DesktopCopy["domainDetail"];

/** Names the five step kinds a DNS switch plan is built from; the Host plans no other kind here. */
function stepName(stepKind: WorkflowPlanPreviewStep["stepKind"], copy: DomainDetailCopy): string {
  switch (stepKind) {
    case "dns_zone_provision": return copy.switchDnsStepZoneProvision;
    case "dns_record_import": return copy.switchDnsStepRecordImport;
    case "registrar_nameserver_update": return copy.switchDnsStepNameserverUpdate;
    case "manual_task": return copy.switchDnsStepManualTask;
    case "dns_zone_reconcile_and_succeed": return copy.switchDnsStepReconcile;
    default: return copy.switchDnsStepOther;
  }
}

/** Explains the codes that turn the nameserver step manual; any other reason is already Host text. */
function blockedReasonText(reason: string, copy: DomainDetailCopy): string {
  switch (reason) {
    case "official_api_absent": return copy.switchDnsReasonOfficialApiAbsent;
    case "missing_registrar_write_scope": return copy.switchDnsReasonMissingWriteScope;
    case "external_registrar": return copy.switchDnsReasonExternalRegistrar;
    default: return reason;
  }
}

/**
 * One-Click Switch DNS Provider modal (ADR-0036):
 * Reads target DNS providers supporting `supportsZoneProvision` (Cloudflare today, extensible to DNSPod),
 * previews the causal DAG plan with record-migration diff & NS changes, requires high-risk acknowledgement,
 * approves the plan once, and hands off to the live workflow progress drawer.
 */
export function SwitchDnsModal({
  locale,
  domain,
  workflows,
  onClose,
  onApproved,
}: SwitchDnsModalProps) {
  const copy = getPresentationCopy(locale, "domainDetail");
  const [providers, setProviders] = useState<readonly DnsProviderCapabilityDescriptor[]>([]);
  const [targetDnsPlatform, setTargetDnsPlatform] = useState<string>("");
  const [targetConnectionLabel, setTargetConnectionLabel] = useState("");
  const [migrateObservedRecords, setMigrateObservedRecords] = useState(true);
  const [preview, setPreview] = useState<WorkflowPlanPreview | null>(null);
  const [highRiskAcknowledged, setHighRiskAcknowledged] = useState(false);
  const [busy, setBusy] = useState<"caps" | "preview" | "approve" | null>("caps");
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setBusy("caps");
    void workflows
      .readCapabilities()
      .then((catalog) => {
        if (!active) return;
        const zoneProviders = catalog.dnsProviders.filter((entry) => entry.supportsZoneProvision);
        setProviders(zoneProviders);
        if (zoneProviders[0]) {
          setTargetDnsPlatform(zoneProviders[0].platform);
        }
        setErrorText(null);
      })
      .catch(() => {
        if (active) setErrorText(copy.repricePreviewFailed);
      })
      .finally(() => {
        if (active) setBusy(null);
      });
    return () => {
      active = false;
    };
  }, [workflows, copy.repricePreviewFailed]);

  const handlePreview = async () => {
    if (!targetDnsPlatform) return;
    setBusy("preview");
    setErrorText(null);
    setHighRiskAcknowledged(false);
    try {
      const label = targetConnectionLabel.trim();
      const next = await workflows.previewPlan({
        intent: {
          intentKind: "switch_dns_provider",
          targets: [
            {
              entityId: domain,
              targetDnsPlatform: targetDnsPlatform as ImplementedProviderPlatform,
              ...(label.length > 0 ? { targetConnectionLabel: label } : {}),
              migrateObservedRecords,
            },
          ],
        },
      });
      setPreview(next);
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setErrorText(code ? `${copy.repricePreviewFailed} (${code})` : copy.repricePreviewFailed);
    } finally {
      setBusy(null);
    }
  };

  const handleApprove = async () => {
    if (!preview || !highRiskAcknowledged) return;
    setBusy("approve");
    setErrorText(null);
    try {
      const receipt = await workflows.approvePlan({
        planId: preview.planId,
        expectedPlanHash: preview.planHash,
        highRiskAcknowledged: true,
      });
      onApproved(receipt.planId);
      onClose();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setErrorText(code ? `${copy.repricePreviewFailed} (${code})` : copy.repricePreviewFailed);
    } finally {
      setBusy(null);
    }
  };

  const allBlocked =
    preview !== null && preview.steps.every((step) => step.mode === "blocked");
  const oldNs = preview?.steps.find((step) => step.oldNameservers.length > 0)?.oldNameservers ?? [];
  const newNs = preview?.steps.find((step) => step.newNameservers.length > 0)?.newNameservers ?? [];
  // The Host repeats a domain's record totals and warning on its provision, import and reconcile
  // steps. Every domain has exactly one provision step, so only that step is counted.
  const provisionSteps = preview?.steps.filter((step) => step.stepKind === "dns_zone_provision") ?? [];
  const totalMigrated = provisionSteps.reduce((sum, step) => sum + step.migratedRecordCount, 0);
  const totalUnmigrated = provisionSteps.reduce((sum, step) => sum + step.unmigratedRecordCount, 0);
  const sourceMissing = provisionSteps.some((step) => step.sourceObservationMissing);
  const unmigratedWarnings = provisionSteps.flatMap((step) =>
    step.unmigratedRecordWarning ? [step.unmigratedRecordWarning] : [],
  );
  const hasCloudflareManualNs =
    preview?.steps.some(
      (step) => step.platform === "cloudflare" && step.blockedReason === "official_api_absent",
    ) ?? false;

  const footer =
    preview === null ? (
      <>
        <Button type="button" disabled={busy === "preview"} onClick={onClose}>
          {copy.cancel}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={busy !== null || providers.length === 0 || !targetDnsPlatform}
          icon={busy === "preview" ? <RefreshCwIcon size={13} className="gd-spin-icon" /> : undefined}
          onClick={() => void handlePreview()}
        >
          {busy === "preview" ? copy.switchDnsPreviewing : copy.switchDnsPreviewButton}
        </Button>
      </>
    ) : (
      <>
        <Button
          type="button"
          disabled={busy === "approve"}
          onClick={() => {
            setPreview(null);
            setHighRiskAcknowledged(false);
          }}
        >
          {copy.cancel}
        </Button>
        <Button
          type="button"
          variant="danger"
          disabled={busy !== null || allBlocked || !highRiskAcknowledged}
          icon={busy === "approve" ? <RefreshCwIcon size={13} className="gd-spin-icon" /> : undefined}
          onClick={() => void handleApprove()}
        >
          {copy.switchDnsApproveButton}
        </Button>
      </>
    );

  return (
    <Dialog
      open
      onClose={busy === "approve" ? undefined : onClose}
      title={fill(copy.switchDnsTitle, { domain })}
      width={580}
      closeLabel={copy.cancel}
      footer={footer}
    >
      <div className="switch-dns">
        <p className="gd-t-body-2">{copy.switchDnsSubtitle}</p>

        {errorText ? <Banner tone="warning" title={errorText} /> : null}

        {busy === "caps" ? (
          <p className="gd-t-meta">{copy.loading}</p>
        ) : providers.length === 0 ? (
          <Banner tone="warning" title={copy.switchDnsNoProviders} />
        ) : preview === null ? (
          <>
            <Select
              label={copy.switchDnsTargetLabel}
              value={targetDnsPlatform}
              options={providers.map((item) => ({
                value: item.platform,
                label: `${launchPlatformNames[item.platform]} (${item.authoritativeNameserverPatternHint})`,
              }))}
              onChange={(event) => setTargetDnsPlatform(event.currentTarget.value)}
            />
            <Input
              label={copy.switchDnsAccountLabel}
              placeholder={copy.switchDnsAccountPlaceholder}
              maxLength={80}
              value={targetConnectionLabel}
              onChange={(event) => setTargetConnectionLabel(event.currentTarget.value)}
            />
            <Checkbox
              checked={migrateObservedRecords}
              onChange={(event) => setMigrateObservedRecords(event.currentTarget.checked)}
              label={copy.switchDnsMigrateToggle}
            />
          </>
        ) : (
          <>
            <div className="switch-dns-diff">
              <div className="switch-dns-ns-col">
                <span className="gd-t-label">{copy.switchDnsOldNs}</span>
                {oldNs.length === 0 ? (
                  <span className="gd-t-meta">—</span>
                ) : (
                  <ul className="switch-dns-ns-list">
                    {oldNs.map((ns) => (
                      <li key={ns}>{ns}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="switch-dns-ns-col">
                <span className="gd-t-label">{copy.switchDnsNewNs}</span>
                {newNs.length === 0 ? (
                  <span className="gd-t-meta">—</span>
                ) : (
                  <ul className="switch-dns-ns-list">
                    {newNs.map((ns) => (
                      <li key={ns}>{ns}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="gd-t-meta">
              {fill(copy.switchDnsMigratedCount, { count: totalMigrated })} ·{" "}
              {fill(copy.switchDnsUnmigratedCount, { count: totalUnmigrated })}
            </div>

            {sourceMissing ? <Banner tone="warning" title={copy.switchDnsSourceMissing} /> : null}
            {unmigratedWarnings.map((warning) => (
              <Banner key={warning} tone="warning" title={warning} />
            ))}
            {hasCloudflareManualNs ? (
              <Banner tone="neutral" title={copy.switchDnsCloudflareOfficialAbsent} />
            ) : null}

            <div className="switch-dns-steps">
              {preview.steps.map((step) => (
                <div key={step.stepId} className="switch-dns-step">
                  <div className="switch-dns-step-head">
                    <span className="switch-dns-step-title">
                      {step.ordinal + 1}. {launchPlatformNames[step.platform]} · {stepName(step.stepKind, copy)}
                    </span>
                    <Badge
                      tone={
                        step.mode === "automatic"
                          ? "success"
                          : step.mode === "manual_fallback"
                            ? "warning"
                            : "danger"
                      }
                      mono={false}
                    >
                      {step.mode === "automatic"
                        ? copy.switchDnsStepAutomatic
                        : step.mode === "manual_fallback"
                          ? copy.switchDnsStepManual
                          : copy.switchDnsStepBlocked}
                    </Badge>
                  </div>
                  {step.manualInstructionSummary ? (
                    <span className="gd-t-meta">{step.manualInstructionSummary}</span>
                  ) : null}
                  {step.blockedReason ? (
                    <span className="gd-t-meta">{blockedReasonText(step.blockedReason, copy)}</span>
                  ) : null}
                </div>
              ))}
            </div>

            <div className="switch-dns-ack">
              <Checkbox
                checked={highRiskAcknowledged}
                onChange={(event) => setHighRiskAcknowledged(event.currentTarget.checked)}
                label={copy.switchDnsHighRiskAck}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
