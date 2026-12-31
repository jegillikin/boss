import type { PricingSettings } from "./types.ts";

/**
 * Starting values for the Phase 0 pricing test. Tune these against the
 * 200-ISBN sample, then they become the Manager's Settings in BOSS.
 */
export const defaultPricingSettings: PricingSettings = {
  trimFraction: 0.1,
  conditionMultipliers: {
    new: 1.6,
    fine: 1.35,
    very_good: 1.15,
    good: 1.0,
    fair: 0.8,
    poor: 0.6,
  },
  marketFactor: 1.0,
  shippingAllowanceCents: 399,
  minOffers: 5,
  floorCents: 300,
  // Store practice (Dec 2026): paperbacks about $3, hardcovers $5 to $7.50
  formatFloorCents: { paperback: 300, hardcover: 500, other: 300 },
  priceEnding: "half",
};
