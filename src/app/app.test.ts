import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { Offer } from "../pricing/types.ts";
import { buildApp } from "./app.ts";
import { ensureFirstManager } from "./auth.ts";
import { connectPglite, migrate, type Db } from "./db.ts";
import { IntakeWorker } from "./jobs.ts";
import type { Metadata } from "./services/metadata.ts";

let db: Db;
let app: FastifyInstance;
let worker: IntakeWorker;
let cookie = "";
let offerCalls = 0;

const cheapOffers: Offer[] = Array.from({ length: 20 }, () => ({ source: "amazon", priceCents: 50, shippingCents: 399, condition: "good" }));
const scarceOffers: Offer[] = Array.from({ length: 6 }, () => ({ source: "amazon", priceCents: 2000, shippingCents: 399, condition: "good" }));

const meta = (title: string, binding: string, subjects: string[] = [], dewey: string | null = null): Metadata => ({
  source: "isbndb", title, subtitle: null, authors: ["A. Writer"], publisher: "Pub", pubYear: 2001,
  binding, pages: 200, listPriceCents: 2500, coverUrl: null, description: null,
  subjects, dewey,
});

const METADATA: Record<string, Metadata> = {
  "9780140449136": meta("The Odyssey", "Paperback", ["Epic poetry, Greek", "Odysseus (Greek mythology) -- Poetry"], "883.01"),
  "9781943548507": meta("A Scarce Hardcover", "Hardcover", ["Religion and science"], null),
};

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, c = cookie) {
  const res = await app.inject({ method, url, payload: payload as never, headers: c ? { cookie: c } : {} });
  return { status: res.statusCode, json: res.headers["content-type"]?.includes("json") ? res.json() : undefined, body: res.body, res };
}

before(async () => {
  db = await connectPglite();
  await migrate(db);
  worker = new IntakeWorker({
    db,
    metadata: async (isbn) => METADATA[isbn] ?? null,
    prices: {
      offers: async (isbn13) => {
        offerCalls++;
        return { offers: isbn13 === "9781943548507" ? scarceOffers : cheapOffers, sources: ["amazon"], errors: [] };
      },
    },
  });
  app = await buildApp({ db, worker, photoDir: mkdtempSync(join(tmpdir(), "boss-photos-")) });
});

after(async () => {
  await app.close();
  await db.close();
});

test("first start creates a Manager who must set a password", async () => {
  const temp = await ensureFirstManager(db, "Jason@Example.com");
  assert.ok(temp);
  assert.equal(await ensureFirstManager(db, "x@example.com"), null, "only once");

  const bad = await call("POST", "/api/auth/login", { email: "jason@example.com", password: "wrong" }, "");
  assert.equal(bad.status, 401);

  const ok = await call("POST", "/api/auth/login", { email: "jason@example.com", password: temp }, "");
  assert.equal(ok.status, 200);
  assert.equal(ok.json.mustChangePassword, true);
  cookie = String(ok.res.headers["set-cookie"]).split(";")[0]!;

  assert.equal((await call("GET", "/api/batches")).status, 403, "blocked until the password is changed");
  assert.equal((await call("POST", "/api/auth/password", { current: temp, new: "short" })).status, 400);
  assert.equal((await call("POST", "/api/auth/password", { current: temp, new: "a-much-better-password" })).status, 200);
  assert.equal((await call("GET", "/api/batches")).status, 200);
});

let batchId = 0;
let cartId = 0;

