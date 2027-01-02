/**
 * Background work for intake: fetch book metadata, then marketplace offers,
 * then a suggested price. State lives in the database (metadata_status,
 * pricing_status), so a restart simply resumes. One worker runs at a time,
 * which also keeps Amazon's rate limit in one place.
 */
import { formatFromBinding } from "../pricing/formula.ts";
import type { BookFormat, Offer, StoreCondition } from "../pricing/types.ts";
import type { Db } from "./db.ts";
import { applyGenre } from "./history.ts";
import type { Metadata } from "./services/metadata.ts";
import { loadPricingSettings, suggest, type PriceSources } from "./services/pricing.ts";

export interface WorkerDeps {
  db: Db;
  metadata: (isbn13: string) => Promise<Metadata | null>;
  prices: PriceSources;
  log?: (msg: string) => void;
}

/** Offers for the same title are reused for this long (several copies in one batch). */
const OFFER_REUSE_HOURS = 24;

export class IntakeWorker {
  private running = false;
  private again = false;
  private idle: (() => void)[] = [];

  constructor(private deps: WorkerDeps) {}

  /** Ask the worker to look for pending work. Safe to call often. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    void this.loop();
  }

  /** Resolves when nothing is pending (tests). */
  whenIdle(): Promise<void> {
    return this.running ? new Promise((r) => this.idle.push(r)) : Promise.resolve();
  }

  private async loop() {
    try {
      do {
        this.again = false;
        while ((await this.nextMetadata()) || (await this.nextPrice())) {
          /* keep going */
        }
      } while (this.again);
    } catch (e) {
      this.deps.log?.(`intake worker error: ${(e as Error).message}`);
    } finally {
      this.running = false;
      this.idle.splice(0).forEach((r) => r());
    }
  }

  private async nextMetadata(): Promise<boolean> {
    const { db } = this.deps;
    const { rows } = await db.query<{ id: number; isbn13: string }>(
      "SELECT id, isbn13 FROM work WHERE metadata_status = 'pending' AND isbn13 IS NOT NULL ORDER BY id LIMIT 1",
    );
    const w = rows[0];
    if (!w) return false;
    let status: "done" | "not_found" | "failed" = "done";
    try {
      const m = await this.deps.metadata(w.isbn13);
      if (!m) status = "not_found";
      else {
        await db.query(
          `UPDATE work SET title = CASE WHEN title LIKE 'ISBN %' THEN $2 ELSE title END, subtitle = coalesce(subtitle, $3),
             authors = CASE WHEN authors = '{}' THEN $4 ELSE authors END, publisher = coalesce(publisher, $5),
             pub_year = coalesce(pub_year, $6), binding = coalesce(binding, $7), format = coalesce(format, $8),
             pages = coalesce(pages, $9), list_price = coalesce(list_price, $10), cover_path = coalesce(cover_path, $11),
             description = coalesce(description, $12), metadata_source = $13, metadata_fetched_at = now(),
             subjects = CASE WHEN subjects = '{}' THEN $14 ELSE subjects END, dewey = coalesce(dewey, $15)
           WHERE id = $1`,
          [w.id, m.title, m.subtitle, m.authors, m.publisher, m.pubYear, m.binding, formatFromBinding(m.binding), m.pages, m.listPriceCents, m.coverUrl, m.description, m.source, m.subjects ?? [], m.dewey ?? null],
        );
      }
    } catch (e) {
      status = "failed";
      this.deps.log?.(`metadata ${w.isbn13}: ${(e as Error).message}`);
    }
    await db.query("UPDATE work SET metadata_status = $2 WHERE id = $1", [w.id, status]);
    await db.query("UPDATE item SET metadata_status = $2, updated_at = now() WHERE work_id = $1 AND metadata_status = 'pending'", [w.id, status]);
    // Route every copy of this title to a genre (hand-set genres are kept).
    await applyGenre(db, { workId: w.id });
    return true;
  }

