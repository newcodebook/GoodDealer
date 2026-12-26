// marketing-web English content. Public top-of-funnel site for a product that is not
// released: nothing here may read as buyable, downloadable or generally available. Every claim is grounded in
// docs/PRODUCT_REQUIREMENTS.md and stays HONEST about first-version scope: NO background polling /
// OS wakeup / Cloud Relay / unattended execution / auto-delist; credentials are never uploaded to
// the Cloud (a user may put them, encrypted, in an offline backup they keep, so do not claim "never leave the device");
// cloud sync is mandatory asynchronous replication (no permanent local-only product mode), while
// Desktop commits business work to local SQLCipher first and can operate within its verified offline
// authorization window; max 2 devices, single Active; publish/公开展示 is
// future and not marketed. Pricing mirrors account-web.
//
// TEXT VOICE: customer-facing, outcome-oriented. No developer jargon (no "credentials/rollback/
// incremental sync/polling/Punycode/Priority-0/Active device/non-secret business data").
// Technical accuracy preserved, expressed in plain language.
import type { MkData, PageMeta } from "./types";

export const meta: PageMeta = {
  lang: "en",
  title: "GoodDealer — Domain Bulk Management Software | Multi-Registrar, Multi-Platform Control",
  description:
    "Desktop software in development for managing domains across registrars and sales platforms: one asset table, bulk listing, ownership verification, and price updates. API keys and platform credentials are never uploaded to our cloud. Planned for macOS and Windows.",
  ogLocale: "en_US",
  ogTitle: "GoodDealer — Domain Bulk Management Software",
  ogDescription:
    "In development: multi-registrar domain management, bulk listing, ownership verification, price sync. API keys and platform credentials are never uploaded to our cloud.",
  twitterTitle: "GoodDealer — Domain Bulk Management Software",
  twitterDescription:
    "In development: multi-registrar domain management, bulk listing, ownership verification, price sync. Platform credentials are never uploaded to our cloud.",
  jsonLd: [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "GoodDealer",
      applicationCategory: "BusinessApplication",
      operatingSystem: "macOS, Windows",
      description:
        "Desktop software in development for bulk domain management: unify domains from multiple registrars, bulk-list on sales platforms, verify ownership, and sync prices. API keys and platform credentials are never uploaded to our cloud.",
    },
  ],
};