test("scanning adds drafts; metadata and prices fill in from the worker", async () => {
  batchId = (await call("POST", "/api/batches", { name: "Test batch" })).json.id;
  cartId = (await call("POST", "/api/locations", { name: "Cart 3 / Classics" })).json.id;

  const a = await call("POST", `/api/batches/${batchId}/scan`, { code: "9780140449136", condition: "good", location_id: cartId });
  assert.equal(a.status, 200);
  assert.equal(a.json.item.sku, "B000001");
  assert.equal(a.json.item.status, "draft");
  assert.equal(a.json.item.pricing_status, "pending");

  // Scarce hardcover with a price add-on on its barcode
  const b = await call("POST", `/api/batches/${batchId}/scan`, { code: "9781943548507 52195", condition: "very_good" });
  assert.equal(b.json.item.sku, "B000002");

  await worker.whenIdle();
  const { json } = await call("GET", `/api/batches/${batchId}`);
  const odyssey = json.items.find((i: { sku: string }) => i.sku === "B000001");
  const scarce = json.items.find((i: { sku: string }) => i.sku === "B000002");
  assert.equal(odyssey.title, "The Odyssey");
  assert.equal(odyssey.format, "paperback");
  assert.equal(odyssey.price, 300, "cheap paperback sits at the $3 minimum");
  assert.ok(odyssey.pricing_flags.includes("at_format_floor"));
  assert.equal(scarce.format, "hardcover");
  assert.equal(scarce.price, 2300, "scarce very-good hardcover priced from the market: $20 x 1.15");
  assert.equal(scarce.list_price_any, 2500);
  assert.equal(json.batch.pending_count, 0);
});

test("a second copy of the same title reuses the lookup", async () => {
  const before = offerCalls;
  await call("POST", `/api/batches/${batchId}/scan`, { code: "0140449132", condition: "fair" });
  await worker.whenIdle();
  assert.equal(offerCalls, before, "no new marketplace call");
  const { json } = await call("GET", `/api/batches/${batchId}`);
  const copy = json.items.find((i: { sku: string }) => i.sku === "B000003");
  assert.equal(copy.title, "The Odyssey");
  assert.equal(copy.price, 300);
});

test("condition change re-prices; override sticks; null resets", async () => {
  const { json } = await call("GET", `/api/batches/${batchId}`);
  const scarce = json.items.find((i: { sku: string }) => i.sku === "B000002");
  let r = await call("PATCH", `/api/items/${scarce.id}`, { condition: "good" });
  assert.equal(r.json.item.price, 2000);
  r = await call("PATCH", `/api/items/${scarce.id}`, { price: 2750 });
  assert.equal(r.json.item.price, 2750);
  assert.equal(r.json.item.price_overridden, true);
  r = await call("PATCH", `/api/items/${scarce.id}`, { condition: "fine" });
  assert.equal(r.json.item.price, 2750, "an override survives a condition change");
  assert.equal(r.json.item.suggested_price, 2700);
  r = await call("PATCH", `/api/items/${scarce.id}`, { price: null });
  assert.equal(r.json.item.price, 2700);
  assert.equal(r.json.item.price_overridden, false);
});

test("invalid ISBNs are refused unless added by hand; commit checks every row", async () => {
  const bad = await call("POST", `/api/batches/${batchId}/scan`, { code: "9781943548607" });
  assert.equal(bad.status, 422);
  const forced = await call("POST", `/api/batches/${batchId}/scan`, { code: "9781943548607", force: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.json.item.display_title, "Untitled book");

  const blocked = await call("POST", `/api/batches/${batchId}/commit`, {});
  assert.equal(blocked.json.committed, 0);
  assert.deepEqual(blocked.json.problems.map((p: { reason: string }) => p.reason), ["no price"]);

  const id = forced.json.item.id;
  await call("POST", `/api/items/${id}/describe`, { title: "Local History Pamphlet", authors: ["Someone"], format: "paperback" });
  await call("PATCH", `/api/items/${id}`, { price: 800 });
  const done = await call("POST", `/api/batches/${batchId}/commit`, {});
  assert.equal(done.json.committed, 4);
  assert.deepEqual(done.json.problems, []);

  const again = await call("POST", `/api/batches/${batchId}/scan`, { code: "9780140449136" });
  assert.equal(again.status, 409, "a committed batch is closed");
});

test("scanning a BOSS SKU says it's already in stock", async () => {
  const b2 = (await call("POST", "/api/batches", {})).json.id;
  const r = await call("POST", `/api/batches/${b2}/scan`, { code: "b000001" });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /already in BOSS: The Odyssey/);
});

test("search finds items by title, ISBN and SKU", async () => {
  assert.equal((await call("GET", "/api/items?q=odyssey")).json.total, 2);
  assert.equal((await call("GET", "/api/items?q=978-0-14-044913-6")).json.total, 2);
  assert.equal((await call("GET", "/api/items?q=B000002")).json.items[0].title, "A Scarce Hardcover");
});

