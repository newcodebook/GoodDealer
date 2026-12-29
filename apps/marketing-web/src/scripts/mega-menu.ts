/**
 * Mega menus are native `popover="auto"` panels opened by `popovertarget`, so Escape, light dismiss and
 * focus return come from the platform. This adds what the platform does not: the expanded state for
 * assistive technology, hover preview for mice, and closing when keyboard focus leaves the menu.
 */
const canHover = window.matchMedia("(hover: hover) and (pointer: fine)");
const anchored = CSS.supports("position-area", "block-end");

/** Browsers without anchor positioning would centre the panel in the viewport. */
function placeBelow(trigger: HTMLElement, panel: HTMLElement) {
  const from = trigger.getBoundingClientRect();
  const desired = panel.classList.contains("end-align") ? from.right - panel.offsetWidth : from.left;
  const left = Math.min(Math.max(8, desired), window.innerWidth - panel.offsetWidth - 8);
  panel.style.top = `${from.bottom}px`;
  panel.style.left = `${left}px`;
  panel.style.right = "auto";
  panel.style.marginInline = "0";
}

for (const item of document.querySelectorAll<HTMLElement>("[data-mega]")) {
  const trigger = item.querySelector<HTMLButtonElement>("button[popovertarget]");
  const panel = item.querySelector<HTMLElement>("[popover]");
  if (!trigger || !panel || typeof panel.showPopover !== "function") continue;

  let previewing = false;
  let closing = 0;
  const syncPosition = () => {
    if (!anchored && panel.matches(":popover-open")) placeBelow(trigger, panel);
  };

  panel.addEventListener("toggle", (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (open && !anchored) {
      placeBelow(trigger, panel);
      window.addEventListener("scroll", syncPosition, { passive: true });
      window.addEventListener("resize", syncPosition, { passive: true });
    }
    if (!open) {
      previewing = false;
      window.removeEventListener("scroll", syncPosition);
      window.removeEventListener("resize", syncPosition);
    }
  });

  item.addEventListener("pointerenter", (event) => {
    window.clearTimeout(closing);
    if (!canHover.matches || event.pointerType === "touch" || panel.matches(":popover-open")) return;
    previewing = true;
    panel.showPopover({ source: trigger });
  });
  item.addEventListener("pointerleave", () => {
    if (!previewing || item.contains(document.activeElement)) return;
    closing = window.setTimeout(() => {
      if (!item.contains(document.activeElement)) panel.hidePopover();
    }, 120);
  });
  trigger.addEventListener("click", (event) => {
    if (!previewing) return;
    // The pointer already opened it; a click pins it instead of toggling it shut.
    previewing = false;
    event.preventDefault();
  });
  item.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (next instanceof Node && !item.contains(next) && panel.matches(":popover-open")) panel.hidePopover();
  });
}

const siteHeader = document.querySelector<HTMLElement>("[data-site-header]");
if (siteHeader) {
  const syncHeader = () => {
    if (window.scrollY > 20) siteHeader.dataset.scrolled = "true";
    else delete siteHeader.dataset.scrolled;
  };
  syncHeader();
  window.addEventListener("scroll", syncHeader, { passive: true });
}

export {};
