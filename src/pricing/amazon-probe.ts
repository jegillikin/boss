/**
 * Shows Amazon's raw getItemOffers reply for one book, to diagnose pricing.
 *
 *   npm run amazon:probe -- 9780140449136      (ISBN-13, ISBN-10 or ASIN)
 *
 * Prints the HTTP status, the payload status, the offer count and the first
 * three offers for Used and New. Credentials are never printed.
 */
import { parseIsbn } from "../lib/isbn.ts";
import { AMAZON_HOST, lwaToken } from "./sources/amazon.ts";

const arg = process.argv[2];
if (!arg) {
  console.log("Usage: npm run amazon:probe -- <ISBN or ASIN>");
  process.exit(1);
}
const ids = parseIsbn(arg);
const asin = ids?.isbn10 ?? arg.toUpperCase();
const market = process.env.AMAZON_MARKETPLACE_ID || "ATVPDKIKX0DER";
console.log(`ASIN ${asin}, marketplace ${market}`);

let token: string;
try {
  token = await lwaToken();
  console.log("LWA token: OK");
} catch (e) {
  console.log(`LWA token FAILED: ${(e as Error).message}`);
  process.exit(1);
}

for (const condition of ["Used", "New"] as const) {
  const url = `${AMAZON_HOST}/products/pricing/v0/items/${asin}/offers?MarketplaceId=${market}&ItemCondition=${condition}`;
  const res = await fetch(url, { headers: { "x-amz-access-token": token } });
  const text = await res.text();
  console.log(`\n== ${condition}: HTTP ${res.status}  (x-amzn-RequestId: ${res.headers.get("x-amzn-requestid") ?? "none"})`);
  try {
    const json = JSON.parse(text);
    const p = json.payload;
    if (!p) {
      console.log(JSON.stringify(json, null, 2).slice(0, 1500));
    } else {
      console.log(`payload.status: ${p.status}`);
      console.log(`Summary.TotalOfferCount: ${p.Summary?.TotalOfferCount}`);
      console.log(`Offers returned: ${p.Offers?.length ?? 0}`);
      console.log(JSON.stringify((p.Offers ?? []).slice(0, 3), null, 2));
    }
  } catch {
    console.log(text.slice(0, 1500));
  }
  await new Promise((r) => setTimeout(r, 5000));
}