test("label CSV for a batch", async () => {
  const r = await call("GET", `/api/labels.csv?batch_id=${batchId}&fields=SKU,Title,Price,Condition,Location`);
  assert.equal(r.status, 200);
  const lines = r.body.trim().split("\r\n");
  assert.equal(lines[0], "SKU,Title,Price,Condition,Location");
  assert.equal(lines[1], "B000001,The Odyssey,$3.00,Good,Cart 3 / Classics");
  assert.equal(lines.length, 5);
});

test("consignors: Manager creates; consigned scans get the type, split and quantity", async () => {
  const c = await call("POST", "/api/consignors", { name: "Local Author", default_split_pct: 60 });
  assert.equal(c.status, 200);
  const b3 = (await call("POST", "/api/batches", {})).json.id;
  const r = await call("POST", `/api/batches/${b3}/scan`, { code: "9780140449136", consignor_id: c.json.id, quantity: 5 });
  assert.equal(r.json.item.product_type, "Consigned Book");
  assert.equal(Number(r.json.item.consignor_split_pct), 60);
  assert.equal(r.json.item.consignor_name, "Local Author");
  assert.equal(r.json.item.quantity, 5);
  await call("POST", `/api/batches/${b3}/scan`, { code: "9781943548507", consignor_id: c.json.id, quantity: 2 });

  const list = (await call("GET", "/api/consignors")).json.consignors;
  const la = list.find((x: { name: string }) => x.name === "Local Author");
  assert.equal(la.titles, 2);
  assert.equal(la.copies, 7);

  const labels = await call("GET", `/api/labels.csv?batch_id=${b3}&fields=SKU`);
  assert.equal(labels.body.trim().split("\r\n").length, 1 + 7, "one label per copy");
  const one = await call("GET", `/api/labels.csv?batch_id=${b3}&fields=SKU&one_per_item=1`);
  assert.equal(one.body.trim().split("\r\n").length, 1 + 2);
  assert.equal((await call("POST", `/api/batches/${b3}/scan`, { code: "9780140449136", quantity: 0 })).status, 400);
});

test("locations: managed list; items filter by location; retired locations can't be assigned", async () => {
  const locs = (await call("GET", "/api/locations")).json.locations;
  assert.deepEqual(locs.slice(0, 2).map((l: { name: string }) => l.name), ["Sales floor", "Back room"]);
  assert.equal((await call("POST", "/api/locations", { name: "Cart 3 / Classics" })).status, 409);
  const inCart = await call("GET", `/api/items?location_id=${cartId}`);
  assert.equal(inCart.json.total, 1, "the Odyssey copy scanned into Cart 3");
  await call("PATCH", `/api/locations/${cartId}`, { active: false });
  const item = inCart.json.items[0];
  assert.equal((await call("PATCH", `/api/items/${item.id}`, { location_id: cartId })).status, 400);
  await call("PATCH", `/api/locations/${cartId}`, { active: true, name: "Cart 3" });
  assert.equal((await call("GET", `/api/items/${item.id}`)).json.item.location_name, "Cart 3");
});

test("gift item added outside a batch needs a price and gets a G SKU", async () => {
  const types = (await call("GET", "/api/product-types")).json.productTypes;
  const gift = types.find((t: { name: string }) => t.name === "Gift").id;
  assert.equal((await call("POST", "/api/items", { kind: "other", name: "Mug", product_type_id: gift })).status, 400);
  const r = await call("POST", "/api/items", { kind: "other", name: "Hand-thrown mug", product_type_id: gift, price: 1800, quantity: 3 });
  assert.equal(r.json.item.sku, "G000001");
  assert.equal(r.json.item.status, "in_stock");
});

