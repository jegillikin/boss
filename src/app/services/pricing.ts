import { hasEnv } from "../../lib/http.ts";
import { suggestPrice } from "../../pricing/formula.ts";
import { defaultPricingSettings } from "../../pricing/settings.ts";
import { amazonOffers } from "../../pricing/sources/amazon.ts";
import { ebayOffers } from "../../pricing/sources/ebay.ts";
import type { BookFormat, Offer, PriceSuggestion, PricingSettings, StoreCondition } from "../../pricing/types.ts";
import type { Queryable } from "../db.ts";

export interface OfferResult {
  offers: Offer[];
  sources: string[];
  errors: string[];
}

export interface PriceSources {
  offers(isbn13: string, isbn10: string | null, includeNew: boolean): Promise<OfferResult>;
}

/** Live marketplace sources, used when their keys are configured. */
export const liveSources: PriceSources = {
  async offers(isbn13, isbn10, includeNew) {
    const out: OfferResult = { offers: [], sources: [], errors: [] };
    if (hasEnv("AMAZON_LWA_CLIENT_ID", "AMAZON_LWA_CLIENT_SECRET", "AMAZON_REFRESH_TOKEN") && isbn10) {
      out.sources.push("amazon");
      try {
        out.offers.push(...(await amazonOffers(isbn10, includeNew)));
      } catch (e) {
        out.errors.push(`amazon: ${(e as Error).message}`);
      }
    }
    if (hasEnv("EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET")) {
      out.sources.push("ebay");
      try {
        out.offers.push(...(await ebayOffers(isbn13)));
      } catch (e) {
        out.errors.push(`ebay: ${(e as Error).message}`);
      }
    }
    return out;
  },
};

/** Manager-tuned settings stored under setting 'pricing', over the tested defaults. */
export async function loadPricingSettings(db: Queryable): Promise<PricingSettings> {
  const { rows } = await db.query<{ value: Partial<PricingSettings> }>("SELECT value FROM setting WHERE key = 'pricing'");
  const saved = rows[0]?.value ?? {};
  return {
    ...defaultPricingSettings,
    ...saved,
    conditionMultipliers: { ...defaultPricingSettings.conditionMultipliers, ...(saved.conditionMultipliers ?? {}) },
    formatFloorCents: { ...defaultPricingSettings.formatFloorCents, ...(saved.formatFloorCents ?? {}) },
  };
}

export function suggest(offers: Offer[], condition: StoreCondition, settings: PricingSettings, format: BookFormat | null): PriceSuggestion {
  return suggestPrice(offers, condition, settings, format);
}
