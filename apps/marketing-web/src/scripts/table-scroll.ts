/** Sets `tabindex="0"` only on `.mk-scroll` containers that actually overflow horizontally. */
const observers = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const el = entry.target as HTMLElement;
    const scrollable = el.scrollWidth > el.clientWidth + 1;
    if (scrollable) {
      el.setAttribute("tabindex", "0");
    } else {
      el.removeAttribute("tabindex");
    }
  }
});

for (const el of document.querySelectorAll<HTMLElement>(".mk-scroll")) {
  observers.observe(el);
}
