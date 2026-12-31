import { formatNumber, getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import { Badge, MetricStrip, Panel, ProgressBar, StatusDot } from "@gooddealer/ui";

import "./admin-infra.css";

export interface AdminInfraMetrics {
  readonly uptimePct: number;
  readonly latencyMs: number;
  readonly errorRatePct: number;
}

export interface AdminInfraServiceView {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly status: "ok" | "warn" | "degraded" | "down";
  readonly latencyMs: number;
  readonly uptimePct: number;
}

export interface AdminIncidentView {
  readonly id: string;
  readonly title: string;
  readonly status: "monitoring" | "mitigated" | "completed";
  readonly severity: "high" | "normal" | "low";
  readonly startedAt: string;
  readonly scope: string;
}

export interface AdminQueueMetricView {
  readonly id: string;
  readonly label: string;
  readonly depth: number;
  readonly capacity: number;
}

export interface AdminSigningPurposeView {
  readonly purpose: string;
  readonly keyRef: string;
  readonly state: "active" | "rotation_pending";
  readonly lastRotated: string;
}

export interface AdminInfraProps {
  readonly locale: Locale;
  readonly metrics: AdminInfraMetrics;
  readonly services: readonly AdminInfraServiceView[];
  readonly incidents: readonly AdminIncidentView[];
  readonly queues: readonly AdminQueueMetricView[];
  readonly signingPurposes: readonly AdminSigningPurposeView[];
}

/**
 * Pure Cloud control-plane infrastructure monitor. Reflects only real Cloud services and OpenBao
 * Transit purpose-isolated signing keys — no Cloud-side registrar connectors or 12-region grid.
 */
export function AdminInfra(props: AdminInfraProps) {
  const { locale, metrics, services, incidents, queues, signingPurposes } = props;
  const copy = getAdminCopy(locale, "adminInfra");

  const activeIncidents = incidents.filter((item) => item.status !== "completed").length;
  const outboxDepth = queues.find((item) => item.id === "email_outbox")?.depth ?? 0;
  const pct2 = (value: number) => `${formatNumber(locale, value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

  const statusMeta = (status: AdminInfraServiceView["status"]) => {
    switch (status) {
      case "ok": return { label: copy.statusOk, dot: "success" as const, tone: "success" as const };
      case "warn": return { label: copy.statusWarn, dot: "warning" as const, tone: "warning" as const };
      case "degraded": return { label: copy.statusDegraded, dot: "warning" as const, tone: "warning" as const };
      case "down": return { label: copy.statusDown, dot: "danger" as const, tone: "danger" as const };
    }
  };

  const incidentMeta = (status: AdminIncidentView["status"]) => {
    switch (status) {
      case "monitoring": return { label: copy.incidentMonitoring, tone: "warning" as const };
      case "mitigated": return { label: copy.incidentMitigated, tone: "sync" as const };
      case "completed": return { label: copy.incidentCompleted, tone: "success" as const };
    }
  };

  return (
    <div className="ainfra">
      <MetricStrip
        wrap
        metrics={[
          { key: "uptime", label: copy.metricUptime, value: pct2(metrics.uptimePct), tone: metrics.uptimePct >= 99.9 ? "success" : metrics.uptimePct >= 99 ? "warning" : "danger", meta: copy.metricUptimeMeta },
          { key: "outbox", label: copy.metricOutbox, value: outboxDepth.toLocaleString(locale), tone: outboxDepth > 25 ? "warning" : "body", meta: copy.metricOutboxMeta },
          { key: "latency", label: copy.metricLatency, value: `${metrics.latencyMs.toLocaleString(locale)}ms`, meta: copy.metricLatencyMeta },
          { key: "errorRate", label: copy.metricErrorRate, value: pct2(metrics.errorRatePct), tone: metrics.errorRatePct <= 0.1 ? "success" : metrics.errorRatePct <= 1 ? "warning" : "danger", meta: copy.metricErrorRateMeta },
          { key: "incidents", label: copy.metricIncidents, value: activeIncidents.toLocaleString(locale), tone: activeIncidents > 0 ? "warning" : "success", meta: copy.metricIncidentsMeta },
          { key: "keys", label: copy.metricKeys, value: signingPurposes.length.toLocaleString(locale), meta: copy.metricKeysMeta },
        ]}
      />

      <div className="ainfra-body">
        <Panel flush title={copy.servicesTitle} actions={<span className="gd-t-code-sm ainfra-faint">{copy.servicesMeta}</span>}>
          <div className="ainfra-service-grid">
            {services.map((service) => {
              const meta = statusMeta(service.status);
              return (
                <article key={service.id} className="ainfra-service-cell">
                  <div className="ainfra-service-head">
                    <span className="ainfra-service-title">
                      <StatusDot kind={meta.dot} size={7} pulse={service.status === "warn" || service.status === "degraded"} />
                      <span>{service.name}</span>
                    </span>
                    <Badge tone={meta.tone} mono={false}>{meta.label}</Badge>
                  </div>
                  <p className="ainfra-service-sub">{service.subtitle}</p>
                  <div className="ainfra-service-stats">
                    <span>
                      <span className="gd-t-label">{copy.latencyLabel}</span>
                      <span className={`gd-t-code-sm${service.latencyMs >= 180 ? " ainfra-warn" : ""}`}>{service.latencyMs.toLocaleString(locale)}ms</span>
                    </span>
                    <span>
                      <span className="gd-t-label">{copy.uptimeLabel}</span>
                      <span className="gd-t-code-sm">{pct2(service.uptimePct)}</span>
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        </Panel>

        <div className="ainfra-split">
          <Panel flush title={copy.incidentsTitle}>
            <div className="ainfra-list">
              {incidents.map((item) => {
                const meta = incidentMeta(item.status);
                return (
                  <div key={item.id} className="ainfra-incident-row">
                    <div className="ainfra-incident-head">
                      <span className="gd-t-code-sm ainfra-faint">{item.id}</span>
                      <span className="ainfra-strong">{item.title}</span>
                      <Badge tone={meta.tone} mono={false}>{meta.label}</Badge>
                    </div>
                    <div className="ainfra-incident-meta">
                      <span className="gd-t-code-sm ainfra-faint">{item.startedAt}</span>
                      <span className="ainfra-faint">·</span>
                      <span className="ainfra-muted">{item.scope}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </Panel>

          <Panel flush title={copy.queuesTitle}>
            <div className="ainfra-queues">
              {queues.map((queue) => {
                const pct = queue.capacity > 0 ? Math.min(100, Math.round((queue.depth / queue.capacity) * 100)) : 0;
                const tone = pct >= 90 ? "danger" : pct >= 75 ? "warning" : "sync";
                return (
                  <div key={queue.id} className="ainfra-queue-item">
                    <div className="ainfra-queue-head">
                      <span className="ainfra-strong">{queue.label}</span>
                      <span className="gd-t-code ainfra-muted">{queue.depth.toLocaleString(locale)} / {queue.capacity.toLocaleString(locale)} {copy.queueUnit}</span>
                    </div>
                    <ProgressBar value={pct} height={6} tone={tone} label={queue.label} />
                  </div>
                );
              })}
            </div>
          </Panel>
        </div>

        <Panel flush title={copy.signingTitle} actions={<span className="gd-t-code-sm ainfra-faint">{copy.signingMeta}</span>}>
          <div className="ainfra-signing-list">
            {signingPurposes.map((entry) => (
              <div key={entry.purpose} className="ainfra-signing-row">
                <span className="gd-t-code ainfra-strong">{entry.purpose}</span>
                <span className="gd-t-code-sm ainfra-faint">{entry.keyRef}</span>
                <span className="gd-t-code-sm ainfra-faint">{entry.lastRotated}</span>
                <Badge tone={entry.state === "active" ? "success" : "warning"}>
                  {entry.state === "active" ? copy.purposeOk : copy.purposeRotate}
                </Badge>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
