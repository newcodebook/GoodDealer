// @ts-check
import { readFileSync } from "node:fs";
import { defineConfig } from "astro/config";

const releaseSurface = JSON.parse(
  readFileSync(new URL("./src/release-surface.json", import.meta.url), "utf8"),
);

// Static marketing site: every page is prerendered HTML and the only client JS is progressive
// enhancement in src/scripts. There is no server output and no framework island.
export default defineConfig({
  site: releaseSurface.publicOrigin,
  output: "static",
  scopedStyleStrategy: "class",
  build: {
    // `pricing.astro` emits `pricing.html` and `zh/index.astro` emits `zh/index.html`, so the host
    // serves `/pricing` and `/zh/` directly and canonical URLs never depend on a redirect.
    format: "preserve",
    // Keep every stylesheet external so Cloudflare Pages serves a strict 'unsafe-inline'-free CSP.
    inlineStylesheets: "never",
  },
  vite: {
    build: {
      // Keep imported logos and the favicon as emitted local assets (no data URLs).
      assetsInlineLimit: 0,
      // Collapse per-component stylesheets into one immutable hashed CSS bundle across all pages.
      cssCodeSplit: false,
    },
  },
});
