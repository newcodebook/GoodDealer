/** Opens the native modal drawer. Escape, focus trapping and focus return are the dialog's own. */
const drawer = document.querySelector<HTMLDialogElement>("#site-drawer");

if (drawer) {
  const openers = [...document.querySelectorAll<HTMLButtonElement>("[data-drawer-open]")];
  const syncExpanded = (open: boolean) => {
    for (const opener of openers) opener.setAttribute("aria-expanded", String(open));
  };
  for (const opener of openers) {
    opener.addEventListener("click", () => {
      if (drawer.open) return;
      drawer.showModal();
      document.documentElement.dataset.drawer = "open";
      syncExpanded(true);
    });
  }
  drawer.addEventListener("close", () => {
    delete document.documentElement.dataset.drawer;
    syncExpanded(false);
  });
  drawer.addEventListener("click", (event) => {
    // The dialog has no padding, so only a backdrop click targets the element itself.
    if (event.target === drawer) drawer.close();
  });
  for (const closer of drawer.querySelectorAll("[data-drawer-close], a")) {
    closer.addEventListener("click", () => drawer.close());
  }
  for (const trigger of drawer.querySelectorAll<HTMLButtonElement>("[data-disclosure]")) {
    const panel = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
    if (!panel) continue;
    // Collapsed from script only: without it every link in the drawer stays reachable.
    panel.hidden = trigger.getAttribute("aria-expanded") !== "true";
    trigger.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      trigger.setAttribute("aria-expanded", String(!panel.hidden));
    });
  }
  // The burger disappears on wide screens, so an open drawer must not outlive it.
  window.matchMedia("(min-width: 1081px)").addEventListener("change", (event) => {
    if (event.matches && drawer.open) drawer.close();
  });
}
