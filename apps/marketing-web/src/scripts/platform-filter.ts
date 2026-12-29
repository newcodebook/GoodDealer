/** Role filter for the platform tiles: pressed state on the buttons, the result count announced politely. */
for (const root of document.querySelectorAll<HTMLElement>("[data-platform-filter]")) {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-role-filter]")];
  const tiles = [...root.querySelectorAll<HTMLElement>("[data-roles]")];
  const status = root.querySelector<HTMLElement>("[data-filter-status]");

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const role = button.dataset.roleFilter ?? "all";
      for (const candidate of buttons) candidate.setAttribute("aria-pressed", String(candidate === button));
      let shown = 0;
      for (const tile of tiles) {
        const matches = role === "all" || (tile.dataset.roles ?? "").split(" ").includes(role);
        tile.hidden = !matches;
        if (matches) shown += 1;
      }
      if (status) {
        status.textContent = (status.dataset.template ?? "")
          .replace("{n}", String(shown))
          .replace("{total}", String(tiles.length));
      }
    });
  }
}
