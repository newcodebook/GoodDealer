import {
  hasMarketplaceActionGrant,
  midpointWholeAmount,
  type CommerceMoney,
  type DealView,
  type ListingRowActionView,
  type ListingView,
  type MarketplaceAction,
  type OfferView,
  type SalesDeskViewModel,
  type TransferConfirmation,
} from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  AlertTriangleIcon,
  Badge,
  Button,
  CellStack,
  Checkbox,
  CoinsIcon,
  Dialog,
  DomainName,
  EmptyState,
  ExternalLinkIcon,
  Input,
  MetricStrip,
  Pagination,
  ProgressBar,
  Table,
  Tabs,
  Toolbar,
  UploadIcon,
  type TableColumn,
} from "@gooddealer/ui";
import { useState } from "react";

import { shellPaginationLabels, shellTableLabels } from "../../../app-shell";
import { formatAssetMoney } from "../../portfolio";
import { commissionPercent, dealStageProgress, offerBinDelta, parseCounterInput, transferConfirmationFor } from "./sales-desk-contract";
import "./sales-desk.css";

export type SalesDeskTab = "listings" | "offers" | "deals";
export type ListingRowAction = Extract<MarketplaceAction, "publish_listing" | "change_price" | "pause_listing" | "resume_listing" | "delist_listing">;

