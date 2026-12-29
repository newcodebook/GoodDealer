// Promotes the matching locale group on the single static bilingual /404.html page.
const isZh = window.location.pathname === "/zh" || window.location.pathname.startsWith("/zh/");
if (isZh) {
  document.documentElement.lang = "zh-Hans";
  document.title = "页面不存在 | GoodDealer";
  // Untranslated chrome landmarks remain English, so tag them for screen readers (WCAG 3.1.2).
  for (const selector of ["header", "footer", "[data-announcement-region]", ".mk-skip", "#site-drawer"]) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) el.lang = "en";
  }
  const heading = document.getElementById("main-heading");
  const enLead = document.querySelector<HTMLElement>("[data-nf-en]");
  const zhLead = document.querySelector<HTMLElement>("[data-nf-zh]");
  const enList = document.querySelector<HTMLElement>("[data-nf-links='en']");
  const zhList = document.querySelector<HTMLElement>("[data-nf-links='zh']");
  if (heading) heading.textContent = heading.dataset.zhTitle ?? heading.textContent;
  if (enLead && zhLead) enLead.parentElement?.insertBefore(zhLead, enLead);
  if (enList && zhList) enList.parentElement?.insertBefore(zhList, enList);
}
