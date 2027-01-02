/**
 * Daily close, reports, and the consignment ledger.
 *
 * Daily close compares three things for one store day:
 *   cash:   float + cash kept from sales  vs  what staff count in the drawer
 *   cards:  BOSS's captured card and gift card payments  vs  Square's completed payments
 *   comps:  written-off sales, listed apart; they are neither cash nor card
 * Closing a day locks it: no new sales, manual sales or voids for that date.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { toCsv } from "../../lib/csv.ts";
import { HttpProblem, requireStaff } from "../auth.ts";
import type { Queryable } from "../db.ts";
import { body, int, str } from "../http.ts";
import { businessDate, dayBounds, getSetting, type RegisterDeps } from "../sales.ts";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateParam = (v: unknown, what = "date") => {
  const s = String(v ?? "");
  if (!DATE_RE.test(s)) throw new HttpProblem(400, `Use a ${what} like 2027-01-02.`);
  return s;
};
const dollars = (c: unknown) => (c === null || c === undefined ? "" : (Number(c) / 100).toFixed(2));

function sendCsv(reply: FastifyReply, name: string, columns: string[], rows: Record<string, unknown>[]) {
  reply.header("Content-Type", "text/csv; charset=utf-8").header("Content-Disposition", `attachment; filename="${name}"`);
  return toCsv(columns, rows);
}

export async function daySummary(q: Queryable, date: string) {
  const sales = (
    await q.query<Record<string, number>>(
      `SELECT count(*)::int AS count, coalesce(sum(subtotal), 0)::int AS subtotal, coalesce(sum(discount_total), 0)::int AS discounts,
              coalesce(sum(tax_total), 0)::int AS tax, coalesce(sum(total), 0)::int AS total,
              count(*) FILTER (WHERE type = 'manual_sale')::int AS manual_count
       FROM txn WHERE business_date = $1 AND status = 'completed' AND type IN ('sale', 'manual_sale')`,
      [date],
    )
  ).rows[0]!;
  const voided = (
    await q.query<Record<string, number>>(
      `SELECT count(*)::int AS count, coalesce(sum(total), 0)::int AS total FROM txn
       WHERE business_date = $1 AND status = 'voided' AND total IS NOT NULL AND type IN ('sale', 'manual_sale')`,
      [date],
    )
  ).rows[0]!;
  const tenders = (
    await q.query<{ kind: string; manual: boolean; amount: number; count: number }>(
      `SELECT tn.kind::text AS kind, t.type = 'manual_sale' AS manual, sum(tn.amount)::int AS amount, count(*)::int AS count
       FROM tender tn JOIN txn t ON t.id = tn.txn_id
       WHERE t.business_date = $1 AND t.status = 'completed' AND tn.status = 'captured' AND t.type IN ('sale', 'manual_sale')
       GROUP BY 1, 2 ORDER BY 1, 2`,
      [date],
    )
  ).rows;
  const byType = (
    await q.query(
      `SELECT coalesce(pt.name, 'Other') AS product_type, sum(l.quantity)::int AS quantity,
              sum(l.unit_price * l.quantity - l.line_discount - l.cart_discount_share)::int AS net, sum(l.tax_amount)::int AS tax
       FROM txn_line l JOIN txn t ON t.id = l.txn_id LEFT JOIN product_type pt ON pt.id = l.product_type_id
       WHERE t.business_date = $1 AND t.status = 'completed' AND t.type IN ('sale', 'manual_sale')
       GROUP BY 1 ORDER BY 3 DESC`,
      [date],
    )
  ).rows;
  const taxable = (
    await q.query<{ taxable: number; exempt: number; gift_cards: number }>(
      `SELECT coalesce(sum(l.unit_price * l.quantity - l.line_discount - l.cart_discount_share) FILTER (WHERE l.taxable), 0)::int AS taxable,
              coalesce(sum(l.unit_price * l.quantity - l.line_discount - l.cart_discount_share) FILTER (WHERE NOT l.taxable AND l.gift_card_gan IS NULL), 0)::int AS exempt,
              coalesce(sum(l.unit_price * l.quantity) FILTER (WHERE l.gift_card_gan IS NOT NULL), 0)::int AS gift_cards
       FROM txn_line l JOIN txn t ON t.id = l.txn_id
       WHERE t.business_date = $1 AND t.status = 'completed' AND t.type IN ('sale', 'manual_sale')`,
      [date],
    )
  ).rows[0]!;
  const comps = (
    await q.query(
      `SELECT t.id AS sale_id, t.number, tn.amount, tn.note, s.name AS staff_name
       FROM tender tn JOIN txn t ON t.id = tn.txn_id LEFT JOIN staff_user s ON s.id = tn.staff_id
       WHERE t.business_date = $1 AND t.status = 'completed' AND tn.status = 'captured' AND tn.kind = 'comp' ORDER BY t.id`,
      [date],
    )
  ).rows;
  const open = (
    await q.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM txn WHERE status = 'open' AND type IN ('sale', 'manual_sale') AND (business_date = $1 OR business_date IS NULL)",
      [date],
    )
  ).rows[0]!.n;

  const sum = (kind: string, manual?: boolean) =>
    tenders.filter((t) => t.kind === kind && (manual === undefined || t.manual === manual)).reduce((a, t) => a + t.amount, 0);
  const float = Number(await getSetting(q, "cash_float", 10000));
  const cash = sum("cash");
  return {
    date,
    sales,
    voided,
    tenders,
    byType,
    taxable,
    comps,
    openSales: open,
    float,
    cash,
    expectedCash: float + cash,
    /** Card and gift card taken on the Terminal through BOSS. */
    terminalTotal: sum("card", false) + sum("square_gift_card", false),
    /** Card and gift card taken on the Square app or Reader and entered as manual sales: also in Square's totals. */
    manualCardTotal: sum("card", true) + sum("square_gift_card", true),
    compTotal: sum("comp"),
    /** Gift cards sold or reloaded: money owed back to customers, not sales. */
    giftCardsSold: taxable.gift_cards,
  };
}

