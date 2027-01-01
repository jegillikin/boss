import type { FastifyInstance } from "fastify";
import { parseIsbn, splitAddon } from "../../lib/isbn.ts";
import { STORE_CONDITIONS, type StoreCondition } from "../../pricing/types.ts";
import { HttpProblem, requireStaff } from "../auth.ts";
import type { Db, Queryable } from "../db.ts";
import { body, bool, idParam, int, oneOf, str } from "../http.ts";
import { checkLocation, getItems, nextSku, productTypeId } from "../items.ts";
import type { IntakeWorker } from "../jobs.ts";

const SKU_RE = /^[BGC]\d{6}$/i;

export async function batchSummary(db: Queryable, where = "true", params: unknown[] = []) {
  const { rows } = await db.query(
    `SELECT b.id, b.name, b.kind, b.status, b.started_at, b.committed_at, s.name AS created_by_name,
            count(i.id)::int AS item_count,
            count(i.id) FILTER (WHERE i.metadata_status = 'pending' OR i.pricing_status = 'pending')::int AS pending_count,
            count(i.id) FILTER (WHERE i.status = 'draft')::int AS draft_count,
            coalesce(sum(i.price * i.quantity) FILTER (WHERE i.status = 'draft'), 0)::int AS draft_value,
            coalesce(sum(i.quantity), 0)::int AS copy_count
     FROM intake_batch b JOIN staff_user s ON s.id = b.created_by
     LEFT JOIN item i ON i.intake_batch_id = b.id
     WHERE ${where}
     GROUP BY b.id, s.name ORDER BY b.started_at DESC`,
    params,
  );
  return rows;
}

async function openBatch(db: Queryable, id: number) {
  const { rows } = await db.query<{ id: number; status: string }>("SELECT id, status FROM intake_batch WHERE id = $1", [id]);
  if (!rows[0]) throw new HttpProblem(404, "Batch not found.");
  if (rows[0].status === "committed") throw new HttpProblem(409, "This batch is already committed.");
  return rows[0];
}

