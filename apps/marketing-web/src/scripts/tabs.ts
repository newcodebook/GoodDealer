/** Automatic-activation tabs with a roving tabindex. The first tab and panel are correct in the markup. */
for (const root of document.querySelectorAll<HTMLElement>("[data-tabs]")) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].filter(
    (tab) => tab.closest("[data-tabs]") === root,
  );
  const panelOf = (tab: HTMLElement) => document.getElementById(tab.getAttribute("aria-controls") ?? "");

  const railItems = [...root.querySelectorAll<HTMLElement>("[data-rail-nav]")].filter(
    (item) => item.closest("[data-tabs]") === root,
  );
  const statusEl = root.querySelector<HTMLElement>("[data-perspective-status]");

  const select = (next: HTMLButtonElement, focus: boolean) => {
    for (const tab of tabs) {
      const selected = tab === next;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = panelOf(tab);
      if (panel) {
        panel.hidden = !selected;
        if (selected && railItems.length > 0) {
          const activeNav = panel.dataset.screenNav;
          for (const item of railItems) {
            if (item.dataset.railNav === activeNav) item.setAttribute("data-current", "");
            else item.removeAttribute("data-current");
          }
        }
      }
    }
    if (focus) next.focus();
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  if (statusEl) {
    const radios = [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter(
      (radio) => radio.closest("[data-tabs]") === root,
    );
    const syncStatus = () => {
      const checked = radios.find((radio) => radio.checked);
      if (!checked) return;
      const message = statusEl.getAttribute(`data-status-${checked.value}`);
      if (message) statusEl.textContent = message;
    };
    syncStatus();
    for (const radio of radios) {
      radio.addEventListener("change", syncStatus);
    }
  }

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => select(tab, false));
    tab.addEventListener("keydown", (event) => {
      const last = tabs.length - 1;
      const isVertical = tab.closest('[role="tablist"]')?.getAttribute("aria-orientation") === "vertical";
      const nextIndex = index === last ? 0 : index + 1;
      const prevIndex = index === 0 ? last : index - 1;
      const target = {
        ArrowRight: nextIndex,
        ArrowLeft: prevIndex,
        ...(isVertical ? { ArrowDown: nextIndex, ArrowUp: prevIndex } : {}),
        Home: 0,
        End: last,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      select(tabs[target]!, true);
    });
  }
}
