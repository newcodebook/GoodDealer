// Photographs the desktop application for the marketing site. The pictures are the production
// WorkspaceView over sample data (apps/desktop/visual-fixtures/showcase), never a drawing of it.
//
//   CHROME_PATH=/path/to/chrome node scripts/capture-marketing-product-shots.mjs [output directory]
//
// Run it after a change to the application's look or to the showcase data, review the images, and
// commit them. It is not a CI check: text rasterizes differently on each operating system.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const outputDirectory = resolve(process.argv[2] ?? join(root, "apps/marketing-web/src/assets/product"));
const chromePath = process.env.CHROME_PATH;
if (!chromePath) throw new Error("Set CHROME_PATH to a Chrome or Chromium executable");

const locales = { en: "en-US", zh: "zh-CN" };
/**
 * `window` is the window in CSS pixels. `region` cuts the picture out of it: from the top left corner of
 * one element, or from the height of `top` when it is given, down to just below `until` and across to the
 * right edge of the column or line `across`; `pad` adds the space around a part that has no edge of its own. The `-phone` pictures exist
 * because a whole desktop window scaled to a phone is unreadable: tables are cut to their first columns,
 * and dialogs are laid out in a narrow window, where they reflow by themselves.
 * `marks` are the parts the page points at. Their boxes go to marks.json in picture coordinates, so a new
 * photograph moves the highlights with it.
 */
const desktop = [1280, 800];
/** The website's page slug and the application's name for the same platform. Dynadot cannot be connected yet. */
const connectablePlatforms = {
  cloudflare: "cloudflare", spaceship: "spaceship", afternic: "afternic", atom: "atom", namecheap: "namecheap",
  godaddy: "godaddy", sedo: "sedo", "alibaba-cloud": "aliyun", porkbun: "porkbun", ename: "ename", "22-cn": "22cn",
};
const shots = [
  { name: "library", scene: "library", window: desktop },
  { name: "library-phone", scene: "library", window: desktop, region: { from: ".asset-library", until: "tbody tr:nth-child(6)", across: "th:nth-child(4)" } },
  { name: "selection", scene: "selection", window: desktop },
  { name: "selection-phone", scene: "selection", window: desktop, region: { from: ".asset-library", until: "tbody tr:nth-child(8)", across: "th:nth-child(4)" } },
  { name: "sales", scene: "sales", window: desktop },
  { name: "sales-phone", scene: "sales", window: [760, 800], region: { from: ".sales-desk table", until: "tbody tr:nth-child(7)", across: "th:nth-child(3)" } },
  { name: "renewals", scene: "renewals", window: [760, 800], region: { from: ".renewal-desk table", until: "tbody tr:last-child" } },
  { name: "renewals-phone", scene: "renewals", window: [760, 800], region: { from: ".renewal-desk table", until: "tbody tr:last-child", across: "th:nth-child(2)" } },
  { name: "listings", scene: "detail", window: desktop, region: { from: ".domain-detail .gd-panel:has(td .gd-badge)" } },
  { name: "listings-phone", scene: "detail", window: desktop, region: { from: ".domain-detail .gd-panel:has(td .gd-badge)", across: ".domain-detail .gd-panel:has(td .gd-badge) th:nth-child(3)" } },
  {
    name: "reprice", scene: "reprice", window: desktop, region: { from: ".gd-dialog" },
    marks: { current: "table tr > :nth-child(2)", next: "table tr > :nth-child(3)", confirm: ".gd-btn--primary" },
  },
  { name: "reprice-phone", scene: "reprice", window: [440, 700], region: { from: ".gd-dialog" } },
  { name: "dns", scene: "dns", window: desktop, region: { from: ".gd-dialog", until: ".switch-dns-diff" } },
  { name: "dns-phone", scene: "dns", window: [468, 700], region: { from: ".gd-dialog", until: ".switch-dns-diff" } },
  { name: "dns-plan", scene: "dns", window: desktop, region: { from: ".gd-dialog" } },
  { name: "dns-plan-phone", scene: "dns", window: [468, 900], region: { from: ".gd-dialog" } },
  { name: "confirm", scene: "dns", window: [480, 900], region: { from: ".gd-dialog", top: ".switch-dns-ack" } },
  { name: "history", scene: "history", window: desktop, region: { from: ".history-detail", until: ".history-diff" } },
  { name: "connect", scene: "connect", platform: "afternic", window: desktop, region: { from: ".gd-dialog" } },
  { name: "connect-phone", scene: "connect", platform: "afternic", window: [440, 900], region: { from: ".gd-dialog" } },
  { name: "registrars", scene: "library", window: desktop, region: { from: ".asset-library table", until: "tbody tr:nth-child(12)", across: "th:nth-child(5)" } },
  { name: "registrars-phone", scene: "library", window: desktop, region: { from: ".asset-library table", until: "tbody tr:nth-child(12)", across: "th:nth-child(4)" } },
  { name: "batch", scene: "batch", window: desktop, region: { from: ".wf-workbench-grid > .gd-panel" } },
  // The steps of the first two domains: the box they stand in is headed by the Host's internal plan name.
  { name: "batch-plan", scene: "batch-plan", window: [1280, 1500], region: { from: ".wf-workbench-step", until: ".wf-workbench-step:nth-child(7)", pad: 12 } },
  { name: "batch-progress", scene: "batch-progress", window: [1280, 1100], region: { from: ".wf-drawer-step", until: ".wf-drawer-step:nth-child(8)", pad: 12 } },
  { name: "batch-dns", scene: "batch-dns", window: desktop, region: { from: ".wf-workbench-grid > .gd-panel" } },
  { name: "devices", scene: "devices", window: [760, 800], region: { from: ".settings-stack > .gd-panel", until: ".settings-device-directory", pad: 0 } },
  { name: "devices-phone", scene: "devices", window: [760, 800], region: { from: ".settings-device-directory", across: ".settings-device-row > div", pad: 14 } },
  { name: "handoff", scene: "devices", window: [760, 1200], region: { from: ".settings-handoff", top: ".settings-handoff h3", until: ".settings-handoff .gd-btn:nth-of-type(2)", across: ".settings-handoff [role=status]", pad: 11 } },
  { name: "backup", scene: "backup", window: [760, 700], region: { from: ".portable-backup", until: ".portable-backup .gd-t-meta" } },
  { name: "backup-phone", scene: "backup", window: [760, 700], region: { from: ".portable-backup-actions", until: ".portable-backup-actions", across: ".portable-backup-actions > :last-child", pad: 14 } },
  // What each platform asks for, without the notes above it, which are written for someone mid-setup.
  ...Object.entries(connectablePlatforms).map(([slug, platform]) => ({
    name: `connect-${slug}`, scene: "connect", platform, window: [480, 1300],
    region: { from: ".conn-prep", top: ".conn-prep-block", until: ".conn-prep-trust", pad: 16 },
  })),
];

