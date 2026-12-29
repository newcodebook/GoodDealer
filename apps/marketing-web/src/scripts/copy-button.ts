/** Copies `data-copy` (or the page URL plus `data-copy-hash`) and reports the outcome politely. */
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy], [data-copy-hash]")) {
  const wrap = button.closest(".copy-wrap");
  const status = wrap?.querySelector<HTMLElement>("[data-copy-status]") ?? null;
  const labelEl = button.querySelector<HTMLElement>("[data-copy-label]");
  const label = labelEl?.textContent ?? "";
  let reset = 0;

  button.addEventListener("click", async () => {
    const hash = button.dataset.copyHash;
    const text = hash ? `${location.origin}${location.pathname}#${hash}` : (button.dataset.copy ?? "");
    let done = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard access can be refused by policy or an insecure context.
      done = false;
    }
    const outcome = (done ? button.dataset.doneLabel : button.dataset.failedLabel) ?? label;
    button.dataset.state = done ? "done" : "failed";
    if (labelEl) labelEl.textContent = outcome;
    if (status) {
      status.textContent = "";
      window.requestAnimationFrame(() => {
        status.textContent = outcome;
      });
    }
    window.clearTimeout(reset);
    reset = window.setTimeout(() => {
      delete button.dataset.state;
      if (labelEl) labelEl.textContent = label;
      if (status) status.textContent = "";
    }, 2400);
  });
}
