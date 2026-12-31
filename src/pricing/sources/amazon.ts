import { fetchJson, HttpError, requireEnv, sleep } from "../../lib/http.ts";

export const AMAZON_HOST = "https://sellingpartnerapi-na.amazon.com";
import type { Offer, StoreCondition } from "../types.ts";

/**
 * Amazon Selling Partner API: getItemOffers (Product Pricing v0).
 * Returns the lowest-priced offers only, about 1 request per 2 seconds.
 * Needs an approved seller account and an SP-API app (LWA credentials).
 */

let token: { value: string; expires: number } | null = null;
let lastCall = 0;

export async function lwaToken(): Promise<string> {
  if (token && Date.now() < token.expires - 60_000) return token.value;
  const data = await fetchJson<{ access_token: string; expires_in: number }>("https://api.amazon.com/auth/o2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: requireEnv("AMAZON_REFRESH_TOKEN"),
      client_id: requireEnv("AMAZON_LWA_CLIENT_ID"),
      client_secret: requireEnv("AMAZON_LWA_CLIENT_SECRET"),
    }),
  });
  token = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return token.value;
}

function mapSubCondition(itemCondition: string, sub: string | undefined): StoreCondition | null {
  if (itemCondition.toLowerCase() === "new") return "new";
  switch ((sub ?? "").toLowerCase()) {
    case "mint":
    case "like_new":
    case "likenew":
      return "fine";
    case "very_good":
    case "verygood":
      return "very_good";
    case "good":
      return "good";
    case "acceptable":
      return "fair";
    case "poor":
      return "poor";
    default:
      return null;
  }
}

interface SpOffer {
  SubCondition?: string;
  ListingPrice?: { Amount: number; CurrencyCode: string };
  Shipping?: { Amount: number; CurrencyCode: string };
}

/** Minimum gap between calls. Amazon's documented rate is 0.5/s, but new accounts can be slower. */
const MIN_GAP_MS = 2500;
/** Waits before each retry after HTTP 429 (QuotaExceeded). */
const RETRY_WAITS_MS = [5_000, 15_000, 30_000];

/** One paced call, retried on 429 with growing waits. */
async function pacedGet<T>(url: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const wait = MIN_GAP_MS - (Date.now() - lastCall);
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    try {
      return await fetchJson<T>(url, { headers: { "x-amz-access-token": await lwaToken() } });
    } catch (e) {
      const retryIn = RETRY_WAITS_MS[attempt];
      if (e instanceof HttpError && e.status === 429 && retryIn !== undefined) {
        await sleep(retryIn);
        continue;
      }
      throw e;
    }
  }
}

async function fetchCondition(asin: string, condition: "New" | "Used"): Promise<Offer[]> {
  const market = process.env.AMAZON_MARKETPLACE_ID || "ATVPDKIKX0DER";
  const url = `${AMAZON_HOST}/products/pricing/v0/items/${asin}/offers?MarketplaceId=${market}&ItemCondition=${condition}`;
  try {
    const data = await pacedGet<{ payload?: { Offers?: SpOffer[] } }>(url);
    const offers: Offer[] = [];
    for (const o of data.payload?.Offers ?? []) {
      const c = mapSubCondition(condition, o.SubCondition);
      if (!c || !o.ListingPrice || o.ListingPrice.CurrencyCode !== "USD") continue;
      offers.push({
        source: "amazon",
        priceCents: Math.round(o.ListingPrice.Amount * 100),
        shippingCents: o.Shipping?.CurrencyCode === "USD" ? Math.round(o.Shipping.Amount * 100) : 0,
        condition: c,
      });
    }
    return offers;
  } catch (e) {
    // Amazon has no listing for this ISBN-10: that's "no offers", not a failure.
    if (e instanceof HttpError && e.status === 400 && e.body.includes("invalid ASIN")) return [];
    if (e instanceof HttpError) throw new Error(`Amazon ${condition} offers for ${asin}: HTTP ${e.status} ${e.body.slice(0, 300)}`);
    throw e;
  }
}

/** Used and new offers for a book ASIN (usually its ISBN-10). */
export async function amazonOffers(asin: string, includeNew: boolean): Promise<Offer[]> {
  const used = await fetchCondition(asin, "Used");
  return includeNew ? [...used, ...(await fetchCondition(asin, "New"))] : used;
}
