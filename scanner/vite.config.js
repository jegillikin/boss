import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";

// Phones only allow camera access over HTTPS.
// - Default (`npm run scanner`): self-signed certificate on the local network.
//   Android Chrome accepts it after a warning; recent iOS Safari often refuses it.
// - `npm run scanner:tunnel`: plain HTTP locally, with a Cloudflare tunnel in front
//   that supplies a real certificate. Works on iPhone and iPad.
const tunnel = process.env.SCANNER_TUNNEL === "1";

export default defineConfig({
  base: "./",
  plugins: tunnel ? [] : [basicSsl()],
  server: {
    port: 5173,
    // Vite refuses unknown Host headers; allow the tunnel's address.
    allowedHosts: tunnel ? [".trycloudflare.com"] : undefined,
  },
});
