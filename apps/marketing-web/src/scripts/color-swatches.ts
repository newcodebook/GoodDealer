/** Fills each swatch with the token's computed value, so the page can never disagree with tokens.css. */
const styles = getComputedStyle(document.documentElement);
for (const swatch of document.querySelectorAll<HTMLElement>("[data-token]")) {
  const value = styles.getPropertyValue(swatch.dataset.token ?? "").trim().toUpperCase();
  const label = swatch.querySelector<HTMLElement>("[data-token-value]");
  if (value && label) label.textContent = value;
  const copy = swatch.querySelector<HTMLElement>("[data-copy]");
  if (value && copy) copy.dataset.copy = value;
}
