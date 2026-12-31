import { amountSign, launchPlatformNames, subtractAmounts, type DomainDetailViewModel, type MarketListing } from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  ChevronLeftIcon,
  CoinsIcon,
  Dialog,
  DomainName,
  EmptyState,
  ExternalLinkIcon,
  GlobeIcon,
  IconButton,
  Input,
  KeyValueList,
  KeyValueRow,
  MetricStrip,
  Money,
  Panel,
  RefreshCwIcon,
  Select,
  Skeleton,
  Switch,
  Table,
  Tag,
  Textarea,
  Trash2Icon,
} from "@gooddealer/ui";
import keyholeUrl from "@gooddealer/ui/assets/icons/keyhole.svg";
import { shellTableLabels } from "../../../app-shell";
import { useEffect, useState } from "react";

import { assetRowStatus, parseTargetPriceInput } from "../asset-library/asset-library-contract";
import { AssetStatusBadge, formatAssetAmount, formatAssetMoney } from "../asset-presentation";
import { AssetTags } from "../asset-tags";
import type { DomainDetailPresentation, DomainDetailSections, DomainDnsRecord, DomainListing } from "./domain-detail-contract";
import { repriceKey, type RepriceScope } from "./listing-reprice";
import "./domain-detail.css";

export interface DomainDetailProps {
  readonly locale: Locale;
  readonly presentation: DomainDetailPresentation;
  readonly sections?: DomainDetailSections;
  readonly backLabel?: string;
  readonly onBack: () => void;
  readonly onTargetPriceCommit?: (amount: string, currency?: string) => void | Promise<void>;
  readonly onDetailsCommit?: (patch: { readonly note: string | null; readonly tags: readonly string[] }) => void | Promise<void>;
  readonly onDeleteAsset?: () => void | Promise<void>;
  /** Opens the listing price change for every market (`all`) or one market's `repriceKey`. */
  readonly onRepriceListing?: (scope: RepriceScope) => void;
  readonly onAutoRenewChange?: (enabled: boolean) => void;
  readonly onTransferLockChange?: (locked: boolean) => void;
  readonly onList?: () => void;
  readonly onDelist?: () => void;
  readonly onChangeNameserver?: () => void;
  readonly onSwitchDns?: () => void;
  readonly onObserveDomain?: () => void | Promise<void>;
  readonly observingDomain?: boolean;
  readonly onEditRecords?: () => void;
  readonly onOpenRegistrar?: () => void;
  readonly onOpenConflicts?: () => void;
}

type DetailDialog = "price" | "delist" | "delete" | null;
const defaultCurrencies = ["USD", "CNY", "EUR"] as const;

