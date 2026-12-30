import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  Badge,
  Banner,
  Button,
  Callout,
  Dialog,
  Input,
  MetricStrip,
  Panel,
  PlusIcon,
  SegmentedControl,
  Select,
  Textarea,
  Toolbar,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./admin-announcements.css";

export type AnnouncementAudience = "all" | "active" | "monthly" | "annual" | "ten_year";
export type AnnouncementStatus = "published" | "scheduled" | "draft";

export interface AdminAnnouncementView {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly audience: AnnouncementAudience;
  readonly audienceCount: number;
  readonly status: AnnouncementStatus;
  readonly dateLabel: string;
  readonly readRatePct: number | null;
}

export interface AdminAnnouncementsProps {
  readonly locale: Locale;
  readonly initialItems: readonly AdminAnnouncementView[];
  readonly initialComposeOpen?: boolean;
}

const AUDIENCE_COUNTS: Record<AnnouncementAudience, number> = {
  all: 2847,
  active: 2413,
  monthly: 1420,
  annual: 780,
  ten_year: 213,
};

/**
 * Operational notices ledger scoped honestly to in-app announcements and status notices.
 * Uses ONE flush hairline Panel (no stacked card soup) and exact recipient counts on publish.
 */
export function AdminAnnouncements(props: AdminAnnouncementsProps) {
  const { locale, initialItems, initialComposeOpen = false } = props;
  const copy = getAdminCopy(locale, "adminAnnouncements");

  const [items, setItems] = useState<readonly AdminAnnouncementView[]>(initialItems);
  const [filter, setFilter] = useState<"all" | AnnouncementStatus>("all");
  const [composeOpen, setComposeOpen] = useState(initialComposeOpen);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftAudience, setDraftAudience] = useState<AnnouncementAudience>("all");
  const [draftSchedule, setDraftSchedule] = useState<"now" | "later">("now");
  const [draftBody, setDraftBody] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const audienceLabels: Record<AnnouncementAudience, string> = {
    all: copy.audienceAll,
    active: copy.audienceActive,
    monthly: copy.audienceMonthly,
    annual: copy.audienceAnnual,
    ten_year: copy.audienceTenYear,
  };

  const counts = useMemo(() => ({
    published: items.filter((item) => item.status === "published").length,
    scheduled: items.filter((item) => item.status === "scheduled").length,
    draft: items.filter((item) => item.status === "draft").length,
    avgRead: (() => {
      const rates = items.map((item) => item.readRatePct).filter((value): value is number => value !== null);
      if (rates.length === 0) return "—";
      return `${Math.round(rates.reduce((sum, value) => sum + value, 0) / rates.length)}%`;
    })(),
  }), [items]);

  const filtered = useMemo(
    () => items.filter((item) => (filter === "all" ? true : item.status === filter)),
    [filter, items],
  );

  const statusBadge = (status: AnnouncementStatus) => {
    if (status === "published") return <Badge tone="success" mono={false}>{copy.statusPublished}</Badge>;
    if (status === "scheduled") return <Badge tone="sync" mono={false}>{copy.statusScheduled}</Badge>;
    return <Badge tone="neutral" mono={false}>{copy.statusDraft}</Badge>;
  };

  const resetCompose = () => {
    setComposeOpen(false);
    setDraftTitle("");
    setDraftBody("");
    setDraftAudience("all");
    setDraftSchedule("now");
  };

  const submitCompose = (mode: "draft" | "publish") => {
    if (draftTitle.trim() === "") return;
    const status: AnnouncementStatus = mode === "draft" ? "draft" : draftSchedule === "now" ? "published" : "scheduled";
    const nextId = `ANN-${String(items.length + 45).padStart(4, "0")}`;
    const next: AdminAnnouncementView = {
      id: nextId,
      title: draftTitle.trim(),
      body: draftBody.trim(),
      audience: draftAudience,
      audienceCount: AUDIENCE_COUNTS[draftAudience],
      status,
      dateLabel: status === "published" ? copy.dateNow : status === "scheduled" ? "2027-01-05" : "draft",
      readRatePct: status === "published" ? 0 : null,
    };
    setItems((current) => [next, ...current]);
    setNotice(copy.publishedNotice);
    resetCompose();
  };

  const publishExisting = (id: string) => {
    setItems((current) => current.map((item) => (
      item.id === id ? { ...item, status: "published", dateLabel: copy.dateNow, readRatePct: item.readRatePct ?? 0 } : item
    )));
    setNotice(copy.publishedNotice);
  };

  return (
    <div className="aann">
      <MetricStrip
        wrap
        metrics={[
          { key: "published", label: copy.metricPublished, value: String(counts.published), tone: "success", meta: copy.metricPublishedMeta },
          { key: "scheduled", label: copy.metricScheduled, value: String(counts.scheduled), meta: copy.metricScheduledMeta },
          { key: "draft", label: copy.metricDraft, value: String(counts.draft), meta: copy.metricDraftMeta },
          { key: "reach", label: copy.metricReach, value: "2,847", meta: copy.metricReachMeta },
          { key: "read", label: copy.metricAvgRead, value: counts.avgRead, tone: "gold", meta: copy.metricAvgReadMeta },
        ]}
      />
      {notice === null ? null : <Banner tone="sync">{notice}</Banner>}

      <Toolbar
        region
        left={(
          <SegmentedControl
            label={copy.filterAll}
            value={filter}
            onChange={(value) => setFilter(value as typeof filter)}
            items={[
              { value: "all", label: copy.filterAll },
              { value: "published", label: copy.statusPublished },
              { value: "scheduled", label: copy.statusScheduled },
              { value: "draft", label: copy.statusDraft },
            ]}
          />
        )}
        right={(
          <Button variant="primary" size="sm" icon={<PlusIcon size={13} />} onClick={() => setComposeOpen(true)}>
            {copy.compose}
          </Button>
        )}
      />

      <div className="aann-body">
        <Panel flush>
          {filtered.length === 0 ? (
            <p className="aann-empty">{copy.empty}</p>
          ) : (
            <div className="aann-ledger">
              {filtered.map((item) => (
                <article key={item.id} className="aann-row">
                  <div className="aann-row-main">
                    <div className="aann-row-head">
                      <span className="aann-mono aann-faint">{item.id}</span>
                      <h2 className="aann-title">{item.title}</h2>
                      {statusBadge(item.status)}
                    </div>
                    <p className="aann-copy">{item.body}</p>
                    <div className="aann-meta">
                      <span>{copy.audiencePrefix}: {audienceLabels[item.audience]} ({item.audienceCount.toLocaleString()})</span>
                      <span className="aann-faint">·</span>
                      <span className="aann-mono aann-faint">{item.dateLabel}</span>
                      {item.readRatePct === null ? null : (
                        <>
                          <span className="aann-faint">·</span>
                          <span className="aann-mono">{copy.readRate.replace("{pct}", String(item.readRatePct))}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="aann-row-actions">
                    {item.status === "draft" ? (
                      <Button size="sm" variant="primary" onClick={() => publishExisting(item.id)}>{copy.actionPublish}</Button>
                    ) : item.status === "scheduled" ? (
                      <Button size="sm" variant="secondary" onClick={() => publishExisting(item.id)}>{copy.actionReschedule}</Button>
                    ) : (
                      <Button size="sm" variant="ghost">{copy.actionView}</Button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Dialog
        open={composeOpen}
        width={520}
        onClose={resetCompose}
        closeLabel={copy.cancel}
        title={copy.composeTitle}
        footer={(
          <>
            <Button onClick={resetCompose}>{copy.cancel}</Button>
            <Button variant="secondary" disabled={draftTitle.trim() === ""} onClick={() => submitCompose("draft")}>
              {copy.saveDraft}
            </Button>
            <Button variant="primary" disabled={draftTitle.trim() === ""} onClick={() => submitCompose("publish")}>
              {copy.confirmPublish.replace("{count}", AUDIENCE_COUNTS[draftAudience].toLocaleString())}
            </Button>
          </>
        )}
      >
        <div className="aann-form">
          <Callout compact tone="sync">{copy.scopeDisclosure}</Callout>
          <Input
            label={copy.fieldTitle}
            placeholder={copy.fieldTitlePlaceholder}
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.currentTarget.value)}
          />
          <div className="aann-form-row">
            <Select
              label={copy.fieldAudience}
              value={draftAudience}
              options={[
                { value: "all", label: copy.audienceAll },
                { value: "active", label: copy.audienceActive },
                { value: "monthly", label: copy.audienceMonthly },
                { value: "annual", label: copy.audienceAnnual },
                { value: "ten_year", label: copy.audienceTenYear },
              ]}
              onChange={(event) => setDraftAudience(event.currentTarget.value as AnnouncementAudience)}
            />
            <Select
              label={copy.fieldSchedule}
              value={draftSchedule}
              options={[
                { value: "now", label: copy.scheduleNow },
                { value: "later", label: copy.scheduleLater },
              ]}
              onChange={(event) => setDraftSchedule(event.currentTarget.value as "now" | "later")}
            />
          </div>
          <Textarea
            label={copy.fieldBody}
            placeholder={copy.fieldBodyPlaceholder}
            rows={4}
            value={draftBody}
            onChange={(event) => setDraftBody(event.currentTarget.value)}
          />
        </div>
      </Dialog>
    </div>
  );
}
