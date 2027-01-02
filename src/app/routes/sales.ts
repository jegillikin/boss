import type { FastifyInstance } from "fastify";
import { parseIsbn } from "../../lib/isbn.ts";
import { HttpProblem, requireStaff } from "../auth.ts";
import { body, int, oneOf, str } from "../http.ts";
import { getItems } from "../items.ts";
import { logEvent } from "../history.ts";
import {
  businessDate,
  cleanGan,
  completeSale,
  fundGiftCards,
  dayClosed,
  getSetting,
  loadSale,
  logOverride,
  money,
  newSaleNumber,
  openSaleRow,
  refreshTerminalTender,
  sendReceipt,
  type RegisterDeps,
} from "../sales.ts";
import { cashTender } from "../services/sale-math.ts";

/** The item fields the register reads (getItems returns them all, loosely typed). */
interface RegItem {
  id: number;
  sku: string;
  display_title: string;
  price: number | null;
  status: string;
  quantity: number;
  condition: string | null;
  location_name: string | null;
  product_type: string;
  product_type_id: number;
  tracks_inventory: boolean;
  is_book: boolean;
  authors: string[] | null;
  taxable_override: boolean | null;
  taxable_default: boolean;
  consignor_id: number | null;
  consignor_split_pct: number | null;
}
const items = async (...a: Parameters<typeof getItems>) => (await getItems(...a)) as unknown as RegItem[];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const pctField = (b: Record<string, unknown>, key: string): number | null | undefined => {
  const v = b[key];
  if (v === undefined) return undefined;
  if (v === null || v === "" || v === 0) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new HttpProblem(400, `${key} must be a percent from 0 to 100.`);
  return Math.round(n * 100) / 100;
};

