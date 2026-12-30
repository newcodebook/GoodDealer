/**
 * Syncs `aria-expanded` on pricing feature-hint popover triggers and positions popovers beside
 * their trigger button in browsers without CSS Anchor Positioning (`position-area: block-end` + `anchor-scope`).
 */
const anchored = CSS.supports("position-area", "block-end") && CSS.supports("anchor-scope", "--hint");

function placeNearTrigger(trigger: HTMLElement, panel: HTMLElement) {
  const from = trigger.getBoundingClientRect();
  const maxWidth = Math.min(320, window.innerWidth - 32);
  panel.style.maxWidth = `${maxWidth}px`;
  const width = panel.offsetWidth || maxWidth;
  const left = Math.min(Math.max(16, from.left), window.innerWidth - width - 16);
  const below = from.bottom + 8;
  const height = panel.offsetHeight || 64;
  const top = below + height <= window.innerHeight - 16 ? below : Math.max(16, from.top - height - 8);
  panel.style.top = `${top}px`;
  panel.style.left = `${left}px`;
  panel.style.right = "auto";
  panel.style.bottom = "auto";
  panel.style.marginInline = "0";
}

for (const wrap of document.querySelectorAll<HTMLElement>("[data-hint-wrap]")) {
  const trigger = wrap.querySelector<HTMLButtonElement>("button[popovertarget]");
  const panel = wrap.querySelector<HTMLElement>("[popover]");
  if (!trigger || !panel) continue;

  const syncPosition = () => {
    if (!anchored && panel.matches(":popover-open")) placeNearTrigger(trigger, panel);
  };

  panel.addEventListener("toggle", (event) => {
    const open = (event as ToggleEvent).newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (open && !anchored) {
      placeNearTrigger(trigger, panel);
      window.addEventListener("scroll", syncPosition, { passive: true });
      window.addEventListener("resize", syncPosition, { passive: true });
    }
    if (!open) {
      window.removeEventListener("scroll", syncPosition);
      window.removeEventListener("resize", syncPosition);
    }
  });
}

export {};