/** Domain detail: identity header, value ribbon, registration and ownership, listings, DNS, history. */
export function DomainDetail({
  locale,
  presentation,
  sections = {},
  backLabel,
  onBack,
  onTargetPriceCommit,
  onDetailsCommit,
  onDeleteAsset,
  onRepriceListing,
  onAutoRenewChange,
  onTransferLockChange,
  onList,
  onDelist,
  onChangeNameserver,
  onSwitchDns,
  onObserveDomain,
  observingDomain = false,
  onEditRecords,
  onOpenRegistrar,
  onOpenConflicts,
}: DomainDetailProps) {
  const copy = getPresentationCopy(locale, "domainDetail");
  const libraryCopy = getPresentationCopy(locale, "assetLibrary");
  const [dialog, setDialog] = useState<DetailDialog>(null);
  const [priceInput, setPriceInput] = useState("");
  const [priceCurrency, setPriceCurrency] = useState("USD");
  const [priceError, setPriceError] = useState<string | null>(null);
  const [deleteAck, setDeleteAck] = useState(false);
  const [savingPrice, setSavingPrice] = useState(false);
  const [deletingAsset, setDeletingAsset] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [savingDetails, setSavingDetails] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const readyAssetId = presentation.state === "ready" ? presentation.data.asset.id : null;
  useEffect(() => {
    setEditingDetails(false);
    setSavingDetails(false);
    setSavingPrice(false);
    setDeletingAsset(false);
    setDialog(null);
    setDeleteAck(false);
  }, [readyAssetId]);

  // The toolbar breadcrumb already names the parent, so the header carries the arrow alone.
  const back = (
    <IconButton variant="outline" label={backLabel ?? libraryCopy.title} onClick={onBack}><ChevronLeftIcon size={15} /></IconButton>
  );
  if (presentation.state !== "ready") {
    const message = presentation.state === "loading" ? copy.loading : presentation.state === "asset-not-found" ? copy.notFound : copy.unavailable;
    return (
      <section className="domain-detail" aria-label={copy.title} data-state={presentation.state} aria-busy={presentation.state === "loading" || undefined}>
        {presentation.state === "loading" ? (
          <div className="domain-detail-loading" role="status" aria-busy="true" aria-label={message}>
            <header className="domain-detail-head">{back}<Skeleton width={180} height={20} /></header>
            <MetricStrip
              metrics={[copy.binValue, copy.currentStatus, copy.expiry, copy.activeListings]
                .map((label) => ({ key: label, label, value: <Skeleton width={84} height={16} /> }))}
            />
            <div className="domain-detail-scroll">
              <div className="domain-detail-grid">
                {[copy.registration, copy.salesListings].map((title) => (
                  <Panel key={title} title={title}>
                    <div className="domain-detail-loading-rows">
                      {["62%", "48%", "56%", "40%", "52%"].map((width) => <Skeleton key={width} width={width} height={12} />)}
                    </div>
                  </Panel>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            <header className="domain-detail-head">{back}</header>
            <EmptyState
              role="status"
              tone={presentation.state === "asset-not-found" ? "neutral" : "danger"}
              icon={<GlobeIcon size={18} />}
              title={message}
              actions={<Button onClick={onBack}>{backLabel ?? libraryCopy.title}</Button>}
            />
          </>
        )}
      </section>
    );
  }

  const view: DomainDetailViewModel = presentation.data;
  const { asset } = view;
  const canEdit = view.freshness.canEdit;
  // Production listings are each market's own listing from the Host (ADR-0034), so a price the
  // markets disagree on still shows per market; the design host may still supply a richer section.
  const listings = sections.listings ?? marketRows(view.marketListings);
  const status = assetRowStatus(asset, listings === undefined ? undefined : { dnsProvider: null, platforms: listings.map((listing) => listing.platform) });
  const listed = status !== "unlisted" && status !== "sold";
  // A sold asset has no price left to manage; its listing history stays visible read-only.
  const canEditPrice = canEdit && status !== "sold" && onTargetPriceCommit !== undefined;
  const canReprice = canEdit && onRepriceListing !== undefined && listings.some((listing) => listing.canReprice === true);
  const expiringSoon = asset.expiring;
  const money = (amount: string, currency: string) => formatAssetMoney(locale, amount, currency);
  const gain = asset.targetPrice !== null && asset.acquisitionCost !== null && asset.targetPrice.currency === asset.acquisitionCost.currency
    ? amountSign(subtractAmounts(asset.targetPrice.amount, asset.acquisitionCost.amount))
    : null;

  const openPriceDialog = () => {
    setPriceInput(asset.targetPrice?.amount ?? "");
    setPriceCurrency(asset.targetPrice?.currency ?? "USD");
    setPriceError(null);
    setDialog("price");
  };
  const submitPrice = () => {
    if (savingPrice) return;
    const amount = parseTargetPriceInput(priceInput);
    if (amount === null) { setPriceError(copy.invalidPrice); return; }
    if (asset.targetPrice !== null && amount === asset.targetPrice.amount && priceCurrency === asset.targetPrice.currency) {
      setPriceError(copy.unchangedPrice);
      return;
    }
    try {
      const pending = onTargetPriceCommit?.(amount, priceCurrency);
      if (pending instanceof Promise) {
        setSavingPrice(true);
        void pending.then(
          () => { setDialog(null); },
          () => { /* Keep price dialog open on failure. */ },
        ).finally(() => { setSavingPrice(false); });
      } else {
        setDialog(null);
      }
    } catch {
      // Keep price dialog open on synchronous throw.
    }
  };
  const confirmDelete = () => {
    if (deletingAsset || !deleteAck) return;
    try {
      const pending = onDeleteAsset?.();
      if (pending instanceof Promise) {
        setDeletingAsset(true);
        void pending.then(
          () => { setDialog(null); },
          () => { /* Keep delete dialog open on failure. */ },
        ).finally(() => { setDeletingAsset(false); });
      } else {
        setDialog(null);
      }
    } catch {
      // Keep delete dialog open on synchronous throw.
    }
  };
  const currencyOptions = [
    ...new Set([...defaultCurrencies, ...(asset.targetPrice ? [asset.targetPrice.currency] : [])]),
  ].map((code) => ({ value: code, label: code }));
  const startEditDetails = () => {
    setNoteDraft(asset.note ?? "");
    setTagsDraft(asset.tags.join(", "));
    setEditingDetails(true);
  };
  const saveDetails = () => {
    if (savingDetails) return;
    const trimmedNote = noteDraft.trim();
    const tags = [...new Set(
      tagsDraft
        .split(/[,，]/u)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
        .map((entry) => entry.slice(0, 64)),
    )].slice(0, 128);
    if (onDetailsCommit === undefined) {
      setEditingDetails(false);
      return;
    }
    try {
      const pending = onDetailsCommit({ note: trimmedNote === "" ? null : trimmedNote, tags });
      if (pending instanceof Promise) {
        setSavingDetails(true);
        void pending.then(
          () => { setEditingDetails(false); },
          () => { /* Keep draft intact when persistence fails. */ },
        ).finally(() => { setSavingDetails(false); });
      } else {
        setEditingDetails(false);
      }
    } catch {
      // Preserve draft & keep the editor open on failure.
    }
  };

  const listingBadge = (listing: DomainListing) => listing.status === "sold"
    ? <Badge tone="gold" mono={false}>{libraryCopy.sold}</Badge>
    : listing.status === "pending"
      ? <Badge tone="warning" mono={false}>{copy.listingPending}</Badge>
      : listing.status === "unconfirmed"
        ? <Badge mono={false}>{copy.listingUnconfirmed}</Badge>
        : <Badge tone="success" mono={false}>{copy.listingActive}</Badge>;

  return (
    <section className="domain-detail" aria-label={copy.title} data-state="ready">
      <header className="domain-detail-head">
        {back}
        <DomainName domain={asset.domain} size="lg" />
        <AssetStatusBadge locale={locale} status={status} />
        <AssetTags tags={asset.tags} max={3} />
        <span className="domain-detail-actions">
          {canEdit && onObserveDomain !== undefined ? (
            <Button
              size="sm"
              disabled={observingDomain}
              icon={<RefreshCwIcon size={13} className={observingDomain ? "gd-spin-icon" : undefined} />}
              onClick={() => void onObserveDomain()}
            >
              {copy.switchDnsObserveDomain}
            </Button>
          ) : null}
          {canEdit && onSwitchDns !== undefined ? (
            <Button size="sm" onClick={onSwitchDns}>{copy.switchDnsAction}</Button>
          ) : null}
          {canEditPrice ? <Button size="sm" onClick={openPriceDialog}>{copy.editPrice}</Button> : null}
          {canEdit && listed && onDelist !== undefined ? <Button size="sm" onClick={() => setDialog("delist")}>{copy.delist}</Button> : null}
          {canEdit && status === "unlisted" && onList !== undefined ? <Button size="sm" variant="primary" onClick={onList}>{copy.list}</Button> : null}
          {onOpenRegistrar === undefined ? null : (
            <Button size="sm" variant="ghost" icon={<ExternalLinkIcon size={13} />} onClick={onOpenRegistrar}>{copy.openRegistrar}</Button>
          )}
          {canEdit && onDeleteAsset !== undefined ? (
            <Button size="sm" variant="danger-quiet" icon={<Trash2Icon size={13} />} onClick={() => { setDeleteAck(false); setDialog("delete"); }}>{copy.deleteAsset}</Button>
          ) : null}
        </span>
      </header>
      <MetricStrip
        label={copy.title}
        metrics={[
          {
            key: "value",
            label: copy.binValue,
            tone: "gold",
            value: asset.targetPrice === null ? "—" : money(asset.targetPrice.amount, asset.targetPrice.currency),
            ...(gain === null || asset.targetPrice === null ? {} : {
              meta: `${gain.sign < 0 ? copy.unrealizedLoss : copy.unrealizedGain}${money(gain.magnitude, asset.targetPrice.currency)}`,
            }),
          },
          { key: "status", label: copy.currentStatus, mono: false, value: <AssetStatusBadge locale={locale} status={status} /> },
          { key: "expiry", label: copy.expiry, tone: expiringSoon ? "warning" : "body", value: asset.expiresOn ?? "—" },
          {
            key: "listings",
            label: copy.activeListings,
            value: listings === undefined ? "—" : formatNumber(locale, listings.filter((listing) => listing.status === "active").length),
          },
        ]}
      />
      <div className="domain-detail-scroll">
        {view.state === "conflict" ? (
          <Banner
            tone="danger"
            title={copy.conflictTitle}
            {...(onOpenConflicts === undefined ? {} : { actions: <Button size="sm" onClick={onOpenConflicts}>{copy.openConflicts}</Button> })}
          >
            {copy.conflictBody} {view.conflictFields.join(" · ")}
          </Banner>
        ) : null}
        {!canEdit ? <p className="domain-detail-readonly gd-t-meta">{copy.readOnlyNotice}</p> : null}
        <div className="domain-detail-grid">
          <div className="domain-detail-column">
            <Panel title={copy.registration}>
              <KeyValueList>
                <KeyValueRow label={copy.registrar} value={asset.registrar ?? "—"} />
                <KeyValueRow label={copy.registeredOn} value={asset.registeredOn ?? "—"} mono tone="muted" />
                <KeyValueRow label={copy.expiry} value={<span className={expiringSoon ? "domain-detail-expiring" : undefined}>{asset.expiresOn ?? "—"}</span>} mono />
                {asset.acquisitionCost === null ? null : (
                  <KeyValueRow label={copy.acquisitionCost} value={money(asset.acquisitionCost.amount, asset.acquisitionCost.currency)} mono tone="muted" />
                )}
                <KeyValueRow
                  label={copy.autoRenew}
                  value={asset.autoRenew === null ? "—" : (
                    <Switch
                      ariaLabel={copy.autoRenew}
                      checked={asset.autoRenew}
                      disabled={!canEdit || onAutoRenewChange === undefined}
                      onChange={() => onAutoRenewChange?.(!asset.autoRenew)}
                    />
                  )}
                />
                <KeyValueRow
                  label={copy.transferLock}
                  value={asset.registrarLock === null ? "—" : (
                    <Switch
                      ariaLabel={copy.transferLock}
                      checked={asset.registrarLock}
                      disabled={!canEdit || onTransferLockChange === undefined}
                      onChange={() => onTransferLockChange?.(!asset.registrarLock)}
                    />
                  )}
                />
                {sections.dns === undefined ? null : (
                  <>
                    <KeyValueRow label={copy.dnsProvider} value={sections.dns.provider} tone="muted" />
                    <KeyValueRow
                      label={copy.nameserver}
                      value={<span className="gd-t-code domain-detail-value--muted">{sections.dns.nameservers[0] ?? "—"}</span>}
                      {...(canEdit && onChangeNameserver !== undefined ? {
                        actions: <Button size="sm" variant="ghost" onClick={onChangeNameserver}>{copy.change}</Button>,
                      } : {})}
                    />
                  </>
                )}
              </KeyValueList>
              {sections.dns === undefined ? null : <p className="domain-detail-hint gd-t-meta">{copy.nameserverHint}</p>}
            </Panel>
            <Panel
              title={copy.noteAndTags}
              {...(canEdit && onDetailsCommit !== undefined && !editingDetails ? {
                actions: <Button size="sm" variant="ghost" onClick={startEditDetails}>{copy.editNoteAndTags}</Button>,
              } : {})}
            >
              {editingDetails ? (
                <div className="domain-detail-notes-form">
                  <Textarea
                    label={copy.noteLabel}
                    maxLength={10_000}
                    placeholder={copy.notePlaceholder}
                    value={noteDraft}
                    onChange={(event) => setNoteDraft(event.currentTarget.value)}
                  />
                  <Input
                    label={copy.tagsLabel}
                    placeholder={copy.tagsPlaceholder}
                    value={tagsDraft}
                    onChange={(event) => setTagsDraft(event.currentTarget.value)}
                  />
                  <div className="domain-detail-notes-actions">
                    <Button size="sm" disabled={savingDetails} onClick={() => setEditingDetails(false)}>{copy.cancel}</Button>
                    <Button size="sm" variant="primary" disabled={savingDetails} onClick={saveDetails}>{copy.saveNoteAndTags}</Button>
                  </div>
                </div>
              ) : (
                <div className="domain-detail-notes">
                  <div className="domain-detail-notes-field">
                    <span className="gd-t-label">{copy.noteLabel}</span>
                    <p className={`domain-detail-note-text${asset.note === null ? " domain-detail-note-text--empty" : ""}`}>
                      {asset.note ?? copy.noNote}
                    </p>
                  </div>
                  <div className="domain-detail-notes-field">
                    <span className="gd-t-label">{copy.tagsLabel}</span>
                    {asset.tags.length === 0 ? (
                      <span className="domain-detail-note-text domain-detail-note-text--empty">{copy.noTags}</span>
                    ) : (
                      <AssetTags tags={asset.tags} />
                    )}
                  </div>
                </div>
              )}
            </Panel>
            {sections.ownership === undefined ? null : (
              <Panel
                title={copy.ownershipVerification}
                actions={sections.ownership.verified
                  ? <Badge tone="success" mono={false}>{copy.verified}</Badge>
                  : <Badge tone="warning" mono={false}>{copy.unverified}</Badge>}
              >
                <div className="domain-detail-ownership">
                  <img src={keyholeUrl} width="30" height="30" alt="" />
                  <p className="gd-t-body-2">
                    {copy.ownershipVia} <span className="gd-t-code domain-detail-value--strong">{sections.ownership.txtHost}</span>{" "}
                    {sections.ownership.lastVerifiedLabel === null ? null : <>{copy.ownershipVerifiedSuffix} {sections.ownership.lastVerifiedLabel}</>}
                  </p>
                </div>
              </Panel>
            )}
          </div>
          <div className="domain-detail-column">
            {listings === undefined ? null : (
              <Panel
                flush
                title={copy.salesListings}
                {...(canReprice ? {
                  actions: <Button size="sm" variant="ghost" onClick={() => onRepriceListing?.("all")}>{copy.repriceAllAction}</Button>,
                } : {})}
              >
                {listings.length === 0 ? (
                  <EmptyState
                    compact
                    icon={<CoinsIcon size={16} />}
                    title={copy.noListings}
                    {...(canEdit && onList !== undefined ? { actions: <Button size="sm" onClick={onList}>{copy.list}</Button> } : {})}
                  />
                ) : (
                  <Table<DomainListing>
                    borderless
                    {...shellTableLabels(locale)}
                    density="compact"
                    rowKey={(row, index) => row.marketKey ?? `${row.platform}:${index}`}
                    columns={[
                      { key: "platform", label: copy.platform },
                      { key: "status", label: copy.status, render: listingBadge },
                      { key: "price", label: copy.price, numeric: true, render: (row) => <Money amount={row.price === null ? null : formatAssetAmount(locale, row.price.amount)} currency={row.price?.currency ?? "USD"} showCurrency={row.price !== null && row.price.currency !== "USD"} /> },
                      ...(canReprice ? [{
                        key: "reprice", label: copy.repriceColumn, numeric: true,
                        render: (row: DomainListing) => row.canReprice === true && row.marketKey !== undefined
                          ? <Button size="sm" variant="ghost" onClick={() => onRepriceListing?.(row.marketKey!)}>{copy.reprice}</Button>
                          : null,
                      }] : [{ key: "updatedLabel", label: copy.updated, numeric: true, muted: true }]),
                    ]}
                    rows={listings}
                  />
                )}
              </Panel>
            )}
            {sections.dns === undefined || sections.dns.records.length === 0 ? null : (
              <Panel
                flush
                title={copy.dnsRecords}
                {...(canEdit && onEditRecords !== undefined ? {
                  actions: <Button size="sm" variant="ghost" onClick={onEditRecords}>{copy.editRecords}</Button>,
                } : {})}
              >
                <Table<DomainDnsRecord>
                  borderless
                  {...shellTableLabels(locale)}
                  density="compact"
                  rowKey={(row) => `${row.type}:${row.host}:${row.value}`}
                  columns={[
                    { key: "type", label: copy.type, width: 64, render: (row) => <span className="domain-detail-record-type">{row.type}</span> },
                    { key: "host", label: copy.host, render: (row) => <span className="gd-t-code domain-detail-value--muted">{row.host}</span> },
                    { key: "value", label: copy.value, render: (row) => <span className="gd-t-code domain-detail-value--muted">{row.value}</span> },
                    { key: "ttl", label: copy.ttl, numeric: true, muted: true, width: 64 },
                  ]}
                  rows={sections.dns.records}
                />
              </Panel>
            )}
            {sections.history === undefined ? null : (
              <Panel flush title={copy.history}>
                <ol className="domain-detail-history">
                  {sections.history.map((entry) => (
                    <li key={entry.revision}>
                      <span className="gd-t-code domain-detail-value--faint">rev {entry.revision}</span>
                      <span className="domain-detail-history-label">{entry.label}</span>
                      <Tag>{entry.field}</Tag>
                      <span className="gd-t-code domain-detail-value--faint domain-detail-history-when">{entry.whenLabel}</span>
                    </li>
                  ))}
                </ol>
              </Panel>
            )}
          </div>
        </div>
      </div>
      <Dialog
        open={dialog === "price"}
        onClose={() => { if (!savingPrice) setDialog(null); }}
        title={`${copy.editPrice} · ${asset.domain}`}
        width={420}
        footer={(
          <>
            <Button disabled={savingPrice} onClick={() => setDialog(null)}>{copy.cancel}</Button>
            <Button variant="primary" disabled={savingPrice} icon={savingPrice ? <RefreshCwIcon size={12} className="gd-spin-icon" /> : undefined} onClick={submitPrice}>{copy.saveAndSync}</Button>
          </>
        )}
      >
        <div className="domain-detail-price">
          <div className="domain-detail-price-row">
            <span className="gd-t-body-2">
              {copy.currentPrice}{" "}
              <span className="gd-t-code domain-detail-value--faint">
                {asset.targetPrice === null ? "—" : money(asset.targetPrice.amount, asset.targetPrice.currency)}
              </span>
            </span>
            <span className="gd-t-code domain-detail-value--faint">→</span>
            <div className="domain-detail-price-inputs">
              <Select
                size="sm"
                aria-label={copy.currencyLabel}
                disabled={savingPrice}
                options={currencyOptions}
                value={priceCurrency}
                onChange={(event) => setPriceCurrency(event.currentTarget.value)}
              />
              <Input
                mono
                id={`${asset.id}-target-price`}
                aria-label={copy.proposedPrice}
                disabled={savingPrice}
                inputMode="decimal"
                value={priceInput}
                autoFocus
                onChange={(event) => { setPriceInput(event.currentTarget.value); setPriceError(null); }}
                onKeyDown={(event) => { if (event.key === "Enter" && !savingPrice) submitPrice(); }}
                {...(priceError === null ? {} : { error: priceError })}
              />
            </div>
          </div>
          <span className="gd-t-meta">{copy.priceChangeHint}</span>
        </div>
      </Dialog>
      <Dialog
        open={dialog === "delist"}
        onClose={() => setDialog(null)}
        title={`${copy.delist} · ${asset.domain}`}
        width={420}
        danger
        footer={(
          <>
            <Button onClick={() => setDialog(null)}>{copy.cancel}</Button>
            <Button variant="danger" onClick={() => { onDelist?.(); setDialog(null); }}>{copy.delistConfirm}</Button>
          </>
        )}
      >
        <p className="gd-t-body"><span className="gd-t-code domain-detail-value--strong">{asset.domain}</span> {copy.delistBody}</p>
      </Dialog>
      <Dialog
        open={dialog === "delete"}
        onClose={() => { if (!deletingAsset) setDialog(null); }}
        title={copy.deleteAssetTitle.replace("{domain}", asset.domain)}
        width={440}
        danger
        footer={(
          <>
            <Button disabled={deletingAsset} onClick={() => setDialog(null)}>{copy.cancel}</Button>
            <Button variant="danger" disabled={!deleteAck || deletingAsset} icon={deletingAsset ? <RefreshCwIcon size={12} className="gd-spin-icon" /> : undefined} onClick={confirmDelete}>
              {copy.deleteAssetConfirm}
            </Button>
          </>
        )}
      >
        <div className="domain-detail-delete">
          <p className="gd-t-body">{copy.deleteAssetBody.replace("{domain}", asset.domain)}</p>
          <div className="domain-detail-delete-ack">
            <Checkbox
              checked={deleteAck}
              disabled={deletingAsset}
              onChange={() => setDeleteAck((value) => !value)}
              label={copy.deleteAssetAck.replace("{domain}", asset.domain)}
            />
          </div>
        </div>
      </Dialog>
    </section>
  );
}

/** One row per market listing the domain, each with its own state and price from the Host. */
function marketRows(markets: readonly MarketListing[]): readonly DomainListing[] {
  return markets.map((market) => ({
    platform: launchPlatformNames[market.marketplace],
    status: market.listingStatus === "active" ? "active"
      : market.listingStatus === "sold" ? "sold"
        : market.listingStatus === "draft" ? "pending" : "unconfirmed",
    price: market.askingPrice,
    updatedLabel: "—",
    marketKey: repriceKey(market),
    canReprice: market.actions.includes("change_price"),
  }));
}
