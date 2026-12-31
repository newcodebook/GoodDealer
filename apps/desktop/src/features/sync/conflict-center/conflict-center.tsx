import type { ConflictCenterViewModel, ConflictResolutionChoice } from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { AlertTriangleIcon, Badge, Button, Checkbox, Dialog, DomainName, EmptyState, Panel, RefreshCwIcon, ShieldCheckIcon, Tabs, Toolbar } from "@gooddealer/ui";
import { useState } from "react";

import "./conflict-center.css";

type ConflictItem = ConflictCenterViewModel["conflicts"][number];
type GroupTab = "all" | ConflictItem["group"];

export interface ConflictCenterProps {
  readonly locale: Locale;
  readonly view: ConflictCenterViewModel;
  /** Exactly one candidate and one explicit choice per call; there is no bulk resolution. */
  readonly onResolve?: (candidateId: string, choice: ConflictResolutionChoice) => void;
  readonly resolvingId?: string | null;
  readonly onOpenAsset?: (domain: string) => void;
  readonly onRefresh?: () => void;
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

function needsConfirmation(item: ConflictItem): boolean {
  return item.risk === "high" || item.risk === "safety_priority" || item.candidateKind === "delete_conflict";
}

/** Conflict center: Base / Local / Remote side by side, decided one candidate at a time. */
export function ConflictCenter({ locale, view, onResolve, resolvingId = null, onOpenAsset, onRefresh }: ConflictCenterProps) {
  const copy = getPresentationCopy(locale, "conflictCenter");
  const [tab, setTab] = useState<GroupTab>("all");
  const [pendingDecision, setPendingDecision] = useState<{ readonly item: ConflictItem; readonly choice: ConflictResolutionChoice } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const pending = view.conflicts.filter((item) => item.status === "pending" || item.status === "review_stale");
  const visible = view.conflicts.filter((item) => tab === "all" || item.group === tab);
  const groupLabel: Readonly<Record<ConflictItem["group"], string>> = { price: copy.price, dns: copy.dns, sales_status: copy.salesStatus };
  const pendingIn = (group: GroupTab) => pending.filter((item) => group === "all" || item.group === group).length;
  const closeDialog = () => { setPendingDecision(null); setAcknowledged(false); };
  const requestResolve = (item: ConflictItem, choice: ConflictResolutionChoice) => {
    if (resolvingId !== null) return;
    if (needsConfirmation(item)) {
      setAcknowledged(false);
      setPendingDecision({ item, choice });
      return;
    }
    onResolve?.(item.candidateId, choice);
  };

  return (
    <section className="conflict-center" aria-label={copy.title}>
      <Toolbar
        region
        label={copy.title}
        left={(
          <Tabs
            borderless
            active={tab}
            onChange={(key) => { if (key === "all" || key === "price" || key === "dns" || key === "sales_status") setTab(key); }}
            items={[
              { key: "all", label: copy.all, count: pendingIn("all") },
              { key: "price", label: copy.price, count: pendingIn("price") },
              { key: "dns", label: copy.dns, count: pendingIn("dns") },
              { key: "sales_status", label: copy.salesStatus, count: pendingIn("sales_status") },
            ]}
          />
        )}
        right={(
          <Badge tone={pending.length > 0 ? "danger" : "success"} mono={false}>
            {pending.length > 0 ? fill(copy.pendingCount, { count: formatNumber(locale, pending.length) }) : copy.allResolved}
          </Badge>
        )}
      />
      <div className="conflict-center-scroll">
       <div className="conflict-center-content">
        {visible.length === 0
          ? <EmptyState icon={<ShieldCheckIcon size={18} />} tone="success" title={copy.empty} description={copy.emptyHint} />
          : <p className="gd-t-meta conflict-center-notice">{copy.singleChoiceNotice}</p>}
        {visible.map((item) => (
          <ConflictCard
            key={item.candidateId}
            locale={locale}
            item={item}
            groupLabel={groupLabel[item.group]}
            resolving={resolvingId === item.candidateId}
            busy={resolvingId !== null}
            {...(onResolve === undefined ? {} : { onPick: requestResolve })}
            {...(onOpenAsset === undefined ? {} : { onOpenAsset })}
            {...(onRefresh === undefined ? {} : { onRefresh })}
          />
        ))}
       </div>
      </div>
      <Dialog
        open={pendingDecision !== null}
        onClose={closeDialog}
        title={pendingDecision?.item.candidateKind === "delete_conflict" ? copy.confirmDeleteTitle : copy.confirmHighRiskTitle}
        width={520}
        danger
        footer={pendingDecision === null ? null : (
          <>
            <Button onClick={closeDialog}>{copy.cancel}</Button>
            <Button
              variant="danger"
              disabled={!acknowledged || resolvingId !== null}
              onClick={() => {
                const current = pendingDecision;
                closeDialog();
                onResolve?.(current.item.candidateId, current.choice);
              }}
            >
              {pendingDecision.choice === "keep_local" ? copy.keepLocal : copy.acceptRemote} · {copy.confirmAction}
            </Button>
          </>
        )}
      >
        {pendingDecision === null ? null : (
          <div className="conflict-dialog">
            <p className="gd-t-body">{fill(copy.confirmRiskBody, { domain: pendingDecision.item.entityDisplay, field: pendingDecision.item.fieldDisplay })}</p>
            <div className="conflict-values conflict-values--dialog">
              <ConflictValue label={copy.base} value={pendingDecision.item.baseValue} />
              <ConflictValue label={copy.local} value={pendingDecision.item.localValue} tone="local" chosen={pendingDecision.choice === "keep_local"} />
              <ConflictValue label={copy.remote} value={pendingDecision.item.remoteValue} tone="remote" chosen={pendingDecision.choice === "accept_remote"} />
            </div>
            <div className="conflict-dialog-ack">
              <Checkbox checked={acknowledged} onChange={() => setAcknowledged((value) => !value)} label={copy.confirmRiskAck} />
            </div>
          </div>
        )}
      </Dialog>
    </section>
  );
}

function ConflictCard({ locale, item, groupLabel, resolving, busy, onPick, onOpenAsset, onRefresh }: {
  readonly locale: Locale;
  readonly item: ConflictItem;
  readonly groupLabel: string;
  readonly resolving: boolean;
  readonly busy: boolean;
  readonly onPick?: (item: ConflictItem, choice: ConflictResolutionChoice) => void;
  readonly onOpenAsset?: (domain: string) => void;
  readonly onRefresh?: () => void;
}) {
  const copy = getPresentationCopy(locale, "conflictCenter");
  const admission = item.resolutionAdmission;
  const choices = admission.state === "available" && onPick !== undefined ? admission.choices : [];
  const resolved = item.status === "resolved_local" || item.status === "resolved_remote";
  const pick = (choice: ConflictResolutionChoice) => { if (!busy && choices.includes(choice)) onPick?.(item, choice); };
  const isDelete = item.candidateKind === "delete_conflict";

  return (
    <Panel>
      <div className={`conflict-card${resolved ? " conflict-card--resolved" : ""}`}>
        <div className="conflict-card-head">
          {onOpenAsset === undefined ? (
            <span className="gd-t-code conflict-domain"><DomainName domain={item.entityDisplay} /></span>
          ) : (
            <button type="button" className="gd-t-code conflict-domain gd-inline-link" onClick={() => onOpenAsset(item.entityDisplay)}><DomainName domain={item.entityDisplay} /></button>
          )}
          <span className="gd-t-body-2">{item.fieldDisplay}</span>
          <Badge mono={false}>{groupLabel}</Badge>
          {item.risk === "high" ? <Badge tone="danger" mono={false}>{copy.riskHigh}</Badge> : null}
          {item.risk === "safety_priority" ? <Badge tone="warning" mono={false}>{copy.riskSafety}</Badge> : null}
          <span className="gd-t-meta conflict-card-note">{item.note}</span>
        </div>
        <div className="conflict-values">
          <ConflictValue label={copy.base} value={item.baseValue} />
          <ConflictValue label={copy.local} value={item.localValue} tone="local" chosen={item.status === "resolved_local"} />
          <ConflictValue label={copy.remote} value={item.remoteValue} tone="remote" chosen={item.status === "resolved_remote"} />
        </div>
        <div className="conflict-card-actions">
          {resolved ? (
            <Badge tone="success" mono={false}>{item.status === "resolved_local" ? copy.keptLocal : copy.acceptedRemote}</Badge>
          ) : resolving ? (
            <span className="conflict-resolving gd-t-body-2"><RefreshCwIcon size={12} className="gd-spin-icon" />{copy.resolving}</span>
          ) : item.status === "review_stale" ? (
            <>
              <span className="conflict-warning"><AlertTriangleIcon size={13} />{copy.reviewStale}</span>
              {onRefresh === undefined ? null : <Button size="sm" disabled={busy} onClick={onRefresh}>{copy.refresh}</Button>}
            </>
          ) : choices.length === 0 ? (
            <span className="gd-t-meta">{copy.admissionUnavailable}</span>
          ) : (
            <>
              {choices.includes("keep_local") ? <Button size="sm" disabled={busy} onClick={() => pick("keep_local")}>{copy.keepLocal}</Button> : null}
              {choices.includes("accept_remote") ? (
                <Button
                  size="sm"
                  variant={isDelete ? "danger-quiet" : "secondary"}
                  disabled={busy}
                  onClick={() => pick("accept_remote")}
                >
                  {copy.acceptRemote}
                </Button>
              ) : null}
              {isDelete ? <span className="gd-t-meta">{copy.deleteConflictNote}</span> : null}
            </>
          )}
          <span className="gd-t-code-sm conflict-card-rev">{copy.baseRevision} {formatNumber(locale, item.comparisonServerRevision)}</span>
        </div>
      </div>
    </Panel>
  );
}

function ConflictValue({ label, value, tone, chosen = false }: {
  readonly label: string;
  readonly value: string;
  readonly tone?: "local" | "remote";
  readonly chosen?: boolean;
}) {
  const className = `conflict-value${tone === undefined ? "" : ` conflict-value--${tone}`}${chosen ? " conflict-value--chosen" : ""}`;
  return (
    <div className={className}>
      <span className="conflict-value-label">{label}</span>
      <span className="conflict-value-text">{value}</span>
    </div>
  );
}