export function closeRoutes(app: FastifyInstance, deps: RegisterDeps) {
  const { db } = deps;
  const sales = { preHandler: requireStaff(db, "sales") };
  const manager = { preHandler: requireStaff(db, "manager") };

  app.get("/api/close/:date", sales, async (req) => {
    const date = (req.params as { date: string }).date === "today" ? businessDate() : dateParam((req.params as { date: string }).date);
    const summary = await daySummary(db, date);
    const closed = (
      await db.query(
        `SELECT d.*, d.business_date::text AS business_date, s.name AS closed_by_name FROM day_close d
         JOIN staff_user s ON s.id = d.closed_by WHERE d.business_date = $1`,
        [date],
      )
    ).rows[0];
    let square: { total: number; count: number; payouts: { id: string; arrival: string; amount: number; status: string }[] } | null = null;
    let squareError: string | null = null;
    if (deps.square.configured()) {
      try {
        const { from, to } = dayBounds(date);
        const p = await deps.square.paymentsTotal(from, to);
        const payouts = await deps.square.payouts(new Date(from.getTime() - 86400000), new Date(to.getTime() + 86400000)).catch(() => []);
        square = { ...p, payouts: payouts.filter((x) => x.arrival === date) };
      } catch (e) {
        squareError = (e as Error).message;
      }
    }
    return { summary, closed: closed ?? null, square, squareError, today: businessDate() };
  });

  app.post("/api/close/:date", sales, async (req) => {
    const date = dateParam((req.params as { date: string }).date);
    if (date > businessDate()) throw new HttpProblem(400, "That day hasn't happened yet.");
    const b = body(req.body);
    const counted = int(b, "counted_cash", { required: true, min: 0, max: 100_000_000 })!;
    const notes = str(b, "notes", { max: 1000 }) ?? null;
    const squareTotal = int(b, "square_total", { min: 0 });
    const squareNote = str(b, "square_note", { max: 500 }) ?? null;
    return db.tx(async (q) => {
      if ((await q.query("SELECT 1 FROM day_close WHERE business_date = $1", [date])).rows[0]) throw new HttpProblem(409, `${date} is already closed.`);
      const s = await daySummary(q, date);
      if (s.openSales) throw new HttpProblem(409, `Finish or abandon the ${s.openSales} open sale${s.openSales === 1 ? "" : "s"} first.`);
      await q.query(
        `INSERT INTO day_close (business_date, float_cents, cash_sales, expected_cash, counted_cash, over_short, card_total, square_total,
           square_note, comp_total, tax_total, sales_count, notes, closed_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [date, s.float, s.cash, s.expectedCash, counted, counted - s.expectedCash, s.terminalTotal + s.manualCardTotal, squareTotal ?? null, squareNote, s.compTotal, s.sales.tax, s.sales.count, notes, req.staff!.id],
      );
      return { ok: true, overShort: counted - s.expectedCash };
    });
  });

  /** Reopen a closed day (Manager): for a miscount or a sale that was missed. */
  app.delete("/api/close/:date", manager, async (req) => {
    const date = dateParam((req.params as { date: string }).date);
    const { rows } = await db.query("DELETE FROM day_close WHERE business_date = $1 RETURNING business_date", [date]);
    if (!rows[0]) throw new HttpProblem(404, "That day isn't closed.");
    await db.query("INSERT INTO audit_log (actor, action, entity, before, after) VALUES ($1, 'day_reopened', $2, NULL, NULL)", [`staff:${req.staff!.id}`, `day:${date}`]);
    return { ok: true };
  });

  app.get("/api/closes", sales, async () => {
    const { rows } = await db.query(
      `SELECT d.business_date::text AS business_date, d.counted_cash, d.expected_cash, d.over_short, d.card_total, d.square_total, d.comp_total,
              d.tax_total, d.sales_count, s.name AS closed_by_name, d.closed_at
       FROM day_close d JOIN staff_user s ON s.id = d.closed_by ORDER BY d.business_date DESC LIMIT 120`,
    );
    return { closes: rows };
  });

  // ---------- Reports ----------

  const range = (qs: Record<string, string | undefined>) => {
    const today = businessDate();
    const from = qs.from ? dateParam(qs.from, "start date") : today.slice(0, 8) + "01";
    const to = qs.to ? dateParam(qs.to, "end date") : today;
    if (from > to) throw new HttpProblem(400, "The start date is after the end date.");
    return { from, to };
  };

  /** Every line sold, one row each. */
  app.get("/api/reports/sales", sales, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    const { from, to } = range(qs);
    const params: unknown[] = [from, to];
    let extra = "";
    if (qs.product_type_id) {
      params.push(Number(qs.product_type_id));
      extra += ` AND l.product_type_id = $${params.length}`;
    }
    if (qs.staff_id) {
      params.push(Number(qs.staff_id));
      extra += ` AND t.staff_id = $${params.length}`;
    }
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT t.business_date::text AS date, t.number AS sale, CASE t.type WHEN 'manual_sale' THEN 'Manual sale' ELSE 'Sale' END AS type,
              i.sku, l.description, coalesce(pt.name, '') AS product_type, l.quantity,
              (l.unit_price * l.quantity) AS gross, (l.line_discount + l.cart_discount_share) AS discount,
              (l.unit_price * l.quantity - l.line_discount - l.cart_discount_share) AS net, l.tax_amount AS tax,
              CASE WHEN l.taxable THEN 'yes' ELSE 'no' END AS taxable, coalesce(c.name, '') AS consignor, l.consignor_share,
              s.name AS staff, CASE WHEN l.quick_add THEN 'yes' ELSE '' END AS quick_add,
              (SELECT string_agg(tn.kind::text, '+') FROM tender tn WHERE tn.txn_id = t.id AND tn.status = 'captured') AS paid_by
       FROM txn_line l JOIN txn t ON t.id = l.txn_id LEFT JOIN item i ON i.id = l.item_id
       LEFT JOIN product_type pt ON pt.id = l.product_type_id LEFT JOIN consignor c ON c.id = l.consignor_id
       LEFT JOIN staff_user s ON s.id = t.staff_id
       WHERE t.status = 'completed' AND t.type IN ('sale', 'manual_sale') AND t.business_date BETWEEN $1 AND $2 ${extra}
       ORDER BY t.business_date, t.id, l.sort, l.id`,
      params,
    );
    const totals = rows.reduce<Record<string, number>>(
      (a, r) => {
        for (const k of ["gross", "discount", "net", "tax", "consignor_share"]) a[k] = (a[k] ?? 0) + Number(r[k]);
        return a;
      },
      { gross: 0, discount: 0, net: 0, tax: 0, consignor_share: 0 },
    );
    if (qs.format === "csv") {
      const money = ["gross", "discount", "net", "tax", "consignor_share"];
      return sendCsv(
        reply,
        `boss-sales-${from}-to-${to}.csv`,
        ["date", "sale", "type", "sku", "description", "product_type", "quantity", "gross", "discount", "net", "tax", "taxable", "consignor", "consignor_share", "paid_by", "staff", "quick_add"],
        rows.map((r) => ({ ...r, ...Object.fromEntries(money.map((k) => [k, dollars(r[k])])) })),
      );
    }
    return { from, to, rows, totals };
  });

  /** Michigan sales tax: taxable sales, exempt sales and tax collected, by day. */
  app.get("/api/reports/tax", sales, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    const { from, to } = qs.month
      ? (() => {
          if (!/^\d{4}-\d{2}$/.test(qs.month!)) throw new HttpProblem(400, "Use a month like 2027-01.");
          const [y, m] = qs.month!.split("-").map(Number) as [number, number];
          const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
          return { from: `${qs.month}-01`, to: `${qs.month}-${String(last).padStart(2, "0")}` };
        })()
      : range(qs);
    const { rows } = await db.query<Record<string, number | string>>(
      `SELECT t.business_date::text AS date,
              coalesce(sum(l.unit_price * l.quantity - l.line_discount - l.cart_discount_share) FILTER (WHERE l.taxable), 0)::int AS taxable_sales,
              coalesce(sum(l.unit_price * l.quantity - l.line_discount - l.cart_discount_share) FILTER (WHERE NOT l.taxable), 0)::int AS exempt_sales,
              coalesce(sum(l.tax_amount), 0)::int AS tax_collected,
              coalesce(sum(l.tax_amount) FILTER (WHERE EXISTS (SELECT 1 FROM tender tn WHERE tn.txn_id = t.id AND tn.kind = 'comp' AND tn.status = 'captured')), 0)::int AS tax_on_comped_sales
       FROM txn_line l JOIN txn t ON t.id = l.txn_id
       WHERE t.status = 'completed' AND t.type IN ('sale', 'manual_sale') AND t.business_date BETWEEN $1 AND $2
         AND l.gift_card_gan IS NULL
       GROUP BY 1 ORDER BY 1`,
      [from, to],
    );
    const totals = { taxable_sales: 0, exempt_sales: 0, tax_collected: 0, tax_on_comped_sales: 0 };
    for (const r of rows) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += Number(r[k]);
    if (qs.format === "csv") {
      return sendCsv(
        reply,
        `boss-sales-tax-${from}-to-${to}.csv`,
        ["date", "taxable_sales", "exempt_sales", "tax_collected", "tax_on_comped_sales"],
        [...rows, { date: "Total", ...totals }].map((r) => ({ ...r, taxable_sales: dollars(r.taxable_sales), exempt_sales: dollars(r.exempt_sales), tax_collected: dollars(r.tax_collected), tax_on_comped_sales: dollars(r.tax_on_comped_sales) })),
      );
    }
    return { from, to, rows, totals };
  });

  /** Comps: sales written off without cash or card, tracked apart. */
  app.get("/api/reports/comps", sales, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    const { from, to } = range(qs);
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT t.business_date::text AS date, t.id AS sale_id, t.number AS sale, tn.amount, tn.note AS reason, s.name AS staff,
              (SELECT string_agg(l.description, '; ' ORDER BY l.sort, l.id) FROM txn_line l WHERE l.txn_id = t.id) AS items,
              t.total AS sale_total, t.tax_total AS sale_tax
       FROM tender tn JOIN txn t ON t.id = tn.txn_id LEFT JOIN staff_user s ON s.id = tn.staff_id
       WHERE tn.kind = 'comp' AND tn.status = 'captured' AND t.status = 'completed' AND t.business_date BETWEEN $1 AND $2
       ORDER BY t.business_date, t.id`,
      [from, to],
    );
    const total = rows.reduce((a, r) => a + Number(r.amount), 0);
    if (qs.format === "csv") {
      return sendCsv(
        reply,
        `boss-comps-${from}-to-${to}.csv`,
        ["date", "sale", "amount", "reason", "items", "sale_total", "sale_tax", "staff"],
        rows.map((r) => ({ ...r, amount: dollars(r.amount), sale_total: dollars(r.sale_total), sale_tax: dollars(r.sale_tax) })),
      );
    }
    return { from, to, rows, total };
  });

  /** Every price override and manual discount, with before and after. */
  app.get("/api/reports/overrides", sales, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    const { from, to } = range(qs);
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT (o.at AT TIME ZONE $3)::date::text AS date, t.id AS sale_id, t.number AS sale, o.field, l.description,
              o.old_value, o.new_value, o.reason, s.name AS staff, t.status AS sale_status
       FROM override o JOIN txn t ON t.id = o.txn_id LEFT JOIN txn_line l ON l.id = o.txn_line_id JOIN staff_user s ON s.id = o.staff_id
       WHERE (o.at AT TIME ZONE $3)::date BETWEEN $1 AND $2 ORDER BY o.at`,
      [from, to, process.env.STORE_TZ || "America/Detroit"],
    );
    if (qs.format === "csv") {
      return sendCsv(
        reply,
        `boss-overrides-${from}-to-${to}.csv`,
        ["date", "sale", "sale_status", "field", "description", "old_value", "new_value", "reason", "staff"],
        rows.map((r) => ({ ...r, old_value: dollars(r.old_value), new_value: dollars(r.new_value) })),
      );
    }
    return { from, to, rows };
  });

  // ---------- Consignment ----------

  app.get("/api/consignors/:id/ledger", manager, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const c = (await db.query("SELECT id, name, default_split_pct, payout_notes FROM consignor WHERE id = $1", [id])).rows[0];
    if (!c) throw new HttpProblem(404, "Consignor not found.");
    const { rows } = await db.query(
      `SELECT e.id, e.at, e.kind, e.gross_sale, e.amount, e.note, t.id AS txn_id, t.number, i.sku, i.id AS item_id
       FROM consignment_entry e LEFT JOIN txn t ON t.id = e.txn_id LEFT JOIN item i ON i.id = e.item_id
       WHERE e.consignor_id = $1 ORDER BY e.at DESC, e.id DESC`,
      [id],
    );
    const balance = rows.reduce((a, r) => a + Number((r as { amount: number }).amount), 0);
    return { consignor: c, entries: rows, balance };
  });

  /** Jason has paid a consignor by hand: record it so the balance stays right. */
  app.post("/api/consignors/:id/payouts", manager, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const b = body(req.body);
    const amount = int(b, "amount", { required: true, min: 1, max: 100_000_000 })!;
    const note = str(b, "note", { max: 300 }) ?? null;
    return db.tx(async (q) => {
      const c = (await q.query<{ name: string }>("SELECT name FROM consignor WHERE id = $1", [id])).rows[0];
      if (!c) throw new HttpProblem(404, "Consignor not found.");
      const num = (await q.query<{ n: number }>("UPDATE sku_counter SET next = next + 1 WHERE prefix = 'TXN' RETURNING next - 1 AS n")).rows[0]!.n;
      const txn = (
        await q.query<{ id: number }>(
          `INSERT INTO txn (number, type, status, staff_id, notes, business_date, completed_at, total)
           VALUES ($1, 'consignment_payout', 'completed', $2, $3, $4, now(), $5) RETURNING id`,
          [`P-${num}`, req.staff!.id, note, businessDate(), amount],
        )
      ).rows[0]!.id;
      await q.query("INSERT INTO consignment_entry (consignor_id, txn_id, kind, amount, note) VALUES ($1, $2, 'payout', $3, $4)", [id, txn, -amount, note ?? `Paid ${c.name}`]);
      return { ok: true };
    });
  });

  /** Per consignor: sales, their share, reversals, payouts and what's owed now. */
  app.get("/api/reports/consignment", manager, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    const { from, to } = range(qs);
    const tz = process.env.STORE_TZ || "America/Detroit";
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT c.id, c.name,
              coalesce(sum(e.gross_sale) FILTER (WHERE e.kind IN ('sale', 'return_reversal') AND (e.at AT TIME ZONE $3)::date BETWEEN $1 AND $2), 0)::int AS sales,
              coalesce(sum(e.amount) FILTER (WHERE e.kind IN ('sale', 'return_reversal') AND (e.at AT TIME ZONE $3)::date BETWEEN $1 AND $2), 0)::int AS share,
              coalesce(-sum(e.amount) FILTER (WHERE e.kind = 'payout' AND (e.at AT TIME ZONE $3)::date BETWEEN $1 AND $2), 0)::int AS paid,
              coalesce(sum(e.amount), 0)::int AS owed_now
       FROM consignor c LEFT JOIN consignment_entry e ON e.consignor_id = c.id
       GROUP BY c.id ORDER BY c.name`,
      [from, to, tz],
    );
    if (qs.format === "csv") {
      return sendCsv(
        reply,
        `boss-consignment-${from}-to-${to}.csv`,
        ["name", "sales", "share", "paid", "owed_now"],
        rows.map((r) => ({ ...r, sales: dollars(r.sales), share: dollars(r.share), paid: dollars(r.paid), owed_now: dollars(r.owed_now) })),
      );
    }
    return { from, to, rows };
  });
}