export function salesRoutes(app: FastifyInstance, deps: RegisterDeps) {
  const { db } = deps;
  const sales = { preHandler: requireStaff(db, "sales") };
  const sid = (p: unknown) => {
    const n = Number((p as { id?: string }).id);
    if (!Number.isInteger(n) || n <= 0) throw new HttpProblem(404, "Not found.");
    return n;
  };
  const sub = (p: unknown, k: string) => {
    const n = Number((p as Record<string, string>)[k]);
    if (!Number.isInteger(n) || n <= 0) throw new HttpProblem(404, "Not found.");
    return n;
  };

  /** What the register screen needs once: tax rate, café buttons, product types, whether Square and email are set up. */
  app.get("/api/register", sales, async () => {
    const cafe = await items(db, "NOT pt.tracks_inventory AND i.status = 'in_stock'", [], "pt.name, i.name");
    const types = (await db.query("SELECT id, name, taxable_default, is_book, tracks_inventory FROM product_type WHERE name <> 'Gift Card' ORDER BY id")).rows;
    const open = (
      await db.query(
        `SELECT t.id, t.number, t.type, t.created_at, s.name AS staff_name, count(l.id)::int AS line_count
         FROM txn t LEFT JOIN staff_user s ON s.id = t.staff_id LEFT JOIN txn_line l ON l.txn_id = t.id
         WHERE t.status = 'open' AND t.type IN ('sale', 'manual_sale') GROUP BY t.id, s.name ORDER BY t.id DESC`,
      )
    ).rows;
    const today = businessDate();
    return {
      taxRate: Number(await getSetting(db, "tax_rate", 0.06)),
      squareConfigured: deps.square.configured(),
      squareEnv: process.env.SQUARE_ENV || "sandbox",
      mailConfigured: deps.mailer.configured(),
      cafe: cafe.map((i) => ({ id: i.id, sku: i.sku, name: i.display_title, price: i.price, product_type: i.product_type })),
      productTypes: types,
      openSales: open,
      today,
      todayClosed: await dayClosed(db, today),
    };
  });

  app.post("/api/sales", sales, async (req) => {
    const b = body(req.body);
    const type = oneOf(b, "type", ["sale", "manual_sale"] as const) ?? "sale";
    if (type === "sale" && (await dayClosed(db, businessDate()))) throw new HttpProblem(409, "Today is already closed. Use a manual sale dated tomorrow, or reopen the day.");
    const id = await db.tx(async (q) => {
      const number = await newSaleNumber(q, type);
      const { rows } = await q.query<{ id: number }>(
        "INSERT INTO txn (number, type, status, staff_id, receipt, business_date) VALUES ($1, $2, 'open', $3, 'none', $4) RETURNING id",
        [number, type, req.staff!.id, type === "sale" ? businessDate() : null],
      );
      return rows[0]!.id;
    });
    return { sale: await loadSale(db, id) };
  });

  app.get("/api/sales", sales, async (req) => {
    const qs = req.query as Record<string, string | undefined>;
    const where: string[] = ["t.type IN ('sale', 'manual_sale')"];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (qs.status) add("t.status = ?::txn_status", qs.status);
    if (qs.date) add("t.business_date = ?::date", qs.date);
    if (qs.from) add("t.business_date >= ?::date", qs.from);
    if (qs.to) add("t.business_date <= ?::date", qs.to);
    if (qs.q) add("(t.number ILIKE ? OR t.receipt_email ILIKE $" + params.length + ")", `%${qs.q.trim()}%`);
    const { rows } = await db.query(
      `SELECT t.id, t.number, t.type, t.status, t.business_date::text AS business_date, t.created_at, t.completed_at, t.total, t.tax_total,
              s.name AS staff_name, (SELECT count(*)::int FROM txn_line l WHERE l.txn_id = t.id) AS line_count,
              (SELECT string_agg(DISTINCT tn.kind::text, ', ') FROM tender tn WHERE tn.txn_id = t.id AND tn.status IN ('captured', 'approved', 'refunded')) AS tender_kinds
       FROM txn t LEFT JOIN staff_user s ON s.id = t.staff_id
       WHERE ${where.join(" AND ")} ORDER BY t.id DESC LIMIT 300`,
      params,
    );
    return { sales: rows };
  });

  app.get("/api/sales/:id", sales, async (req) => ({ sale: await loadSale(db, sid(req.params)) }));

  /** Sale-level changes: cart discount, receipt choice and email, notes, and (manual sales) the date. */
  app.patch("/api/sales/:id", sales, async (req) => {
    const id = sid(req.params);
    const b = body(req.body);
    await db.tx(async (q) => {
      const row = await openSaleRow(q, id);
      const before = await loadSale(q, id);
      const receipt = oneOf(b, "receipt", ["email", "terminal", "none"] as const);
      const email = str(b, "receipt_email", { max: 200 });
      if (email && !EMAIL_RE.test(email)) throw new HttpProblem(400, "That email address doesn't look right.");
      if (receipt !== undefined) await q.query("UPDATE txn SET receipt = $2 WHERE id = $1", [id, receipt ?? "none"]);
      if (email !== undefined) await q.query("UPDATE txn SET receipt_email = $2 WHERE id = $1", [id, email]);
      const notes = str(b, "notes", { max: 1000 });
      if (notes !== undefined) await q.query("UPDATE txn SET notes = $2 WHERE id = $1", [id, notes]);

      if ("cart_discount" in b || "cart_discount_pct" in b) {
        await openSaleRow(q, id, { unlocked: true });
        const pct = pctField(b, "cart_discount_pct");
        const amt = pct ? 0 : (int(b, "cart_discount", { min: 0 }) ?? 0);
        await q.query("UPDATE txn SET cart_discount = $2, cart_discount_pct = $3 WHERE id = $1", [id, amt, pct ?? null]);
        const after = await loadSale(q, id);
        if (after.totals.cartDiscount !== before.totals.cartDiscount) {
          await logOverride(q, {
            txnId: id,
            field: "cart_discount",
            oldValue: before.totals.cartDiscount,
            newValue: after.totals.cartDiscount,
            staffId: req.staff!.id,
            reason: (str(b, "reason", { max: 300 }) ?? null) || (pct ? `${pct}% off` : null),
          });
        }
      }
      if (row.type === "manual_sale" && b.business_date !== undefined) {
        const d = String(b.business_date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpProblem(400, "Use a date like 2027-01-02.");
        if (d > businessDate()) throw new HttpProblem(400, "A manual sale can't be dated in the future.");
        if (await dayClosed(q, d)) throw new HttpProblem(409, `${d} is already closed.`);
        await q.query("UPDATE txn SET business_date = $2 WHERE id = $1", [id, d]);
      }
    });
    return { sale: await loadSale(db, id) };
  });

  /**
   * Add a line: an item by id, a scanned code (SKU or ISBN), or a quick-add
   * line for something not in BOSS yet (description, price, product type).
   */
  app.post("/api/sales/:id/lines", sales, async (req, reply) => {
    const id = sid(req.params);
    const b = body(req.body);
    const qty = int(b, "quantity", { min: 1, max: 999 }) ?? 1;
    let itemId = int(b, "item_id", { min: 1 }) ?? null;
    const code = str(b, "code", { max: 60 });

    if (!itemId && code) {
      const c = code.replace(/\s+/g, " ").trim();
      if (cleanGan(c)) {
        return reply.code(409).send({ error: "That's a gift card number. Use Gift card to sell or reload it, or to check its balance.", giftCard: cleanGan(c) });
      }
      if (/^[BGC]\d{6}$/i.test(c)) {
        const [it] = await items(db, "upper(i.sku) = upper($1)", [c]);
        if (!it) throw new HttpProblem(404, `No item with SKU ${c.toUpperCase()}.`);
        itemId = it.id;
      } else {
        const ids = parseIsbn(c.split(" ")[0]!);
        if (!ids) throw new HttpProblem(404, `"${c}" isn't a SKU or ISBN BOSS knows. Ring it as a quick-add line.`);
        const found = await items(db, "w.isbn13 = $1 AND i.status IN ('in_stock', 'held')", [ids.isbn13], "i.price DESC, i.id");
        if (!found.length) {
          return reply.code(404).send({ error: `No copy of ISBN ${ids.isbn13} is in stock in BOSS. Ring it as a quick-add line.`, isbn13: ids.isbn13, quickAdd: true });
        }
        if (found.length > 1) {
          return reply.code(300).send({
            error: "More than one copy of this title is in stock. Pick the one being sold.",
            choices: found.map((f) => ({ id: f.id, sku: f.sku, title: f.display_title, condition: f.condition, price: f.price, location_name: f.location_name, quantity: f.quantity })),
          });
        }
        itemId = found[0]!.id;
      }
    }

    await db.tx(async (q) => {
      await openSaleRow(q, id, { unlocked: true });
      const taxRate = Number(await getSetting(q, "tax_rate", 0.06));
      const sort = (await q.query<{ n: number }>("SELECT coalesce(max(sort), 0)::int + 1 AS n FROM txn_line WHERE txn_id = $1", [id])).rows[0]!.n;
      if (itemId) {
        const [it] = await items(q, "i.id = $1", [itemId]);
        if (!it) throw new HttpProblem(404, "Item not found.");
        if (it.price === null) throw new HttpProblem(409, `${it.sku} has no price yet.`);
        if (it.tracks_inventory) {
          if (it.status === "sold") throw new HttpProblem(409, `${it.sku} is already sold.`);
          if (it.status !== "in_stock" && it.status !== "held") throw new HttpProblem(409, `${it.sku} isn't in stock (${String(it.status).replace("_", " ")}).`);
          const inCart = (await q.query<{ n: number }>("SELECT coalesce(sum(quantity), 0)::int AS n FROM txn_line WHERE txn_id = $1 AND item_id = $2", [id, itemId])).rows[0]!.n;
          if (inCart + qty > it.quantity) throw new HttpProblem(409, `Only ${it.quantity} ${it.quantity === 1 ? "copy" : "copies"} of ${it.sku} in stock.`);
          if (inCart) {
            await q.query("UPDATE txn_line SET quantity = quantity + $3 WHERE txn_id = $1 AND item_id = $2", [id, itemId, qty]);
            return;
          }
        } else {
          const existing = await q.query<{ id: number }>("SELECT id FROM txn_line WHERE txn_id = $1 AND item_id = $2 AND line_discount = 0 AND line_discount_pct IS NULL", [id, itemId]);
          if (existing.rows[0]) {
            await q.query("UPDATE txn_line SET quantity = quantity + $2 WHERE id = $1", [existing.rows[0].id, qty]);
            return;
          }
        }
        const taxable = it.taxable_override ?? it.taxable_default;
        const desc = it.is_book ? `${it.display_title}${it.authors?.length ? ` (${it.authors[0]})` : ""}` : it.display_title;
        await q.query(
          `INSERT INTO txn_line (txn_id, item_id, description, quantity, list_price, unit_price, taxable, tax_rate, product_type_id,
             consignor_id, consignor_split_pct, sort)
           VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11)`,
          [id, itemId, desc.slice(0, 300), qty, it.price, taxable, taxRate, it.product_type_id, it.consignor_id, it.consignor_id ? it.consignor_split_pct : null, sort],
        );
        return;
      }
      if (b.gift_card !== undefined) {
        const g = body(b.gift_card);
        const gan = cleanGan(String(g.gan ?? ""));
        if (!gan) throw new HttpProblem(400, "A Square gift card number is 16 digits starting with 7783.");
        const amount = int(g, "amount", { required: true, min: 100, max: 200_000 })!;
        const dup = await q.query("SELECT 1 FROM txn_line WHERE txn_id = $1 AND gift_card_gan = $2", [id, gan]);
        if (dup.rows[0]) throw new HttpProblem(409, "That gift card is already on this sale.");
        if (!deps.square.configured()) throw new HttpProblem(503, "Square isn't set up yet, so gift cards can't be sold here.");
        const card = await deps.square.giftCardByGan(gan);
        if (card && card.state !== "ACTIVE" && card.state !== "PENDING") {
          throw new HttpProblem(409, `Square says this card is ${card.state.toLowerCase()}. It can't be loaded.`);
        }
        const action = card?.state === "ACTIVE" ? "load" : "activate";
        const gcType = (await q.query<{ id: number }>("SELECT id FROM product_type WHERE name = 'Gift Card'")).rows[0]!.id;
        await q.query(
          `INSERT INTO txn_line (txn_id, description, quantity, list_price, unit_price, taxable, tax_rate, product_type_id, sort,
             gift_card_gan, gift_card_action, gift_card_id, gift_card_status)
           VALUES ($1, $2, 1, $3, $3, false, $4, $5, $6, $7, $8, $9, 'pending')`,
          [id, `${action === "load" ? "Gift card reload" : "Gift card"} ····${gan.slice(-4)}`, amount, taxRate, gcType, sort, gan, action, card?.id ?? null],
        );
        return;
      }
      const quick = body(b.quick);
      const description = str(quick, "description", { required: true, max: 300 })!;
      const price = int(quick, "price", { required: true, min: 0, max: 10_000_000 })!;
      const typeId = int(quick, "product_type_id", { required: true, min: 1 })!;
      const pt = (await q.query<{ taxable_default: boolean; name: string }>("SELECT taxable_default, name FROM product_type WHERE id = $1", [typeId])).rows[0];
      if (!pt) throw new HttpProblem(400, "Unknown product type.");
      if (pt.name === "Gift Card") throw new HttpProblem(400, "Use Gift card to sell a gift card, so it gets loaded.");
      await q.query(
        `INSERT INTO txn_line (txn_id, description, quantity, list_price, unit_price, taxable, tax_rate, product_type_id, quick_add, sort)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, true, $8)`,
        [id, description, int(quick, "quantity", { min: 1, max: 999 }) ?? qty, price, pt.taxable_default, taxRate, typeId, sort],
      );
    });
    return { sale: await loadSale(db, id) };
  });

  /** Change a line: quantity, price override, line discount. Each price or discount change is logged. */
  app.patch("/api/sales/:id/lines/:lineId", sales, async (req) => {
    const id = sid(req.params);
    const lineId = sub(req.params, "lineId");
    const b = body(req.body);
    await db.tx(async (q) => {
      await openSaleRow(q, id, { unlocked: true });
      const before = (await loadSale(q, id)).lines.find((l) => l.id === lineId);
      if (!before) throw new HttpProblem(404, "Line not found.");
      if (before.gift_card_gan) throw new HttpProblem(409, "To change a gift card's amount, remove it and add it again.");
      const reason = str(b, "reason", { max: 300 }) ?? null;
      const qty = int(b, "quantity", { min: 1, max: 999 });
      if (qty) {
        if (before.item_id && before.tracks_inventory) {
          const { rows } = await q.query<{ quantity: number }>("SELECT quantity FROM item WHERE id = $1", [before.item_id]);
          if (qty > (rows[0]?.quantity ?? 0)) throw new HttpProblem(409, `Only ${rows[0]?.quantity ?? 0} in stock.`);
        }
        await q.query("UPDATE txn_line SET quantity = $2 WHERE id = $1", [lineId, qty]);
      }
      const price = int(b, "unit_price", { min: 0, max: 10_000_000 });
      if (price !== undefined && price !== null && price !== before.unit_price) {
        await q.query("UPDATE txn_line SET unit_price = $2 WHERE id = $1", [lineId, price]);
        if (!before.quick_add) await logOverride(q, { txnId: id, lineId, field: "price", oldValue: before.unit_price, newValue: price, staffId: req.staff!.id, reason });
      }
      if ("line_discount" in b || "line_discount_pct" in b) {
        const pct = pctField(b, "line_discount_pct");
        const amt = pct ? 0 : (int(b, "line_discount", { min: 0 }) ?? 0);
        await q.query("UPDATE txn_line SET line_discount = $2, line_discount_pct = $3 WHERE id = $1", [lineId, amt, pct ?? null]);
        const after = (await loadSale(q, id)).lines.find((l) => l.id === lineId)!;
        const oldDisc = (before.gross ?? 0) - (before.net ?? 0) - (before.cart_share ?? 0);
        const newDisc = (after.gross ?? 0) - (after.net ?? 0) - (after.cart_share ?? 0);
        await q.query("UPDATE txn_line SET line_discount = $2 WHERE id = $1", [lineId, newDisc]);
        if (newDisc !== oldDisc) {
          await logOverride(q, { txnId: id, lineId, field: "line_discount", oldValue: oldDisc, newValue: newDisc, staffId: req.staff!.id, reason: reason || (pct ? `${pct}% off` : null) });
        }
      }
      const desc = str(b, "description", { max: 300 });
      if (desc && before.quick_add) await q.query("UPDATE txn_line SET description = $2 WHERE id = $1", [lineId, desc]);
    });
    return { sale: await loadSale(db, id) };
  });

  app.delete("/api/sales/:id/lines/:lineId", sales, async (req) => {
    const id = sid(req.params);
    await db.tx(async (q) => {
      await openSaleRow(q, id, { unlocked: true });
      await q.query("DELETE FROM txn_line WHERE id = $1 AND txn_id = $2", [sub(req.params, "lineId"), id]);
    });
    return { sale: await loadSale(db, id) };
  });

  /**
   * Take a payment.
   *  cash  {given}             change is worked out here
   *  card / square_gift_card {amount}  sent to the Terminal (a gift card may approve less)
   *  comp  {amount?, note}     writes the rest (or an amount) off; a reason is required
   * On a manual sale every kind is recorded as taken elsewhere, with no Terminal.
   */
  app.post("/api/sales/:id/tenders", sales, async (req) => {
    const id = sid(req.params);
    const b = body(req.body);
    const kind = oneOf(b, "kind", ["cash", "card", "square_gift_card", "comp"] as const);
    if (!kind) throw new HttpProblem(400, "Choose how it's being paid.");
    const sale = await loadSale(db, id);
    if (sale.status !== "open") throw new HttpProblem(409, "This sale is already finished.");
    if (!sale.lines.length) throw new HttpProblem(409, "Add something to the sale first.");
    if (sale.totals.pending) throw new HttpProblem(409, "Finish or cancel the Terminal payment in progress first.");
    const due = sale.totals.due;
    if (due <= 0 && sale.totals.total > 0) throw new HttpProblem(409, "Nothing is due.");
    const note = str(b, "note", { max: 300 }) ?? null;
    const manual = sale.type === "manual_sale";
    // A gift card can't buy a gift card, and a comp can't give one away.
    if ((kind === "square_gift_card" || kind === "comp") && sale.totals.giftCards > 0) {
      const used = sale.tenders
        .filter((x) => (x.kind === "square_gift_card" || x.kind === "comp") && (x.status === "approved" || x.status === "pending"))
        .reduce((a, x) => a + (x.status === "pending" ? (x.requested ?? 0) : x.amount), 0);
      const room = Math.max(sale.totals.total - sale.totals.giftCards - used, 0);
      if (room <= 0) throw new HttpProblem(409, `Gift cards on this sale (${money(sale.totals.giftCards)}) have to be paid with cash or a card.`);
      const asked = int(b, "amount", { min: 1 }) ?? Math.min(due, room);
      if (asked > room) throw new HttpProblem(409, `Only ${money(room)} can go on a ${kind === "comp" ? "comp" : "gift card"}: the gift cards being bought (${money(sale.totals.giftCards)}) need cash or a card.`);
      b.amount = asked;
    }

    if (kind === "cash") {
      const given = int(b, "given", { min: 1, max: 10_000_000 }) ?? int(b, "amount", { min: 1, max: 10_000_000 });
      if (!given) throw new HttpProblem(400, "Enter the cash handed over.");
      const { applied, change } = cashTender(due, given);
      await db.query(
        "INSERT INTO tender (txn_id, kind, amount, change_given, cash_given, status, staff_id, note) VALUES ($1, 'cash', $2, $3, $4, 'approved', $5, $6)",
        [id, applied, change, given, req.staff!.id, note],
      );
    } else if (kind === "comp") {
      if (!note) throw new HttpProblem(400, "Say why this is comped (for example, \"Author event\" or \"Damaged, given away\").");
      const amount = int(b, "amount", { min: 1, max: due }) ?? due;
      await db.query("INSERT INTO tender (txn_id, kind, amount, status, staff_id, note) VALUES ($1, 'comp', $2, 'approved', $3, $4)", [id, amount, req.staff!.id, note]);
    } else {
      const amount = int(b, "amount", { min: 1, max: due }) ?? due;
      if (manual) {
        // Taken on the Square app or Reader during an outage: recorded, not charged.
        await db.query(
          "INSERT INTO tender (txn_id, kind, amount, requested, status, staff_id, note) VALUES ($1, $2::tender_kind, $3, $3, 'approved', $4, $5)",
          [id, kind, amount, req.staff!.id, note ?? "Taken outside BOSS"],
        );
      } else {
        if (!deps.square.configured()) throw new HttpProblem(503, "The Square Terminal isn't set up yet (Settings → Square).");
        const { rows } = await db.query<{ id: number }>(
          "INSERT INTO tender (txn_id, kind, amount, requested, status, staff_id) VALUES ($1, $2::tender_kind, 0, $3, 'pending', $4) RETURNING id",
          [id, kind, amount, req.staff!.id],
        );
        const tid = rows[0]!.id;
        try {
          const c = await deps.square.createCheckout(amount, {
            reference: `${sale.number}-${tid}`,
            note: `${sale.number} (${kind === "card" ? "card" : "gift card"})`,
            partial: kind === "square_gift_card",
          });
          await db.query("UPDATE tender SET square_checkout_id = $2 WHERE id = $1", [tid, c.id]);
        } catch (e) {
          await db.query("UPDATE tender SET status = 'failed', error = $2 WHERE id = $1", [tid, (e as Error).message.slice(0, 500)]);
          throw new HttpProblem(502, `The Terminal didn't take the payment request: ${(e as Error).message}`);
        }
      }
    }
    return { sale: await finishIfPaid(id, req.staff!.id) };
  });

  /** Poll a Terminal payment (the register calls this every couple of seconds while it's in progress). */
  app.get("/api/sales/:id/tenders/:tenderId", sales, async (req) => {
    const id = sid(req.params);
    await refreshTerminalTender(deps, sub(req.params, "tenderId"));
    return { sale: await finishIfPaid(id, req.staff!.id) };
  });

  /** Remove a payment before the sale completes: cancels the Terminal request or the card approval. */
  app.delete("/api/sales/:id/tenders/:tenderId", sales, async (req) => {
    const id = sid(req.params);
    const tid = sub(req.params, "tenderId");
    const sale = await loadSale(db, id);
    if (sale.status !== "open") throw new HttpProblem(409, "This sale is finished. Void it instead.");
    const t = sale.tenders.find((x) => x.id === tid);
    if (!t) throw new HttpProblem(404, "Payment not found.");
    if (t.status === "pending" && t.square_checkout_id) {
      try {
        await deps.square.cancelCheckout(t.square_checkout_id);
      } catch {
        /* it may have just finished: check below */
      }
      await refreshTerminalTender(deps, tid);
      const now = (await loadSale(db, id)).tenders.find((x) => x.id === tid)!;
      if (now.status === "pending") {
        await db.query("UPDATE tender SET status = 'canceled', error = 'Cancelled from BOSS' WHERE id = $1", [tid]);
        return { sale: await loadSale(db, id) };
      }
      t.status = now.status;
      t.square_payment_id = now.square_payment_id;
    }
    if (t.status === "approved" && t.square_payment_id && sale.type === "sale") {
      await deps.square.cancelPayment(t.square_payment_id);
    }
    if (t.status === "approved" || t.status === "pending") {
      await db.query("UPDATE tender SET status = 'canceled', error = coalesce(error, 'Removed') WHERE id = $1", [tid]);
    }
    return { sale: await loadSale(db, id) };
  });

  /** Complete a $0 sale, or retry completion after a capture error. */
  app.post("/api/sales/:id/complete", sales, async (req) => ({ sale: await completeSale(deps, sid(req.params), req.staff!.id) }));

  /** Give up on an open sale: Terminal requests and approvals are cancelled, so no money moves. */
  app.post("/api/sales/:id/abandon", sales, async (req) => {
    const id = sid(req.params);
    const sale = await loadSale(db, id);
    if (sale.status !== "open") throw new HttpProblem(409, "Only an open sale can be abandoned. Void a completed sale instead.");
    for (const t of sale.tenders) {
      try {
        if (t.status === "pending" && t.square_checkout_id) await deps.square.cancelCheckout(t.square_checkout_id);
        if (t.status === "approved" && t.square_payment_id && sale.type === "sale") await deps.square.cancelPayment(t.square_payment_id);
      } catch {
        /* an approval left behind expires by itself */
      }
    }
    await db.tx(async (q) => {
      await q.query("UPDATE tender SET status = 'canceled', error = coalesce(error, 'Sale abandoned') WHERE txn_id = $1 AND status IN ('pending', 'approved')", [id]);
      await q.query("UPDATE txn SET status = 'voided', voided_at = now(), voided_by = $2, void_reason = 'Abandoned before payment' WHERE id = $1", [id, req.staff!.id]);
    });
    return { sale: await loadSale(db, id) };
  });

  /**
   * Void a completed sale, the same store day and before the day is closed.
   * Cards and gift cards are refunded through Square; cash goes back from the
   * drawer; items return to stock; consignor shares are reversed.
   */
  app.post("/api/sales/:id/void", sales, async (req) => {
    const id = sid(req.params);
    const reason = str(body(req.body), "reason", { required: true, max: 300 })!;
    const sale = await loadSale(db, id);
    if (sale.status !== "completed") throw new HttpProblem(409, "Only a completed sale can be voided.");
    if (sale.business_date !== businessDate()) throw new HttpProblem(409, "Only today's sales can be voided. Earlier sales are fixed with a return (Release 3).");
    if (await dayClosed(db, sale.business_date!)) throw new HttpProblem(409, "Today is closed, so its sales can't be voided.");

    // Take the money back off any gift cards this sale loaded, before refunding anything.
    for (const l of sale.lines) {
      if (!l.gift_card_gan || l.gift_card_status !== "done" || !l.gift_card_id) continue;
      try {
        await deps.square.unfundGiftCard({ id: l.gift_card_id, amount: l.gross ?? l.unit_price, key: `boss-gc-void-${l.id}` });
        await db.query("UPDATE txn_line SET gift_card_status = 'reversed' WHERE id = $1", [l.id]);
      } catch (e) {
        throw new HttpProblem(409, `The gift card ····${l.gift_card_gan.slice(-4)} couldn't be taken back (${(e as Error).message}). If it has been spent, the sale can't be voided. Nothing was changed.`);
      }
    }

    const problems: string[] = [];
    for (const t of sale.tenders) {
      if (t.status !== "captured") continue;
      if ((t.kind === "card" || t.kind === "square_gift_card") && t.square_payment_id && sale.type === "sale") {
        try {
          const r = await deps.square.refundPayment(t.square_payment_id, t.amount, `Void ${sale.number}: ${reason}`);
          await db.query("UPDATE tender SET status = 'refunded', square_refund_id = $2 WHERE id = $1", [t.id, r.refundId]);
        } catch (e) {
          problems.push(`${money(t.amount)} ${t.kind === "card" ? "card" : "gift card"}: ${(e as Error).message}`);
        }
      } else {
        await db.query("UPDATE tender SET status = 'refunded' WHERE id = $1", [t.id]);
      }
    }
    if (problems.length) throw new HttpProblem(502, `Square didn't refund: ${problems.join("; ")}. Nothing else was changed; try the void again.`);

    await db.tx(async (q) => {
      for (const l of sale.lines) {
        if (l.item_id && l.tracks_inventory) {
          await q.query(
            `UPDATE item SET quantity = CASE WHEN status = 'sold' THEN $2 ELSE quantity + $2 END, status = 'in_stock', updated_at = now() WHERE id = $1`,
            [l.item_id, l.quantity],
          );
          await logEvent(q, l.item_id, "restocked", { quantity: l.quantity, staffId: req.staff!.id, txnId: id, note: `Sale ${sale.number} voided: ${reason}` });
        }
        if (l.consignor_id && l.consignor_share) {
          await q.query(
            "INSERT INTO consignment_entry (consignor_id, item_id, txn_id, kind, gross_sale, amount, note) VALUES ($1, $2, $3, 'return_reversal', $4, $5, $6)",
            [l.consignor_id, l.item_id, id, -(l.net ?? 0), -l.consignor_share, `${sale.number} voided`],
          );
        }
      }
      await q.query("UPDATE txn SET status = 'voided', voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1", [id, req.staff!.id, reason]);
    });
    const cash = sale.tenders.filter((t) => t.kind === "cash" && t.status === "captured").reduce((a, t) => a + t.amount, 0);
    return { sale: await loadSale(db, id), cashToReturn: cash };
  });

  app.post("/api/sales/:id/receipt", sales, async (req) => {
    const id = sid(req.params);
    const email = str(body(req.body), "email", { required: true, max: 200 })!;
    if (!EMAIL_RE.test(email)) throw new HttpProblem(400, "That email address doesn't look right.");
    const sale = await loadSale(db, id);
    if (sale.status !== "completed") throw new HttpProblem(409, "Receipts go out for completed sales.");
    await sendReceipt(deps, sale, email);
    return { sale: await loadSale(db, id) };
  });

  /** Retry loading gift cards on a completed sale (for example, if Square was unreachable). */
  app.post("/api/sales/:id/gift-cards/retry", sales, async (req) => {
    const id = sid(req.params);
    await fundGiftCards(deps, id);
    return { sale: await loadSale(db, id) };
  });

  /** A gift card's state and balance, by the number on the card. */
  app.get("/api/gift-cards/:gan", sales, async (req) => {
    const gan = cleanGan((req.params as { gan: string }).gan);
    if (!gan) throw new HttpProblem(400, "A Square gift card number is 16 digits starting with 7783.");
    if (!deps.square.configured()) throw new HttpProblem(503, "Square isn't set up yet.");
    const card = await deps.square.giftCardByGan(gan);
    return { gan, card, status: !card ? "new" : card.state.toLowerCase() };
  });

  async function finishIfPaid(id: number, staffId: number) {
    const s = await loadSale(db, id);
    if (s.status === "open" && s.lines.length && !s.totals.pending && s.totals.paid >= s.totals.total && s.totals.total > 0) {
      try {
        return await completeSale(deps, id, staffId);
      } catch (e) {
        if (e instanceof HttpProblem && e.statusCode === 502) return loadSale(db, id); // capture error shown on the tender
        throw e;
      }
    }
    return s;
  }
}
