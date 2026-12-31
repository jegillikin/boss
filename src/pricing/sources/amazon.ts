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

async function fetchCondition(asin: string, condition: "New" | "Used"): Promise<Offer[]> {
  const wait = 2100 - (Date.now() - lastCall);
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  const market = process.env.AMAZON_MARKETPLACE_ID || "ATVPDKIKX0DER";
  const url = `https://sellingpartnerapi-na.amazon.com/products/pricing/v0/items/${asin}/offers?MarketplaceId=${market}&ItemCondition=${condition}`;
  try {
    const data = await fetchJson<{ payload?: { Offers?: SpOffer[] } }>(url, {
      headers: { "x-amz-access-token": await lwaToken() },
    });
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
    if (e instanceof HttpError) throw new Error(`Amazon ${condition} offers for ${asin}: HTTP ${e.status} ${e.body.slice(0, 300)}`);
    throw e;
  }
}

/** Used and new offers for a book ASIN (usually its ISBN-10). */
export async function amazonOffers(asin: string, includeNew: boolean): Promise<Offer[]> {
  const used = await fetchCondition(asin, "Used");
  return includeNew ? [...used, ...(await fetchCondition(asin, "New"))] : used;
}
