import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// `npm run web:dev` serves the app on :5174 and forwards /api and /photos to
// the BOSS server on :8000 (`npm run dev`).
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  define: { __BOSS_VERSION__: JSON.stringify(pkg.version) },
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    port: 5174,
    host: true,
    proxy: { "/api": "http://localhost:8000", "/photos": "http://localhost:8000" },
  },
});
