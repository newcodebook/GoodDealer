import { formatDate, formatMoney, getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import type { CommercialOffer } from "@gooddealer/protocol/account";
import {
  Badge,
  Button,
  CheckIcon,
  CopyIcon,
  Dialog,
  IconButton,
  KeyValueList,
  KeyValueRow,
  MetricStrip,
  Money,
  Panel,
  ReceiptIcon,
  ShieldCheckIcon,
  Table,
  type TableColumn,
} from "@gooddealer/ui";
import markUrl from "@gooddealer/ui/assets/logo/mark-flat.svg";
import { useEffect, useRef, useState } from "react";

import { offerCopyKey } from "../license/license-view";
import "./account-billing.css";

/** A settled purchase as the invoice ledger shows it; amounts stay in integer USD minor units. */
export interface AccountInvoiceView {
  readonly invoiceId: string;
  readonly issuedAt: string;
  readonly offer: CommercialOffer;
  readonly amountMinor: number;
  readonly status: "paid" | "refunded";
}

export interface AccountBillingProps {
  readonly locale: Locale;
  readonly timeZone: string;
  readonly invoices: readonly AccountInvoiceView[];
  /** The next automatic renewal; null for fixed terms, cancelled renewals, and no purchase. */
  readonly nextCharge: { readonly at: string; readonly amountMinor: number } | null;
}

/**
 * Billing and invoices. Payment details live only on Stripe-hosted checkout, so this screen shows the
 * provider, the custody rules, and the invoice ledger; it never renders a card or billing form. There
 * is no customer portal, receipt link, or arrears state yet: Account Web never receives a Provider
 * URL, so those stay out until Cloud offers a same-origin redirect contract for them.
 */
export function AccountBilling(props: AccountBillingProps) {
  const { locale, timeZone, invoices, nextCharge } = props;
  const copy = getAccountCopy(locale, "accountBilling");
  const licenseCopy = getAccountCopy(locale, "accountLicense");
  const shellCopy = getAccountCopy(locale, "accountShell");
  const [receiptInvoiceId, setReceiptInvoiceId] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<{ readonly id: string; readonly ok: boolean } | null>(null);
  const receipt = receiptInvoiceId === null ? null : invoices.find((invoice) => invoice.invoiceId === receiptInvoiceId) ?? null;
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const copySeqRef = useRef(0);

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copySeqRef.current += 1;
      clearCopyTimer();
    };
  }, []);

  const closeReceipt = () => {
    copySeqRef.current += 1;
    clearCopyTimer();
    setReceiptInvoiceId(null);
    setCopyStatus(null);
  };

  const date = (value: string) => formatDate(locale, Date.parse(value), { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  const copyInvoice = async (invoiceId: string) => {
    const seq = ++copySeqRef.current;
    clearCopyTimer();
    let ok = false;
    try {
      if (navigator.clipboard === undefined) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(invoiceId);
      ok = true;
    } catch {
      ok = false;
    }
    if (!mountedRef.current || seq !== copySeqRef.current) return;
    setCopyStatus({ id: invoiceId, ok });
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (!mountedRef.current || seq !== copySeqRef.current) return;
      setCopyStatus((current) => (current?.id === invoiceId ? null : current));
    }, 1800);
  };
  const usd = (minor: number) => formatMoney(locale, minor / 100, "USD");
  const description = (invoice: AccountInvoiceView) => licenseCopy.termLicense.replace("{term}", licenseCopy[offerCopyKey[invoice.offer]]);
  // Refunded invoices are not spend: the total, its count, and "latest payment" all read paid rows only,
  // so a refunded first purchase never shows up as money the account still paid.
  const paid = invoices.filter((invoice) => invoice.status === "paid");
  const totalMinor = paid.reduce((sum, invoice) => sum + invoice.amountMinor, 0);
  const latest = [...paid].sort((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt))[0] ?? null;

  const columns: readonly TableColumn<AccountInvoiceView>[] = [
    { key: "invoiceId", label: copy.colInvoice, render: (row) => <span className="billing-mono billing-strong">{row.invoiceId}</span> },
    { key: "issuedAt", label: copy.colDate, numeric: true, priority: "secondary", render: (row) => <span className="billing-mono">{date(row.issuedAt)}</span> },
    { key: "description", label: copy.colDescription, render: (row) => <span className="billing-strong">{description(row)}</span> },
    { key: "amount", label: copy.colAmount, numeric: true, render: (row) => <Money amount={row.amountMinor / 100} size={12} tone={row.status === "refunded" ? "muted" : "gold"} showCurrency /> },
    { key: "status", label: copy.colStatus, render: (row) => row.status === "paid" ? <Badge tone="success">{copy.statusPaid}</Badge> : <Badge tone="neutral">{copy.statusRefunded}</Badge> },
    {
      key: "actions",
      align: "right",
      render: (row) => (
        <Button size="sm" variant="ghost" icon={<ReceiptIcon size={13} />} onClick={(event) => { event.stopPropagation(); setReceiptInvoiceId(row.invoiceId); }}>
          {copy.viewReceipt}
        </Button>
      ),
    },
  ];

  return (
    <div className="billing">
      <span className="billing-live" role="status" aria-live="polite">
        {copyStatus === null ? "" : copyStatus.ok ? copy.copied : copy.copyFailed}
      </span>
      <MetricStrip
        wrap
        metrics={[
          { key: "total", label: copy.metricTotal, value: usd(totalMinor), tone: paid.length === 0 ? "muted" : "gold", meta: copy.metricTotalMeta.replace("{count}", paid.length.toLocaleString(locale)) },
          { key: "latest", label: copy.metricLatest, value: latest === null ? "—" : usd(latest.amountMinor), tone: latest === null ? "muted" : "gold", meta: latest === null ? undefined : date(latest.issuedAt) },
          nextCharge === null
            ? { key: "next", label: copy.metricNext, value: copy.nextNone, tone: "muted", mono: false, meta: copy.nextNoneMeta }
            : { key: "next", label: copy.metricNext, value: date(nextCharge.at), meta: usd(nextCharge.amountMinor) },
        ]}
      />
      <div className="billing-body">
        <Panel flush title={copy.invoicesTitle}>
          <Table
            columns={columns}
            rows={invoices}
            rowKey="invoiceId"
            density="regular"
            onRowClick={(row) => setReceiptInvoiceId(row.invoiceId)}
            emptyText={copy.emptyInvoices}
            label={copy.invoicesTitle}
            hiddenColumnsLabel={(count) => copy.hiddenColumns.replace("{count}", count.toLocaleString(locale))}
            footer={<span className="billing-foot">{copy.ledgerSummary.replace("{count}", invoices.length.toLocaleString(locale))}</span>}
            style={{ border: "none", borderRadius: 0 }}
          />
        </Panel>
        <Panel flush title={copy.custodyTitle}>
          <div className="billing-custody-grid">
            <div className="billing-provider">
              <span className="billing-provider-glyph"><ShieldCheckIcon size={20} /></span>
              <div className="billing-provider-copy">
                <span className="billing-provider-title">{copy.providerTitle}</span>
                <span className="billing-provider-name">{copy.providerName}</span>
                <span className="billing-provider-detail">{copy.providerDetail}</span>
              </div>
            </div>
            <div className="billing-custody-list">
              <KeyValueList>
                <KeyValueRow label={copy.custodyCards} value={copy.custodyCardsValue} />
                <KeyValueRow label={copy.custodyTax} value={copy.custodyTaxValue} />
                <KeyValueRow label={copy.custodyRefund} value={copy.custodyRefundValue} />
              </KeyValueList>
            </div>
          </div>
        </Panel>
      </div>

      <Dialog
        open={receipt !== null}
        onClose={closeReceipt}
        title={receipt?.invoiceId}
        width={480}
        closeLabel={shellCopy.close}
        footer={<Button onClick={closeReceipt}>{copy.close}</Button>}
      >
        {receipt === null ? null : (
          <div className="billing-receipt">
            <div className="billing-receipt-head">
              <img src={markUrl} width="24" height="24" alt="" />
              <div className="billing-receipt-brand">
                <span>{shellCopy.productName}</span>
                <span className="billing-receipt-sub">{copy.receiptSubtitle}</span>
              </div>
              {receipt.status === "paid" ? <Badge tone="success">{copy.statusPaid}</Badge> : <Badge tone="neutral">{copy.statusRefunded}</Badge>}
            </div>
            <KeyValueList>
              <KeyValueRow
                label={copy.colInvoice}
                value={receipt.invoiceId}
                mono
                actions={(
                  <IconButton
                    size="sm"
                    label={copyStatus?.id === receipt.invoiceId
                      ? (copyStatus.ok ? copy.copied : copy.copyFailed)
                      : copy.copyInvoiceId}
                    onClick={() => { void copyInvoice(receipt.invoiceId); }}
                  >
                    {copyStatus?.id === receipt.invoiceId && copyStatus.ok ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  </IconButton>
                )}
              />
              <KeyValueRow label={copy.receiptIssued} value={date(receipt.issuedAt)} mono />
              <KeyValueRow label={copy.colDescription} value={description(receipt)} />
              <KeyValueRow label={copy.receiptMethod} value={copy.receiptMethodValue} />
            </KeyValueList>
            <div className="billing-receipt-total">
              <span>{copy.receiptTotal}</span>
              <Money amount={receipt.amountMinor / 100} size={18} showCurrency />
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
