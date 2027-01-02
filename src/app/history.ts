import type { Queryable } from "./db.ts";
import { classify } from "./services/genre.ts";

export type EventKind =
  | "added" | "stocked" | "price" | "location" | "quantity" | "consignor" | "category" | "condition"
  | "removed" | "restocked" | "sold" | "returned";

export const REMOVAL_REASONS = {
  consignment_returned: "Returned to consignor",
  damaged: "Damaged",
  lost: "Lost or missing",
  donated: "Donated",
  pulled: "Pulled from sale",
  count_correction: "Count correction",
  other: "Other",
} as const;
export type RemovalReason = keyof typeof REMOVAL_REASONS;

/** Record something that happened to an item. Café items (not stock) keep no history. */
export async function logEvent(
  q: Queryable,
  itemId: number,
  kind: EventKind,
  opts: { reason?: string | null; quantity?: number | null; detail?: Record<string, unknown> | null; staffId?: number | null; note?: string | null; txnId?: number | null } = {},
): Promise<void> {
  await q.query(
    `INSERT INTO item_event (item_id, kind, reason, quantity, detail, staff_id, note, txn_id)
     SELECT i.id, $2, $3, $4, $5, $6, $7, $8 FROM item i JOIN product_type pt ON pt.id = i.product_type_id
     WHERE i.id = $1 AND pt.tracks_inventory`,
    [itemId, kind, opts.reason ?? null, opts.quantity ?? null, opts.detail ? JSON.stringify(opts.detail) : null, opts.staffId ?? null, opts.note ?? null, opts.txnId ?? null],
  );
}

/**
 * Assign a genre to book items from their title record's subjects and Dewey
 * number. Items a person has set by hand are left alone.
 */
export async function applyGenre(q: Queryable, where: { itemId?: number; workId?: number }): Promise<void> {
  const cond = where.itemId ? "i.id = $1" : "i.work_id = $1";
  const { rows } = await q.query<{ id: number; subjects: string[]; dewey: string | null; title: string | null; name: string | null }>(
    `SELECT i.id, coalesce(w.subjects, '{}') AS subjects, w.dewey, w.title, i.name
     FROM item i JOIN product_type pt ON pt.id = i.product_type_id LEFT JOIN work w ON w.id = i.work_id
     WHERE ${cond} AND pt.is_book AND coalesce(i.category_source, 'auto') = 'auto' AND i.status IN ('draft', 'in_stock', 'held')`,
    [where.itemId ?? where.workId],
  );
  for (const r of rows) {
    const title = r.title && !r.title.startsWith("ISBN ") ? r.title : r.name !== "Untitled book" ? r.name : null;
    const g = classify({ subjects: r.subjects, dewey: r.dewey, title });
    await q.query(
      `UPDATE item SET category_id = (SELECT id FROM category WHERE code = $2), category_source = CASE WHEN $2::text IS NULL THEN NULL ELSE 'auto' END,
         category_review = $3, category_basis = $4, updated_at = now() WHERE id = $1`,
      [r.id, g.code, g.review, g.basis],
    );
  }
}
