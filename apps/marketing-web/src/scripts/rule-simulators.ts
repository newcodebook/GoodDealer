/**
 * Client-side state machines for interactive rule simulators (zero DOM sinks, local state only).
 * Both widgets remain intelligible without JavaScript; this layer enables live receipts and validation.
 */
for (const root of document.querySelectorAll<HTMLElement>("[data-risk-sim]")) {
  const radios = [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  const ack = root.querySelector<HTMLInputElement>("[data-risk-ack]");
  const receipt = root.querySelector<HTMLOutputElement>("[data-risk-receipt]");
  const reset = root.querySelector<HTMLButtonElement>("[data-sim-reset]");
  const highApply = root.querySelector<HTMLButtonElement>('[data-pane="high"] [data-sim-action="apply"]');
  const prefix = root.dataset.receiptPrefix ?? "";

  const clearReceipt = () => {
    if (receipt) {
      receipt.textContent = "";
      receipt.hidden = true;
    }
    if (reset) reset.hidden = true;
  };

  const syncHigh = () => {
    if (highApply && ack) highApply.disabled = !ack.checked;
  };

  syncHigh();
  ack?.addEventListener("change", () => {
    syncHigh();
    clearReceipt();
  });

  for (const radio of radios) {
    radio.addEventListener("change", clearReceipt);
  }

  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-sim-action]")) {
    button.addEventListener("click", () => {
      if (button.disabled) return;
      const msg = button.dataset.receipt ?? "";
      if (receipt) {
        receipt.textContent = prefix ? `${prefix} ${msg}` : msg;
        receipt.hidden = false;
      }
      if (reset) reset.hidden = false;
    });
  }

  reset?.addEventListener("click", () => {
    if (ack) ack.checked = false;
    syncHigh();
    clearReceipt();
  });
}

for (const root of document.querySelectorAll<HTMLElement>("[data-price-sim]")) {
  const input = root.querySelector<HTMLInputElement>("[data-price-input]");
  const output = root.querySelector<HTMLOutputElement>("[data-price-output]");
  const currencyLabel = root.querySelector<HTMLElement>("[data-active-currency]");
  const currencyButtons = [...root.querySelectorAll<HTMLButtonElement>("[data-currency-btn]")];
  const venueCards = [...root.querySelectorAll<HTMLElement>("[data-venue-card]")];

  const msgValid = root.dataset.msgValid ?? "";
  const msgWhole = root.dataset.msgWhole ?? "";
  const msgMin = root.dataset.msgMin ?? "";
  const msgInvalid = root.dataset.msgInvalid ?? "";
  const labelRejected = root.dataset.labelRejected ?? "";
  const labelAccepted = root.dataset.labelAccepted ?? "";
  const labelOther = root.dataset.labelOther ?? "";

  let activeCurrency = root.dataset.currency ?? "USD";
  const rememberedAmounts = new Map<string, string>();
  for (const btn of currencyButtons) {
    const code = btn.dataset.currencyBtn;
    const def = btn.dataset.defaultAmount;
    if (code && def) rememberedAmounts.set(code, def);
  }

  const update = () => {
    if (!input || !output) return;
    const raw = input.value.trim();
    rememberedAmounts.set(activeCurrency, input.value);
    const validFormat = /^\d+(?:\.\d{1,2})?$/u.test(raw);
    const value = validFormat ? Number(raw) : Number.NaN;
    const isWhole = Number.isFinite(value) && Number.isInteger(value);

    let rejectedWhole = false;
    let rejectedMin = false;

    for (const card of venueCards) {
      const id = card.dataset.venueCard ?? "";
      const venueCurrency = card.dataset.venueCurrency ?? "";
      const step = card.dataset.venueStep ?? "whole";
      const parsedMin = Number(card.dataset.venueMin ?? "1");
      const min = Number.isFinite(parsedMin) && parsedMin > 0 ? parsedMin : Number.NaN;
      const meetsMin = Number.isFinite(min) && Number.isFinite(value) && value >= min;
      const fallback = card.dataset.venueDefault ?? "";
      const amountEl = card.querySelector<HTMLElement>(`[data-venue="${id}"]`);
      const stateEl = card.querySelector<HTMLElement>(`[data-venue-state="${id}"]`);

      if (venueCurrency !== activeCurrency) {
        card.dataset.state = "inactive";
        if (amountEl) amountEl.textContent = fallback;
        if (stateEl) stateEl.textContent = labelOther;
        continue;
      }

      if (!validFormat) {
        card.dataset.state = "rejected";
        if (amountEl) amountEl.textContent = "—";
        if (stateEl) stateEl.textContent = labelRejected;
        continue;
      }

      if (!meetsMin) {
        rejectedMin = true;
        card.dataset.state = "rejected";
        if (amountEl) amountEl.textContent = labelRejected;
        if (stateEl) stateEl.textContent = `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} < ${Number.isFinite(min) ? min : "min"}`;
        continue;
      }

      if (step === "whole" && !isWhole) {
        rejectedWhole = true;
        card.dataset.state = "rejected";
        if (amountEl) amountEl.textContent = labelRejected;
        if (stateEl) stateEl.textContent = raw;
        continue;
      }

      card.dataset.state = "accepted";
      if (amountEl) {
        amountEl.textContent =
          step === "whole"
            ? value.toLocaleString("en-US", { maximumFractionDigits: 0 })
            : value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      if (stateEl) stateEl.textContent = labelAccepted;
    }

    if (!validFormat) {
      output.textContent = msgInvalid;
      output.dataset.tone = "danger";
    } else if (rejectedMin) {
      output.textContent = msgMin;
      output.dataset.tone = "danger";
    } else if (rejectedWhole) {
      output.textContent = msgWhole;
      output.dataset.tone = "danger";
    } else {
      output.textContent = msgValid;
      output.dataset.tone = "success";
    }
  };

  for (const btn of currencyButtons) {
    btn.addEventListener("click", () => {
      const next = btn.dataset.currencyBtn;
      if (!next || next === activeCurrency) return;
      activeCurrency = next;
      root.dataset.currency = next;
      for (const other of currencyButtons) {
        other.setAttribute("aria-pressed", String(other === btn));
      }
      if (currencyLabel) currencyLabel.textContent = next;
      if (input) {
        input.value = rememberedAmounts.get(next) ?? btn.dataset.defaultAmount ?? "";
        input.placeholder = btn.dataset.placeholder ?? "";
      }
      update();
    });
  }

  input?.addEventListener("input", update);
  update();
}
