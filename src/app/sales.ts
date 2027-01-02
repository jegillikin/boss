/**
 * The register: one open sale (a txn with status 'open') is the cart. Lines
 * and discounts can change until the first payment is taken; after that they
 * are locked so a card approval always matches what's on the screen.
 *
 * A sale completes when its payments cover the total. Completion captures
 * every approved Terminal payment, freezes tax and consignor shares on each
 * line, takes the items out of stock, writes their history and the
 * consignment ledger, and sends the email receipt if one was asked for.
 */
import { HttpProblem } from "./auth.ts";
import type { Db, Queryable } from "./db.ts";
import { logEvent } from "./history.ts";
import { computeCart, type CartOut } from "./services/sale-math.ts";
import type { Mailer } from "./services/mail.ts";
import type { SquareGateway } from "./services/square.ts";

export const STORE_TZ = process.env.STORE_TZ || "America/Detroit";

/** The store day for an instant, as YYYY-MM-DD in the store's time zone. */
export function businessDate(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: STORE_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** The store time zone's offset from UTC at an instant, in ms (e.g. -5 h in January). */
function tzOffsetMs(at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: STORE_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Start and end instants of a store day (midnight to midnight, store time). */
export function dayBounds(date: string): { from: Date; to: Date } {
  const start = (d: string) => {
    const guess = new Date(`${d}T00:00:00Z`);
    // Midnight local = midnight UTC minus the offset in effect then (checked twice for DST edges).
    let t = guess.getTime() - tzOffsetMs(guess);
    t = guess.getTime() - tzOffsetMs(new Date(t));
    return new Date(t);
  };
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { from: start(date), to: start(next.toISOString().slice(0, 10)) };
}

export async function getSetting<T>(q: Queryable, key: string, fallback: T): Promise<T> {
  const { rows } = await q.query<{ value: T }>("SELECT value FROM setting WHERE key = $1", [key]);
  return rows[0]?.value ?? fallback;
}

export interface SaleLine {
  id: number;
  item_id: number | null;
  sku: string | null;
  description: string;
  quantity: number;
  list_price: number;
  unit_price: number;
  line_discount: number;
  line_discount_pct: number | null;
  taxable: boolean;
  tax_rate: number;
  product_type_id: number | null;
  product_type: string | null;
  consignor_id: number | null;
  consignor_name: string | null;
  consignor_split_pct: number | null;
  quick_add: boolean;
  tracks_inventory: boolean;
  gift_card_gan: string | null;
  gift_card_action: "activate" | "load" | null;
  gift_card_id: string | null;
  gift_card_status: "pending" | "done" | "failed" | "reversed" | null;
  gift_card_error: string | null;
  // computed
  gross?: number;
  cart_share?: number;
  net?: number;
  tax?: number;
  consignor_share?: number;
}

export interface SaleTender {
  id: number;
  kind: string;
  status: string;
  amount: number;
  requested: number | null;
  cash_given: number | null;
  change_given: number;
  card_brand: string | null;
  last4: string | null;
  note: string | null;
  error: string | null;
  square_checkout_id: string | null;
  square_payment_id: string | null;
  created_at: string;
}

export interface Sale {
  id: number;
  number: string;
  type: "sale" | "manual_sale";
  status: "open" | "completed" | "voided";
  staff_name: string | null;
  business_date: string | null;
  created_at: string;
  completed_at: string | null;
  cart_discount: number;
  cart_discount_pct: number | null;
  receipt: "email" | "terminal" | "none" | null;
  receipt_email: string | null;
  receipt_sent_at: string | null;
  notes: string | null;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  lines: SaleLine[];
  tenders: SaleTender[];
  totals: Omit<CartOut, "lines"> & {
    paid: number;
    due: number;
    change: number;
    pending: number;
    /** Gift cards being bought: these can't be paid for with a gift card or a comp. */
    giftCards: number;
  };
  locked: boolean; // lines can't change once a payment exists
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadSale(q: Queryable, id: number): Promise<Sale> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT t.id, t.number, t.type, t.status, s.name AS staff_name, t.business_date::text AS business_date, t.created_at, t.completed_at,
            t.cart_discount, t.cart_discount_pct, t.receipt, t.receipt_email, t.receipt_sent_at, t.notes,
            t.voided_at, v.name AS voided_by_name, t.void_reason, t.tax_total, t.total, t.subtotal, t.discount_total
     FROM txn t LEFT JOIN staff_user s ON s.id = t.staff_id LEFT JOIN staff_user v ON v.id = t.voided_by
     WHERE t.id = $1 AND t.type IN ('sale', 'manual_sale')`,
    [id],
  );
  const t = rows[0];
  if (!t) throw new HttpProblem(404, "Sale not found.");
  const lines = (
    await q.query<Record<string, unknown>>(
      `SELECT l.id, l.item_id, i.sku, l.description, l.quantity, l.list_price, l.unit_price, l.line_discount, l.line_discount_pct,
              l.taxable, l.tax_rate, l.tax_amount, l.cart_discount_share, l.consignor_share,
              l.product_type_id, pt.name AS product_type, l.consignor_id, c.name AS consignor_name, l.consignor_split_pct,
              l.quick_add, coalesce(pt.tracks_inventory, true) AS tracks_inventory,
              l.gift_card_gan, l.gift_card_action, l.gift_card_id, l.gift_card_status, l.gift_card_error
       FROM txn_line l LEFT JOIN item i ON i.id = l.item_id LEFT JOIN product_type pt ON pt.id = l.product_type_id
       LEFT JOIN consignor c ON c.id = l.consignor_id
       WHERE l.txn_id = $1 ORDER BY l.sort, l.id`,
      [id],
    )
  ).rows.map(
    (l): SaleLine & { tax_amount: number; cart_discount_share: number; stored_share: number } => ({
      ...(l as unknown as SaleLine),
      line_discount_pct: num(l.line_discount_pct),
      consignor_split_pct: num(l.consignor_split_pct),
      tax_rate: Number(l.tax_rate),
      tax_amount: Number(l.tax_amount),
      cart_discount_share: Number(l.cart_discount_share),
      stored_share: Number(l.consignor_share),
    }),
  );
  const tenders = (
    await q.query<SaleTender>(
      `SELECT id, kind, status, amount, requested, cash_given, change_given, card_brand, last4, note, error,
              square_checkout_id, square_payment_id, created_at
       FROM tender WHERE txn_id = $1 ORDER BY id`,
      [id],
    )
  ).rows;

  const taxRate = lines[0]?.tax_rate ?? Number(await getSetting(q, "tax_rate", 0.06));
  const cart = computeCart({
    taxRate,
    cartDiscount: Number(t.cart_discount),
    cartDiscountPct: num(t.cart_discount_pct),
    lines: lines.map((l) => ({
      unitPrice: l.unit_price,
      quantity: l.quantity,
      lineDiscount: l.line_discount,
      lineDiscountPct: l.line_discount_pct ?? undefined,
      taxable: l.taxable,
      consignorSplitPct: l.consignor_split_pct,
      discountable: !l.gift_card_gan,
    })),
  });
  // Completed sales show what was frozen at completion, never a recalculation.
  const frozen = t.status !== "open";
  lines.forEach((l, i) => {
    const c = cart.lines[i]!;
    l.gross = c.gross;
    if (!frozen) l.line_discount = c.lineDiscount;
    l.cart_share = frozen ? l.cart_discount_share : c.cartShare;
    l.net = c.gross - l.line_discount - (l.cart_share ?? 0);
    l.tax = frozen ? l.tax_amount : c.tax;
    l.consignor_share = frozen ? l.stored_share : c.consignorShare;
  });
  const { lines: _omit, ...sums } = cart;
  if (frozen && t.total !== null) {
    sums.tax = Number(t.tax_total);
    sums.total = Number(t.total);
    sums.subtotal = Number(t.subtotal);
    sums.discountTotal = Number(t.discount_total);
    sums.cartDiscount = Number(t.cart_discount);
  }
  const live = tenders.filter((x) => x.status === "approved" || x.status === "captured" || (t.status === "voided" && x.status === "refunded"));
  const paid = live.reduce((a, x) => a + x.amount, 0);
  const pending = tenders.filter((x) => x.status === "pending").length;
  const change = tenders.reduce((a, x) => a + (x.status === "canceled" ? 0 : x.change_given), 0);
  return {
    ...(t as unknown as Sale),
    cart_discount: Number(t.cart_discount),
    cart_discount_pct: num(t.cart_discount_pct),
    lines: lines.map(({ tax_amount: _a, cart_discount_share: _b, stored_share: _c, ...l }) => l),
    tenders,
    totals: { ...sums, paid, due: Math.max(sums.total - paid, 0), change, pending, giftCards: lines.filter((l) => l.gift_card_gan).reduce((a, l) => a + (l.gross ?? 0), 0) },
    locked: tenders.some((x) => x.status !== "canceled" && x.status !== "failed"),
  };
}

/** The open sale, or a 409 if it's already finished. */
export async function openSaleRow(q: Queryable, id: number, opts: { unlocked?: boolean } = {}) {
  const { rows } = await q.query<{ id: number; status: string; type: string }>(
    "SELECT id, status, type FROM txn WHERE id = $1 AND type IN ('sale', 'manual_sale') FOR UPDATE",
    [id],
  );
  const r = rows[0];
  if (!r) throw new HttpProblem(404, "Sale not found.");
  if (r.status !== "open") throw new HttpProblem(409, r.status === "completed" ? "This sale is already complete." : "This sale was voided.");
  if (opts.unlocked) {
    const t = await q.query("SELECT 1 FROM tender WHERE txn_id = $1 AND status NOT IN ('canceled', 'failed') LIMIT 1", [id]);
    if (t.rows[0]) throw new HttpProblem(409, "A payment has been taken. Remove the payments to change the sale.");
  }
  return r;
}

export async function newSaleNumber(q: Queryable, type: "sale" | "manual_sale"): Promise<string> {
  const { rows } = await q.query<{ n: number }>("UPDATE sku_counter SET next = next + 1 WHERE prefix = 'TXN' RETURNING next - 1 AS n");
  return `${type === "manual_sale" ? "M" : "S"}-${rows[0]!.n}`;
}

export async function logOverride(
  q: Queryable,
  o: { txnId: number; lineId?: number | null; field: string; oldValue: number | null; newValue: number | null; staffId: number; reason?: string | null },
) {
  await q.query(
    "INSERT INTO override (txn_id, txn_line_id, field, old_value, new_value, staff_id, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [o.txnId, o.lineId ?? null, o.field, o.oldValue, o.newValue, o.staffId, o.reason ?? null],
  );
}

/** Is the store day closed? Closed days take no new sales and no voids. */
export async function dayClosed(q: Queryable, date: string): Promise<boolean> {
  const { rows } = await q.query("SELECT 1 FROM day_close WHERE business_date = $1", [date]);
  return !!rows[0];
}

export interface RegisterDeps {
  db: Db;
  square: SquareGateway;
  mailer: Mailer;
}

/**
 * Finish a sale whose payments cover the total. Safe to call more than once:
 * a sale that is already complete is returned as is.
 */
export async function completeSale(deps: RegisterDeps, id: number, staffId: number): Promise<Sale> {
  const sale = await loadSale(deps.db, id);
  if (sale.status !== "open") return sale;
  if (sale.totals.pending) throw new HttpProblem(409, "A Terminal payment is still in progress.");
  if (!sale.lines.length) throw new HttpProblem(409, "The sale has no items.");
  if (sale.totals.paid < sale.totals.total) throw new HttpProblem(409, `${money(sale.totals.total - sale.totals.paid)} is still due.`);

  // 1. Capture approved Terminal payments. A failure leaves the sale open with the error shown.
  for (const t of sale.tenders) {
    if (t.status !== "approved" || !t.square_payment_id) continue;
    try {
      await deps.square.completePayment(t.square_payment_id);
      await deps.db.query("UPDATE tender SET status = 'captured', error = NULL WHERE id = $1", [t.id]);
    } catch (e) {
      await deps.db.query("UPDATE tender SET error = $2 WHERE id = $1", [t.id, (e as Error).message.slice(0, 500)]);
      throw new HttpProblem(502, `Square couldn't capture the ${t.kind === "card" ? "card" : "gift card"} payment: ${(e as Error).message}`);
    }
  }

  // 2. Freeze the sale, take stock out, write history and the consignment ledger.
  await deps.db.tx(async (q) => {
    await openSaleRow(q, id);
    const s = await loadSale(q, id);
    const day = s.business_date ?? businessDate();
    for (const l of s.lines) {
      await q.query("UPDATE txn_line SET tax_amount = $2, cart_discount_share = $3, consignor_share = $4, line_discount = $5 WHERE id = $1", [
        l.id,
        l.tax,
        l.cart_share,
        l.consignor_share,
        l.line_discount,
      ]);
      if (l.item_id && l.tracks_inventory) {
        const { rows } = await q.query<{ quantity: number }>("SELECT quantity FROM item WHERE id = $1 FOR UPDATE", [l.item_id]);
        const left = Math.max((rows[0]?.quantity ?? 0) - l.quantity, 0);
        await q.query(
          `UPDATE item SET quantity = CASE WHEN $2 = 0 THEN quantity ELSE $2 END,
             status = CASE WHEN $2 = 0 THEN 'sold'::item_status ELSE status END, updated_at = now() WHERE id = $1`,
          [l.item_id, left],
        );
        await logEvent(q, l.item_id, "sold", { quantity: l.quantity, staffId, txnId: id, note: `Sale ${s.number}`, detail: { price: l.net, left } });
      }
      if (l.consignor_id && l.consignor_share) {
        await q.query(
          "INSERT INTO consignment_entry (consignor_id, item_id, txn_id, kind, gross_sale, amount, note) VALUES ($1, $2, $3, 'sale', $4, $5, $6)",
          [l.consignor_id, l.item_id, id, l.net, l.consignor_share, `${s.number}: ${l.description}`],
        );
      }
    }
    await q.query(
      `UPDATE txn SET status = 'completed', completed_at = coalesce(completed_at, now()), business_date = $2,
         subtotal = $3, discount_total = $4, tax_total = $5, total = $6, cart_discount = $7 WHERE id = $1`,
      [id, day, s.totals.subtotal, s.totals.discountTotal, s.totals.tax, s.totals.total, s.totals.cartDiscount],
    );
    await q.query("UPDATE tender SET status = 'captured' WHERE txn_id = $1 AND status = 'approved'", [id]);
  });

  await fundGiftCards(deps, id);
  const done = await loadSale(deps.db, id);
  if (done.receipt === "email" && done.receipt_email) {
    try {
      await sendReceipt(deps, done, done.receipt_email);
    } catch {
      /* the sale is complete; the receipt can be resent from the sale page */
    }
  }
  return loadSale(deps.db, id);
}

