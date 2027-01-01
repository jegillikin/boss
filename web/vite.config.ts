import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `npm run web:dev` serves the app on :5174 and forwards /api and /photos to
// the BOSS server on :8000 (`npm run dev`).
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    port: 5174,
    host: true,
    proxy: { "/api": "http://localhost:8000", "/photos": "http://localhost:8000" },
  },
});
