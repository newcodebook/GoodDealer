import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

import { parseAdminWebEnvironment } from "./src/app/admin-environment.ts";

// Production build of the staff boundary app. The mock operator console lives strictly in
// visual-fixtures and is built only by vite.visual.config.ts.
const environment = parseAdminWebEnvironment(process.env.GOODDEALER_ADMIN_WEB_ENVIRONMENT ?? "development");

export default defineConfig({
  base: "/",
  publicDir: false,
  define: {
    __GOODDEALER_ADMIN_WEB_ENVIRONMENT__: JSON.stringify(environment),
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    // Keep assets external so CSP can stay strict ('self').
    assetsInlineLimit: 0,
    rollupOptions: {
      input: fileURLToPath(new URL("./index.html", import.meta.url)),
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.id?.includes("lucide-react")) return;
        warn(warning);
      },
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/react/") || id.includes("/node_modules/react-dom/")) return "react";
        },
      },
    },
  },
});