test("roles: a Sales clerk can search but not run intake", async () => {
  const s = await call("POST", "/api/staff", { name: "Clerk", email: "clerk@example.com", is_sales: true });
  assert.equal(s.status, 200);
  const login = await call("POST", "/api/auth/login", { email: "clerk@example.com", password: s.json.temporaryPassword }, "");
  const c = String(login.res.headers["set-cookie"]).split(";")[0]!;
  await call("POST", "/api/auth/password", { current: s.json.temporaryPassword, new: "clerk-password-123" }, c);
  assert.equal((await call("GET", "/api/items?q=odyssey", undefined, c)).status, 200);
  assert.equal((await call("POST", "/api/batches", {}, c)).status, 403);
  assert.equal((await call("GET", "/api/staff", undefined, c)).status, 403);
});

test("the Manager can change a staff email, but not to one in use", async () => {
  const list = (await call("GET", "/api/staff")).json.staff;
  const me = list.find((s: { email: string }) => s.email === "jason@example.com");
  assert.equal((await call("PATCH", `/api/staff/${me.id}`, { email: "clerk@example.com" })).status, 409);
  assert.equal((await call("PATCH", `/api/staff/${me.id}`, { email: "not-an-email" })).status, 400);
  assert.equal((await call("PATCH", `/api/staff/${me.id}`, { email: "Jason@JasonsBooks.example" })).status, 200);
  const after = (await call("GET", "/api/staff")).json.staff;
  assert.ok(after.some((s: { email: string }) => s.email === "jason@jasonsbooks.example"));
});

test("café items: no inventory fields, listed on the café menu, no labels", async () => {
  const types = (await call("GET", "/api/product-types")).json.productTypes;
  const cafe = types.find((t: { name: string }) => t.name === "Café Drink");
  assert.equal(cafe.tracks_inventory, false);
  const r = await call("POST", "/api/items", { kind: "other", name: "Latte, 12 oz", product_type_id: cafe.id, price: 450, quantity: 9, location_id: 1 });
  assert.equal(r.status, 200);
  const latte = r.json.item;
  assert.equal(latte.sku.startsWith("C"), true);
  assert.equal(latte.quantity, 1);
  assert.equal(latte.location_id, null);
  assert.equal(latte.condition, null);
  const p = await call("PATCH", `/api/items/${latte.id}`, { condition: "good", quantity: 4, location_id: 1, price: 475 });
  assert.equal(p.json.item.condition, null);
  assert.equal(p.json.item.quantity, 1);
  assert.equal(p.json.item.price, 475);

  assert.ok(!(await call("GET", "/api/items?q=latte")).json.items.length, "not in the inventory list");
  assert.equal((await call("GET", "/api/items?view=cafe")).json.items[0].name, "Latte, 12 oz");
  const labels = await call("GET", `/api/labels.csv?ids=${latte.id}&fields=SKU`);
  assert.equal(labels.body.trim(), "SKU", "header only");
});

test("a replacement label: one copy of one item", async () => {
  const [odyssey] = (await call("GET", "/api/items?q=B000001")).json.items;
  const r = await call("GET", `/api/labels.csv?ids=${odyssey.id}&copies=1&fields=SKU,Price`);
  assert.deepEqual(r.body.trim().split("\r\n"), ["SKU,Price", "B000001,$3.00"]);
  assert.match(String(r.res.headers["content-disposition"]), /boss-label-B000001\.csv/);
});

test("genres: routed at intake, flagged when unsure, overridden by hand", async () => {
  const items = (await call("GET", `/api/batches/${batchId}`)).json.items as Array<Record<string, unknown>>;
  const odyssey = items.find((i) => i.sku === "B000001")!;
  const scarce = items.find((i) => i.sku === "B000002")!;
  assert.equal(odyssey.category_code, "LIT-POETRY");
  assert.equal(odyssey.category_review, false);
  assert.equal(scarce.category_review, true, "religion-and-science is ambiguous");
  assert.ok(String(scarce.category_basis).includes("close to"));

  const cats = (await call("GET", "/api/categories")).json.categories;
  assert.equal(cats.length, 40);
  const sci = cats.find((c: { code: string }) => c.code === "SCI-GEN");
  const flagged = (await call("GET", "/api/items?genre_review=1")).json.items;
  assert.ok(flagged.some((i: { sku: string }) => i.sku === "B000002"));

  const r = await call("PATCH", `/api/items/${scarce.id}`, { category_id: sci.id });
  assert.equal(r.json.item.category_code, "SCI-GEN");
  assert.equal(r.json.item.category_source, "manual");
  assert.equal(r.json.item.category_review, false);
  assert.ok((await call("GET", `/api/items?category_id=${sci.id}`)).json.items.some((i: { sku: string }) => i.sku === "B000002"));

  const labels = await call("GET", `/api/labels.csv?ids=${scarce.id}&copies=1&fields=SKU,Genre code`);
  assert.deepEqual(labels.body.trim().split("\r\n"), ["SKU,Genre code", "B000002,SCI-GEN"]);
});

