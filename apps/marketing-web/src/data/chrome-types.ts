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
  anchors: { screens: string; rules: string; details: string; faq: string };
  badges: { target: string };
  app: {
    /** Says that a picture is a photograph of the application, and that the app is not out yet. */
    pictured: string;
    risk: Record<"routine" | "attention" | "high", string>;
    step: Record<"done" | "active" | "waiting" | "manual", string>;
  };
  status: Record<import("./types").AuditStatus, string>;
  audit: { control: string; status: string; detail: string };
  compare: { feature: string; yes: string; no: string; partial: string };
  copy: { action: string; done: string; failed: string; link: string };
  filter: { label: string; all: string; registrar: string; dns: string; marketplace: string; acquisition: string; count: string };
  platformPage: { testing: string; related: string };
  platformState: { testing: string; planned: string; review: string; none: string };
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
  /** How to hear about the launch, at the foot of every page that sells the product. */
  launch: { title: string; body: string; feed: string };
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