  private async nextPrice(): Promise<boolean> {
    const { db } = this.deps;
    const { rows } = await db.query<{
      id: number;
      condition: StoreCondition | null;
      rare: boolean;
      work_id: number;
      isbn13: string;
      isbn10: string | null;
      format: BookFormat | null;
    }>(
      `SELECT i.id, i.condition, i.rare, w.id AS work_id, w.isbn13, w.isbn10, w.format
       FROM item i JOIN work w ON w.id = i.work_id
       WHERE i.pricing_status = 'pending' AND w.metadata_status <> 'pending' AND w.isbn13 IS NOT NULL
       ORDER BY i.id LIMIT 1`,
    );
    const it = rows[0];
    if (!it) return false;
    const condition = it.condition ?? "good";
    try {
      // Reuse a recent lookup for the same title, else ask the marketplaces.
      const recent = await db.query<{ offers: Offer[] }>(
        `SELECT q.offers FROM price_quote q JOIN item i ON i.id = q.item_id
         WHERE i.work_id = $1 AND q.fetched_at > now() - interval '${OFFER_REUSE_HOURS} hours'
           AND (NOT $2::boolean OR coalesce((q.settings->>'includedNew')::boolean, false))
         ORDER BY q.fetched_at DESC, q.id DESC LIMIT 1`,
        [it.work_id, condition === "new"],
      );
      let offers: Offer[];
      let errors: string[] = [];
      let sources: string[] = ["cache"];
      if (recent.rows[0]) offers = recent.rows[0].offers;
      else {
        const r = await this.deps.prices.offers(it.isbn13, it.isbn10, condition === "new");
        offers = r.offers;
        errors = r.errors;
        sources = r.sources;
      }
      const settings = await loadPricingSettings(db);
      const s = suggest(offers, condition, settings, it.format);
      await db.query(
        `INSERT INTO price_quote (item_id, source, offer_count, offers, basis, suggested_price, settings)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [it.id, sources.join(",") || "none", offers.length, JSON.stringify(offers), s.basis, s.suggestedCents, JSON.stringify({ ...settings, includedNew: condition === "new", sources })],
      );
      const flags = [...s.flags, ...(it.rare ? ["rare"] : [])];
      const failed = offers.length === 0 && errors.length > 0 && !sources.includes("cache");
      await db.query(
        `UPDATE item SET suggested_price = $2,
           price = CASE WHEN price_overridden OR rare THEN price ELSE $2 END,
           pricing_status = $3, pricing_error = $4, pricing_flags = $5, updated_at = now()
         WHERE id = $1`,
        [it.id, s.suggestedCents, failed ? "failed" : "done", errors.length ? errors.join(" | ") : null, flags],
      );
    } catch (e) {
      await db.query("UPDATE item SET pricing_status = 'failed', pricing_error = $2, updated_at = now() WHERE id = $1", [it.id, (e as Error).message]);
    }
    return true;
  }
}

/** Recompute an item's suggestion from its last saved offers (after a condition change). No network. */
export async function repriceFromLastQuote(db: Db, itemId: number): Promise<void> {
  const { rows } = await db.query<{ offers: Offer[]; condition: StoreCondition | null; format: BookFormat | null; rare: boolean }>(
    `SELECT q.offers, i.condition, w.format, i.rare FROM item i JOIN work w ON w.id = i.work_id
     JOIN LATERAL (SELECT offers FROM price_quote WHERE item_id = i.id ORDER BY fetched_at DESC, id DESC LIMIT 1) q ON true
     WHERE i.id = $1`,
    [itemId],
  );
  const r = rows[0];
  if (!r) return;
  const s = suggest(r.offers, r.condition ?? "good", await loadPricingSettings(db), r.format);
  await db.query(
    `UPDATE item SET suggested_price = $2, price = CASE WHEN price_overridden OR rare THEN price ELSE $2 END,
       pricing_flags = $3, updated_at = now() WHERE id = $1`,
    [itemId, s.suggestedCents, [...s.flags, ...(r.rare ? ["rare"] : [])]],
  );
}
