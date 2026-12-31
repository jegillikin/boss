/**
 * Phase 0 pricing test.
 *
 *   npm run pricing -- [input.csv] [output.csv]
 *
 * Input columns: isbn, condition (new|fine|very_good|good|fair|poor), my_price (dollars, optional)
 * Writes a review sheet: one row per ISBN with metadata, offers and the suggested
 * price, plus empty "verdict" (ok | high | low) and "your_price" columns to fill in.
 * Then run `npm run pricing:score` on the filled-in sheet.
 * If my_price is given, the old within-20% comparison is also printed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseCsv, toCsv } from "../lib/csv.ts";
import { hasEnv } from "../lib/http.ts";
import { parseIsbn } from "../lib/isbn.ts";
import { formatFromBinding, suggestPrice } from "./formula.ts";
import { defaultPricingSettings } from "./settings.ts";
import { amazonOffers } from "./sources/amazon.ts";
import { ebayOffers } from "./sources/ebay.ts";
import { isbndbLookup } from "./sources/isbndb.ts";
import { STORE_CONDITIONS, type Offer, type StoreCondition } from "./types.ts";

const TOLERANCE = 0.2;
const PASS_RATE = 0.8;

const [inputPath = "data/sample-isbns.csv", outputPath = "data/pricing-results.csv"] = process.argv.slice(2);

const useIsbndb = hasEnv("ISBNDB_API_KEY");
const useEbay = hasEnv("EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET");
const useAmazon = hasEnv("AMAZON_LWA_CLIENT_ID", "AMAZON_LWA_CLIENT_SECRET", "AMAZON_REFRESH_TOKEN");

if (!useEbay && !useAmazon) {
  console.error("No price source configured. Add eBay and/or Amazon keys to .env (see .env.example).");
  process.exit(1);
}
console.log(`Sources: ${[useIsbndb && "ISBNdb (metadata)", useEbay && "eBay", useAmazon && "Amazon"].filter(Boolean).join(", ")}`);

const rows = parseCsv(readFileSync(inputPath, "utf8"));
const out: Record<string, unknown>[] = [];
const dollars = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));

for (const [i, row] of rows.entries()) {
  const ids = parseIsbn(row.isbn ?? "");
  const condition = (row.condition || "good").toLowerCase() as StoreCondition;
  const myPriceCents = row.my_price ? Math.round(Number(row.my_price) * 100) : null;
  const record: Record<string, unknown> = { isbn: row.isbn, condition, my_price: dollars(myPriceCents) };
  process.stdout.write(`[${i + 1}/${rows.length}] ${row.isbn} ... `);

  if (!ids) {
    const digits = (row.isbn ?? "").replace(/[^0-9Xx]/g, "");
    const why = digits.length === 13 || digits.length === 10 ? "check digit wrong (typo, or a misprinted ISBN)" : `${digits.length} digits`;
    out.push({ ...record, error: `invalid ISBN: ${why}` });
    console.log(`invalid ISBN: ${why}`);
    continue;
  }
  if (!STORE_CONDITIONS.includes(condition)) {
    out.push({ ...record, error: `unknown condition "${condition}"` });
    console.log("unknown condition");
    continue;
  }

  const errors: string[] = [];
  let binding: string | null = null;
  if (useIsbndb) {
    try {
      const meta = await isbndbLookup(ids.isbn13);
      binding = meta?.binding ?? null;
      if (!meta) errors.push("isbndb: no record");
      Object.assign(record, {
        title: meta?.title ?? "",
        authors: meta?.authors.join("; ") ?? "",
        list_price: dollars(meta?.listPriceCents),
      });
    } catch (e) {
      errors.push(`isbndb: ${(e as Error).message}`);
    }
  }

  const offers: Offer[] = [];
  if (useEbay) {
    try {
      offers.push(...(await ebayOffers(ids.isbn13)));
    } catch (e) {
      errors.push(`ebay: ${(e as Error).message}`);
    }
  }
  if (useAmazon && ids.isbn10) {
    try {
      offers.push(...(await amazonOffers(ids.isbn10, condition === "new")));
    } catch (e) {
      errors.push(`amazon: ${(e as Error).message}`);
    }
  }

  const format = formatFromBinding(binding);
  record.format = format ?? "";
  record.binding = binding ?? "";
  const s = suggestPrice(offers, condition, defaultPricingSettings, format);
  const diff = s.suggestedCents !== null && myPriceCents ? (s.suggestedCents - myPriceCents) / myPriceCents : null;
  Object.assign(record, {
    amazon_offers: offers.filter((o) => o.source === "amazon").length,
    ebay_offers: offers.filter((o) => o.source === "ebay").length,
    basis: s.basis,
    offer_low: dollars(s.lowCents),
    offer_high: dollars(s.highCents),
    suggested: dollars(s.suggestedCents),
    diff_pct: diff === null ? "" : (diff * 100).toFixed(1),
    within_20pct: diff === null ? "" : Math.abs(diff) <= TOLERANCE ? "yes" : "no",
    flags: s.flags.join(" "),
    error: errors.join(" | "),
  });
  out.push(record);
  const tag = s.flags.includes("at_format_floor") ? `, ${format} minimum` : s.basis === "format_floor" ? `, no offers: ${format} minimum` : "";
  console.log(s.suggestedCents === null ? "no offers" : `$${dollars(s.suggestedCents)} (${offers.length} offers${tag})${record.title ? `  ${String(record.title).slice(0, 50)}` : ""}`);
  for (const err of errors) console.log(`    ERROR ${err}`);
}

const columns = ["isbn", "title", "authors", "format", "binding", "condition", "suggested", "verdict", "your_price", "list_price", "my_price", "diff_pct", "within_20pct", "offer_low", "offer_high", "basis", "amazon_offers", "ebay_offers", "flags", "error"];
writeFileSync(outputPath, toCsv(columns, out));

const compared = out.filter((r) => r.within_20pct === "yes" || r.within_20pct === "no");
const within = compared.filter((r) => r.within_20pct === "yes").length;
const rate = compared.length ? within / compared.length : 0;
console.log(`\nWrote ${outputPath}`);
console.log(`Rows: ${out.length}.${compared.length ? ` Compared with my_price: ${compared.length}. Within 20%: ${within} (${(rate * 100).toFixed(1)}%).` : ""}`);
const flagged = (f: string) => out.filter((r) => String(r.flags ?? "").split(" ").includes(f)).length;
console.log(`At format minimum: ${flagged("at_format_floor")}. No offers: ${flagged("no_offers")}. Few offers (median used): ${out.filter((r) => r.basis === "median").length}. Format unknown: ${flagged("format_unknown")}.`);
if (compared.length) console.log(rate >= PASS_RATE ? "my_price comparison: PASS" : "my_price comparison: NOT YET");
console.log(`\nNext: open ${outputPath}, fill in "verdict" (ok, high or low) for each row and "your_price" where it's off,`);
console.log(`then run: npm run pricing:score -- ${outputPath}`);