/**
 * Check a Terminal checkout and record what happened: approved (possibly for
 * less, on a short gift card), declined or cancelled.
 */
export async function refreshTerminalTender(deps: RegisterDeps, tenderId: number): Promise<void> {
  const { rows } = await deps.db.query<{ id: number; status: string; square_checkout_id: string | null; requested: number | null }>(
    "SELECT id, status, square_checkout_id, requested FROM tender WHERE id = $1",
    [tenderId],
  );
  const t = rows[0];
  if (!t || t.status !== "pending" || !t.square_checkout_id) return;
  const c = await deps.square.getCheckout(t.square_checkout_id);
  if (c.status === "COMPLETED" && c.paymentIds[0]) {
    const p = await deps.square.getPayment(c.paymentIds[0]);
    const kind = p.sourceType === "SQUARE_GIFT_CARD" ? "square_gift_card" : "card";
    await deps.db.query(
      `UPDATE tender SET status = 'approved', amount = $2, square_payment_id = $3, card_brand = $4, last4 = $5, kind = $6::tender_kind, error = NULL
       WHERE id = $1 AND status = 'pending'`,
      [t.id, p.approved, p.id, p.cardBrand, p.last4, kind],
    );
  } else if (c.status === "CANCELED") {
    const why = c.cancelReason === "BUYER_CANCELED" ? "Cancelled on the Terminal" : c.cancelReason ? `Not completed (${c.cancelReason.toLowerCase().replace(/_/g, " ")})` : "Cancelled";
    await deps.db.query("UPDATE tender SET status = 'canceled', error = $2 WHERE id = $1 AND status = 'pending'", [t.id, why]);
  }
}

