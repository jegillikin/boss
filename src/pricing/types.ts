/** Store conditions, as BOSS records them on an item. */
export const STORE_CONDITIONS = ["new", "fine", "very_good", "good", "fair", "poor"] as const;
export type StoreCondition = (typeof STORE_CONDITIONS)[number];

/** One competing offer seen on a marketplace. Money is integer cents. */
export interface Offer {
  source: "amazon" | "ebay";
  priceCents: number;
  shippingCents: number;
  condition: StoreCondition;
}

/** Physical format, from ISBNdb's binding field. */
export type BookFormat = "paperback" | "hardcover" | "other";

export interface PricingSettings {
  /** Fraction trimmed from EACH end before averaging (0.10 = 10%). */
  trimFraction: number;
  /** Price multipliers relative to "good" = 1.0. */
  conditionMultipliers: Record<StoreCondition, number>;
  /** Corrects for seeing only the lowest offers. 1.0 = no change. */
  marketFactor: number;
  /**
   * Subtracted from each offer's price + shipping, because an in-store buyer
   * pays no shipping. 399 matches Amazon's standard used-book shipping credit.
   * Set 0 to price against full landed cost.
   */
  shippingAllowanceCents: number;
  /** Fewer offers than this: use the median and flag the row. */
  minOffers: number;
  /** Lowest price BOSS will suggest for anything, in cents. */
  floorCents: number;
  /**
   * Shelf minimum by format for a "good" copy, scaled by the condition
   * multiplier. Market data only raises a price above it.
   */
  formatFloorCents: Record<BookFormat, number>;
  /** "whole" rounds to $X.00, "half" to $X.00 or $X.50, "none" to the cent. */
  priceEnding: "whole" | "half" | "none";
}

export type PricingFlag = "no_offers" | "few_offers" | "at_floor" | "at_format_floor" | "format_unknown";

export interface PriceSuggestion {
  suggestedCents: number | null;
  basis: "trimmed_mean" | "median" | "format_floor" | "none";
  offerCount: number;
  usedCount: number;
  /** Lowest and highest offer after the shipping allowance, before condition scaling. */
  lowCents: number | null;
  highCents: number | null;
  flags: PricingFlag[];
}