export const data: MkData = {
  nav: [
    ["features", "Features"],
    ["platforms", "Platforms"],
    ["demo", "Demo"],
    ["security", "Security"],
    ["pricing", "Pricing"],
    ["faq", "FAQ"],
  ],
  hero: {
    sub: "Registration, DNS, pricing, and listing status managed together. Sync data between two computers and pick up where you left off.",
    ctaPrimary: "See How It Works",
    ctaSecondary: "See Pricing",
    trust: "Your API keys and platform credentials are never uploaded — GoodDealer's cloud only syncs domain and pricing data.",
  },
  benefits: [
    { metric: "1 Screen", title: "Stop logging into platforms one by one", from: "4 platforms · 5 accounts to juggle", to: "Registrar · DNS · listing status in one view" },
    { metric: "Bulk", title: "Change hundreds of domains at once", from: "Editing prices and listings one by one", to: "Filter, bulk-execute, preview before committing" },
    { metric: "Local", title: "Your credentials stay in your hands", from: "Trusting a third party with your login details", to: "API keys and platform credentials stored on your computer, never in our cloud" },
    { metric: "Priority", title: "Sold-domain alerts, cross-platform delisting", from: "Still renewing dead domains after a sale", to: "Sales found during a refresh are prioritized with a delist checklist" },
  ],
  workflow: [
    { k: "01", title: "Filter Assets", desc: "Filter domains by tag, registrar, TLD, listing status, and expiry date." },
    { k: "02", title: "Preview Changes", desc: "Review every change about to happen — risk warnings and unsupported items listed separately. High-risk items can be skipped." },
    { k: "03", title: "Confirm & Execute", desc: "You connect each platform with your own API key or credentials and confirm the plan. The software then executes across platforms on your behalf." },
    { k: "04", title: "Sync & Correct", desc: "Results sync to your other computer automatically. Failed items can be retried; completed changes can be corrected through a new reviewed action." },
  ],
  showcase: [
    { side: "left", tag: "Aggregate", title: "Domains from multiple registrars, unified in one table", desc: "Import domains from Spaceship, GoDaddy, Porkbun, and Alibaba Cloud into a single asset table. Duplicates are detected and merged automatically.", anim: "aggregate" },
    { side: "right", tag: "Bulk Listing", title: "Confirm, then list across multiple sales platforms at once", desc: "After you confirm the action plan, a batch of domains is listed on Atom, SellerHub, and Afternic simultaneously, with status updates as each one completes.", anim: "list" },
    { side: "left", tag: "Auto-Verify", title: "Platform verification, handled automatically in bulk", desc: "Sales platforms require domain ownership verification before listing. The software writes verification records, waits for propagation, and confirms — no manual per-domain work.", anim: "verify" },
    { side: "right", tag: "Price Sync", title: "Change a price once, synced across every platform", desc: "After a confirmed bulk price change, results sync to supported sales platforms and your second computer. If a value is wrong, review and submit a corrective change.", anim: "sync" },
  ],
  pillars: [
    { k: "asset", title: "Unified Asset Library", body: "Read domains from connected registrars such as Spaceship, GoDaddy, and Porkbun. Domains from platforms not yet integrated can be added manually. Duplicates are detected automatically. Registrar, expiry, renewal cost, lock status, and DNS provider visible on one screen.", items: ["Tags · Portfolios · Acquisition cost · Notes", "Unrealized gain/loss shown alongside asking price"] },
    { k: "sales", title: "Multi-Platform Sales Management", body: "View listing status on Atom, SellerHub, and Afternic. Set buy-it-now prices, minimum offers, and per-platform prices in bulk. Alerts when a platform price has been manually changed.", items: ["Multiple accounts per platform, managed separately", "Platforms without API support get a manual task guide"] },
    { k: "dns", title: "DNS & Ownership Verification", body: "Automatically detect the DNS provider a domain actually uses. Add verification records on Cloudflare or registrar DNS without overwriting your existing email-related settings (SPF / DKIM / DMARC).", items: ["Changing DNS provider requires explicit confirmation", "Auto-waits for DNS propagation and checks verification results"] },
    { k: "batch", title: "Bulk Operations — Preview Before You Commit", body: "Filter by tag, registrar, TLD, listing status, and expiry. Bulk-change prices, list/delist, and edit DNS. Every change, risk warning, and unsupported item is listed before execution.", items: ["Confirm button shows the exact operation count", "Results categorized: success / failed / pending / needs manual action"] },
  ],
  security: {
    title: "Your platform credentials are never uploaded to our cloud",
    sub: "This is fundamentally different from handing your accounts to a third party.",
    points: [
      { t: "Local Execution", tone: "gold", d: "Bulk operations run from the computer you're working on, directly to each platform. API keys and platform credentials are held in your computer's system keychain and never uploaded to our cloud. GoodDealer cannot read them." },
      { t: "Cloud Sync", tone: "blue", d: "Domain names, prices, listing status, and other business data sync to GoodDealer's cloud so your second computer can view them. No API keys or platform credentials are stored in the cloud." },
      { t: "Two Computers · One Operator", tone: "gold", d: "Link up to two computers. Only one can execute operations at any time; the other can only view. Adding a third requires unlinking an existing one." },
      { t: "You Confirm, Software Executes", tone: "blue", d: "You enter API keys and platform credentials yourself in a secure system prompt. The software only executes after you confirm the action plan. If a platform asks for extra verification, that step waits for you." },
    ],
  },
  plans: [
    { key: "monthly", name: "Monthly", price: 9.8, unit: "/mo", period: "Billed monthly · Cancel anytime" },
    { key: "annual", name: "Annual", price: 98, unit: "/yr", sub: "≈ $8.2/mo · Save 17%", period: "Billed annually · Cancel anytime" },
    { key: "ten-year", name: "10-Year Special", price: 498, unit: "/10 yrs", sub: "Prepaid · Fixed 10-year term", period: "No auto-renewal · Renew at expiry", gold: true },
  ],
  planFeatures: ["Full features · Asset Library · Sales · DNS · Bulk Operations", "Up to two computers · One operator", "Platform credentials never uploaded", "14-day full refund on your first purchase"],
  planNote: "Planned launch prices in US dollars, excluding tax. Checkout is not open yet. All three plans include the same features; only the term differs. Stripe will handle payment, so GoodDealer never sees your card number.",
  faq: [
    { q: "Can I buy or download GoodDealer now?", a: "Not yet. The desktop app is still in development, and there is no public download or checkout. macOS and Windows versions are planned for launch." },
    { q: "Does it automatically monitor sales and delist domains?", a: "No. Nothing runs while the app is closed, and nothing is delisted without your confirmation. When a refresh or another operation finds that a domain has sold, the software is designed to prepare a cross-platform delist checklist for you to confirm." },
    { q: "Are my API keys and platform credentials uploaded?", a: "No. They are held in your computer's system keychain and never uploaded. GoodDealer's cloud and operations backend cannot read them. You enter them in a secure system prompt; the cloud only syncs domain names, prices, and other business data." },
    { q: "How many devices can I link?", a: "Up to two computers. Only one can execute operations at a time; the other can only view. Adding a third requires unlinking an existing one first. If you unlink the active computer, the new device must wait for the current operation to finish before taking over." },
    { q: "Which registrars and platforms are supported?", a: "None is generally available yet. In testing: Cloudflare, Spaceship (including SellerHub), Afternic, Atom, GoDaddy, Porkbun, Sedo, Namecheap, Alibaba Cloud, eName, and 22.cn. Planned: Dynadot, and selling through Alibaba Cloud. Each one opens only after its compatibility and safety checks pass. Domains from platforms not yet integrated can be added manually." },
    { q: "Is there a purely local, offline mode?", a: "There is no permanent local-only mode: cloud sync is automatic and keeps the sanitized business replica available to your other computer. The desktop app still saves business work to its encrypted local database first and, after account and device authorization, can continue within its verified offline window. Queued changes sync when the connection returns. Platform account details, API keys, and other platform credentials are never uploaded." },
    { q: "Does the 10-year special renew automatically?", a: "No. The 10-year special prepays a fixed 10-year term and does not renew automatically. Monthly and annual plans can be cancelled anytime and stop billing at the end of the paid period." },
  ],
  availability: {
    title: "Not available yet",
    sub: "GoodDealer is still in development. There is nothing to download or buy today.",
    note: "macOS and Windows versions are planned for launch. This page will change when they are ready.",
  },
  platforms: {
    registrars: {
      title: "Domain Registrars",
      sub: "Read domain assets, expiry, lock status & DNS info",
      items: [
        { name: "Spaceship", status: "testing" },
        { name: "GoDaddy", status: "testing" },
        { name: "Porkbun", status: "testing" },
        { name: "Namecheap", status: "testing" },
        { name: "Alibaba Cloud", status: "testing" },
        { name: "Cloudflare Registrar", status: "testing" },
        { name: "eName", status: "testing" },
        { name: "22.cn", status: "testing" },
        { name: "Dynadot", status: "planned" },
      ],
    },
    sales: {
      title: "Domain Sales Platforms",
      sub: "List, reprice, check status & verify ownership",
      items: [
        { name: "Afternic", status: "testing" },
        { name: "Atom", status: "testing" },
        { name: "Spaceship SellerHub", status: "testing" },
        { name: "Sedo", status: "testing" },
        { name: "eName", status: "testing" },
        { name: "22.cn", status: "testing" },
        { name: "Alibaba Cloud", status: "planned" },
      ],
    },
    dns: {
      title: "DNS Management",
      sub: "Add verification records, wait for propagation, protect email settings",
      items: [
        { name: "Cloudflare", status: "testing" },
        { name: "Spaceship", status: "testing" },
        { name: "GoDaddy", status: "testing" },
        { name: "Porkbun", status: "testing" },
        { name: "Namecheap", status: "testing" },
        { name: "Alibaba Cloud DNS", status: "testing" },
        { name: "eName", status: "testing" },
        { name: "22.cn", status: "testing" },
        { name: "Dynadot", status: "planned" },
      ],
    },
  },
  footer: {
    tagline: "Credentials never uploaded · Bulk domain management · Multi-device sync",
    cols: [
      ["Product", [["features", "Features"], ["platforms", "Platforms"], ["security", "Security Model"]]],
      ["Launch", [["availability", "Availability"], ["pricing", "Planned Pricing"], ["faq", "FAQ"]]],
    ],
  },
  // ui — component-level strings that are NOT in the data blocks above (section headers, eyebrows,
  // diagram labels, animation captions). Keyed by component for easy lookup.
  ui: {
    shell: { availability: "Availability", footerLegal: "In development · Not yet on sale", otherLang: { label: "中文", href: "/zh/", lang: "zh-Hans" } },
    hero: { eyebrowSub: "Domain Asset Management · In Development", titleBefore: "Domains across registrars\nand platforms, ", titleGold: "controlled in one place" },
    benefits: { tag: "Feature Highlights", tagSub: "What You Get", h2: "Multi-registrar domains, unified bulk management", lead: "Stop switching between registrars and sales platforms — filter, reprice, list, verify, all in one place.", from: "From", to: "To" },
    pillars: { tag: "Core Scenarios", tagSub: "Four Core Capabilities", h2: "From asset library to bulk operations", lead: "Registrars, DNS, and sales platforms each go their own way. GoodDealer unifies them into one domain table you can bulk-edit — preview before you commit." },
    workflow: { tag: "Core Workflow", tagSub: "Four steps in every bulk operation", h2: "Filter · Preview · Confirm · Sync", lead: "Every bulk operation follows the same path — see exactly what will change, then confirm." },
    showcase: {
      tag: "Features",
      tagSub: "Illustrations with sample data",
      h2: "How it is designed to work",
      aggWin: "Aggregate · Asset Library",
      aggSrc: "Domain Registrars",
      aggDomain: "Domain",
      aggRegistrar: "Registrar",
      aggExpiry: "Exp.",
      aggAlibaba: "Alibaba",
      aggNote: "Connect a registrar to pull domains in batch · whole batch arrives along the line · multi-row insert",
      listWin: "Bulk Listing · Domain × Platform",
      listListed: "Listed ✓",
      listDone: "Listed 12 items · 3 platforms",
      listBody: ["List the selected ", "4", " domains on Atom · SellerHub · Afternic across ", "3", " sales platforms."],
      listDialog: "Submit bulk listing",
      listCancel: "Cancel",
      listConfirm: "Confirm",
      listNote: "After confirming, the software lists across platforms · — unlisted, Listed ✓ listed",
      verifyWin: "Auto-Verify Ownership",
      verifyLive: "Running",
      verifyHead: "· Software auto-verifies a batch of domains",
      verifyDomain: "Domain",
      verifyPlatform: "Sales Platform",
      verifyStatus: "Verify",
      verifyWait: "Pending",
      verifyIng: "Verifying",
      verifyOk: "Verified",
      verifyNote: "Auto-writes verification records, waits for propagation, confirms — no manual work",
      syncWin: "Price Sync · Change Once",
      syncBin: "BIN price",
      syncDevice: "Device 2",
      syncNote: "Change once · pulse travels along spokes · synced one by one",
    },
    platforms: { tag: "Platform Coverage", tagSub: "Registrars · Sales · DNS", h2: "Twelve platforms planned for launch", lead: "Gold marks platforms whose integration is in testing. The rest are planned. None is generally available yet: each one opens only after its compatibility and safety checks pass.", planned: "Planned", footerNote: "■ Gold border = in testing, not yet available · Domains from platforms not yet integrated can be added manually" },
    security: {
      tag: "Security Model",
      tagSub: "Credentials never uploaded · Cloud read-only",
      neverLeaves: "Never uploaded to our cloud",
      localNode: { title: "Your Computer", sub: "Operations execute here", items: ["API keys", "Platform credentials", "Login sessions"] },
      arrow: { label: "Only business data syncs", sub: "No credentials" },
      cloudNode: { title: "GoodDealer Cloud", sub: "For your second device to view", items: ["Domains · Prices · Listing status", "Operation logs (no credentials)"] },
    },
    pricing: { tag: "Pricing", tagSub: "Monthly · Annual · 10 Years", h2: "Pick a duration — features are exactly the same", oneTime: "Prepaid" },
    faq: { tag: "FAQ", tagSub: "Boundaries & Commitments", h2: "Let's be clear about the boundaries" },
    availability: { tag: "Availability", tagSub: "macOS · Windows" },
  },
};