async function withServer(run) {
  // Vite is the desktop package's dependency, so it is resolved from there.
  const vite = createRequire(join(root, "apps/desktop/package.json")).resolve("vite");
  const { createServer } = await import(pathToFileURL(vite));
  const server = await createServer({
    configFile: join(root, "apps/desktop/vite.visual.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
  });
  try {
    await server.listen();
    await run(`http://127.0.0.1:${server.httpServer.address().port}/`);
  } finally {
    await server.close();
  }
}

/** A minimal DevTools client: one browser, one flattened session per page. */
async function withBrowser(run) {
  const profile = mkdtempSync(join(tmpdir(), "gooddealer-shots-"));
  const browser = spawn(chromePath, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--hide-scrollbars", "--no-first-run", "--force-color-profile=srgb", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const endpoint = await new Promise((accept, reject) => {
      let log = "";
      browser.once("exit", (code) => reject(new Error(`Chrome exited with ${code}\n${log}`)));
      browser.stderr.on("data", (chunk) => {
        log += chunk;
        const found = /DevTools listening on (ws:\S+)/u.exec(log)?.[1];
        if (found) accept(found);
      });
    });
    const socket = new WebSocket(endpoint);
    await new Promise((accept, reject) => {
      socket.addEventListener("open", accept, { once: true });
      socket.addEventListener("error", () => reject(new Error("Chrome refused the DevTools connection")), { once: true });
    });
    let serial = 0;
    const waiting = new Map();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      const entry = waiting.get(message.id);
      if (entry === undefined) return;
      waiting.delete(message.id);
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
      else entry.accept(message.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((accept, reject) => {
      serial += 1;
      waiting.set(serial, { accept, reject, method });
      socket.send(JSON.stringify({ id: serial, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    await run(send);
    socket.close();
  } finally {
    const exited = new Promise((accept) => browser.once("exit", accept));
    if (browser.kill()) await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

const marks = {};

async function capture(send, address, shot, suffix, locale) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
  const [width, height] = shot.window;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false }, sessionId);
  // A still picture of a settled screen: entrance animations and caret blinking are not part of it.
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await send("Emulation.setTimezoneOverride", { timezoneId: "UTC" }, sessionId);
  await send("Page.navigate", { url: `${address}showcase.html?locale=${locale}&scene=${shot.scene}${shot.platform ? `&platform=${shot.platform}` : ""}` }, sessionId);
  const deadline = Date.now() + 20_000;
  for (;;) {
    const state = await evaluate("document.documentElement.dataset.showcase ?? ''");
    if (state === "ready") break;
    if (state !== "" || Date.now() > deadline) throw new Error(`${shot.name}-${suffix}: ${state || "the showcase scene timed out"}`);
    await new Promise((accept) => setTimeout(accept, 100));
  }
  await evaluate("document.activeElement?.blur(); new Promise((done) => setTimeout(done, 400))");
  const region = shot.region ?? { from: "html" };
  const clip = await evaluate(`((region) => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const from = box(region.from), pad = region.pad ?? 0;
    // Half the padding above: the full amount would reach into whatever stands before this part.
    const top = (region.top === undefined ? from.top : box(region.top).top) - pad / 2;
    const bottom = region.until === undefined ? from.bottom : box(region.until).bottom + (region.pad ?? (region.across === undefined ? 10 : 0));
    const right = (region.across === undefined ? from.right : box(region.across).right) + pad;
    // A table wider than its scroll area would be photographed with its last column cut through.
    if (region.across !== undefined && !document.elementFromPoint(right - pad - 2, bottom - pad - 4)?.closest(region.from)) return null;
    return { x: from.x - pad, y: top, width: Math.round(right - from.x + pad), height: Math.round(bottom - top) };
  })(${JSON.stringify(region)})`);
  if (clip === null) throw new Error(`${shot.name}-${suffix}: the window is too narrow to show the last column whole`);
  for (const [mark, selector] of Object.entries(shot.marks ?? {})) {
    const box = await evaluate(`((selector, origin) => {
      const boxes = [...document.querySelectorAll(selector)].map((element) => {
        // Table cells touch each other, so a cell is measured by its text; a control by its own edge.
        if (element.matches("button")) return element.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(element);
        return text.getBoundingClientRect();
      });
      if (boxes.length === 0) return null;
      const left = Math.min(...boxes.map((box) => box.left)), top = Math.min(...boxes.map((box) => box.top));
      const right = Math.max(...boxes.map((box) => box.right)), bottom = Math.max(...boxes.map((box) => box.bottom));
      return [left - origin.x, top - origin.y, right - left, bottom - top].map(Math.round);
    })(${JSON.stringify(`${region.from} ${selector}`)}, ${JSON.stringify(clip)})`);
    if (box === null) throw new Error(`${shot.name}-${suffix}: nothing matches the mark ${mark}`);
    (marks[`${shot.name}-${suffix}`] ??= {})[mark] = box;
  }
  const { data } = await send("Page.captureScreenshot", { format: "webp", quality: 86, clip: { ...clip, scale: 1 } }, sessionId);
  await send("Target.closeTarget", { targetId });
  const bytes = Buffer.from(data, "base64");
  writeFileSync(join(outputDirectory, `${shot.name}-${suffix}.webp`), bytes);
  return `${shot.name}-${suffix}.webp ${Math.round(clip.width * 2)}x${Math.round(clip.height * 2)} ${Math.round(bytes.length / 1024)} KB`;
}

/** With several windows starting at once one of them occasionally never loads; a second attempt alone settles it. */
async function photograph(...picture) {
  try {
    return await capture(...picture);
  } catch (error) {
    if (!String(error).includes("timed out")) throw error;
    console.error(`${error.message}; trying once more`);
    return capture(...picture);
  }
}

mkdirSync(outputDirectory, { recursive: true });
await withServer((address) => withBrowser(async (send) => {
  for (const [suffix, locale] of Object.entries(locales)) {
    // A few windows at a time: each one starts the whole application.
    for (let next = 0; next < shots.length; next += 8) {
      for (const line of await Promise.all(shots.slice(next, next + 8).map((shot) => photograph(send, address, shot, suffix, locale)))) console.log(line);
    }
  }
}));
writeFileSync(join(outputDirectory, "marks.json"), `${JSON.stringify(marks, null, 2)}\n`);
