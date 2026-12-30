/** Interface copy shared by every page. `en.ts` and `zh.ts` are consolidated here via `t(en, zh)`. */
export interface SiteCopy {
  skip: string;
  announcement: { label: string; text: string; link: string };
  nav: {
    label: string;
    mobileLabel: string;
    products: string;
    platforms: string;
    solutions: string;
    resources: string;
    pricing: string;
    topPlatforms: string;
    byRole: string;
    latest: string;
    learn: string;
    preRelease: string;
    releaseStatus: string;
    account: string;
    preferences: string;
    accountTitle: string;
    accountPreRelease: string;
    createAccount: string;
    releaseGroup: string;
    signIn: string;
    download: string;
    menu: string;
    dialogLabel: string;
    closeMenu: string;
    language: string;
    productNav: string;
    onThisPage: string;
    home: string;
    breadcrumb: string;
    footer: string;
  };
  anchors: { tour: string; workbench: string; details: string; faq: string };
  badges: { v2: string; target: string };
  app: {
    nav: Record<import("./types").AppNav, string>;
    sample: string;
    simulatorNote: string;
    synced: string;
    active: string;
    standby: string;
    replica: string;
    readOnly: string;
    replicaNote: string;
    lastSync: string;
    before: string;
    after: string;
    risk: Record<"routine" | "attention" | "high", string>;
    step: Record<"done" | "active" | "waiting" | "manual", string>;
    viewLabel: string;
    search: string;
    perspectiveStatus: Record<"active" | "standby" | "replica", string>;
  };
  status: Record<import("./types").AuditStatus, string>;
  audit: { control: string; status: string; detail: string; evidenceLabel: string };
  compare: { feature: string; yes: string; no: string; partial: string };
  copy: { action: string; done: string; failed: string; link: string };
  filter: { label: string; all: string; registrar: string; dns: string; marketplace: string; acquisition: string; count: string };
  platformState: { testing: string; planned: string; review: string; none: string };
  risk: {
    legend: string;
    receiptPrefix: string;
    reset: string;
    routine: { label: string; title: string; body: string; button: string; receipt: string };
    attention: { label: string; title: string; body: string; button: string; receipt: string };
    high: { label: string; title: string; body: string; acknowledge: string; button: string; skip: string; receipt: string; skipReceipt: string };
  };
  priceSim: {
    label: string;
    currencyLabel: string;
    placeholder: string;
    valid: string;
    wholeOnly: string;
    minOne: string;
    invalid: string;
    rejected: string;
    accepted: string;
    otherCurrency: string;
  };
  bid: { domain: string; auction: string; amount: string; ends: string; quote: string; button: string; note: string };
  explore: string;
  learnMore: string;
  tableScroll: string;
  feedLabel: string;
  footer: {
    tagline: string;
    products: string;
    platforms: string;
    solutions: string;
    resources: string;
    company: string;
    legal: string;
    payment: string;
    status: string;
    signIn: string;
  };
  pricing: {
    plansTitle: string;
    plans: PlanCopy[];
    note: string;
    planned: string;
    plannedBadge: string;
    releaseGateCta: string;
    includes: string;
  };
  conversion: { eyebrow: string; title: string; body: string; primary: string; secondary: string; note: string; specs: readonly string[] };
}

export interface PlanCopy {
  key: "monthly" | "annual" | "ten-year";
  name: string;
  price: string;
  unit: string;
  sub: string;
  badge?: string;
  renewal: string;
  cta: string;
  features: { t: string; hint?: string }[];
}
