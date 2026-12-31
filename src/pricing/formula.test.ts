import { test } from "node:test";
import assert from "node:assert/strict";
import { formatFloor, formatFromBinding, median, roundToEnding, suggestPrice, trimmedMean } from "./formula.ts";
import { defaultPricingSettings } from "./settings.ts";
import type { Offer, PricingSettings, StoreCondition } from "./types.ts";

const flat: PricingSettings = {
  ...defaultPricingSettings,
  conditionMultipliers: { new: 1, fine: 1, very_good: 1, good: 1, fair: 1, poor: 1 },
  floorCents: 0,
  priceEnding: "none",
  shippingAllowanceCents: 0,
};

const offer = (dollars: number, condition: StoreCondition = "good", shipping = 0): Offer => ({
  source: "ebay",
  priceCents: Math.round(dollars * 100),
  shippingCents: Math.round(shipping * 100),
  condition,
});

test("trimmedMean drops 10% from each end", () => {
  // 10 values: one dropped from each end -> mean of 2..9 = 5.5
  const r = trimmedMean([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 0.1);
  assert.equal(r.used, 8);
  assert.equal(r.mean, 5.5);
});

test("trimmedMean with too few values to trim keeps them all", () => {
  assert.deepEqual(trimmedMean([4, 6], 0.1), { mean: 5, used: 2 });
});

test("median handles odd and even counts", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("roundToEnding", () => {
  assert.equal(roundToEnding(1234, "whole"), 1200);
  assert.equal(roundToEnding(1276, "half"), 1300);
  assert.equal(roundToEnding(1224, "half"), 1200);
  assert.equal(roundToEnding(1226, "half"), 1250);
  assert.equal(roundToEnding(1234, "none"), 1234);
});

test("no offers and unknown format gives no suggestion", () => {
  const r = suggestPrice([], "good", flat);
  assert.equal(r.suggestedCents, null);
  assert.deepEqual(r.flags, ["format_unknown", "no_offers"]);
});

test("no offers with a known format starts at the format minimum", () => {
  const r = suggestPrice([], "good", defaultPricingSettings, "hardcover");
  assert.equal(r.basis, "format_floor");
  assert.equal(r.suggestedCents, 500);
  assert.ok(r.flags.includes("no_offers"));
});

test("format minimums follow store practice and scale with condition", () => {
  const s = defaultPricingSettings;
  assert.equal(formatFloor("paperback", "good", s), 300);
  assert.equal(formatFloor("paperback", "fair", s), 300); // global floor
  assert.equal(formatFloor("hardcover", "good", s), 500);
  assert.equal(formatFloor("hardcover", "very_good", s), 600); // 575 -> 600
  assert.equal(formatFloor("hardcover", "fine", s), 700); // 675 -> 700
  assert.equal(formatFloor("hardcover", "new", s), 800);
});

test("cheap market offers fall to the format minimum; scarce ones rise above it", () => {
  const s = defaultPricingSettings;
  const cheap = Array.from({ length: 20 }, () => offer(0.5, "good", 3.99));
  const r = suggestPrice(cheap, "good", s, "hardcover");
  assert.equal(r.suggestedCents, 500);
  assert.ok(r.flags.includes("at_format_floor"));
  const scarce = Array.from({ length: 6 }, () => offer(20, "good", 3.99));
  assert.equal(suggestPrice(scarce, "good", s, "hardcover").suggestedCents, 2000);
});

test("formatFromBinding", () => {
  assert.equal(formatFromBinding("Mass Market Paperback"), "paperback");
  assert.equal(formatFromBinding("Paperback"), "paperback");
  assert.equal(formatFromBinding("Hardcover"), "hardcover");
  assert.equal(formatFromBinding("Library Binding"), "hardcover");
  assert.equal(formatFromBinding("Audio CD"), "other");
  assert.equal(formatFromBinding(""), null);
});

test("few offers falls back to the median and flags it", () => {
  const r = suggestPrice([offer(5), offer(10), offer(40)], "good", flat);
  assert.equal(r.basis, "median");
  assert.equal(r.suggestedCents, 1000);
  assert.ok(r.flags.includes("few_offers"));
});

test("an outlier is trimmed away", () => {
  const offers = [8, 9, 10, 10, 10, 11, 12, 10, 9, 500].map((d) => offer(d));
  const r = suggestPrice(offers, "good", flat);
  assert.equal(r.basis, "trimmed_mean");
  assert.equal(r.usedCount, 8);
  // kept: 9,9,10,10,10,10,11,12 -> 10.125
  assert.equal(r.suggestedCents, 1013);
});

test("landed price includes shipping", () => {
  const offers = Array.from({ length: 5 }, () => offer(6, "good", 4));
  assert.equal(suggestPrice(offers, "good", flat).suggestedCents, 1000);
});

test("offers in other conditions are normalised, then scaled to the item's condition", () => {
  const s = defaultPricingSettings;
  // Five Very Good offers at $11.50 = $10.00 Good-equivalent each
  const offers = Array.from({ length: 5 }, () => offer(11.5, "very_good"));
  const good = suggestPrice(offers, "good", { ...s, floorCents: 0, shippingAllowanceCents: 0 });
  assert.equal(good.suggestedCents, 1000);
  const fair = suggestPrice(offers, "fair", { ...s, floorCents: 0, shippingAllowanceCents: 0 });
  assert.equal(fair.suggestedCents, 800);
});

test("market factor scales the result", () => {
  const offers = Array.from({ length: 5 }, () => offer(10));
  assert.equal(suggestPrice(offers, "good", { ...flat, marketFactor: 1.2 }).suggestedCents, 1200);
});

test("floor holds and is flagged", () => {
  const offers = Array.from({ length: 5 }, () => offer(1));
  const r = suggestPrice(offers, "good", { ...flat, floorCents: 300 });
  assert.equal(r.suggestedCents, 300);
  assert.ok(r.flags.includes("at_floor"));
});

test("shipping allowance treats paid-shipping and free-shipping offers alike", () => {
  // $7.01 + $3.99 shipping and $11.00 with free shipping are the same $11.00 landed; minus $3.99 = $7.01
  const offers = [offer(7.01, "good", 3.99), offer(11, "good", 0), offer(7.01, "good", 3.99), offer(11, "good"), offer(7.01, "good", 3.99)];
  const r = suggestPrice(offers, "good", { ...flat, shippingAllowanceCents: 399 });
  assert.equal(r.suggestedCents, 701);
  assert.equal(r.lowCents, 701);
  assert.equal(r.highCents, 701);
});

test("allowance never drives an offer to zero or below", () => {
  const offers = Array.from({ length: 5 }, () => offer(0.01, "good", 3.99));
  const r = suggestPrice(offers, "good", { ...flat, shippingAllowanceCents: 500 });
  assert.equal(r.lowCents, 1);
});