export function intakeRoutes(app: FastifyInstance, db: Db, worker: IntakeWorker) {
  const inv = { preHandler: requireStaff(db, "inventory") };

  app.get("/api/batches", inv, async (req) => {
    const status = (req.query as { status?: string }).status;
    const batches = status === "open" ? await batchSummary(db, "b.status <> 'committed'") : await batchSummary(db);
    return { batches };
  });

  app.post("/api/batches", inv, async (req) => {
    const b = body(req.body);
    const name = str(b, "name", { max: 100 }) ?? null;
    const { rows } = await db.query<{ id: number }>("INSERT INTO intake_batch (created_by, name) VALUES ($1, $2) RETURNING id", [req.staff!.id, name]);
    return { id: rows[0]!.id };
  });

  app.get("/api/batches/:id", inv, async (req) => {
    const id = idParam(req.params);
    const [batch] = await batchSummary(db, "b.id = $1", [id]);
    if (!batch) throw new HttpProblem(404, "Batch not found.");
    const items = await getItems(db, "i.intake_batch_id = $1", [id], "i.id DESC");
    return { batch, items };
  });

  app.patch("/api/batches/:id", inv, async (req) => {
    const id = idParam(req.params);
    await openBatch(db, id);
    const name = str(body(req.body), "name", { max: 100 });
    if (name !== undefined) await db.query("UPDATE intake_batch SET name = $2 WHERE id = $1", [id, name]);
    return { ok: true };
  });

  /**
   * Scan a barcode into a batch. Accepts an ISBN-13 or ISBN-10 (with or
   * without a price add-on). A BOSS SKU is refused as already in inventory.
   * force: true adds a book whose ISBN fails its check digit, for manual entry.
   */
  app.post("/api/batches/:id/scan", inv, async (req, reply) => {
    const batchId = idParam(req.params);
    await openBatch(db, batchId);
    const b = body(req.body);
    const code = str(b, "code", { required: true, max: 40 })!;
    const condition = (oneOf(b, "condition", STORE_CONDITIONS) ?? "good") as StoreCondition;
    const consignorId = int(b, "consignor_id", { min: 1 }) ?? null;
    const locationId = int(b, "location_id", { min: 1 }) ?? null;
    const quantity = int(b, "quantity", { min: 1, max: 9999 }) ?? 1;
    await checkLocation(db, locationId);
    const force = bool(b, "force") ?? false;

    if (SKU_RE.test(code)) {
      const existing = await getItems(db, "upper(i.sku) = upper($1)", [code]);
      if (existing[0]) return reply.code(409).send({ error: `${existing[0].sku} is already in BOSS: ${existing[0].display_title}.`, item: existing[0] });
    }

    const { isbn, listPriceCents: addonPrice } = splitAddon(code);
    const ids = parseIsbn(isbn);
    const typeName = consignorId ? "Consigned Book" : condition === "new" ? "New Book" : "Used Book";

    const itemId = await db.tx(async (q) => {
      const typeId = await productTypeId(q, typeName);
      let splitPct: number | null = null;
      if (consignorId) {
        const c = await q.query<{ default_split_pct: number }>("SELECT default_split_pct FROM consignor WHERE id = $1 AND active", [consignorId]);
        if (!c.rows[0]) throw new HttpProblem(400, "That consignor isn't active.");
        splitPct = Number(c.rows[0].default_split_pct);
      }
      const sku = await nextSku(q, typeId);

      if (!ids) {
        if (!force) {
          throw new HttpProblem(422, `"${code}" isn't a valid ISBN. Check the digits, or add it anyway to enter the book by hand.`);
        }
        const { rows } = await q.query<{ id: number }>(
          `INSERT INTO item (sku, name, isbn_raw, product_type_id, condition, status, consignor_id, consignor_split_pct,
             location_id, quantity, intake_batch_id, created_by, metadata_status, pricing_status)
           VALUES ($1, 'Untitled book', $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10, 'none', 'none') RETURNING id`,
          [sku, code, typeId, condition, consignorId, splitPct, locationId, quantity, batchId, req.staff!.id],
        );
        return rows[0]!.id;
      }

      const w = await q.query<{ id: number; metadata_status: string }>(
        `INSERT INTO work (isbn13, isbn10, asin, title, addon_list_price) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (isbn13) DO UPDATE SET addon_list_price = coalesce(work.addon_list_price, EXCLUDED.addon_list_price)
         RETURNING id, metadata_status`,
        [ids.isbn13, ids.isbn10, ids.isbn10, `ISBN ${ids.isbn13}`, addonPrice],
      );
      const work = w.rows[0]!;
      const metaStatus = work.metadata_status === "pending" ? "pending" : work.metadata_status;
      const { rows } = await q.query<{ id: number }>(
        `INSERT INTO item (sku, work_id, product_type_id, condition, status, consignor_id, consignor_split_pct,
           location_id, quantity, intake_batch_id, created_by, metadata_status, pricing_status)
         VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10, $11, 'pending') RETURNING id`,
        [sku, work.id, typeId, condition, consignorId, splitPct, locationId, quantity, batchId, req.staff!.id, metaStatus],
      );
      return rows[0]!.id;
    });
    worker.kick();
    const [item] = await getItems(db, "i.id = $1", [itemId]);
    return { item };
  });

  /** Retry metadata and pricing for rows that failed. */
  app.post("/api/batches/:id/retry", inv, async (req) => {
    const id = idParam(req.params);
    await db.query(
      `UPDATE work SET metadata_status = 'pending' WHERE metadata_status = 'failed'
       AND id IN (SELECT work_id FROM item WHERE intake_batch_id = $1)`,
      [id],
    );
    await db.query(
      `UPDATE item SET metadata_status = CASE WHEN metadata_status = 'failed' THEN 'pending' ELSE metadata_status END,
         pricing_status = CASE WHEN pricing_status = 'failed' THEN 'pending' ELSE pricing_status END
       WHERE intake_batch_id = $1 AND status = 'draft'`,
      [id],
    );
    worker.kick();
    return { ok: true };
  });

  /**
   * Commit: drafts with a title and a price become In stock.
   * With skip_incomplete, ready rows commit and the rest stay in the batch.
   */
  app.post("/api/batches/:id/commit", inv, async (req) => {
    const id = idParam(req.params);
    await openBatch(db, id);
    const skip = bool(body(req.body), "skip_incomplete") ?? false;
    return db.tx(async (q) => {
      const { rows: problems } = await q.query<{ id: number; sku: string; reason: string }>(
        `SELECT i.id, i.sku,
           CASE WHEN i.price IS NULL THEN 'no price'
                WHEN i.metadata_status = 'pending' OR i.pricing_status = 'pending' THEN 'still looking up'
                WHEN coalesce(w.title, i.name) IS NULL OR coalesce(w.title, i.name) LIKE 'ISBN %' OR i.name = 'Untitled book' THEN 'no title'
           END AS reason
         FROM item i LEFT JOIN work w ON w.id = i.work_id
         WHERE i.intake_batch_id = $1 AND i.status = 'draft'`,
        [id],
      );
      const blocked = problems.filter((p) => p.reason);
      if (blocked.length && !skip) return { committed: 0, problems: blocked };
      const blockedIds = blocked.map((p) => p.id);
      const { rows } = await q.query<{ n: number }>(
        `WITH c AS (UPDATE item SET status = 'in_stock', updated_at = now()
           WHERE intake_batch_id = $1 AND status = 'draft' AND NOT (id = ANY($2::bigint[])) RETURNING 1)
         SELECT count(*)::int AS n FROM c`,
        [id, blockedIds],
      );
      if (!blocked.length) await q.query("UPDATE intake_batch SET status = 'committed', committed_at = now() WHERE id = $1", [id]);
      return { committed: rows[0]?.n ?? 0, problems: blocked };
    });
  });
}
