import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

// The mock design host renders all 12 Admin Web screens from typed mock data outside production.
const fixtureRoot = fileURLToPath(new URL("./visual-fixtures", import.meta.url));

export default defineConfig({
  root: fixtureRoot,
  base: "./",
  build: {
    outDir: fileURLToPath(new URL("./dist-visual", import.meta.url)),
    emptyOutDir: true,
  },
});
