import {
  canonicalizeDomainName,
  launchPlatformNames,
  normalizeProviderRuntimeErrorCode,
  validateMarketplaceTermsAgainstDescriptors,
  type CanonicalDomainName,
  type ImplementedProviderPlatform,
  type MarketplaceActionKind,
  type MarketplaceCurrency,
  type MarketplaceListingTermsSpec,
  type WorkflowCapabilitiesCatalog,
  type WorkflowIntentKind,
  type WorkflowIntentSpec,
  type WorkflowPlanPreview,
  type WorkflowsPort,
} from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Input,
  Panel,
  RefreshCwIcon,
  Select,
  Tag,
  Textarea,
} from "@gooddealer/ui";
import { useEffect, useState } from "react";

import { skippedRecordsText, workflowBlockedReason, workflowDomainCount, workflowPlanTitle } from "../workflow-text";
import type { ListingActionPrefill } from "./listing-action-prefill";
import { WorkflowProgressDrawer } from "./workflow-progress-drawer";
import { workflowStepKindLabel } from "../workflow-labels";
import "./workflow-workbench.css";

export interface WorkflowWorkbenchProps {
  readonly locale: Locale;
  readonly writable: boolean;
  readonly workflows: WorkflowsPort;
  readonly prefill?: ListingActionPrefill | null;
  readonly initialDomains?: readonly string[];
  readonly initialIntentKind?: WorkflowIntentKind;
  readonly initialSeq?: number;
  readonly revision?: number;
  readonly onChanged: () => void;
}

const intentActionMap: Readonly<Partial<Record<WorkflowIntentKind, MarketplaceActionKind>>> = {
  publish_listings: "create_listing",
  reprice_listings: "reprice_listing",
  update_listing_terms: "update_terms",
  delist_listings: "delist_listing",
};

function parseCentsInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/gu, "");
  if (trimmed === "") return null;
  const match = /^([0-9]{1,12})(?:\.([0-9]{1,2}))?$/u.exec(trimmed);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}

function parseLeaseMaxMonths(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!/^[0-9]{1,2}$/u.test(trimmed)) return "invalid";
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 60 ? parsed : "invalid";
}

function parseDomainsText(raw: string): readonly CanonicalDomainName[] {
  const tokens = raw
    .split(/[\s,;]+/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const out: CanonicalDomainName[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const parsed = canonicalizeDomainName(token);
    if (!seen.has(parsed)) {
      seen.add(parsed);
      out.push(parsed);
    }
  }
  return out;
}

function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => String(values[key] ?? match));
}

/**
 * Attribute- and descriptor-driven batch workflow workbench (ADR-0036).
 * Resolves single or cross-platform DAG workflows from one intent form without platform silos.
 */
