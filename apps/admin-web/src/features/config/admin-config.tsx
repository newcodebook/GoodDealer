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
  readonly initialFlags: readonly AdminFlagView[];
  readonly environmentLabel: string;
  readonly maintenance: boolean;
  readonly onMaintenanceChange: (next: boolean) => void;
  readonly initialConfirmOpen?: boolean;
}

/**
 * Operational flags, fixed commercial policy summary, and Cloud Maintenance Mode.
 * Enabling maintenance mode is strictly gated behind a Tier-3 danger ceremony with explicit
 * acknowledgment — never a silent Switch toggle.
 */
export function AdminConfig(props: AdminConfigProps) {
  const { locale, initialFlags, environmentLabel, maintenance, onMaintenanceChange, initialConfirmOpen = false } = props;
  const copy = getAdminCopy(locale, "adminConfig");

  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const [confirmOpen, setConfirmOpen] = useState(initialConfirmOpen);
  const [ack, setAck] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const flags = useMemo(
    () => initialFlags.map((item) => ({ ...item, enabled: overrides[item.key] ?? item.enabled })),
    [initialFlags, overrides],
  );

  const sections = useMemo(() => {
    const groups: Array<{ section: AdminFlagView["section"]; items: AdminFlagView[] }> = [];
    for (const flag of flags) {
      const existing = groups.find((entry) => entry.section === flag.section);
      if (existing) existing.items.push(flag);
      else groups.push({ section: flag.section, items: [flag] });
    }
    return groups;
  }, [flags]);

  const toggleFlag = (key: string) => {
    const current = flags.find((item) => item.key === key);
    if (current === undefined) return;
    setOverrides((prev) => ({ ...prev, [key]: !current.enabled }));
    setNotice(copy.flagNotice.replace("{key}", key));
  };

  const sectionLabel = (section: AdminFlagView["section"]) => (
    section === "control_plane" ? copy.sectionControlPlane : copy.sectionReplication
  );

  const closeConfirm = () => {
    setConfirmOpen(false);
    setAck(false);
  };

  const confirmEnable = () => {
    if (!ack) return;
    onMaintenanceChange(true);
    closeConfirm();
  };

  return (
    <div className="acfg">
      {notice === null ? null : <Banner tone="sync">{notice}</Banner>}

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
                  <span className="acfg-mono acfg-faint">
                    {copy.flagsEnabledCount.replace("{enabled}", String(enabledCount)).replace("{total}", String(group.items.length))}
                  </span>
                )}
              >
                <div className="acfg-flags">
                  {group.items.map((flag) => (
                    <div key={flag.key} className="acfg-flag-row">
                      <div className="acfg-flag-copy">
                        <div className="acfg-flag-title">
                          <span className="acfg-strong">{flag.title}</span>
                          <span className="acfg-mono acfg-faint">{flag.key}</span>
                        </div>
                        <p className="acfg-flag-desc">{flag.description}</p>
                      </div>
                      <div className="acfg-rollout">
                        <span className="acfg-mono acfg-faint">{copy.rolloutLabel} {flag.rolloutPct}%</span>
                        <ProgressBar value={flag.rolloutPct} height={5} tone={flag.enabled ? "sync" : "neutral"} label={flag.title} />
                      </div>
                      <Switch
                        checked={flag.enabled}
                        ariaLabel={flag.title}
                        onChange={() => toggleFlag(flag.key)}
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
                  {maintenance ? "active" : "standby"}
                </Badge>
              </div>
              <p className="acfg-note">{copy.maintenanceBody}</p>
              {maintenance ? (
                <Callout compact tone="danger">{copy.maintenanceActiveNote}</Callout>
              ) : null}
              <div>
                {maintenance ? (
                  <Button variant="secondary" onClick={() => onMaintenanceChange(false)}>
                    {copy.maintenanceDisableBtn}
                  </Button>
                ) : (
                  <Button variant="danger" onClick={() => setConfirmOpen(true)}>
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
            <Button variant="danger" disabled={!ack} onClick={confirmEnable}>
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
