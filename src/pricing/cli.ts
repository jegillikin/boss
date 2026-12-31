/**
 * Phase 0 pricing test.
 *
 *   npm run pricing -- [input.csv] [output.csv]
 *
 * Input columns: isbn, condition (new|fine|very_good|good|fair|poor), my_price (dollars, optional)
 * Writes one row per ISBN with metadata, offer counts, the suggested price and
 * its difference from my_price, then prints the pass rate.
 * Pass: suggestion within 20% of my_price for at least 80% of rows that have both.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseCsv, toCsv } from "../lib/csv.ts";
import { hasEnv } from "../lib/http.ts";
import { parseIsbn } from "../lib/isbn.ts";
import { suggestPrice } from "./formula.ts";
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
    out.push({ ...record, error: "invalid ISBN" });
    console.log("invalid ISBN");
    continue;
  }
  if (!STORE_CONDITIONS.includes(condition)) {
    out.push({ ...record, error: `unknown condition "${condition}"` });
    console.log("unknown condition");
    continue;
  }

  const errors: string[] = [];
  if (useIsbndb) {
    try {
      const meta = await isbndbLookup(ids.isbn13);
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

  const s = suggestPrice(offers, condition, defaultPricingSettings);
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
  console.log(s.suggestedCents === null ? "no offers" : `$${dollars(s.suggestedCents)} (${offers.length} offers)`);
  for (const err of errors) console.log(`    ERROR ${err}`);
}

const columns = ["isbn", "title", "authors", "condition", "list_price", "my_price", "suggested", "diff_pct", "within_20pct", "offer_low", "offer_high", "basis", "amazon_offers", "ebay_offers", "flags", "error"];
writeFileSync(outputPath, toCsv(columns, out));

const compared = out.filter((r) => r.within_20pct === "yes" || r.within_20pct === "no");
const within = compared.filter((r) => r.within_20pct === "yes").length;
const rate = compared.length ? within / compared.length : 0;
console.log(`\nWrote ${outputPath}`);
console.log(`Rows: ${out.length}. Compared with my_price: ${compared.length}. Within 20%: ${within} (${(rate * 100).toFixed(1)}%).`);
console.log(`No offers: ${out.filter((r) => r.basis === "none").length}. Few offers (median used): ${out.filter((r) => r.basis === "median").length}.`);
console.log(compared.length ? (rate >= PASS_RATE ? "RESULT: PASS" : "RESULT: NOT YET (tune src/pricing/settings.ts and rerun)") : "RESULT: no rows with my_price to compare");
