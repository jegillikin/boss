import type { Offer } from "../pricing/types.ts";
import { HttpProblem } from "./auth.ts";
import type { Queryable } from "./db.ts";

/** One query shape for items everywhere in the API. */
export const ITEM_SELECT = `
  SELECT i.id, i.sku, i.status, i.condition, i.jacket_condition, i.condition_notes, i.signed, i.first_edition, i.rare,
         i.price, i.suggested_price, i.price_overridden, i.cost, i.quantity, i.location_id, loc.name AS location_name,
         i.taxable_override, i.product_type_id, pt.name AS product_type, pt.taxable_default, pt.is_book, pt.tracks_inventory,
         i.consignor_id, c.name AS consignor_name, i.consignor_split_pct,
         i.metadata_status, i.pricing_status, i.pricing_error, i.pricing_flags, i.intake_batch_id,
         i.name, i.isbn_raw, i.created_at, i.updated_at, i.stocked_at, i.removed_at,
         i.category_id, cat.code AS category_code, cat.name AS category_name, i.category_source, i.category_review, i.category_basis,
         w.id AS work_id, w.isbn13, w.isbn10, w.title, w.subtitle, w.authors, w.publisher, w.pub_year,
         w.binding, w.format, w.pages, w.list_price, coalesce(w.list_price, w.addon_list_price) AS list_price_any,
         coalesce(ph.path, w.cover_path) AS cover,
         q.offer_count, q.offers, q.basis
  FROM item i
  JOIN product_type pt ON pt.id = i.product_type_id
  LEFT JOIN work w ON w.id = i.work_id
  LEFT JOIN consignor c ON c.id = i.consignor_id
  LEFT JOIN location loc ON loc.id = i.location_id
  LEFT JOIN category cat ON cat.id = i.category_id
  LEFT JOIN LATERAL (SELECT path FROM item_photo WHERE item_id = i.id ORDER BY is_cover DESC, id LIMIT 1) ph ON true
  LEFT JOIN LATERAL (SELECT offer_count, offers, basis FROM price_quote WHERE item_id = i.id ORDER BY fetched_at DESC, id DESC LIMIT 1) q ON true`;

export interface ItemRow {
  id: number;
  sku: string;
  title: string | null;
  name: string | null;
  offers: Offer[] | null;
  [k: string]: unknown;
}

/** Shape an item row for the API: display title, offer range, no raw offers. */
export function presentItem(r: ItemRow, allowance = 399) {
  const { offers, ...rest } = r;
  const inStore = (offers ?? []).map((o) => Math.max(1, o.priceCents + o.shippingCents - allowance));
  return {
    ...rest,
    display_title: r.title ?? r.name ?? "(untitled)",
    offer_low: inStore.length ? Math.min(...inStore) : null,
    offer_high: inStore.length ? Math.max(...inStore) : null,
  };
}

export async function getItems(db: Queryable, where: string, params: unknown[], order = "i.id"): Promise<ReturnType<typeof presentItem>[]> {
  const { rows } = await db.query<ItemRow>(`${ITEM_SELECT} WHERE ${where} ORDER BY ${order}`, params);
  return rows.map((r) => presentItem(r));
}

/** Next SKU for a product type's prefix: B000001, G000001, C000001. */
export async function nextSku(db: Queryable, productTypeId: number): Promise<string> {
  const { rows } = await db.query<{ prefix: string; n: number }>(
    `UPDATE sku_counter SET next = next + 1
     WHERE prefix = (SELECT sku_prefix FROM product_type WHERE id = $1)
     RETURNING prefix, next - 1 AS n`,
    [productTypeId],
  );
  const r = rows[0];
  if (!r) throw new Error(`No SKU counter for product type ${productTypeId}`);
  return r.prefix + String(r.n).padStart(6, "0");
}

export async function productTypeId(db: Queryable, name: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>("SELECT id FROM product_type WHERE name = $1", [name]);
  if (!rows[0]) throw new Error(`Missing product type ${name}`);
  return rows[0].id;
}

/** A location id from a request: must exist and be active. null clears it. */
export async function checkLocation(db: Queryable, id: number | null | undefined): Promise<void> {
  if (id === null || id === undefined) return;
  const { rows } = await db.query("SELECT 1 FROM location WHERE id = $1 AND active", [id]);
  if (!rows[0]) throw new HttpProblem(400, "That location isn't in the list (or has been retired).");
}
