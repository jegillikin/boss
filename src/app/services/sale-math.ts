/**
 * Sale totals. All money is integer cents.
 *
 * Order of operations (spec, Checkout and Discounts):
 *   1. line gross = unit price × quantity (unit price already includes any override)
 *   2. line discount (dollars or percent of the line)
 *   3. cart discount (dollars or percent of the subtotal), shared across lines by value
 *   4. tax on the taxable subtotal after discounts, rounded half up to the cent,
 *      then shared across the taxable lines
 *   5. consignor share = the consignor's % of the line after discounts, before tax
 * Shares use largest-remainder rounding so the pieces always add up to the whole.
 */

export interface LineIn {
  unitPrice: number;
  quantity: number;
  lineDiscount?: number;      // cents off the line
  lineDiscountPct?: number;   // or percent off the line (wins if set)
  taxable: boolean;
  consignorSplitPct?: number | null;
  /** false for a gift card being bought: it's loaded for its full amount, so no discount applies. */
  discountable?: boolean;
}

export interface CartIn {
  lines: LineIn[];
  cartDiscount?: number;
  cartDiscountPct?: number | null;
  /** e.g. 0.06 */
  taxRate: number;
}

export interface LineOut {
  gross: number;
  lineDiscount: number;
  cartShare: number;
  net: number;        // after both discounts, before tax
  tax: number;
  consignorShare: number;
}

export interface CartOut {
  lines: LineOut[];
  subtotal: number;       // after line discounts, before the cart discount
  cartDiscount: number;
  discountTotal: number;  // line + cart
  taxableBase: number;
  tax: number;
  total: number;
}

/** Percent of an amount, rounded half up. Works in integers to avoid float drift. */
export function pctOf(amount: number, pct: number): number {
  const hundredths = Math.round(pct * 100); // 12.5% -> 1250
  return Math.floor((amount * hundredths + 5000) / 10000);
}

/** amount × rate, rounded half up, with the rate taken to 4 decimal places. */
export function taxOn(amount: number, rate: number): number {
  const bp = Math.round(rate * 10000); // 0.06 -> 600
  return Math.floor((amount * bp + 5000) / 10000);
}

/** Split a whole across weights, largest remainder; weights of 0 get 0. */
export function allocate(whole: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (whole === 0 || sum === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (whole * w) / sum);
  const out = raw.map(Math.floor);
  let left = whole - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    if (weights[i]! > 0) {
      out[i]!++;
      left--;
    }
  }
  return out;
}

export function computeCart(c: CartIn): CartOut {
  const first = c.lines.map((l) => {
    const gross = l.unitPrice * l.quantity;
    if (l.discountable === false) return { gross, lineDiscount: 0 };
    const disc = l.lineDiscountPct ? pctOf(gross, l.lineDiscountPct) : Math.min(Math.max(l.lineDiscount ?? 0, 0), gross);
    return { gross, lineDiscount: Math.min(disc, gross) };
  });
  const afterLine = first.map((f) => f.gross - f.lineDiscount);
  const subtotal = afterLine.reduce((a, b) => a + b, 0);
  const discountBase = afterLine.map((a, i) => (c.lines[i]!.discountable === false ? 0 : a));
  const baseTotal = discountBase.reduce((a, b) => a + b, 0);
  const cartDiscount = Math.min(
    c.cartDiscountPct ? pctOf(baseTotal, c.cartDiscountPct) : Math.max(c.cartDiscount ?? 0, 0),
    baseTotal,
  );
  const shares = allocate(cartDiscount, discountBase);
  const nets = afterLine.map((a, i) => a - shares[i]!);
  const taxableNets = nets.map((n, i) => (c.lines[i]!.taxable ? n : 0));
  const taxableBase = taxableNets.reduce((a, b) => a + b, 0);
  const tax = taxOn(taxableBase, c.taxRate);
  const taxes = allocate(tax, taxableNets);
  const lines: LineOut[] = c.lines.map((l, i) => ({
    gross: first[i]!.gross,
    lineDiscount: first[i]!.lineDiscount,
    cartShare: shares[i]!,
    net: nets[i]!,
    tax: taxes[i]!,
    consignorShare: l.consignorSplitPct ? pctOf(nets[i]!, l.consignorSplitPct) : 0,
  }));
  const lineDiscounts = first.reduce((a, f) => a + f.lineDiscount, 0);
  return {
    lines,
    subtotal,
    cartDiscount,
    discountTotal: lineDiscounts + cartDiscount,
    taxableBase,
    tax,
    total: subtotal - cartDiscount + tax,
  };
}

/** Cash: how much of what was handed over applies, and the change. */
export function cashTender(due: number, given: number): { applied: number; change: number } {
  const applied = Math.min(given, due);
  return { applied, change: given - applied };
}