export interface SalesDeskProps {
  readonly locale: Locale;
  readonly view: SalesDeskViewModel;
  readonly initialTab?: SalesDeskTab;
  /** Requests another Host page of listings; only a view that carries `page` is paged. */
  readonly onPageChange?: (startIndex: number, size: number) => void;
  /** The view is the last page while the Host reads another page. */
  readonly busy?: boolean;
  readonly onOpenAsset?: (domain: string) => void;
  readonly onOpenPlatforms?: () => void;
  readonly onCreateListing?: () => void;
  readonly onListingAction?: (listing: ListingView, action: ListingRowAction) => void;
  /** Runs one action the Host admitted on a row's market (ADR-0034); rows from a Host read use only this. */
  readonly onHostListingAction?: (listing: ListingView, entry: ListingRowActionView) => void;
  /** Fires only after the binding acknowledgement; the Host builds the accept plan from this exact offer. */
  readonly onAcceptOffer?: (offer: OfferView) => void;
  readonly onCounterOffer?: (offer: OfferView, counter: CommerceMoney) => void;
  readonly onDeclineOffer?: (offer: OfferView) => void;
  /** Fires only after the irreversible-transfer acknowledgement, with a confirmation bound to the deal's target. */
  readonly onPushTransfer?: (deal: DealView, confirmation: TransferConfirmation) => void;
  readonly onConfirmPayout?: (deal: DealView) => void;
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

/**
 * Sales desk: listings, offers, and deals. Accepting an offer is binding and transferring a
 * domain is irreversible, so each opens its own acknowledged confirmation. Gold marks value
 * results only (listed value, deal amount, net income, SOLD), never amounts still in negotiation.
 */
export function SalesDesk({
  locale,
  view,
  initialTab = "offers",
  onPageChange,
  busy = false,
  onOpenAsset,
  onOpenPlatforms,
  onCreateListing,
  onListingAction,
  onHostListingAction,
  onAcceptOffer,
  onCounterOffer,
  onDeclineOffer,
  onPushTransfer,
  onConfirmPayout,
}: SalesDeskProps) {
  const copy = getPresentationCopy(locale, "salesDesk");
  const { page } = view;
  const [tab, setTab] = useState<SalesDeskTab>(initialTab);
  const [accepting, setAccepting] = useState<OfferView | null>(null);
  const [acceptAck, setAcceptAck] = useState(false);
  const [countering, setCountering] = useState<OfferView | null>(null);
  const [counterText, setCounterText] = useState("");
  const [transferring, setTransferring] = useState<DealView | null>(null);
  const [transferAck, setTransferAck] = useState(false);
  const readOnly = view.freshness.source === "standby_cloud";
  const can = (action: MarketplaceAction) => hasMarketplaceActionGrant(view, action);
  const money = (value: CommerceMoney) => formatAssetMoney(locale, value.amount, value.currency);
  const mono = (text: string, className = "") => <span className={`gd-t-code ${className}`}>{text}</span>;
  const domainCell = (domain: string) => onOpenAsset === undefined
    ? <span className="gd-t-code sales-strong"><DomainName domain={domain} /></span>
    : <button type="button" className="gd-t-code sales-strong gd-inline-link" onClick={() => onOpenAsset(domain)}><DomainName domain={domain} /></button>;
  const tableLabels = shellTableLabels(locale);

  const listingStatus = (listing: ListingView) => {
    switch (listing.status) {
      case "active": return <Badge tone="success" mono={false}>{copy.listed}</Badge>;
      case "paused": return <Badge tone="warning" mono={false}>{copy.paused}</Badge>;
      case "draft": return <Badge mono={false}>{copy.draft}</Badge>;
      case "pending": return <Badge tone="sync" mono={false}>{copy.listingPending}</Badge>;
      case "conflict": return <Badge tone="danger" mono={false}>{copy.listingConflict}</Badge>;
      case "sold": return <Badge tone="gold">{copy.sold}</Badge>;
      case "reserved": return <Badge tone="warning" mono={false}>{copy.reserved}</Badge>;
      case "suspended": return <Badge tone="warning" mono={false}>{copy.suspended}</Badge>;
      case "unknown": return <Badge mono={false}>{copy.unconfirmed}</Badge>;
    }
  };
  // Unobserved values render as a dash so they never read as a zero or a definite fact.
  const dash = <span className="sales-faint">—</span>;
  const listingActions = (listing: ListingView) => {
    if (listing.actions !== undefined) {
      if (onHostListingAction === undefined || readOnly || listing.actions.length === 0) return null;
      const markets = [...new Set(listing.actions.map((entry) => entry.marketplace))];
      const entries = listing.actions;
      const button = (entry: (typeof entries)[number], several: boolean) => {
        const label = entry.action === "change_price" ? copy.changePrice : copy.delist;
        return <Button key={`${entry.marketplace}:${entry.action}`} size="sm" variant="ghost"
          {...(several ? { "aria-label": `${label} · ${entry.platform}`, style: { gridColumn: entry.action === "change_price" ? 2 : 3 } } : {})}
          onClick={() => onHostListingAction(listing, entry)}>{label}</Button>;
      };
      if (markets.length === 1) return <span className="sales-actions">{entries.map((entry) => button(entry, false))}</span>;
      // Several markets read as one line each, so a price change and a delisting stay in their own
      // columns down the page; the button's name still says which market it acts on.
      return <span className="sales-markets">{markets.map((market) => {
        const own = entries.filter((entry) => entry.marketplace === market);
        return <span key={market} className="sales-market"><span className="sales-market-name">{own[0]?.platform}</span>{own.map((entry) => button(entry, true))}</span>;
      })}</span>;
    }
    if (onListingAction === undefined) return null;
    const action = (kind: ListingRowAction, label: string, variant: "secondary" | "ghost" = "ghost") =>
      can(kind) ? <Button key={kind} size="sm" variant={variant} onClick={() => onListingAction(listing, kind)}>{label}</Button> : null;
    const buttons = listing.status === "draft" ? [action("publish_listing", copy.list, "secondary")]
      : listing.status === "active" ? [action("change_price", copy.changePrice), action("pause_listing", copy.pause), action("delist_listing", copy.delist)]
        : listing.status === "paused" ? [action("change_price", copy.changePrice), action("resume_listing", copy.resume), action("delist_listing", copy.delist)]
          : [];
    return <span className="sales-actions">{buttons}</span>;
  };

  const offersDealsAvailable = view.offerDealAvailability === "available";
  const showUnavailableMetrics = offersDealsAvailable || view.listings.some((row) => row.views !== null || row.offerCount !== null || row.listedAtLabel !== null);
  const listingColumns: TableColumn<ListingView>[] = [
    { key: "domain", label: copy.domain, pinned: true, render: (listing) => domainCell(listing.domain) },
    { key: "platforms", label: copy.platform, muted: true, priority: "secondary", render: (listing) => listing.platforms.length === 0 ? "—" : listing.platforms.join(" · ") },
    // Only a published or sold BIN is a value result; every other state's BIN is not.
    { key: "bin", label: copy.bin, numeric: true, render: (listing) => listing.bin === null ? dash : mono(money(listing.bin), listing.status === "active" || listing.status === "sold" ? "sales-gold" : "sales-strong") },
    ...(showUnavailableMetrics ? [
      { key: "views", label: copy.browse, numeric: true, muted: true, width: 72, priority: "supplementary" as const, render: (listing: ListingView) => listing.views === null ? dash : mono(formatNumber(locale, listing.views)) },
      { key: "offers", label: copy.inquiry, numeric: true, width: 64, render: (listing: ListingView) => listing.offerCount === null ? dash : mono(formatNumber(locale, listing.offerCount), listing.offerCount > 0 ? "sales-blue" : "sales-faint") },
    ] : []),
    { key: "status", label: copy.status, width: 88, render: listingStatus },
    ...(showUnavailableMetrics ? [
      { key: "listed", label: copy.listedOn, numeric: true, muted: true, width: 80, priority: "supplementary" as const, render: (listing: ListingView) => listing.listedAtLabel === null ? dash : mono(listing.listedAtLabel) },
    ] : []),
    { key: "actions", label: "", align: "right", render: listingActions },
  ];

  const offerState = (offer: OfferView) => {
    switch (offer.state) {
      case "pending": return <Badge tone="warning" mono={false}>{copy.pendingResponse}</Badge>;
      case "countered": return <Badge tone="sync" mono={false}>{copy.countered}</Badge>;
      case "accepted": return <Badge tone="gold" mono={false}>{copy.accepted}</Badge>;
      case "declined": return <Badge mono={false}>{copy.rejected}</Badge>;
      case "expired": return <Badge mono={false}>{copy.expired}</Badge>;
    }
  };
  const offerActions = (offer: OfferView) => {
    if (offer.state !== "pending" && offer.state !== "countered") {
      return <span className="sales-faint sales-note">{offer.state === "accepted" ? copy.convertedToDeal : "—"}</span>;
    }
    return (
      <span className="sales-actions">
        {can("accept_offer") && onAcceptOffer !== undefined ? <Button size="sm" variant="secondary" onClick={() => { setAcceptAck(false); setAccepting(offer); }}>{copy.accept}</Button> : null}
        {can("counter_offer") && onCounterOffer !== undefined ? (
          <Button size="sm" onClick={() => { setCounterText(offer.counter?.amount ?? midpoint(offer)); setCountering(offer); }}>{copy.counterAction}</Button>
        ) : null}
        {can("decline_offer") && onDeclineOffer !== undefined ? <Button size="sm" variant="ghost" onClick={() => onDeclineOffer(offer)}>{copy.decline}</Button> : null}
      </span>
    );
  };
  const offerColumns: TableColumn<OfferView>[] = [
    { key: "domain", label: copy.domain, pinned: true, render: (offer) => domainCell(offer.domain) },
    { key: "buyer", label: copy.buyer, width: 88, priority: "secondary", render: (offer) => mono(offer.buyerDisplay, "sales-muted") },
    {
      key: "offer",
      label: copy.offer,
      numeric: true,
      render: (offer) => {
        const delta = offerBinDelta(offer);
        return (
          <CellStack align="right" detail={fill(copy.binDelta, { bin: money(offer.bin), delta: delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta}%` })}>
            {mono(money(offer.offer), "sales-strong")}
          </CellStack>
        );
      },
    },
    { key: "counter", label: copy.counterOffer, numeric: true, width: 98, render: (offer) => offer.counter === null ? <span className="sales-faint">—</span> : mono(money(offer.counter), "sales-strong") },
    { key: "platform", label: copy.platform, muted: true, width: 82, priority: "supplementary", render: (offer) => offer.platform },
    { key: "state", label: copy.status, width: 88, render: offerState },
    { key: "age", label: copy.time, numeric: true, muted: true, width: 92, priority: "supplementary", render: (offer) => offer.ageLabel },
    { key: "actions", label: "", align: "right", render: offerActions },
  ];

  const dealStage = (deal: DealView) => {
    const progress = dealStageProgress[deal.stage];
    const label = deal.stage === "escrow" ? copy.escrow : deal.stage === "transfer_pending" ? copy.transferPending
      : deal.stage === "transferred" ? copy.transferredAwaitingPayout : copy.payoutComplete;
    return (
      <span className="sales-stack">
        <Badge tone={deal.stage === "paid" ? "gold" : progress.tone} mono={false}>{label}</Badge>
        <ProgressBar segments={[{ value: progress.value, tone: progress.tone }]} height={4} label={label} />
      </span>
    );
  };
  const dealAction = (deal: DealView) => {
    if (deal.stage === "transfer_pending") {
      return can("push_transfer") && onPushTransfer !== undefined
        ? <Button size="sm" icon={<ExternalLinkIcon size={13} />} onClick={() => { setTransferAck(false); setTransferring(deal); }}>{copy.transferAction}</Button>
        : <span className="sales-faint sales-note">{copy.transferPending}</span>;
    }
    if (deal.stage === "escrow") return <span className="sales-faint sales-note">{copy.awaitingBuyerPayment}</span>;
    if (deal.stage === "transferred") {
      return can("confirm_payout") && onConfirmPayout !== undefined
        ? <Button size="sm" variant="ghost" onClick={() => onConfirmPayout(deal)}>{copy.confirmPayout}</Button>
        : <span className="sales-faint sales-note">{copy.transferredAwaitingPayout}</span>;
    }
    return <Badge tone="gold">{copy.sold}</Badge>;
  };
  const dealColumns: TableColumn<DealView>[] = [
    { key: "domain", label: copy.domain, pinned: true, render: (deal) => domainCell(deal.domain) },
    { key: "amount", label: copy.dealAmount, numeric: true, render: (deal) => mono(money(deal.amount), "sales-gold") },
    { key: "net", label: copy.netIncome, numeric: true, width: 120, render: (deal) => mono(money(deal.net), "sales-gold") },
    { key: "platform", label: copy.platform, muted: true, width: 84, priority: "supplementary", render: (deal) => deal.platform },
    { key: "buyer", label: copy.buyer, muted: true, width: 104, priority: "secondary", render: (deal) => mono(deal.buyerDisplay) },
    { key: "stage", label: copy.dealProgress, width: 190, render: dealStage },
    { key: "actions", label: "", width: 140, align: "right", render: dealAction },
  ];

  const counterValue = countering === null ? null : parseCounterInput(counterText, countering.offer.currency);
  const closeAccept = () => { setAccepting(null); setAcceptAck(false); };
  const closeCounter = () => { setCountering(null); setCounterText(""); };
  const closeTransfer = () => { setTransferring(null); setTransferAck(false); };
  const tabItems = [
    { key: "listings", label: copy.listings, count: view.metrics.activeListingCount },
    ...(offersDealsAvailable || initialTab === "offers"
      ? [{ key: "offers", label: copy.offers, ...(view.metrics.pendingOfferCount === null ? {} : { count: view.metrics.pendingOfferCount }) }]
      : []),
    ...(offersDealsAvailable || initialTab === "deals"
      ? [{ key: "deals", label: copy.deals, ...(view.metrics.settlingDealCount === null ? {} : { count: view.metrics.settlingDealCount }) }]
      : []),
  ];
  const activeTab: SalesDeskTab = tabItems.some((item) => item.key === tab) ? tab : "listings";
  const rightAction = can("create_listing") && onCreateListing !== undefined
    ? <Button size="sm" variant="primary" icon={<UploadIcon size={14} />} onClick={onCreateListing}>{copy.createListing}</Button>
    : readOnly ? <Badge mono={false}>{copy.readOnly}</Badge> : null;
  const availabilityNote = !offersDealsAvailable && activeTab === "listings"
    ? <span className="sales-availability gd-t-meta">{copy.offersDealsUnavailable}</span>
    : null;
  const rightToolbar = rightAction !== null || availabilityNote !== null
    ? <span className="sales-toolbar-right">{availabilityNote}{rightAction}</span>
    : null;

  const noRows = (
    <EmptyState
      compact
      icon={<CoinsIcon size={18} />}
      title={copy.noRows}
      description={copy.noRowsHint}
      actions={activeTab === "listings" && onOpenPlatforms !== undefined ? <Button size="sm" onClick={onOpenPlatforms}>{copy.connectPlatformAction}</Button> : null}
    />
  );

  return (
    <section className="sales-desk" aria-label={copy.title} aria-busy={busy || undefined}>
      <MetricStrip
        label={copy.title}
        metrics={[
          { key: "listings", label: copy.listings, value: formatNumber(locale, view.metrics.activeListingCount) },
          { key: "value", label: copy.listedValue, ...(view.metrics.listedValue === null ? { value: "—", tone: "muted" as const } : { value: money(view.metrics.listedValue), tone: "gold" as const }) },
          ...(offersDealsAvailable ? [
            { key: "offers", label: copy.pendingOffers, ...(view.metrics.pendingOfferCount === null ? { value: copy.notAvailable, tone: "muted" as const } : { value: formatNumber(locale, view.metrics.pendingOfferCount), tone: "warning" as const }) },
            { key: "gmv", label: copy.dealValueThisMonth, ...(view.metrics.monthGmv === null ? { value: copy.notAvailable, tone: "muted" as const } : { value: money(view.metrics.monthGmv), tone: "gold" as const }) },
            { key: "settling", label: copy.settling, ...(view.metrics.settlingDealCount === null ? { value: copy.notAvailable, tone: "muted" as const } : { value: formatNumber(locale, view.metrics.settlingDealCount), tone: "blue" as const }) },
          ] : []),
        ]}
      />
      <Toolbar
        region
        label={copy.title}
        left={(
          <Tabs
            borderless
            active={activeTab}
            onChange={(key) => setTab(key === "listings" || key === "deals" ? key : "offers")}
            items={tabItems}
          />
        )}
        right={rightToolbar}
      />
      {readOnly ? <p className="sales-readonly gd-t-meta">{copy.readOnlyNotice}</p> : null}
      <div className="sales-body">
        {activeTab === "listings" ? (
          <Table<ListingView>
            borderless
            {...tableLabels}
            label={copy.listings}
            rowKey="id"
            columns={listingColumns}
            rows={view.listings}
            emptyText={noRows}
            maxHeight="100%"
            {...(page === undefined ? {} : {
              footer: (
                <Pagination
                  page={Math.floor(page.startIndex / page.size) + 1}
                  pageSize={page.size}
                  total={page.totalItems}
                  busy={busy}
                  labels={shellPaginationLabels(locale)}
                  {...(onPageChange === undefined ? {} : {
                    onPageChange: (next: number) => onPageChange((next - 1) * page.size, page.size),
                    onPageSizeChange: (size: number) => onPageChange(0, size),
                  })}
                />
              ),
            })}
          />
        ) : null}
        {activeTab !== "listings" && !offersDealsAvailable ? <p className="sales-readonly gd-t-meta">{copy.offersDealsUnavailable}</p> : null}
        {activeTab === "offers" && offersDealsAvailable ? <Table<OfferView> borderless {...tableLabels} label={copy.offers} rowKey="id" columns={offerColumns} rows={view.offers} emptyText={noRows} maxHeight="100%" /> : null}
        {activeTab === "deals" && offersDealsAvailable ? <Table<DealView> borderless {...tableLabels} label={copy.deals} rowKey="id" columns={dealColumns} rows={view.deals} emptyText={noRows} maxHeight="100%" /> : null}
      </div>

      <Dialog
        open={accepting !== null}
        onClose={closeAccept}
        title={copy.acceptOfferTitle}
        width={464}
        footer={accepting === null ? null : (
          <>
            <Button onClick={closeAccept}>{copy.cancel}</Button>
            <Button
              variant="primary"
              disabled={!acceptAck}
              onClick={() => { onAcceptOffer?.(accepting); closeAccept(); setTab("deals"); }}
            >
              {fill(copy.acceptWithNet, { amount: money(accepting.commission.net) })}
            </Button>
          </>
        )}
      >
        {accepting === null ? null : (
          <div className="sales-dialog">
            <span className="gd-t-body">{fill(copy.bindingDescription, { buyer: accepting.buyerDisplay, domain: accepting.domain })}</span>
            <div className="sales-ledger">
              <div><span>{copy.offer}</span>{mono(money(accepting.offer), "sales-strong")}</div>
              <div>
                <span>{fill(copy.platformFeeRate, { platform: accepting.platform, rate: commissionPercent(accepting.commission.rateBasisPoints) })}</span>
                {mono(`−${money(accepting.commission.fee)}`, "sales-danger")}
              </div>
              <div className="sales-ledger-total"><span>{copy.estimatedNet}</span>{mono(money(accepting.commission.net), "sales-gold sales-amount")}</div>
            </div>
            <div className="sales-ack">
              <Checkbox checked={acceptAck} onChange={() => setAcceptAck((value) => !value)} label={copy.acceptOfferAck} />
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={countering !== null}
        onClose={closeCounter}
        title={copy.counter}
        width={420}
        footer={countering === null ? null : (
          <>
            <Button onClick={closeCounter}>{copy.cancel}</Button>
            <Button variant="primary" disabled={counterValue === null} onClick={() => { if (counterValue !== null) onCounterOffer?.(countering, counterValue); closeCounter(); }}>{copy.sendCounter}</Button>
          </>
        )}
      >
        {countering === null ? null : (
          <div className="sales-dialog">
            <span className="sales-row">
              <span className="gd-t-code sales-strong"><DomainName domain={countering.domain} /></span>
              <span className="sales-faint gd-t-meta">{fill(copy.counterContext, { offer: money(countering.offer), bin: money(countering.bin) })}</span>
            </span>
            <Input
              label={copy.counterOffer}
              mono
              inputMode="decimal"
              prefix={countering.offer.currency}
              value={counterText}
              onChange={(event) => setCounterText(event.currentTarget.value)}
              style={{ width: 220 }}
              {...(counterValue === null && counterText !== "" ? { error: copy.counterInvalid } : {})}
            />
            <span className="gd-t-meta">{copy.counterHint}</span>
          </div>
        )}
      </Dialog>

      <Dialog
        open={transferring !== null}
        onClose={closeTransfer}
        title={copy.transferTitle}
        width={484}
        danger
        footer={transferring === null ? null : (
          <>
            <Button onClick={closeTransfer}>{copy.cancel}</Button>
            <Button
              variant="danger"
              disabled={!transferAck}
              onClick={() => { onPushTransfer?.(transferring, transferConfirmationFor(transferring)); closeTransfer(); }}
            >
              {copy.pushToBuyer}
            </Button>
          </>
        )}
      >
        {transferring === null ? null : (
          <div className="sales-dialog">
            <div className="sales-danger-box">
              <div className="sales-row">
                <AlertTriangleIcon size={15} className="sales-danger" />
                <strong className="sales-danger">{copy.irreversibleTransfer}</strong>
                <span className="sales-spacer" />
                <span className="gd-t-meta">{copy.registrarExecuted}</span>
              </div>
              <span className="sales-danger-text">{fill(copy.transferDescription, { domain: transferring.domain, buyer: transferring.buyerDisplay, amount: money(transferring.amount) })}</span>
              <div className="sales-danger-ack">
                <Checkbox checked={transferAck} onChange={() => setTransferAck((value) => !value)} label={copy.transferAck} />
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </section>
  );
}

/** Suggested counter halfway between the offer and BIN, rounded to whole units. */
function midpoint(offer: OfferView): string {
  return midpointWholeAmount(offer.offer.amount, offer.bin.amount);
}