export const money = (c: number) => `$${(c / 100).toFixed(2)}`;

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

const TENDER_WORDS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  square_gift_card: "Gift card",
  comp: "Comp",
  store_credit: "Store credit",
  credit_account: "Account",
};

export async function sendReceipt(deps: RegisterDeps, sale: Sale, to: string): Promise<void> {
  if (!deps.mailer.configured()) throw new HttpProblem(503, "Email isn't set up on this server yet.");
  const store = String(await getSetting(deps.db, "store_name", "Jason's Books & Coffee"));
  const address = String(await getSetting(deps.db, "store_address", ""));
  const footer = String(await getSetting(deps.db, "receipt_footer", ""));
  const when = new Date(sale.completed_at ?? sale.created_at).toLocaleString("en-US", { timeZone: STORE_TZ, dateStyle: "medium", timeStyle: "short" });
  const lines = sale.lines.map((l) => {
    const disc = (l.gross ?? 0) - (l.net ?? 0) - 0;
    return { label: `${l.quantity > 1 ? `${l.quantity} × ` : ""}${l.description}`, amount: (l.gross ?? 0) - l.line_discount, disc };
  });
  const tenders = sale.tenders.filter((t) => t.status === "captured" || t.status === "approved");
  const rows: [string, string][] = [
    ...lines.map((l): [string, string] => [l.label, money(l.amount)]),
    ...(sale.totals.cartDiscount ? [["Discount", `−${money(sale.totals.cartDiscount)}`] as [string, string]] : []),
    ["Sales tax", money(sale.totals.tax)],
    ["Total", money(sale.totals.total)],
    ...tenders.map((t): [string, string] => [`${TENDER_WORDS[t.kind] ?? t.kind}${t.last4 ? ` ····${t.last4}` : ""}`, money(t.amount)]),
    ...(sale.totals.change ? [["Change", money(sale.totals.change)] as [string, string]] : []),
  ];
  const text = [store, address, `Receipt ${sale.number} · ${when}`, "", ...rows.map(([a, b]) => `${a}  ${b}`), "", footer].filter((x) => x !== undefined).join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;max-width:420px">
<h2 style="margin:0">${escapeHtml(store)}</h2>${address ? `<div style="color:#555">${escapeHtml(address)}</div>` : ""}
<p style="color:#555">Receipt ${escapeHtml(sale.number)} · ${escapeHtml(when)}</p>
<table style="width:100%;border-collapse:collapse">${rows
    .map(([a, b]) => `<tr><td style="padding:3px 0${a === "Total" ? ";font-weight:700;border-top:1px solid #ccc" : ""}">${escapeHtml(a)}</td><td style="text-align:right${a === "Total" ? ";font-weight:700;border-top:1px solid #ccc" : ""}">${escapeHtml(b)}</td></tr>`)
    .join("")}</table>
${footer ? `<p style="color:#555">${escapeHtml(footer)}</p>` : ""}</div>`;
  await deps.mailer.send({ to, subject: `Your receipt from ${store} (${sale.number})`, text, html });
  await deps.db.query("UPDATE txn SET receipt_sent_at = now(), receipt_email = coalesce(receipt_email, $2) WHERE id = $1", [sale.id, to]);
}

/**
 * Load the gift cards a completed sale bought. Runs after the payments are
 * captured, so a declined card never leaves money on a gift card. Each line
 * uses its own idempotency key, so retrying after a failure never loads twice.
 */
export async function fundGiftCards(deps: RegisterDeps, saleId: number): Promise<void> {
  const sale = await loadSale(deps.db, saleId);
  if (sale.status !== "completed") return;
  const instruments = sale.tenders
    .filter((t) => t.status === "captured")
    .map((t) => t.square_payment_id ?? `boss-${t.kind}-${t.id}`);
  for (const l of sale.lines) {
    if (!l.gift_card_gan || l.gift_card_status === "done" || l.gift_card_status === "reversed") continue;
    try {
      let card = l.gift_card_id ? { id: l.gift_card_id } : await deps.square.giftCardByGan(l.gift_card_gan);
      if (!card) card = await deps.square.registerGiftCard(l.gift_card_gan);
      await deps.db.query("UPDATE txn_line SET gift_card_id = $2 WHERE id = $1", [l.id, card.id]);
      await deps.square.fundGiftCard({
        id: card.id,
        action: l.gift_card_action ?? "activate",
        amount: l.gross ?? l.unit_price * l.quantity,
        instrumentIds: instruments.length ? instruments : [`boss-sale-${sale.number}`],
        reference: `${sale.number}-${l.id}`,
        key: `boss-gc-fund-${l.id}`,
      });
      await deps.db.query("UPDATE txn_line SET gift_card_status = 'done', gift_card_error = NULL WHERE id = $1", [l.id]);
    } catch (e) {
      await deps.db.query("UPDATE txn_line SET gift_card_status = 'failed', gift_card_error = $2 WHERE id = $1", [l.id, (e as Error).message.slice(0, 500)]);
    }
  }
}

/** A Square gift card number: 16 digits starting 7783. Spaces and dashes are ignored. */
export function cleanGan(raw: string): string | null {
  const d = raw.replace(/[\s-]/g, "");
  return /^7783\d{12}$/.test(d) ? d : null;
}
