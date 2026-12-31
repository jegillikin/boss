/**
 * Scores a reviewed pricing sheet and suggests setting changes.
 *
 *   npm run pricing:score -- [data/pricing-results.csv]
 *
 * Reads "verdict" (ok | high | low) and "your_price" for each row.
 * Pass: at least 80% of reviewed rows marked ok.
 * Where your_price is filled in, the ratio your_price / suggested shows the
 * bias: overall it adjusts the market factor, per condition it adjusts that
 * condition's multiplier.
 */
import { readFileSync } from "node:fs";
import { parseCsv } from "../lib/csv.ts";
import { median } from "./formula.ts";
import { defaultPricingSettings } from "./settings.ts";
import { STORE_CONDITIONS, type StoreCondition } from "./types.ts";

const PASS_RATE = 0.8;
const MIN_ROWS_FOR_ADVICE = 5;

const path = process.argv[2] ?? "data/pricing-results.csv";
const rows = parseCsv(readFileSync(path, "utf8"));

type Reviewed = { condition: StoreCondition; verdict: "ok" | "high" | "low"; ratio: number | null };
const reviewed: Reviewed[] = [];
let skipped = 0;

for (const r of rows) {
  const verdict = (r.verdict ?? "").trim().toLowerCase();
  const suggested = Number(r.suggested);
  const yours = r.your_price ? Number(r.your_price.replace(/[$,]/g, "")) : NaN;
  const ratio = Number.isFinite(yours) && yours > 0 && suggested > 0 ? yours / suggested : null;
  // A row with only your_price counts: ok if within 10%, else high or low.
  let v = verdict as Reviewed["verdict"] | "";
  if (!v && ratio !== null) v = ratio > 1.1 ? "low" : ratio < 0.9 ? "high" : "ok";
  if (v !== "ok" && v !== "high" && v !== "low") {
    if (r.suggested) skipped++;
    continue;
  }
  reviewed.push({ condition: (r.condition || "good") as StoreCondition, verdict: v, ratio: v === "ok" && ratio === null ? 1 : ratio });
}

if (!reviewed.length) {
  console.log(`No reviewed rows in ${path}. Fill in "verdict" (ok, high or low) and, where it's off, "your_price".`);
  process.exit(1);
}

const count = (v: Reviewed["verdict"]) => reviewed.filter((r) => r.verdict === v).length;
const okRate = count("ok") / reviewed.length;
console.log(`Reviewed ${reviewed.length} rows (${skipped} with a suggestion still unreviewed).`);
console.log(`ok ${count("ok")}  ·  too high ${count("high")}  ·  too low ${count("low")}  ->  ${(okRate * 100).toFixed(1)}% ok`);
console.log(okRate >= PASS_RATE ? "RESULT: PASS" : "RESULT: NOT YET");

const s = defaultPricingSettings;
const ratios = reviewed.map((r) => r.ratio).filter((x): x is number => x !== null);
if (ratios.length >= MIN_ROWS_FOR_ADVICE) {
  const overall = median(ratios);
  console.log(`\nYour prices run at ${(overall * 100).toFixed(0)}% of the suggestions (median of ${ratios.length}).`);
  if (Math.abs(overall - 1) >= 0.05) console.log(`  -> try marketFactor ${(s.marketFactor * overall).toFixed(2)} (now ${s.marketFactor.toFixed(2)})`);
  console.log("\nBy condition, after that change:");
  for (const c of STORE_CONDITIONS) {
    const cr = reviewed.filter((r) => r.condition === c && r.ratio !== null).map((r) => r.ratio! / overall);
    if (cr.length < MIN_ROWS_FOR_ADVICE) {
      if (cr.length) console.log(`  ${c}: ${cr.length} rows, too few to adjust`);
      continue;
    }
    const m = median(cr);
    const advice = Math.abs(m - 1) >= 0.05 ? `try ${(s.conditionMultipliers[c] * m).toFixed(2)} (now ${s.conditionMultipliers[c].toFixed(2)})` : "keep";
    console.log(`  ${c}: ${cr.length} rows, median ${(m * 100).toFixed(0)}% -> ${advice}`);
  }
  console.log("\nEdit src/pricing/settings.ts, rerun npm run pricing, and review a fresh batch of books to confirm.");
} else {
  console.log(`\nAdd your_price on at least ${MIN_ROWS_FOR_ADVICE} rows for setting suggestions.`);
}
