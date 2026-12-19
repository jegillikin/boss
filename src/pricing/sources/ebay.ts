import { fetchJson, requireEnv } from "../../lib/http.ts";
import type { Offer, StoreCondition } from "../types.ts";

let token: { value: string; expires: number } | null = null;

async function appToken(): Promise<string> {
  if (token && Date.now() < token.expires - 60_000) return token.value;
  const id = requireEnv("EBAY_CLIENT_ID");
  const secret = requireEnv("EBAY_CLIENT_SECRET");
  const data = await fetchJson<{ access_token: string; expires_in: number }>(
    "https://api.ebay.com/identity/v1/oauth2/token",
    {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "https://api.ebay.com/oauth/api_scope",
      }),
    },
  );
  token = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return token.value;
}

/** eBay book condition IDs mapped to BOSS store conditions. */
function mapCondition(conditionId: string | undefined): StoreCondition | null {
  switch (conditionId) {
    case "1000":
      return "new";
    case "2750":
      return "fine"; // Like New
    case "4000":
      return "very_good";
    case "5000":
      return "good";
    case "6000":
      return "fair"; // Acceptable
    default:
      return null;
  }
}

interface ItemSummary {
  price?: { value: string; currency: string };
  conditionId?: string;
  shippingOptions?: { shippingCost?: { value: string; currency: string } }[];
}

/** Current fixed-price US listings for an ISBN. Auctions are excluded. */
export async function ebayOffers(isbn13: string): Promise<Offer[]> {
  const url = new URL("https://api.ebay.com/buy/browse/v1/item_summary/search");
  url.searchParams.set("gtin", isbn13);
  url.searchParams.set("filter", "buyingOptions:{FIXED_PRICE},itemLocationCountry:US,priceCurrency:USD");
  url.searchParams.set("limit", "50");
  const data = await fetchJson<{ itemSummaries?: ItemSummary[] }>(url.toString(), {
    headers: {
      Authorization: `Bearer ${await appToken()}`,
      "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
    },
  });
  const offers: Offer[] = [];
  for (const it of data.itemSummaries ?? []) {
    const condition = mapCondition(it.conditionId);
    if (!condition || !it.price || it.price.currency !== "USD") continue;
    const ship = it.shippingOptions?.[0]?.shippingCost;
    offers.push({
      source: "ebay",
      priceCents: Math.round(Number(it.price.value) * 100),
      shippingCents: ship && ship.currency === "USD" ? Math.round(Number(ship.value) * 100) : 0,
      condition,
    });
  }
  return offers;
}
