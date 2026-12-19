import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";

// Phones only allow camera access over HTTPS, so the dev server uses a
// self-signed certificate. Accept the browser warning once on each device.
export default defineConfig({
  plugins: [basicSsl()],
  server: { port: 5173 },
});
