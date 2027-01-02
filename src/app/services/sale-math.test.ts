import { test } from "node:test";
import assert from "node:assert/strict";
import { allocate, cashTender, computeCart, pctOf, taxOn } from "./sale-math.ts";

test("tax rounds half up to the cent", () => {
  assert.equal(taxOn(1000, 0.06), 60);
  assert.equal(taxOn(25, 0.06), 2); // 1.5 -> 2
  assert.equal(taxOn(24, 0.06), 1); // 1.44 -> 1
  assert.equal(taxOn(1775, 0.06), 107); // 106.5 -> 107
});

test("percent discounts round half up", () => {
  assert.equal(pctOf(999, 10), 100); // 99.9
  assert.equal(pctOf(1005, 10), 101); // 100.5 -> 101
  assert.equal(pctOf(1000, 12.5), 125);
});

test("allocation always adds up and skips zero weights", () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(7, [0, 300, 100]), [0, 5, 2]);
  assert.deepEqual(allocate(0, [5, 5]), [0, 0]);
  const a = allocate(61, [301, 299, 450, 0]);
  assert.equal(a.reduce((x, y) => x + y, 0), 61);
  assert.equal(a[3], 0);
});

test("a plain sale: two books and a latte", () => {
  const r = computeCart({
    taxRate: 0.06,
    lines: [
      { unitPrice: 300, quantity: 1, taxable: true },
      { unitPrice: 650, quantity: 2, taxable: true },
      { unitPrice: 450, quantity: 1, taxable: true },
    ],
  });
  assert.equal(r.subtotal, 2050);
  assert.equal(r.tax, 123);
  assert.equal(r.total, 2173);
  assert.equal(r.lines.reduce((a, l) => a + l.tax, 0), 123, "line taxes add up to the tax charged");
});

test("tax is computed once on the subtotal, not summed per line", () => {
  // Three $0.25 items: per-line tax would round 1.5 up three times (6 cents); on the subtotal it's 4.5 -> 5.
  const r = computeCart({ taxRate: 0.06, lines: Array.from({ length: 3 }, () => ({ unitPrice: 25, quantity: 1, taxable: true })) });
  assert.equal(r.tax, 5);
});

test("discounts come off before tax; untaxed lines carry no tax", () => {
  const r = computeCart({
    taxRate: 0.06,
    cartDiscountPct: 10,
    lines: [
      { unitPrice: 2000, quantity: 1, lineDiscount: 500, taxable: true },
      { unitPrice: 1000, quantity: 1, taxable: false },
    ],
  });
  assert.equal(r.subtotal, 2500);
  assert.equal(r.cartDiscount, 250);
  assert.deepEqual(r.lines.map((l) => l.net), [1350, 900]);
  assert.equal(r.taxableBase, 1350);
  assert.equal(r.tax, 81);
  assert.equal(r.lines[1]!.tax, 0);
  assert.equal(r.discountTotal, 750);
  assert.equal(r.total, 2500 - 250 + 81);
});

test("a discount can't exceed what it's taken from", () => {
  const r = computeCart({ taxRate: 0.06, cartDiscount: 99999, lines: [{ unitPrice: 500, quantity: 1, lineDiscount: 800, taxable: true }] });
  assert.equal(r.lines[0]!.lineDiscount, 500);
  assert.equal(r.total, 0);
});

test("consignor share is their percent of the line after discounts, before tax", () => {
  const r = computeCart({
    taxRate: 0.06,
    cartDiscount: 200,
    lines: [
      { unitPrice: 1200, quantity: 1, taxable: true, consignorSplitPct: 60 },
      { unitPrice: 800, quantity: 1, taxable: true },
    ],
  });
  assert.deepEqual(r.lines.map((l) => l.net), [1080, 720]);
  assert.equal(r.lines[0]!.consignorShare, 648);
  assert.equal(r.lines[1]!.consignorShare, 0);
});

test("cash: change for more than is due", () => {
  assert.deepEqual(cashTender(1873, 2000), { applied: 1873, change: 127 });
  assert.deepEqual(cashTender(1873, 1000), { applied: 1000, change: 0 });
});
