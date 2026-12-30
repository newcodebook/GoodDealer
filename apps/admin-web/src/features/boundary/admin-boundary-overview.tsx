import { getAdminBoundaryCopy, type Locale } from "@gooddealer/i18n/admin";
import { AlertTriangleIcon, Badge, Button, Callout, CheckIcon, KeyValueList, KeyValueRow, MetricStrip, Panel, ShieldCheckIcon } from "@gooddealer/ui";

import type { AdminProbeState } from "../../app/admin-controller";
import "./admin-boundary-overview.css";

export interface AdminBoundaryOverviewProps {
  readonly locale: Locale;
  readonly surface: "admin";
  readonly protocolVersion: number;
  readonly environmentLabel: string;
  readonly checking: boolean;
  readonly probeState: AdminProbeState;
  readonly onRunProbe: () => void;
}

/**
 * Production verified boundary screen. Shows strictly what Cloud's registered admin boundary
 * proves today without composing unbacked business consoles.
 */
export function AdminBoundaryOverview(props: AdminBoundaryOverviewProps) {
  const { locale, surface, protocolVersion, environmentLabel, checking, probeState, onRunProbe } = props;
  const copy = getAdminBoundaryCopy(locale, "adminAccess");

  return (
    <div className="admin-boundary">
      <MetricStrip
        wrap
        metrics={[
          { key: "surface", label: copy.surfaceLabel, value: surface, tone: "success", mono: true },
          { key: "protocol", label: copy.protocolLabel, value: `v${protocolVersion}`, mono: true },
          { key: "env", label: copy.environmentLabel, value: environmentLabel, mono: false },
        ]}
      />
      <div className="admin-boundary-body">
        <Panel flush title={copy.boundaryVerifiedTitle}>
          <div className="admin-boundary-grid">
            <section className="admin-boundary-col">
              <div className="admin-boundary-head">
                <ShieldCheckIcon size={18} />
                <p className="gd-t-body-2">{copy.boundaryVerifiedSubtitle}</p>
              </div>
              <KeyValueList>
                <KeyValueRow label={copy.surfaceLabel} value={surface} mono />
                <KeyValueRow label={copy.protocolLabel} value={`ADMIN_PROTOCOL_VERSION = ${protocolVersion}`} mono />
                <KeyValueRow label={copy.environmentLabel} value={environmentLabel} />
              </KeyValueList>
            </section>
            <section className="admin-boundary-col admin-boundary-col--probe">
              <div className="admin-boundary-probe-head">
                <span className="admin-boundary-probe-title">{copy.probeTitle}</span>
                {probeState === "accepted" ? <Badge tone="success" mono={false}>{copy.probeStatusAccepted}</Badge> : null}
                {probeState === "failed" ? <Badge tone="danger" mono={false}>{copy.probeStatusRejected}</Badge> : null}
              </div>
              <p className="gd-t-body-2">{copy.probeBody}</p>
              <div aria-live="polite">
                {probeState === "accepted" ? (
                  <Callout compact tone="success" icon={<CheckIcon size={14} />}>{copy.probeAccepted}</Callout>
                ) : probeState === "failed" ? (
                  <Callout compact tone="danger" icon={<AlertTriangleIcon size={14} />}>{copy.probeFailed}</Callout>
                ) : null}
              </div>
              <div>
                <Button variant="primary" size="md" disabled={checking || probeState === "running"} onClick={onRunProbe}>
                  {probeState === "running" ? copy.probeRunning : copy.probeAction}
                </Button>
              </div>
            </section>
          </div>
        </Panel>

        <Panel title={copy.gatedTitle}>
          <p className="gd-t-body-2">{copy.gatedBody}</p>
        </Panel>
      </div>
    </div>
  );
}
