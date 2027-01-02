import { applyGenre, logEvent, REMOVAL_REASONS, type RemovalReason } from "../history.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { parseIsbn } from "../../lib/isbn.ts";
import { STORE_CONDITIONS } from "../../pricing/types.ts";
import { HttpProblem, requireStaff } from "../auth.ts";
import type { Db, Queryable } from "../db.ts";
import { body, bool, idParam, int, oneOf, str } from "../http.ts";
import { checkLocation, getItems, nextSku } from "../items.ts";
import { repriceFromLastQuote } from "../jobs.ts";

const STATUSES = ["draft", "in_stock", "held", "sold", "removed"] as const;
const FORMATS = ["paperback", "hardcover", "other"] as const;

/** Dollars in the API are integer cents. */
const cents = (o: Record<string, unknown>, key: string) => int(o, key, { min: 0, max: 10_000_000 });

export function itemRoutes(app: FastifyInstance, db: Db, photoDir: string) {
  const anyStaff = { preHandler: requireStaff(db, "inventory", "sales") };
  const inv = { preHandler: requireStaff(db, "inventory") };
  mkdirSync(photoDir, { recursive: true });

  app.get("/api/product-types", anyStaff, async () => {
    const { rows } = await db.query("SELECT id, name, taxable_default, is_book, tracks_inventory, sku_prefix FROM product_type ORDER BY id");
    return { productTypes: rows };
  });

  app.get("/api/items", anyStaff, async (req) => {
    const qs = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (qs.status && (STATUSES as readonly string[]).includes(qs.status)) add("i.status = ?", qs.status);
    else where.push("i.status IN ('in_stock', 'held')");
    if (qs.product_type_id) add("i.product_type_id = ?", Number(qs.product_type_id));
    // Inventory by default; ?view=cafe lists the café menu (sold by SKU, not stocked).
    where.push(qs.view === "cafe" ? "NOT pt.tracks_inventory" : "pt.tracks_inventory");
    if (qs.consignor_id) add("i.consignor_id = ?", Number(qs.consignor_id));
    if (qs.category_id === "none") where.push("i.category_id IS NULL AND pt.is_book");
    else if (qs.category_id) add("i.category_id = ?", Number(qs.category_id));
    if (qs.genre_review === "1") where.push("i.category_review");
    if (qs.location_id === "none") where.push("i.location_id IS NULL");
    else if (qs.location_id) add("i.location_id = ?", Number(qs.location_id));
    const q = (qs.q ?? "").trim();
    if (q) {
      const isbn = parseIsbn(q);
      if (isbn) add("w.isbn13 = ?", isbn.isbn13);
      else if (/^[BGC]\d{6}$/i.test(q)) add("upper(i.sku) = upper(?)", q);
      else {
        params.push(q);
        const n = params.length;
        where.push(`(w.search @@ plainto_tsquery('simple', $${n}) OR i.name ILIKE '%' || $${n} || '%' OR w.title ILIKE '%' || $${n} || '%')`);
      }
    }
    const limit = Math.min(Number(qs.limit) || 50, 200);
    const offset = Math.max(Number(qs.offset) || 0, 0);
    const whereSql = where.join(" AND ") || "true";
    const total = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM item i JOIN product_type pt ON pt.id = i.product_type_id LEFT JOIN work w ON w.id = i.work_id WHERE ${whereSql}`,
      params,
    );
    const items = await getItems(db, `${whereSql}`, params, `i.updated_at DESC LIMIT ${limit} OFFSET ${offset}`);
    return { items, total: total.rows[0]?.n ?? 0 };
  });

  app.get("/api/items/:id", anyStaff, async (req) => {
    const id = idParam(req.params);
    const [item] = await getItems(db, "i.id = $1", [id]);
    if (!item) throw new HttpProblem(404, "Item not found.");
    const quotes = await db.query(
      "SELECT id, source, offer_count, offers, basis, suggested_price, fetched_at FROM price_quote WHERE item_id = $1 ORDER BY fetched_at DESC, id DESC LIMIT 5",
      [id],
    );
    const photos = await db.query("SELECT id, path, is_cover FROM item_photo WHERE item_id = $1 ORDER BY id", [id]);
    const events = await db.query(
      `SELECT e.id, e.at, e.kind, e.reason, e.quantity, e.detail, e.note, s.name AS staff_name
       FROM item_event e LEFT JOIN staff_user s ON s.id = e.staff_id WHERE e.item_id = $1 ORDER BY e.at DESC, e.id DESC`,
      [id],
    );
    return { item, quotes: quotes.rows, photos: photos.rows, events: events.rows };
  });

  /**
   * Edit an item. price: a number overrides the suggestion; null goes back
   * to the suggested price. work: { title, authors, ... } edits the title's
   * metadata (shared by every copy).
   */
  app.patch("/api/items/:id", inv, async (req) => {
    const id = idParam(req.params);
    const b = body(req.body);
    const cur = await db.query<{ status: string; work_id: number | null; price: number | null; condition: string | null; rare: boolean; product_type_id: number }>(
      "SELECT status, work_id, price, condition, rare, product_type_id FROM item WHERE id = $1",
      [id],
    );
    const before = cur.rows[0];
    if (!before) throw new HttpProblem(404, "Item not found.");
    if (before.status === "sold") throw new HttpProblem(409, "Sold items can't be edited.");
    const snapBefore = await snapshot(db, id);

    const fields: Record<string, unknown> = {
      condition: oneOf(b, "condition", STORE_CONDITIONS),
      jacket_condition: oneOf(b, "jacket_condition", STORE_CONDITIONS),
      condition_notes: str(b, "condition_notes", { max: 1000 }),
      signed: bool(b, "signed"),
      first_edition: bool(b, "first_edition"),
      rare: bool(b, "rare"),
      cost: cents(b, "cost"),
      quantity: int(b, "quantity", { min: 1, max: 9999 }),
      location_id: int(b, "location_id", { min: 1 }),
      taxable_override: b.taxable_override === null ? null : bool(b, "taxable_override"),
      product_type_id: int(b, "product_type_id", { min: 1 }),
      consignor_id: int(b, "consignor_id", { min: 1 }),
      consignor_split_pct: int(b, "consignor_split_pct", { min: 0, max: 100 }),
      name: str(b, "name", { max: 300 }),
    };
    // Genre: a category id sets it by hand; null hands it back to automatic routing.
    let regenre = false;
    if ("category_id" in b) {
      const cid = int(b, "category_id", { min: 1 });
      if (cid === null) {
        Object.assign(fields, { category_id: null, category_source: null, category_review: false, category_basis: null });
        regenre = true;
      } else if (cid !== undefined) {
        const ok = await db.query("SELECT 1 FROM category WHERE id = $1 AND active", [cid]);
        if (!ok.rows[0]) throw new HttpProblem(400, "Unknown genre.");
        Object.assign(fields, { category_id: cid, category_source: "manual", category_review: false, category_basis: "Set by hand" });
      }
    }
    if ("price" in b) {
      const p = cents(b, "price");
      if (p === null) {
        fields.price_overridden = false;
        fields.price_reset = true; // handled below
      } else {
        fields.price = p;
        fields.price_overridden = true;
      }
    }
    // Café items carry no inventory fields, whatever the request sends.
    const targetType = (fields.product_type_id as number | undefined) ?? before.product_type_id;
    if (!(await tracksInventory(db, targetType))) {
      Object.assign(fields, { condition: null, jacket_condition: null, location_id: null, consignor_id: null, consignor_split_pct: null, quantity: 1, rare: false });
    }
    await checkLocation(db, fields.location_id as number | null | undefined);
    const reset = fields.price_reset === true;
    delete fields.price_reset;

    await db.tx(async (q) => {
      const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
      if (entries.length) {
        await q.query(
          `UPDATE item SET ${entries.map(([k], i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`,
          [id, ...entries.map(([, v]) => v)],
        );
      }
      if (reset) await q.query("UPDATE item SET price = suggested_price WHERE id = $1", [id]);
      if (fields.rare === false && !("price" in b)) {
        await q.query("UPDATE item SET price = suggested_price WHERE id = $1 AND NOT price_overridden AND suggested_price IS NOT NULL", [id]);
      }
      const w = body(b.work);
      if (before.work_id && Object.keys(w).length) {
        const wf: Record<string, unknown> = {
          title: str(w, "title", { max: 500 }),
          subtitle: str(w, "subtitle", { max: 500 }),
          authors: Array.isArray(w.authors) ? (w.authors as unknown[]).map(String).map((s) => s.trim()).filter(Boolean) : undefined,
          publisher: str(w, "publisher", { max: 200 }),
          pub_year: int(w, "pub_year", { min: 1400, max: 2100 }),
          binding: str(w, "binding", { max: 100 }),
          format: oneOf(w, "format", FORMATS),
          edition: str(w, "edition", { max: 100 }),
          list_price: cents(w, "list_price"),
        };
        const we = Object.entries(wf).filter(([, v]) => v !== undefined);
        if (we.length) {
          await q.query(`UPDATE work SET ${we.map(([k], i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [before.work_id, ...we.map(([, v]) => v)]);
        }
      }
      // A committed item's price change is audited.
      if (before.status !== "draft" && fields.price !== undefined && fields.price !== before.price) {
        await q.query(
          "INSERT INTO audit_log (actor, action, entity, entity_id, before, after) VALUES ($1, 'price_change', 'item', $2, $3, $4)",
          [`staff:${req.staff!.id}`, id, JSON.stringify({ price: before.price }), JSON.stringify({ price: fields.price })],
        );
      }
    });
    // Condition or format change: re-suggest from the saved offers, no new lookup.
    const formatChanged = body(b.work).format !== undefined;
    if ((fields.condition !== undefined && fields.condition !== before.condition) || formatChanged) await repriceFromLastQuote(db, id);
    if (regenre || body(b.work).title !== undefined) await applyGenre(db, { itemId: id });
    // History: changes to a stocked item (drafts are still being reviewed).
    if (before.status !== "draft") {
      const after = await snapshot(db, id);
      for (const [kind, key] of [["price", "price"], ["location", "location"], ["quantity", "quantity"], ["consignor", "consignor"], ["category", "category"], ["condition", "condition"]] as const) {
        if (snapBefore[key] !== after[key]) {
          await logEvent(db, id, kind, { detail: { from: snapBefore[key], to: after[key] }, staffId: req.staff!.id, quantity: kind === "quantity" ? Number(after.quantity) - Number(snapBefore.quantity) : null });
        }
      }
    }
    const [item] = await getItems(db, "i.id = $1", [id]);
    return { item };
  });

  /** Remove a draft from its batch (drafts only; stocked items use an adjustment in Release 2). */
  app.delete("/api/items/:id", inv, async (req) => {
    const id = idParam(req.params);
    const { rows } = await db.query<{ n: number }>("WITH d AS (DELETE FROM item WHERE id = $1 AND status = 'draft' RETURNING 1) SELECT count(*)::int AS n FROM d", [id]);
    if (!rows[0]?.n) throw new HttpProblem(409, "Only draft items can be deleted.");
    return { ok: true };
  });

  /**
   * Add an item by hand: a book without an ISBN (kind "book") or a gift or
   * café item (kind "other"). In a batch it starts as a draft; otherwise it
   * goes straight into stock and needs a price.
   */
  app.post("/api/items", inv, async (req) => {
    const b = body(req.body);
    const kind = oneOf(b, "kind", ["book", "other"] as const) ?? "book";
    const batchId = int(b, "batch_id", { min: 1 }) ?? null;
    const productTypeId = int(b, "product_type_id", { min: 1, required: true })!;
    const price = cents(b, "price") ?? null;
    if (!batchId && price === null) throw new HttpProblem(400, "A price is required for items added outside a batch.");
    const tracked = await tracksInventory(db, productTypeId);
    const locationId = tracked ? (int(b, "location_id", { min: 1 }) ?? null) : null;
    await checkLocation(db, locationId);
    if (batchId) {
      const bt = await db.query<{ status: string }>("SELECT status FROM intake_batch WHERE id = $1", [batchId]);
      if (!bt.rows[0] || bt.rows[0].status === "committed") throw new HttpProblem(409, "That batch isn't open.");
    }
    const id = await db.tx(async (q) => {
      let workId: number | null = null;
      let name: string | null = null;
      if (kind === "book") {
        const title = str(b, "title", { required: true, max: 500 })!;
        const authors = Array.isArray(b.authors) ? (b.authors as unknown[]).map(String).filter(Boolean) : [];
        const w = await q.query<{ id: number }>(
          `INSERT INTO work (title, authors, publisher, pub_year, format, binding, metadata_status)
           VALUES ($1, $2, $3, $4, $5, $6, 'done') RETURNING id`,
          [title, authors, str(b, "publisher", { max: 200 }) ?? null, int(b, "pub_year", { min: 1400, max: 2100 }) ?? null, oneOf(b, "format", FORMATS) ?? null, str(b, "binding", { max: 100 }) ?? null],
        );
        workId = w.rows[0]!.id;
      } else {
        name = str(b, "name", { required: true, max: 300 })!;
      }
      const sku = await nextSku(q, productTypeId);
      const { rows } = await q.query<{ id: number }>(
        `INSERT INTO item (sku, work_id, name, product_type_id, condition, price, price_overridden, quantity, status,
           consignor_id, consignor_split_pct, location_id, intake_batch_id, created_by, isbn_raw, condition_notes)
         VALUES ($1, $2, $3, $4, $5, $6::int, $6::int IS NOT NULL, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [
          sku, workId, name, productTypeId,
          kind === "book" && tracked ? (oneOf(b, "condition", STORE_CONDITIONS) ?? "good") : null,
          price, tracked ? (int(b, "quantity", { min: 1, max: 9999 }) ?? 1) : 1,
          batchId ? "draft" : "in_stock",
          tracked ? (int(b, "consignor_id", { min: 1 }) ?? null) : null,
          tracked ? (int(b, "consignor_split_pct", { min: 0, max: 100 }) ?? null) : null,
          locationId,
          batchId, req.staff!.id, str(b, "isbn_raw", { max: 40 }) ?? null, str(b, "condition_notes", { max: 1000 }) ?? null,
        ],
      );
      return rows[0]!.id;
    });
    const st = (await db.query<{ status: string; quantity: number }>("SELECT status, quantity FROM item WHERE id = $1", [id])).rows[0]!;
    await logEvent(db, id, "added", { quantity: st.quantity, staffId: req.staff!.id, note: "Added by hand" });
    if (st.status === "in_stock") {
      await db.query("UPDATE item SET stocked_at = now() WHERE id = $1", [id]);
      await logEvent(db, id, "stocked", { quantity: st.quantity, staffId: req.staff!.id });
    }
    await applyGenre(db, { itemId: id });
    const [item] = await getItems(db, "i.id = $1", [id]);
    return { item };
  });

  /** Turn a hand-entered placeholder ("Untitled book") into a real book record. */
  app.post("/api/items/:id/describe", inv, async (req) => {
    const id = idParam(req.params);
    const b = body(req.body);
    const title = str(b, "title", { required: true, max: 500 })!;
    const authors = Array.isArray(b.authors) ? (b.authors as unknown[]).map(String).filter(Boolean) : [];
    await db.tx(async (q) => {
      const cur = await q.query<{ work_id: number | null }>("SELECT work_id FROM item WHERE id = $1 AND status = 'draft'", [id]);
      if (!cur.rows[0]) throw new HttpProblem(404, "Draft item not found.");
      if (cur.rows[0].work_id) throw new HttpProblem(409, "This item already has a title record; edit it instead.");
      const w = await q.query<{ id: number }>(
        "INSERT INTO work (title, authors, publisher, pub_year, format, metadata_status) VALUES ($1, $2, $3, $4, $5, 'done') RETURNING id",
        [title, authors, str(b, "publisher", { max: 200 }) ?? null, int(b, "pub_year", { min: 1400, max: 2100 }) ?? null, oneOf(b, "format", FORMATS) ?? null],
      );
      await q.query("UPDATE item SET work_id = $2, name = NULL, updated_at = now() WHERE id = $1", [id, w.rows[0]!.id]);
    });
    const [item] = await getItems(db, "i.id = $1", [id]);
    return { item };
  });

  /** Upload a photo (cover or condition). The first photo becomes the cover. */
  app.post("/api/items/:id/photos", inv, async (req) => {
    const id = idParam(req.params);
    const exists = await db.query("SELECT 1 FROM item WHERE id = $1", [id]);
    if (!exists.rows[0]) throw new HttpProblem(404, "Item not found.");
    const file = await req.file();
    if (!file) throw new HttpProblem(400, "No photo received.");
    const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" }[file.mimetype];
    if (!ext) throw new HttpProblem(415, "Photos must be JPEG, PNG, WebP or HEIC.");
    const buf = await file.toBuffer();
    const name = `${id}-${randomBytes(6).toString("hex")}.${ext}`;
    await writeFile(join(photoDir, name), buf);
    const { rows: existing } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM item_photo WHERE item_id = $1", [id]);
    await db.query("INSERT INTO item_photo (item_id, path, is_cover) VALUES ($1, $2, $3)", [id, `/photos/${name}`, (existing[0]?.n ?? 0) === 0]);
    const [item] = await getItems(db, "i.id = $1", [id]);
    return { item };
  });

  /** Genres for pickers and filters. */
  app.get("/api/categories", inv, async () => {
    const { rows } = await db.query("SELECT id, num, code, name, grp, includes FROM category WHERE active ORDER BY num");
    return { categories: rows };
  });

  /**
   * Take copies out of inventory for a reason other than a sale. At zero
   * copies the item is Removed; its record and history stay.
   */
  app.post("/api/items/:id/remove", inv, async (req) => {
    const id = idParam(req.params);
    const b = body(req.body);
    const reason = oneOf(b, "reason", Object.keys(REMOVAL_REASONS) as RemovalReason[]);
    if (!reason) throw new HttpProblem(400, "Choose a reason.");
    const note = str(b, "note", { max: 500 }) ?? null;
    const cur = (await db.query<{ status: string; quantity: number; tracks: boolean }>(
      "SELECT i.status, i.quantity, pt.tracks_inventory AS tracks FROM item i JOIN product_type pt ON pt.id = i.product_type_id WHERE i.id = $1", [id],
    )).rows[0];
    if (!cur) throw new HttpProblem(404, "Item not found.");
    if (!cur.tracks) throw new HttpProblem(400, "Café items aren't inventory.");
    if (!["in_stock", "held"].includes(cur.status)) throw new HttpProblem(409, "Only items in stock can be removed.");
    const qty = int(b, "quantity", { min: 1, max: cur.quantity }) ?? cur.quantity;
    await db.tx(async (q) => {
      const left = cur.quantity - qty;
      await q.query(
        `UPDATE item SET quantity = CASE WHEN $2 = 0 THEN quantity ELSE $2 END,
           status = CASE WHEN $2 = 0 THEN 'removed' ELSE status END,
           removed_at = CASE WHEN $2 = 0 THEN now() ELSE removed_at END, updated_at = now() WHERE id = $1`,
        [id, left],
      );
      await logEvent(q, id, "removed", { reason, quantity: qty, staffId: req.staff!.id, note, detail: { left } });
    });
    const [item] = await getItems(db, "i.id = $1", [id]);
    return { item };
  });

  /** Put a removed item back in stock (for example, a consignor brings a book back). */
  app.post("/api/items/:id/restock", inv, async (req) => {
    const id = idParam(req.params);
    const b = body(req.body);
    const qty = int(b, "quantity", { min: 1, max: 9999 }) ?? 1;
    const note = str(b, "note", { max: 500 }) ?? null;
    const cur = (await db.query<{ status: string }>("SELECT status FROM item WHERE id = $1", [id])).rows[0];
    if (!cur) throw new HttpProblem(404, "Item not found.");
    if (cur.status !== "removed") throw new HttpProblem(409, "Only removed items can be put back in stock.");
    await db.tx(async (q) => {
      await q.query("UPDATE item SET status = 'in_stock', quantity = $2, removed_at = NULL, updated_at = now() WHERE id = $1", [id, qty]);
      await logEvent(q, id, "restocked", { quantity: qty, staffId: req.staff!.id, note });
    });
    const [item] = await getItems(db, "i.id = $1", [id]);
    return { item };
  });
}

async function tracksInventory(db: Db, productTypeId: number): Promise<boolean> {
  const { rows } = await db.query<{ tracks_inventory: boolean }>("SELECT tracks_inventory FROM product_type WHERE id = $1", [productTypeId]);
  if (!rows[0]) throw new HttpProblem(400, "Unknown product type.");
  return rows[0].tracks_inventory;
}

/** The fields whose changes appear in an item's history, as people read them. */
async function snapshot(db: Queryable, id: number): Promise<Record<string, string | number | null>> {
  const { rows } = await db.query<Record<string, string | number | null>>(
    `SELECT i.price, i.quantity, i.condition, loc.name AS location, c.name AS consignor, cat.name AS category
     FROM item i LEFT JOIN location loc ON loc.id = i.location_id LEFT JOIN consignor c ON c.id = i.consignor_id
     LEFT JOIN category cat ON cat.id = i.category_id WHERE i.id = $1`,
    [id],
  );
  return rows[0] ?? {};
}