test("item history: added, stocked, changes, removal and restock", async () => {
  const [odyssey] = (await call("GET", "/api/items?q=B000001")).json.items;
  assert.ok(odyssey.stocked_at, "committed items have a stocked date");
  await call("PATCH", `/api/items/${odyssey.id}`, { price: 450 });
  await call("PATCH", `/api/items/${odyssey.id}`, { quantity: 3 });

  assert.equal((await call("POST", `/api/items/${odyssey.id}/remove`, { quantity: 1 })).status, 400, "a reason is required");
  let r = await call("POST", `/api/items/${odyssey.id}/remove`, { reason: "damaged", quantity: 1, note: "Water stain" });
  assert.equal(r.json.item.quantity, 2);
  assert.equal(r.json.item.status, "in_stock");
  r = await call("POST", `/api/items/${odyssey.id}/remove`, { reason: "consignment_returned" });
  assert.equal(r.json.item.status, "removed");
  assert.ok(r.json.item.removed_at);
  assert.equal((await call("POST", `/api/items/${odyssey.id}/remove`, { reason: "lost" })).status, 409);

  r = await call("POST", `/api/items/${odyssey.id}/restock`, { quantity: 1 });
  assert.equal(r.json.item.status, "in_stock");
  assert.equal(r.json.item.removed_at, null);

  const { events } = (await call("GET", `/api/items/${odyssey.id}`)).json;
  const kinds = events.map((e: { kind: string }) => e.kind).reverse();
  assert.deepEqual(kinds, ["added", "stocked", "price", "quantity", "removed", "removed", "restocked"]);
  const price = events.find((e: { kind: string }) => e.kind === "price");
  assert.deepEqual(price.detail, { from: 300, to: 450 });
  const damaged = events.find((e: { reason: string }) => e.reason === "damaged");
  assert.equal(damaged.note, "Water stain");
  assert.equal(damaged.staff_name.length > 0, true);
});

test("batches: named by default, record who committed, and can be cancelled", async () => {
  const unnamed = (await call("POST", "/api/batches", {})).json.id;
  let b = (await call("GET", `/api/batches/${unnamed}`)).json.batch;
  assert.match(b.name, new RegExp(`^Batch ${unnamed} · `));
  assert.equal((await call("PATCH", `/api/batches/${unnamed}`, { name: "" })).status, 400);

  await call("POST", `/api/batches/${unnamed}/scan`, { code: "9780140449136" });
  await call("POST", `/api/batches/${unnamed}/scan`, { code: "9780140449136", quantity: 2 });
  await worker.whenIdle();
  const c = await call("POST", `/api/batches/${unnamed}/cancel`, {});
  assert.equal(c.json.draftsDiscarded, 2);
  b = (await call("GET", `/api/batches/${unnamed}`)).json.batch;
  assert.equal(b.status, "cancelled");
  assert.equal(b.cancelled_by_name.length > 0, true);
  assert.equal(b.item_count, 0);
  assert.equal((await call("POST", `/api/batches/${unnamed}/scan`, { code: "9780140449136" })).status, 409);
  assert.ok(!(await call("GET", "/api/batches?status=open")).json.batches.some((x: { id: number }) => x.id === unnamed));

  const first = (await call("GET", `/api/batches/${batchId}`)).json.batch;
  assert.equal(first.committed_by_name.length > 0, true);
});

test("health reports the version", async () => {
  const r = await call("GET", "/api/health", undefined, "");
  assert.match(r.json.version, /^\d+\.\d+\.\d+$/);
});