export function WorkflowWorkbench({
  locale,
  writable,
  workflows,
  prefill = null,
  initialDomains,
  initialIntentKind,
  initialSeq,
  revision,
  onChanged,
}: WorkflowWorkbenchProps) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const detailCopy = getPresentationCopy(locale, "domainDetail");

  const [catalog, setCatalog] = useState<WorkflowCapabilitiesCatalog | null>(null);
  const [intentKind, setIntentKind] = useState<WorkflowIntentKind>("reprice_listings");
  const [domainsText, setDomainsText] = useState("");
  const [selectedPlatforms, setSelectedPlatforms] = useState<readonly ImplementedProviderPlatform[]>(["afternic"]);
  const [currency, setCurrency] = useState<MarketplaceCurrency>("USD");
  const [buyNowInput, setBuyNowInput] = useState("");
  const [minOfferInput, setMinOfferInput] = useState("");
  const [floorPriceInput, setFloorPriceInput] = useState("");
  const [hidePrice, setHidePrice] = useState(false);
  const [leaseToOwn, setLeaseToOwn] = useState(false);
  const [leaseMaxMonthsInput, setLeaseMaxMonthsInput] = useState("");
  const [forSale, setForSale] = useState(true);
  const [sedoFixedPrice, setSedoFixedPrice] = useState(true);
  const [sedoDomainLanguage, setSedoDomainLanguage] = useState("en");
  const [disclosureAccepted, setDisclosureAccepted] = useState(false);
  const [targetDnsPlatform, setTargetDnsPlatform] = useState<ImplementedProviderPlatform>("cloudflare");
  const [migrateObservedRecords, setMigrateObservedRecords] = useState(true);

  const [preview, setPreview] = useState<WorkflowPlanPreview | null>(null);
  const [highRiskAcknowledged, setHighRiskAcknowledged] = useState(false);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "approve" | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void workflows
      .readCapabilities()
      .then((res) => {
        if (!mounted) return;
        setCatalog(res);
        const zoneProvider = res.dnsProviders.find((d) => d.supportsZoneProvision);
        if (zoneProvider) {
          setTargetDnsPlatform(zoneProvider.platform as ImplementedProviderPlatform);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [workflows]);

  useEffect(() => {
    if (!prefill) return;
    setIntentKind(prefill.intentKind);
    setDomainsText(prefill.domainsText);
    setSelectedPlatforms([prefill.platform]);
    if (prefill.priceInput !== undefined) {
      setBuyNowInput(prefill.priceInput);
    }
    setPreview(null);
    setValidationError(null);
  }, [prefill]);

  useEffect(() => {
    if (!initialDomains || initialDomains.length === 0) return;
    setDomainsText(initialDomains.join("\n"));
    if (initialIntentKind) {
      setIntentKind(initialIntentKind);
    }
    setPreview(null);
    setValidationError(null);
  }, [initialDomains, initialIntentKind, initialSeq]);

  const marketplaceAction = intentActionMap[intentKind] ?? null;
  const availableMarketplaces = (catalog?.marketplaces ?? []).filter((desc) =>
    marketplaceAction === null ? false : desc.supportedActions.includes(marketplaceAction),
  );
  const availableReviewPlatforms = (catalog?.marketplaces ?? []).filter((desc) =>
    desc.supportedActions.includes("reactivate_ownership_review"),
  );
  const availableDnsTargets = (catalog?.dnsProviders ?? []).filter(
    (desc) => desc.supportsZoneProvision,
  );

  const chosenDescriptors = availableMarketplaces.filter((desc) =>
    selectedPlatforms.includes(desc.platform as ImplementedProviderPlatform),
  );
  const intersectedCurrencies: readonly MarketplaceCurrency[] =
    chosenDescriptors.length === 0
      ? ["USD"]
      : (["USD", "EUR", "GBP", "CNY"] as const).filter((code) =>
          chosenDescriptors.every((desc) => desc.supportedCurrencies.includes(code)),
        );
  const availableCurrencies: readonly MarketplaceCurrency[] =
    intersectedCurrencies.length > 0 ? intersectedCurrencies : ["USD"];
  const availableCurrenciesKey = availableCurrencies.join(",");

  useEffect(() => {
    if (!availableCurrencies.includes(currency)) {
      setCurrency(availableCurrencies[0] ?? "USD");
    }
  }, [availableCurrenciesKey, currency]);

  const anyWholeDollarsOnly = chosenDescriptors.some((d) => !d.supportsDecimalCents);
  const anyNeedsDisclosure =
    intentKind === "publish_listings" &&
    chosenDescriptors.some((d) => d.requiresExplicitDisclosure);
  const anySupportsMinOffer = chosenDescriptors.some((d) => d.supportedFields.minOfferPrice);
  const anySupportsFloor = chosenDescriptors.some((d) => d.supportedFields.floorPrice);
  const anySupportsHidePrice = chosenDescriptors.some((d) => d.supportedFields.hidePrice);
  const anySupportsLeaseToOwn = chosenDescriptors.some((d) => d.supportedFields.leaseToOwn);
  const anySupportsForSaleStatus =
    intentKind === "update_listing_terms" &&
    chosenDescriptors.some((d) => d.supportedFields.forSaleStatus);
  const anySupportsFixedPrice = chosenDescriptors.some((d) => d.supportedFields.fixedPrice);
  const anySupportsDomainLanguage = chosenDescriptors.some((d) => d.supportedFields.domainLanguage);

  const togglePlatform = (platform: ImplementedProviderPlatform) => {
    setSelectedPlatforms((current) =>
      current.includes(platform)
        ? current.filter((item) => item !== platform)
        : [...current, platform],
    );
    setPreview(null);
    setValidationError(null);
  };

  const buildTerms = (): { readonly terms: MarketplaceListingTermsSpec } | { readonly error: string } => {
    const hasSedo = chosenDescriptors.some((d) => d.platform === "sedo");
    if (intentKind === "delist_listings") {
      return {
        terms: {
          currency,
          buyNowCents: null,
          floorPriceCents: null,
          minOfferCents: null,
          autoAcceptCents: null,
          hidden: null,
          leaseToOwn: null,
          leaseMaxMonths: null,
          forSale: false,
          disclosureAccepted: false,
          ...(hasSedo ? { extensions: { sedo: { fixedPrice: false, domainLanguage: null } } } : {}),
        },
      };
    }
    const buyNowCents = parseCentsInput(buyNowInput);
    const minOfferCents = parseCentsInput(minOfferInput);
    const floorPriceCents = parseCentsInput(floorPriceInput);
    const parsedLeaseMaxMonths = anySupportsLeaseToOwn && leaseToOwn
      ? parseLeaseMaxMonths(leaseMaxMonthsInput)
      : null;
    if (parsedLeaseMaxMonths === "invalid") {
      return { error: copy.workflowLeaseMaxMonthsLabel };
    }
    const normalizedLang = anySupportsDomainLanguage ? sedoDomainLanguage.trim().toLowerCase() : "";
    if (anySupportsDomainLanguage && normalizedLang !== "" && !/^[a-z]{2}$/u.test(normalizedLang)) {
      return { error: copy.workflowSedoDomainLanguageLabel };
    }
    const effectiveForSale = anySupportsForSaleStatus ? forSale : true;

    return {
      terms: {
        currency,
        buyNowCents,
        floorPriceCents,
        minOfferCents,
        autoAcceptCents: null,
        hidden: anySupportsHidePrice
          ? (hidePrice ? true : intentKind === "update_listing_terms" ? false : null)
          : null,
        leaseToOwn: anySupportsLeaseToOwn
          ? (leaseToOwn ? true : intentKind === "update_listing_terms" ? false : null)
          : null,
        leaseMaxMonths: parsedLeaseMaxMonths,
        forSale: effectiveForSale,
        disclosureAccepted,
        ...(hasSedo
          ? {
              extensions: {
                sedo: {
                  fixedPrice: effectiveForSale ? sedoFixedPrice : false,
                  domainLanguage: normalizedLang === "" ? null : normalizedLang,
                },
              },
            }
          : {}),
      },
    };
  };

  const buildIntent = (): WorkflowIntentSpec | null => {
    let domains: readonly CanonicalDomainName[];
    try {
      domains = parseDomainsText(domainsText);
    } catch {
      setValidationError(copy.workflowDomainsLabel);
      return null;
    }
    if (domains.length === 0) {
      setValidationError(copy.workflowDomainsLabel);
      return null;
    }

    if (intentKind === "switch_dns_provider") {
      return {
        intentKind: "switch_dns_provider",
        targets: domains.map((entityId) => ({
          entityId,
          targetDnsPlatform,
          migrateObservedRecords,
        })),
      };
    }

    if (intentKind === "reactivate_ownership_review") {
      const targetPlatforms = availableReviewPlatforms
        .map((desc) => desc.platform as ImplementedProviderPlatform)
        .filter((platform) => selectedPlatforms.includes(platform));
      if (targetPlatforms.length === 0) {
        setValidationError(copy.workflowPlatformsLabel);
        return null;
      }
      return {
        intentKind: "reactivate_ownership_review",
        entityIds: [...domains],
        targetPlatforms,
      };
    }

    if (chosenDescriptors.length === 0 || marketplaceAction === null) {
      setValidationError(copy.workflowPlatformsLabel);
      return null;
    }
    const built = buildTerms();
    if ("error" in built) {
      setValidationError(built.error);
      return null;
    }
    const { terms } = built;
    const errors = validateMarketplaceTermsAgainstDescriptors(
      terms,
      chosenDescriptors,
      marketplaceAction,
    );
    if (errors.length > 0) {
      setValidationError(errors[0] ?? detailCopy.invalidPrice);
      return null;
    }

    const targets = domains.map((entityId) => ({
      entityId,
      targetPlatforms: chosenDescriptors.map((d) => d.platform as ImplementedProviderPlatform),
      terms,
    }));

    switch (intentKind) {
      case "publish_listings":
        return { intentKind: "publish_listings", targets };
      case "reprice_listings":
        return { intentKind: "reprice_listings", targets };
      case "update_listing_terms":
        return { intentKind: "update_listing_terms", targets };
      case "delist_listings":
        return { intentKind: "delist_listings", targets };
      default:
        return null;
    }
  };

  const handlePreview = async () => {
    const intent = buildIntent();
    if (!intent) return;
    setBusy("preview");
    setValidationError(null);
    setHighRiskAcknowledged(false);
    try {
      const next = await workflows.previewPlan({ intent });
      setPreview(next);
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setValidationError(code ?? detailCopy.repricePreviewFailed);
    } finally {
      setBusy(null);
    }
  };

  const handleApprove = async () => {
    if (!preview) return;
    if (preview.workflowRiskLevel === "high" && !highRiskAcknowledged) return;
    setBusy("approve");
    setValidationError(null);
    try {
      const receipt = await workflows.approvePlan({
        planId: preview.planId,
        expectedPlanHash: preview.planHash,
        highRiskAcknowledged,
      });
      setActivePlanId(receipt.planId);
      setPreview(null);
      onChanged();
    } catch (error) {
      const code = normalizeProviderRuntimeErrorCode(error);
      setValidationError(code ?? detailCopy.repriceApproveUnknown);
    } finally {
      setBusy(null);
    }
  };

  const intentOptions: readonly { readonly value: WorkflowIntentKind; readonly label: string }[] = [
    { value: "publish_listings", label: copy.workflowIntentPublish },
    { value: "reprice_listings", label: copy.workflowIntentReprice },
    { value: "update_listing_terms", label: copy.workflowIntentUpdateTerms },
    { value: "delist_listings", label: copy.workflowIntentDelist },
    { value: "reactivate_ownership_review", label: copy.workflowIntentReactivateReview },
    { value: "switch_dns_provider", label: copy.workflowIntentSwitchDns },
  ];

  const allBlocked = preview !== null && preview.steps.every((step) => step.mode === "blocked");

  return (
    <div className="wf-workbench">
      {!writable ? <Banner tone="neutral" title={copy.empty} /> : null}
      <div className="wf-workbench-grid">
        <Panel title={copy.workbenchLabel}>
          <div className="wf-workbench-form">
            <Select
              label={copy.workflowIntentLabel}
              value={intentKind}
              options={[...intentOptions]}
              onChange={(event) => {
                setIntentKind(event.currentTarget.value as WorkflowIntentKind);
                setPreview(null);
                setValidationError(null);
              }}
            />

            <Textarea
              label={copy.workflowDomainsLabel}
              placeholder={copy.workflowDomainsPlaceholder}
              maxLength={50_000}
              value={domainsText}
              onChange={(event) => {
                setDomainsText(event.currentTarget.value);
                setPreview(null);
              }}
            />

            {intentKind === "switch_dns_provider" ? (
              <>
                <Select
                  label={detailCopy.switchDnsTargetLabel}
                  value={targetDnsPlatform}
                  options={availableDnsTargets.map((item) => ({
                    value: item.platform,
                    label: `${launchPlatformNames[item.platform]} (${item.authoritativeNameserverPatternHint})`,
                  }))}
                  onChange={(event) => {
                    setTargetDnsPlatform(event.currentTarget.value as ImplementedProviderPlatform);
                    setPreview(null);
                  }}
                />
                <Checkbox
                  checked={migrateObservedRecords}
                  onChange={(event) => {
                    setMigrateObservedRecords(event.currentTarget.checked);
                    setPreview(null);
                  }}
                  label={detailCopy.switchDnsMigrateToggle}
                />
              </>
            ) : intentKind === "reactivate_ownership_review" ? (
              <div className="wf-workbench-platforms">
                {availableReviewPlatforms.map((desc) => {
                  const platform = desc.platform as ImplementedProviderPlatform;
                  return (
                    <label key={platform} className="wf-workbench-platform-chip">
                      <Checkbox
                        checked={selectedPlatforms.includes(platform)}
                        onChange={() => togglePlatform(platform)}
                        label={launchPlatformNames[platform]}
                      />
                    </label>
                  );
                })}
              </div>
            ) : (
              <>
                <span className="gd-t-label">{copy.workflowPlatformsLabel}</span>
                <div className="wf-workbench-platforms">
                  {availableMarketplaces.map((desc) => {
                    const platform = desc.platform as ImplementedProviderPlatform;
                    return (
                      <label key={platform} className="wf-workbench-platform-chip">
                        <Checkbox
                          checked={selectedPlatforms.includes(platform)}
                          onChange={() => togglePlatform(platform)}
                          label={launchPlatformNames[platform]}
                        />
                      </label>
                    );
                  })}
                </div>

                {intentKind !== "delist_listings" ? (
                  <>
                    <div className="wf-workbench-row">
                      <Select
                        label={detailCopy.descriptorCurrency}
                        value={currency}
                        options={availableCurrencies.map((code) => ({ value: code, label: code }))}
                        onChange={(event) => {
                          setCurrency(event.currentTarget.value as MarketplaceCurrency);
                          setPreview(null);
                        }}
                      />
                      <Input
                        label={detailCopy.proposedPrice}
                        mono
                        inputMode="decimal"
                        value={buyNowInput}
                        onChange={(event) => {
                          setBuyNowInput(event.currentTarget.value);
                          setPreview(null);
                        }}
                      />
                      {anySupportsMinOffer ? (
                        <Input
                          label={copy.workflowMinOfferLabel}
                          mono
                          inputMode="decimal"
                          value={minOfferInput}
                          onChange={(event) => {
                            setMinOfferInput(event.currentTarget.value);
                            setPreview(null);
                          }}
                        />
                      ) : null}
                      {anySupportsFloor ? (
                        <Input
                          label={copy.workflowFloorPriceLabel}
                          mono
                          inputMode="decimal"
                          value={floorPriceInput}
                          onChange={(event) => {
                            setFloorPriceInput(event.currentTarget.value);
                            setPreview(null);
                          }}
                        />
                      ) : null}
                    </div>
                    {anySupportsHidePrice ||
                    anySupportsLeaseToOwn ||
                    anySupportsForSaleStatus ||
                    anySupportsFixedPrice ||
                    anySupportsDomainLanguage ? (
                      <div className="wf-workbench-row">
                        {anySupportsHidePrice ? (
                          <Checkbox
                            checked={hidePrice}
                            onChange={(event) => {
                              setHidePrice(event.currentTarget.checked);
                              setPreview(null);
                            }}
                            label={copy.workflowHidePriceLabel}
                          />
                        ) : null}
                        {anySupportsLeaseToOwn ? (
                          <Checkbox
                            checked={leaseToOwn}
                            onChange={(event) => {
                              setLeaseToOwn(event.currentTarget.checked);
                              setPreview(null);
                            }}
                            label={copy.workflowLeaseToOwnLabel}
                          />
                        ) : null}
                        {anySupportsLeaseToOwn && leaseToOwn ? (
                          <Input
                            label={copy.workflowLeaseMaxMonthsLabel}
                            mono
                            inputMode="numeric"
                            maxLength={2}
                            value={leaseMaxMonthsInput}
                            onChange={(event) => {
                              setLeaseMaxMonthsInput(event.currentTarget.value);
                              setPreview(null);
                            }}
                          />
                        ) : null}
                        {anySupportsForSaleStatus ? (
                          <Checkbox
                            checked={forSale}
                            onChange={(event) => {
                              setForSale(event.currentTarget.checked);
                              setPreview(null);
                            }}
                            label={copy.workflowForSaleLabel}
                          />
                        ) : null}
                        {anySupportsFixedPrice ? (
                          <Checkbox
                            checked={sedoFixedPrice}
                            onChange={(event) => {
                              setSedoFixedPrice(event.currentTarget.checked);
                              setPreview(null);
                            }}
                            label={copy.workflowSedoFixedPriceLabel}
                          />
                        ) : null}
                        {anySupportsDomainLanguage ? (
                          <Input
                            label={copy.workflowSedoDomainLanguageLabel}
                            mono
                            maxLength={2}
                            value={sedoDomainLanguage}
                            onChange={(event) => {
                              setSedoDomainLanguage(event.currentTarget.value);
                              setPreview(null);
                            }}
                          />
                        ) : null}
                      </div>
                    ) : null}
                    <span className="gd-t-meta">
                      {anyWholeDollarsOnly
                        ? detailCopy.descriptorWholeDollars
                        : detailCopy.descriptorCentsSupported}
                    </span>
                    {anyNeedsDisclosure ? (
                      <Checkbox
                        checked={disclosureAccepted}
                        onChange={(event) => {
                          setDisclosureAccepted(event.currentTarget.checked);
                          setPreview(null);
                        }}
                        label={detailCopy.descriptorDisclosureRequired}
                      />
                    ) : null}
                  </>
                ) : null}
              </>
            )}

            {validationError ? <Banner tone="warning" title={validationError} /> : null}

            <div className="wf-workbench-actions">
              <Button
                type="button"
                variant="primary"
                disabled={!writable || busy !== null}
                icon={busy === "preview" ? <RefreshCwIcon size={13} className="gd-spin-icon" /> : undefined}
                onClick={() => void handlePreview()}
              >
                {copy.workflowPreviewButton}
              </Button>
            </div>

            {preview ? (
              <div className="wf-workbench-preview">
                <div className="wf-workbench-step-head">
                  <strong>{workflowPlanTitle(locale, { ...preview, domainCount: workflowDomainCount(preview.steps) })}</strong>
                  <Tag>{fill(copy.workflowStepsCount, { count: preview.steps.length })}</Tag>
                </div>
                {preview.steps.map((step) => (
                  <div key={step.stepId} className="wf-workbench-step">
                    <div className="wf-workbench-step-head">
                      <span>
                        #{step.ordinal + 1} · {step.entityId} · {launchPlatformNames[step.platform]} ·{" "}
                        {workflowStepKindLabel(locale, step.stepKind)}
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
                          ? detailCopy.switchDnsStepAutomatic
                          : step.mode === "manual_fallback"
                            ? detailCopy.switchDnsStepManual
                            : detailCopy.switchDnsStepBlocked}
                      </Badge>
                    </div>
                    {step.blockedReason === null ? null : (
                      <span className="gd-t-meta">{workflowBlockedReason(locale, step)}</span>
                    )}
                    {step.sourceObservationMissing ? (
                      <span className="gd-t-meta">{detailCopy.switchDnsSourceMissing}</span>
                    ) : null}
                    {step.unmigratedRecordCount === 0 ? null : (
                      <span className="gd-t-meta">{skippedRecordsText(locale, step)}</span>
                    )}
                  </div>
                ))}

                {preview.workflowRiskLevel === "high" ? (
                  <Checkbox
                    checked={highRiskAcknowledged}
                    onChange={(event) => setHighRiskAcknowledged(event.currentTarget.checked)}
                    label={detailCopy.switchDnsHighRiskAck}
                  />
                ) : null}

                <div className="wf-workbench-actions">
                  <Button type="button" onClick={() => setPreview(null)}>
                    {copy.cancel}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={
                      !writable ||
                      busy !== null ||
                      allBlocked ||
                      (preview.workflowRiskLevel === "high" && !highRiskAcknowledged)
                    }
                    onClick={() => void handleApprove()}
                  >
                    {copy.workflowApproveButton}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </Panel>

        <WorkflowProgressDrawer
          locale={locale}
          writable={writable}
          workflows={workflows}
          {...(revision !== undefined ? { revision } : {})}
          activePlanId={activePlanId}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}
