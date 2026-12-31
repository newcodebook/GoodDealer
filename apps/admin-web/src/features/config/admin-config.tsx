import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Callout,
  Checkbox,
  Dialog,
  KeyValueList,
  KeyValueRow,
  Panel,
  ProgressBar,
  Switch,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./admin-config.css";

export interface AdminFlagView {
  readonly key: string;
  readonly section: "control_plane" | "replication";
  readonly title: string;
  readonly description: string;
  readonly rolloutPct: number;
  readonly enabled: boolean;
}

export interface AdminConfigProps {
  readonly locale: Locale;
  readonly flags: readonly AdminFlagView[];
  readonly environmentLabel: string;
  readonly maintenance: boolean;
  readonly notice?: string | null;
  readonly onToggleFlag?: (key: string, next: boolean) => void;
  readonly onMaintenanceChange?: (next: boolean) => void;
  readonly initialConfirmOpen?: boolean;
}

/**
 * Pure controlled operational flags, fixed commercial policy summary, and Cloud Maintenance Mode.
 * Enabling maintenance mode is gated behind a Tier-3 danger ceremony with explicit acknowledgment.
 */
export function AdminConfig(props: AdminConfigProps) {
  const {
    locale,
    flags,
    environmentLabel,
    maintenance,
    notice = null,
    onToggleFlag,
    onMaintenanceChange,
    initialConfirmOpen = false,
  } = props;
  const copy = getAdminCopy(locale, "adminConfig");

  const [confirmOpen, setConfirmOpen] = useState(initialConfirmOpen);
  const [ack, setAck] = useState(false);

  const sections = useMemo(() => {
    const groups: Array<{ section: AdminFlagView["section"]; items: AdminFlagView[] }> = [];
    for (const flag of flags) {
      const existing = groups.find((entry) => entry.section === flag.section);
      if (existing) existing.items.push(flag);
      else groups.push({ section: flag.section, items: [flag] });
    }
    return groups;
  }, [flags]);

  const sectionLabel = (section: AdminFlagView["section"]) => (
    section === "control_plane" ? copy.sectionControlPlane : copy.sectionReplication
  );

  const closeConfirm = () => {
    setConfirmOpen(false);
    setAck(false);
  };

  const confirmEnable = () => {
    if (!ack || onMaintenanceChange === undefined) return;
    onMaintenanceChange(true);
    closeConfirm();
  };

  return (
    <div className="acfg">
      <div aria-live="polite">
        {notice === null ? null : <Banner tone="sync">{notice}</Banner>}
      </div>

      <div className="acfg-grid">
        <div className="acfg-main">
          {sections.map((group) => {
            const enabledCount = group.items.filter((item) => item.enabled).length;
            return (
              <Panel
                key={group.section}
                flush
                title={copy.flagsGroupTitle.replace("{section}", sectionLabel(group.section))}
                actions={(
                  <span className="gd-t-code-sm acfg-faint">
                    {copy.flagsEnabledCount
                      .replace("{enabled}", enabledCount.toLocaleString(locale))
                      .replace("{total}", group.items.length.toLocaleString(locale))}
                  </span>
                )}
              >
                <div className="acfg-flags">
                  {group.items.map((flag) => (
                    <div key={flag.key} className="acfg-flag-row">
                      <div className="acfg-flag-copy">
                        <div className="acfg-flag-title">
                          <span className="acfg-strong">{flag.title}</span>
                          <span className="gd-t-code-sm acfg-faint">{flag.key}</span>
                        </div>
                        <p className="acfg-flag-desc">{flag.description}</p>
                      </div>
                      <div className="acfg-rollout">
                        <span className="gd-t-code-sm acfg-faint">{copy.rolloutLabel} {flag.rolloutPct.toLocaleString(locale)}%</span>
                        <ProgressBar value={flag.rolloutPct} height={5} tone={flag.enabled ? "sync" : "neutral"} label={flag.title} />
                      </div>
                      <Switch
                        checked={flag.enabled}
                        ariaLabel={flag.title}
                        disabled={onToggleFlag === undefined}
                        onChange={() => onToggleFlag?.(flag.key, !flag.enabled)}
                      />
                    </div>
                  ))}
                </div>
              </Panel>
            );
          })}
        </div>

        <aside className="acfg-side">
          <Panel title={copy.policyTitle} actions={<Badge tone="neutral" mono={false}>{copy.policyFixedBadge}</Badge>}>
            <div className="acfg-panel-stack">
              <KeyValueList>
                <KeyValueRow label={copy.policyTier} value={copy.policyTierValue} />
                <KeyValueRow label={copy.policyTerms} value={copy.policyTermsValue} />
                <KeyValueRow label={copy.policyRefund} value={copy.policyRefundValue} />
                <KeyValueRow label={copy.policyQuota} value={copy.policyQuotaValue} mono />
              </KeyValueList>
              <p className="acfg-note">{copy.policyNote}</p>
            </div>
          </Panel>

          <Panel title={copy.maintenanceTitle}>
            <div className="acfg-panel-stack">
              <div className="acfg-maint-head">
                <span className="acfg-strong">{copy.maintenanceHeading}</span>
                <Badge tone={maintenance ? "danger" : "success"} mono={false}>
                  {maintenance ? copy.maintenanceStatusActive : copy.maintenanceStatusStandby}
                </Badge>
              </div>
              <p className="acfg-note">{copy.maintenanceBody}</p>
              {maintenance ? (
                <Callout compact tone="danger">{copy.maintenanceActiveNote}</Callout>
              ) : null}
              <div>
                {maintenance ? (
                  <Button
                    variant="secondary"
                    disabled={onMaintenanceChange === undefined}
                    onClick={() => onMaintenanceChange?.(false)}
                  >
                    {copy.maintenanceDisableBtn}
                  </Button>
                ) : (
                  <Button
                    variant="danger"
                    disabled={onMaintenanceChange === undefined}
                    onClick={() => setConfirmOpen(true)}
                  >
                    {copy.maintenanceEnableBtn}
                  </Button>
                )}
              </div>
            </div>
          </Panel>

          <Panel title={copy.envTitle}>
            <KeyValueList>
              <KeyValueRow label={copy.envMode} value={environmentLabel} />
              <KeyValueRow label={copy.envSurface} value={copy.envSurfaceValue} mono />
              <KeyValueRow label={copy.envProtocol} value={copy.envProtocolValue} mono />
              <KeyValueRow label={copy.envScope} value={copy.envScopeValue} mono />
            </KeyValueList>
          </Panel>
        </aside>
      </div>

      <Dialog
        open={confirmOpen}
        danger
        width={500}
        onClose={closeConfirm}
        closeLabel={copy.cancel}
        title={copy.maintenanceConfirmTitle}
        footer={(
          <>
            <Button onClick={closeConfirm}>{copy.cancel}</Button>
            <Button
              variant="danger"
              disabled={!ack || onMaintenanceChange === undefined}
              onClick={confirmEnable}
            >
              {copy.maintenanceConfirmAction}
            </Button>
          </>
        )}
      >
        <div className="acfg-dialog">
          <p className="acfg-dialog-body">{copy.maintenanceConfirmBody}</p>
          <div className="acfg-ack">
            <Checkbox checked={ack} onChange={() => setAck((value) => !value)} label={copy.maintenanceConfirmAck} />
          </div>
        </div>
      </Dialog>
    </div>
  );
}
