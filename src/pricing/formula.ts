import type { Offer, PriceSuggestion, PricingFlag, PricingSettings, StoreCondition } from "./types.ts";

/** Mean after dropping floor(n * fraction) values from each end. */
export function trimmedMean(values: number[], fraction: number): { mean: number; used: number } {
  if (values.length === 0) throw new Error("trimmedMean needs at least one value");
  const sorted = [...values].sort((a, b) => a - b);
  let k = Math.floor(sorted.length * fraction);
  if (sorted.length - 2 * k < 1) k = 0;
  const kept = sorted.slice(k, sorted.length - k);
  const mean = kept.reduce((s, v) => s + v, 0) / kept.length;
  return { mean, used: kept.length };
}

export function median(values: number[]): number {
  if (values.length === 0) throw new Error("median needs at least one value");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Round cents to the configured price ending (nearest, half up). */
export function roundToEnding(cents: number, ending: PricingSettings["priceEnding"]): number {
  const step = ending === "whole" ? 100 : ending === "half" ? 50 : 1;
  return Math.round(cents / step) * step;
}

/**
 * Suggest a price for one copy.
 *
 * Every offer's landed price (price + shipping, minus the shipping allowance
 * an in-store buyer doesn't pay) is first converted to a
 * "good"-condition equivalent using the condition multipliers, so offers in
 * any condition can be pooled. The pooled values are trimmed and averaged,
 * then scaled to the item's own condition and the market factor, rounded,
 * and held at the floor.
 */
export function suggestPrice(
  offers: Offer[],
  itemCondition: StoreCondition,
  settings: PricingSettings,
): PriceSuggestion {
  const flags: PricingFlag[] = [];
  if (offers.length === 0) {
    return { suggestedCents: null, basis: "none", offerCount: 0, usedCount: 0, lowCents: null, highCents: null, flags: ["no_offers"] };
  }

  const m = settings.conditionMultipliers;
  // An in-store buyer pays no shipping: take the allowance off each offer (never below 1 cent).
  const inStore = offers.map((o) => Math.max(1, o.priceCents + o.shippingCents - settings.shippingAllowanceCents));
  const goodEquivalent = offers.map((o, i) => inStore[i]! / m[o.condition]);

  let centre: number;
  let used: number;
  let basis: PriceSuggestion["basis"];
  if (offers.length < settings.minOffers) {
    centre = median(goodEquivalent);
    used = offers.length;
    basis = "median";
    flags.push("few_offers");
  } else {
    const t = trimmedMean(goodEquivalent, settings.trimFraction);
    centre = t.mean;
    used = t.used;
    basis = "trimmed_mean";
  }

  let cents = roundToEnding(centre * m[itemCondition] * settings.marketFactor, settings.priceEnding);
  if (cents <= settings.floorCents) {
    cents = settings.floorCents;
    flags.push("at_floor");
  }
  return {
    suggestedCents: cents,
    basis,
    offerCount: offers.length,
    usedCount: used,
    lowCents: Math.min(...inStore),
    highCents: Math.max(...inStore),
    flags,
  };
}
