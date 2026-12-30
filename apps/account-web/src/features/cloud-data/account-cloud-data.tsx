import { formatDate, formatMoney, getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import {
  Badge,
  CloudIcon,
  Input,
  MetricStrip,
  Pagination,
  SearchIcon,
  Select,
  Table,
  Tabs,
  Tag,
  Toolbar,
  type TableColumn,
} from "@gooddealer/ui";
import { useMemo, useState } from "react";

import "./account-cloud-data.css";

const ALL_PORTFOLIOS = "__all__";

/** Allowlisted domain projection synced to Cloud: zero registrar identity, BIN, expiry, or task state. */
export interface AccountCloudDomainView {
  readonly entityId: string;
  readonly portfolio: string;
  readonly tags: readonly string[];
  readonly targetPriceCurrency: "USD" | "EUR" | "CNY" | null;
  readonly targetPriceAmount: number | null;
  readonly cloudflareDnsCount: number | null;
  readonly note: string;
}

/** Append-only sync revision or signed execution-evidence summary replicated to Cloud. */
export interface AccountCloudEvidenceView {
  readonly revision: number;
  readonly kind: "sync" | "evidence";
  readonly summary: string;
  readonly sourceDevice: string;
  readonly itemCount: number;
  readonly recordedAt: string;
}

export interface AccountCloudDataProps {
  readonly locale: Locale;
  readonly timeZone: string;
  readonly currentRevision: number;
  readonly domains: readonly AccountCloudDomainView[];
  readonly evidence: readonly AccountCloudEvidenceView[];
}

/**
 * Read-only Cloud replica terminal. Displays strictly the allowlisted domain projection and signed
 * append-only evidence ledger; editing, conflict resolution, and execution remain in Desktop.
 */
export function AccountCloudData(props: AccountCloudDataProps) {
  const { locale, timeZone, currentRevision, domains, evidence } = props;
  const copy = getAccountCopy(locale, "accountCloudData");
  const shellCopy = getAccountCopy(locale, "accountShell");
  const [tab, setTab] = useState<"projection" | "evidence">("projection");
  const [query, setQuery] = useState("");
  const [portfolioFilter, setPortfolioFilter] = useState(ALL_PORTFOLIOS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const portfolioNames = useMemo(
    () => Array.from(new Set(domains.map((item) => item.portfolio))),
    [domains],
  );

  const portfolioOptions = useMemo(
    () => [
      { value: ALL_PORTFOLIOS, label: copy.allPortfolios },
      ...portfolioNames.map((name) => ({ value: name, label: name })),
    ],
    [copy.allPortfolios, portfolioNames],
  );

  const activePortfolio = portfolioFilter === ALL_PORTFOLIOS || portfolioNames.includes(portfolioFilter)
    ? portfolioFilter
    : ALL_PORTFOLIOS;

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return domains.filter((item) => {
      if (activePortfolio !== ALL_PORTFOLIOS && item.portfolio !== activePortfolio) return false;
      if (normalized === "") return true;
      return (
        item.entityId.toLowerCase().includes(normalized)
        || item.tags.some((tag) => tag.toLowerCase().includes(normalized))
        || item.note.toLowerCase().includes(normalized)
      );
    });
  }, [activePortfolio, domains, query]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedDomains = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const dateTime = (value: string) => formatDate(locale, Date.parse(value), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZone });
  const revisionLabel = (rev: number) => copy.metricRevisionValue.replace("{rev}", rev.toLocaleString(locale));

  const projectionColumns: readonly TableColumn<AccountCloudDomainView>[] = [
    { key: "entityId", label: copy.colDomain, priority: "essential", render: (row) => <span className="cloud-mono cloud-strong">{row.entityId}</span> },
    { key: "portfolio", label: copy.colPortfolio, priority: "secondary", render: (row) => <span className="cloud-muted">{row.portfolio}</span> },
    {
      key: "tags",
      label: copy.colTags,
      priority: "secondary",
      render: (row) => (
        <span className="cloud-tags">
          {row.tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}
        </span>
      ),
    },
    {
      key: "targetPrice",
      label: copy.colTargetPrice,
      numeric: true,
      priority: "essential",
      render: (row) => (
        row.targetPriceAmount === null || row.targetPriceCurrency === null
          ? <span className="cloud-faint">{copy.noPrice}</span>
          : <span className="cloud-mono cloud-gold">{formatMoney(locale, row.targetPriceAmount, row.targetPriceCurrency)}</span>
      ),
    },
    {
      key: "dnsSummary",
      label: copy.colDnsSummary,
      priority: "supplementary",
      render: (row) => (
        row.cloudflareDnsCount === null
          ? <span className="cloud-faint">{copy.dnsNone}</span>
          : <span className="cloud-mono">{copy.dnsCountSummary.replace("{count}", row.cloudflareDnsCount.toLocaleString(locale))}</span>
      ),
    },
    { key: "note", label: copy.colNote, priority: "supplementary", render: (row) => <span className="cloud-muted">{row.note || copy.noPrice}</span> },
  ];

  const evidenceColumns: readonly TableColumn<AccountCloudEvidenceView>[] = [
    { key: "revision", label: copy.colRevision, priority: "essential", render: (row) => <span className="cloud-mono cloud-gold">{revisionLabel(row.revision)}</span> },
    { key: "summary", label: copy.colEvent, priority: "essential", render: (row) => <span className="cloud-strong">{row.summary}</span> },
    {
      key: "kind",
      label: copy.colKind,
      priority: "secondary",
      render: (row) => <Badge tone={row.kind === "evidence" ? "sync" : "neutral"} mono={false}>{row.kind === "evidence" ? copy.kindEvidence : copy.kindSync}</Badge>,
    },
    { key: "sourceDevice", label: copy.colDevice, priority: "secondary", render: (row) => <span className="cloud-muted">{row.sourceDevice}</span> },
    { key: "itemCount", label: copy.colItems, numeric: true, priority: "secondary", render: (row) => <span className="cloud-mono">{row.itemCount.toLocaleString(locale)}</span> },
    { key: "recordedAt", label: copy.colTime, numeric: true, priority: "essential", render: (row) => <span className="cloud-mono cloud-faint">{dateTime(row.recordedAt)}</span> },
  ];

  return (
    <div className="cloud">
      <MetricStrip
        wrap
        metrics={[
          { key: "domains", label: copy.metricDomains, value: domains.length.toLocaleString(locale), meta: copy.metricDomainsMeta },
          { key: "portfolios", label: copy.metricPortfolios, value: portfolioNames.length.toLocaleString(locale), meta: copy.metricPortfoliosMeta },
          { key: "revision", label: copy.metricRevision, value: revisionLabel(currentRevision), meta: copy.metricRevisionMeta },
          { key: "evidence", label: copy.metricEvidence, value: evidence.length.toLocaleString(locale), tone: "blue", meta: copy.metricEvidenceMeta },
        ]}
      />

      <div className="cloud-bar">
        <Tabs
          active={tab}
          onChange={(key) => { setTab(key as "projection" | "evidence"); setPage(1); }}
          items={[
            { key: "projection", label: copy.tabProjection, count: domains.length },
            { key: "evidence", label: copy.tabEvidence, count: evidence.length },
          ]}
        />
        <span className="cloud-provenance">
          <CloudIcon size={13} />
          <span>{copy.provenance}</span>
        </span>
      </div>

      {tab === "projection" ? (
        <>
          <Toolbar
            region
            left={(
              <>
                <Input
                  size="sm"
                  aria-label={copy.searchPlaceholder}
                  prefix={<SearchIcon size={13} />}
                  placeholder={copy.searchPlaceholder}
                  value={query}
                  onChange={(event) => { setQuery(event.currentTarget.value); setPage(1); }}
                  style={{ width: 220 }}
                />
                <Select
                  size="sm"
                  aria-label={copy.colPortfolio}
                  options={portfolioOptions}
                  value={activePortfolio}
                  onChange={(event) => { setPortfolioFilter(event.currentTarget.value); setPage(1); }}
                />
              </>
            )}
            right={<span className="cloud-hint">{copy.desktopOnlyHint}</span>}
          />
          <div className="cloud-table-wrap">
            <Table
              columns={projectionColumns}
              rows={pagedDomains}
              rowKey="entityId"
              density="regular"
              maxHeight="100%"
              emptyText={copy.emptyProjection}
              label={copy.tabProjection}
              hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
              style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
              footer={(
                <Pagination
                  page={currentPage}
                  pageSize={pageSize}
                  total={filtered.length}
                  onPageChange={setPage}
                  onPageSizeChange={(nextSize) => { setPageSize(nextSize); setPage(1); }}
                  labels={{ perPage: shellCopy.perPage, previous: shellCopy.prevPage, next: shellCopy.nextPage }}
                  note={<span className="cloud-foot-note">{copy.allowlistNote}</span>}
                />
              )}
            />
          </div>
        </>
      ) : (
        <div className="cloud-table-wrap">
          <Table
            columns={evidenceColumns}
            rows={evidence}
            rowKey="revision"
            density="regular"
            maxHeight="100%"
            emptyText={copy.emptyEvidence}
            label={copy.tabEvidence}
            hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
            style={{ flex: 1, minHeight: 0, border: "none", borderRadius: 0 }}
            footer={(
              <div className="cloud-evidence-foot">
                <span>{copy.evidenceFooter}</span>
                <span className="cloud-mono">{revisionLabel(currentRevision)}</span>
              </div>
            )}
          />
        </div>
      )}
    </div>
  );
}
