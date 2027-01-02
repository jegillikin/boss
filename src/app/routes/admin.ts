import type { FastifyInstance } from "fastify";
import { toCsv } from "../../lib/csv.ts";
import { defaultPricingSettings } from "../../pricing/settings.ts";
import { HttpProblem, requireStaff } from "../auth.ts";
import type { Db } from "../db.ts";
import { body, bool, idParam, int, str } from "../http.ts";
import { getItems } from "../items.ts";
import { loadPricingSettings } from "../services/pricing.ts";

export const LABEL_FIELDS = [
  "SKU", "Barcode", "Title", "Author", "Price", "Condition", "Location", "ISBN", "Format", "Publisher", "Year", "Consignor", "Notes", "Genre", "Genre code",
] as const;
type LabelField = (typeof LABEL_FIELDS)[number];

const CONDITION_WORDS: Record<string, string> = {
  new: "New", fine: "Fine", very_good: "Very Good", good: "Good", fair: "Fair", poor: "Poor",
};
const money = (c: unknown) => (typeof c === "number" ? `$${(c / 100).toFixed(2)}` : "");

export function adminRoutes(app: FastifyInstance, db: Db) {
  const inv = { preHandler: requireStaff(db, "inventory") };
  const manager = { preHandler: requireStaff(db, "manager") };

  // ---- Consignors ----
  app.get("/api/consignors", inv, async () => {
    const { rows } = await db.query(
      `SELECT c.*,
              count(DISTINCT coalesce('w' || i.work_id, 'i' || i.id)) FILTER (WHERE i.status IN ('in_stock', 'held', 'draft'))::int AS titles,
              coalesce(sum(i.quantity) FILTER (WHERE i.status IN ('in_stock', 'held', 'draft')), 0)::int AS copies,
              coalesce(sum(i.quantity) FILTER (WHERE i.status = 'draft'), 0)::int AS copies_in_drafts,
              coalesce(cb.balance_owed, 0)::int AS balance_owed
       FROM consignor c LEFT JOIN item i ON i.consignor_id = c.id
       LEFT JOIN consignment_balance cb ON cb.consignor_id = c.id
       GROUP BY c.id, cb.balance_owed ORDER BY c.active DESC, c.name`,
    );
    return { consignors: rows.map((r) => ({ ...r, default_split_pct: Number((r as { default_split_pct: unknown }).default_split_pct) })) };
  });

  const consignorFields = (b: Record<string, unknown>) => ({
    name: str(b, "name", { max: 200 }),
    email: str(b, "email", { max: 200 }),
    phone: str(b, "phone", { max: 50 }),
    address: str(b, "address", { max: 500 }),
    default_split_pct: int(b, "default_split_pct", { min: 0, max: 100 }),
    payout_notes: str(b, "payout_notes", { max: 1000 }),
    active: bool(b, "active"),
  });

  app.post("/api/consignors", manager, async (req) => {
    const f = consignorFields(body(req.body));
    if (!f.name) throw new HttpProblem(400, "name is required.");
    if (f.default_split_pct === undefined || f.default_split_pct === null) throw new HttpProblem(400, "default_split_pct (the consignor's share, in %) is required.");
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO consignor (name, email, phone, address, default_split_pct, payout_notes) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [f.name, f.email ?? null, f.phone ?? null, f.address ?? null, f.default_split_pct, f.payout_notes ?? null],
    );
    return { id: rows[0]!.id };
  });

  app.patch("/api/consignors/:id", manager, async (req) => {
    const id = idParam(req.params);
    const entries = Object.entries(consignorFields(body(req.body))).filter(([, v]) => v !== undefined);
    if (entries.length) {
      await db.query(`UPDATE consignor SET ${entries.map(([k], i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...entries.map(([, v]) => v)]);
    }
    return { ok: true };
  });

  // ---- Labels ----
  app.get("/api/label-templates", inv, async () => {
    const { rows } = await db.query("SELECT id, name, fields FROM label_template ORDER BY id");
    return { templates: rows, fields: LABEL_FIELDS };
  });

  app.post("/api/label-templates", inv, async (req) => {
    const b = body(req.body);
    const name = str(b, "name", { required: true, max: 60 })!;
    const fields = Array.isArray(b.fields) ? (b.fields as unknown[]).map(String) : [];
    const bad = fields.filter((f) => !(LABEL_FIELDS as readonly string[]).includes(f));
    if (!fields.length || bad.length) throw new HttpProblem(400, `Pick fields from: ${LABEL_FIELDS.join(", ")}.`);
    const { rows } = await db.query<{ id: number }>(
      "INSERT INTO label_template (name, fields) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET fields = EXCLUDED.fields RETURNING id",
      [name, fields],
    );
    return { id: rows[0]!.id };
  });

  /**
   * Label CSV for DYMO Connect's Import Data.
   * ?batch_id=… or ?ids=1,2,3, plus ?fields=SKU,Price or ?template_id=…, and ?bom=1.
   */
  app.get("/api/labels.csv", inv, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    let fields: string[] = (qs.fields ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!fields.length && qs.template_id) {
      const t = await db.query<{ fields: string[] }>("SELECT fields FROM label_template WHERE id = $1", [Number(qs.template_id)]);
      fields = t.rows[0]?.fields ?? [];
    }
    if (!fields.length) fields = ["SKU", "Barcode", "Title", "Author", "Price", "Condition", "Location"];
    const bad = fields.filter((f) => !(LABEL_FIELDS as readonly string[]).includes(f));
    if (bad.length) throw new HttpProblem(400, `Unknown label fields: ${bad.join(", ")}.`);

    let items;
    if (qs.batch_id) items = await getItems(db, "i.intake_batch_id = $1", [Number(qs.batch_id)], "i.id");
    else if (qs.ids) {
      const ids = qs.ids.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
      items = await getItems(db, "i.id = ANY($1::bigint[])", [ids], "i.id");
    } else throw new HttpProblem(400, "Choose a batch or some items.");

    const value = (it: Record<string, unknown>, f: LabelField): unknown => {
      switch (f) {
        case "SKU":
        case "Barcode":
          return it.sku;
        case "Title":
          return it.display_title;
        case "Author":
          return ((it.authors as string[] | null) ?? []).join(", ");
        case "Price":
          return money(it.price);
        case "Condition":
          return CONDITION_WORDS[String(it.condition)] ?? "";
        case "Location":
          return it.location_name ?? "";
        case "ISBN":
          return it.isbn13 ?? "";
        case "Format":
          return it.format ?? it.binding ?? "";
        case "Publisher":
          return it.publisher ?? "";
        case "Year":
          return it.pub_year ?? "";
        case "Consignor":
          return it.consignor_name ?? "";
        case "Notes":
          return it.condition_notes ?? "";
        case "Genre":
          return it.category_name ?? "";
        case "Genre code":
          return it.category_code ?? "";
      }
    };
    // One label per copy, unless ?one_per_item=1 or ?copies=N (a replacement label). Café items get none.
    const perCopy = qs.one_per_item !== "1";
    const fixed = qs.copies ? Math.min(Math.max(Number(qs.copies) || 1, 1), 999) : null;
    const rows = items.filter((it) => (it as { tracks_inventory?: boolean }).tracks_inventory !== false).flatMap((it) => {
      const row = Object.fromEntries(fields.map((f) => [f, value(it as Record<string, unknown>, f as LabelField)]));
      const n = fixed ?? (perCopy ? Math.max(1, Number((it as { quantity?: number }).quantity) || 1) : 1);
      return Array.from({ length: n }, () => row);
    });
    const csv = (qs.bom === "1" ? "\uFEFF" : "") + toCsv(fields, rows);
    const name = qs.batch_id ? `boss-labels-batch-${qs.batch_id}.csv` : items.length === 1 ? `boss-label-${items[0]!.sku}.csv` : "boss-labels.csv";
    reply.header("Content-Type", "text/csv; charset=utf-8").header("Content-Disposition", `attachment; filename="${name}"`);
    return csv;
  });

  // ---- Locations ----
  app.get("/api/locations", { preHandler: requireStaff(db, "inventory", "sales") }, async () => {
    const { rows } = await db.query(
      `SELECT l.id, l.name, l.sort, l.active, coalesce(sum(i.quantity) FILTER (WHERE i.status IN ('in_stock', 'held', 'draft')), 0)::int AS copies
       FROM location l LEFT JOIN item i ON i.location_id = l.id GROUP BY l.id ORDER BY l.active DESC, l.sort, l.name`,
    );
    return { locations: rows };
  });

  app.post("/api/locations", manager, async (req) => {
    const b = body(req.body);
    const name = str(b, "name", { required: true, max: 80 })!;
    const sort = int(b, "sort", { min: 0, max: 100000 }) ?? null;
    try {
      const { rows } = await db.query<{ id: number }>(
        "INSERT INTO location (name, sort) VALUES ($1, coalesce($2::int, (SELECT coalesce(max(sort), 0) + 10 FROM location))) RETURNING id",
        [name, sort],
      );
      return { id: rows[0]!.id };
    } catch (e) {
      if (String((e as Error).message).includes("location_name_key")) throw new HttpProblem(409, "There's already a location with that name.");
      throw e;
    }
  });

  app.patch("/api/locations/:id", manager, async (req) => {
    const id = idParam(req.params);
    const b = body(req.body);
    const entries = Object.entries({ name: str(b, "name", { max: 80 }) ?? undefined, sort: int(b, "sort", { min: 0, max: 100000 }) ?? undefined, active: bool(b, "active") }).filter(([, v]) => v !== undefined);
    if (!entries.length) return { ok: true };
    try {
      await db.query(`UPDATE location SET ${entries.map(([k], i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...entries.map(([, v]) => v)]);
    } catch (e) {
      if (String((e as Error).message).includes("location_name_key")) throw new HttpProblem(409, "There's already a location with that name.");
      throw e;
    }
    return { ok: true };
  });

  // ---- Settings (Manager) ----
  app.get("/api/settings", manager, async () => {
    const { rows } = await db.query<{ key: string; value: unknown }>("SELECT key, value FROM setting ORDER BY key");
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return { settings: map, pricing: await loadPricingSettings(db), pricingDefaults: defaultPricingSettings };
  });

  app.put("/api/settings/:key", manager, async (req) => {
    const key = (req.params as { key: string }).key;
    const allowed = ["tax_rate", "buyback_pct_of_list", "store_name", "pricing", "cash_float", "store_address", "store_email", "receipt_footer"];
    if (!allowed.includes(key)) throw new HttpProblem(404, "Unknown setting.");
    const value = body(req.body).value;
    if (value === undefined) throw new HttpProblem(400, "value is required.");
    if ((key === "tax_rate" || key === "buyback_pct_of_list") && (typeof value !== "number" || value < 0 || value > 1)) {
      throw new HttpProblem(400, "Use a fraction between 0 and 1, for example 0.06.");
    }
    if (key === "cash_float" && (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 10_000_000)) {
      throw new HttpProblem(400, "The float is a whole number of cents, for example 10000 for $100.");
    }
    if (["store_name", "store_address", "store_email", "receipt_footer"].includes(key) && (typeof value !== "string" || value.length > 500)) {
      throw new HttpProblem(400, "Use text of up to 500 characters.");
    }
    await db.query(
      "INSERT INTO setting (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [key, JSON.stringify(value)],
    );
    await db.query(
      "INSERT INTO audit_log (actor, action, entity, before, after) VALUES ($1, 'setting_change', $2, NULL, $3)",
      [`staff:${req.staff!.id}`, `setting:${key}`, JSON.stringify(value)],
    );
    return { ok: true };
  });
}
