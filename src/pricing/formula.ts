import type { BookFormat, Offer, PriceSuggestion, PricingFlag, PricingSettings, StoreCondition } from "./types.ts";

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
 * and held at the format minimum (or the global floor when the format is
 * unknown). With no offers and a known format, the format minimum is the
 * starting price.
 */
/** Map a binding description ("Mass Market Paperback", "Hardcover", "Library Binding"...) to a format. */
export function formatFromBinding(binding: string | null | undefined): BookFormat | null {
  const b = (binding ?? "").toLowerCase();
  if (!b) return null;
  if (/hard|cloth|library|leather/.test(b)) return "hardcover";
  if (/paper|mass market|soft|trade/.test(b)) return "paperback";
  return "other";
}

/** The format minimum for this condition, rounded to the price ending, never below the global floor. */
export function formatFloor(format: BookFormat, condition: StoreCondition, settings: PricingSettings): number {
  const scaled = roundToEnding(settings.formatFloorCents[format] * settings.conditionMultipliers[condition], settings.priceEnding);
  return Math.max(scaled, settings.floorCents);
}

export function suggestPrice(
  offers: Offer[],
  itemCondition: StoreCondition,
  settings: PricingSettings,
  format: BookFormat | null = null,
): PriceSuggestion {
  const flags: PricingFlag[] = [];
  if (!format) flags.push("format_unknown");
  const minimum = format ? formatFloor(format, itemCondition, settings) : settings.floorCents;

  if (offers.length === 0) {
    flags.push("no_offers");
    return format
      ? { suggestedCents: minimum, basis: "format_floor", offerCount: 0, usedCount: 0, lowCents: null, highCents: null, flags }
      : { suggestedCents: null, basis: "none", offerCount: 0, usedCount: 0, lowCents: null, highCents: null, flags };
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
  if (cents <= minimum) {
    cents = minimum;
    flags.push(format ? "at_format_floor" : "at_floor");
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
