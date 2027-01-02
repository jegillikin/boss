import { readFileSync } from "node:fs";

/** BOSS's version, from package.json (shown in the header and /api/health). */
export const VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version ?? "dev";
  } catch {
    return "dev";
  }
})();
