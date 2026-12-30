import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

const faviconPath = fileURLToPath(import.meta.resolve("@gooddealer/ui/assets/logo/favicon.svg"));
const faviconSource = readFileSync(faviconPath);

function gooddealerFaviconPlugin(base: string): Plugin[] {
  let refId = "";
  return [
    {
      name: "gooddealer-favicon-build",
      apply: "build",
      enforce: "post",
      buildStart() {
        refId = this.emitFile({ type: "asset", name: "favicon.svg", source: faviconSource });
      },
      generateBundle: {
        order: "post",
        handler(_, bundle) {
          const fileName = this.getFileName(refId);
          const htmlAsset = bundle["index.html"];
          if (!htmlAsset || htmlAsset.type !== "asset" || typeof htmlAsset.source !== "string") {
            throw new Error("gooddealer-favicon-build: emitted index.html asset is missing or non-string");
          }
          if (!/<\/head>/iu.test(htmlAsset.source)) {
            throw new Error("gooddealer-favicon-build: emitted index.html is missing </head>");
          }
          htmlAsset.source = htmlAsset.source.replace(
            /<\/head>/iu,
            (closingTag) => `    <link rel="icon" type="image/svg+xml" href="${base}${fileName}" />\n  ${closingTag}`,
          );
        },
      },
    },
    {
      name: "gooddealer-favicon-serve",
      apply: "serve",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const method = req.method ?? "";
          const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
          if ((method !== "GET" && method !== "HEAD") || pathname !== "/favicon.svg") {
            next();
            return;
          }
          res.setHeader("Content-Type", "image/svg+xml");
          res.statusCode = 200;
          if (method === "HEAD") res.end();
          else res.end(faviconSource);
        });
      },
      transformIndexHtml() {
        return [{ tag: "link", attrs: { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }, injectTo: "head" }];
      },
    },
  ];
}

// The mock design host renders every Account Web screen from typed mock data. It is a separate
// Vite root so its fixtures never enter the production bundle built by vite.config.ts.
const fixtureRoot = fileURLToPath(new URL("./visual-fixtures", import.meta.url));

export default defineConfig({
  root: fixtureRoot,
  base: "./",
  plugins: gooddealerFaviconPlugin("./"),
  build: {
    outDir: fileURLToPath(new URL("./dist-visual", import.meta.url)),
    emptyOutDir: true,
  },
});
