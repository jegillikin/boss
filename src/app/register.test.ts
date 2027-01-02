import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { ensureFirstManager } from "./auth.ts";
import { connectPglite, connectPostgres, migrate, type Db } from "./db.ts";
import { IntakeWorker } from "./jobs.ts";
import { businessDate, dayBounds } from "./sales.ts";
import { FakeMailer } from "./services/mail.ts";
import { FakeSquare } from "./services/square.ts";

let db: Db;
let app: FastifyInstance;
let cookie = "";
const square = new FakeSquare();
const mailer = new FakeMailer();
const ids: Record<string, number> = {};

async function call(method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT", url: string, payload?: unknown) {
  const res = await app.inject({ method, url, payload: payload as never, headers: { cookie } });
  return { status: res.statusCode, json: res.headers["content-type"]?.includes("json") ? res.json() : undefined, body: res.body };
}

before(async () => {
  // TEST_DATABASE_URL runs the same tests against a real (empty) PostgreSQL database.
  db = process.env.TEST_DATABASE_URL ? await connectPostgres(process.env.TEST_DATABASE_URL) : await connectPglite();
  await migrate(db);
  const worker = new IntakeWorker({ db, metadata: async () => null, prices: { offers: async () => ({ offers: [], sources: [], errors: [] }) } });
  app = await buildApp({ db, worker, photoDir: mkdtempSync(join(tmpdir(), "boss-reg-")), square, mailer });
  const temp = (await ensureFirstManager(db, "jason@example.com"))!;
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "jason@example.com", password: temp } });
  cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  await call("POST", "/api/auth/password", { current: temp, new: "a-much-better-password" });

  const types = (await call("GET", "/api/product-types")).json.productTypes as { id: number; name: string }[];
  for (const t of types) ids[t.name] = t.id;
  const consignor = (await call("POST", "/api/consignors", { name: "Mary Consignor", default_split_pct: 60 })).json.id;
  ids.consignor = consignor;
  const mk = async (key: string, b: Record<string, unknown>) => (ids[key] = (await call("POST", "/api/items", b)).json.item.id);
  await mk("odyssey", { kind: "book", title: "The Odyssey", authors: ["Homer"], product_type_id: ids["Used Book"], price: 650, quantity: 2 });
  await mk("rare", { kind: "book", title: "Signed First", product_type_id: ids["Consigned Book"], price: 2000, consignor_id: consignor, consignor_split_pct: 60 });
  await mk("latte", { kind: "other", name: "Latte", product_type_id: ids["Café Drink"], price: 450 });
});

after(async () => {
  await app.close();
  await db.close();
});

const newSale = async (type = "sale") => (await call("POST", "/api/sales", { type })).json.sale;
const add = async (saleId: number, b: Record<string, unknown>) => call("POST", `/api/sales/${saleId}/lines`, b);

test("a sale paid in cash: totals, change, stock, history", async () => {
  const s = await newSale();
  assert.match(s.number, /^S-\d+$/);
  await add(s.id, { item_id: ids.odyssey });
  let r = await add(s.id, { item_id: ids.latte });
  assert.equal(r.json.sale.totals.total, 650 + 450 + 66); // 6% of 11.00
  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 2000 });
  const sale = r.json.sale;
  assert.equal(sale.status, "completed");
  assert.equal(sale.totals.change, 2000 - 1166);
  assert.equal(sale.business_date, businessDate());

  const item = (await call("GET", `/api/items/${ids.odyssey}`)).json;
  assert.equal(item.item.quantity, 1, "one of two copies left");
  assert.equal(item.item.status, "in_stock");
  assert.equal(item.events[0].kind, "sold");
  assert.equal((await call("GET", "/api/register")).json.cafe[0].name, "Latte", "café button");
});

test("split tender: Terminal card plus a short gift card plus cash, captured at the end", async () => {
  const s = await newSale();
  await add(s.id, { code: (await call("GET", `/api/items/${ids.odyssey}`)).json.item.sku });
  await add(s.id, { item_id: ids.latte, quantity: 2 });
  let sale = (await call("GET", `/api/sales/${s.id}`)).json.sale;
  const total = sale.totals.total; // 650 + 900 = 1550 + 93 tax
  assert.equal(total, 1643);

  // Lines lock once a payment exists.
  let r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "card", amount: 1000 });
  const cardTender = r.json.sale.tenders[0];
  assert.equal(cardTender.status, "pending");
  assert.equal((await add(s.id, { item_id: ids.latte })).status, 409);
  square.finish(cardTender.square_checkout_id);
  r = await call("GET", `/api/sales/${s.id}/tenders/${cardTender.id}`);
  assert.equal(r.json.sale.tenders[0].status, "approved");
  assert.equal(r.json.sale.totals.due, 643);

  // A gift card with only $4 on it approves $4.
  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "square_gift_card" });
  const gift = r.json.sale.tenders[1];
  square.finish(gift.square_checkout_id, { approve: 400, source: "SQUARE_GIFT_CARD" });
  r = await call("GET", `/api/sales/${s.id}/tenders/${gift.id}`);
  assert.equal(r.json.sale.tenders[1].amount, 400);
  assert.equal(r.json.sale.status, "open");
  assert.equal(r.json.sale.totals.due, 243);
  assert.equal(square.payments.get(r.json.sale.tenders[0].square_payment_id)!.status, "APPROVED", "nothing captured yet");

  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 243 });
  sale = r.json.sale;
  assert.equal(sale.status, "completed");
  for (const t of sale.tenders) assert.equal(t.status, "captured");
  for (const p of square.payments.values()) assert.equal(p.status, "COMPLETED");
  const item = (await call("GET", `/api/items/${ids.odyssey}`)).json.item;
  assert.equal(item.status, "sold", "last copy sold");
  assert.equal((await add((await newSale()).id, { item_id: ids.odyssey })).status, 409, "a sold item can't be rung again");
});

test("a declined card leaves the cart open; removing an approval cancels it", async () => {
  const s = await newSale();
  await add(s.id, { item_id: ids.latte });
  let r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "card" });
  const t1 = r.json.sale.tenders[0];
  square.finish(t1.square_checkout_id, { decline: true });
  r = await call("GET", `/api/sales/${s.id}/tenders/${t1.id}`);
  assert.equal(r.json.sale.tenders[0].status, "canceled");
  assert.equal(r.json.sale.status, "open");
  assert.equal(r.json.sale.locked, false, "a declined card doesn't lock the cart");

  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "card", amount: 200 });
  const t2 = r.json.sale.tenders[1];
  square.finish(t2.square_checkout_id);
  await call("GET", `/api/sales/${s.id}/tenders/${t2.id}`);
  const payId = (await call("GET", `/api/sales/${s.id}`)).json.sale.tenders[1].square_payment_id;
  r = await call("DELETE", `/api/sales/${s.id}/tenders/${t2.id}`);
  assert.equal(square.payments.get(payId)!.status, "CANCELED");
  assert.equal(r.json.sale.totals.paid, 0);

  r = await call("POST", `/api/sales/${s.id}/abandon`);
  assert.equal(r.json.sale.status, "voided");
});

test("comp: a sale written off with a reason, tracked apart", async () => {
  const s = await newSale();
  await add(s.id, { item_id: ids.latte });
  assert.equal((await call("POST", `/api/sales/${s.id}/tenders`, { kind: "comp" })).status, 400, "a reason is required");
  const r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "comp", note: "Author reading" });
  assert.equal(r.json.sale.status, "completed");
  const comps = (await call("GET", "/api/reports/comps")).json;
  assert.equal(comps.rows.length, 1);
  assert.equal(comps.rows[0].reason, "Author reading");
  assert.equal(comps.total, 477);
});

test("overrides and manual discounts are logged; tax comes after discounts; consignor share recorded", async () => {
  const s = await newSale();
  let r = await add(s.id, { item_id: ids.rare });
  const line = r.json.sale.lines[0];
  r = await call("PATCH", `/api/sales/${s.id}/lines/${line.id}`, { unit_price: 1800, reason: "Slight wear" });
  r = await call("PATCH", `/api/sales/${s.id}`, { cart_discount_pct: 10 });
  const t = r.json.sale.totals;
  assert.equal(t.subtotal, 1800);
  assert.equal(t.cartDiscount, 180);
  assert.equal(t.tax, 97); // 6% of 16.20
  assert.equal(r.json.sale.lines[0].consignor_share, 972); // 60% of 16.20
  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: t.total });
  assert.equal(r.json.sale.status, "completed");

  const ov = (await call("GET", "/api/reports/overrides")).json.rows;
  assert.deepEqual(ov.map((o: { field: string }) => o.field), ["price", "cart_discount"]);
  assert.equal(Number(ov[0].old_value), 2000);
  assert.equal(ov[0].reason, "Slight wear");
  const ledger = (await call("GET", `/api/consignors/${ids.consignor}/ledger`)).json;
  assert.equal(ledger.balance, 972);
  ids.rareSale = s.id;
});

test("void: same day; card refunded; stock and consignor share reversed", async () => {
  const s = await newSale();
  const other = (await call("POST", "/api/items", { kind: "book", title: "Void Me", product_type_id: ids["Used Book"], price: 500 })).json.item.id;
  await add(s.id, { item_id: other });
  let r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "card" });
  square.finish(r.json.sale.tenders[0].square_checkout_id);
  r = await call("GET", `/api/sales/${s.id}/tenders/${r.json.sale.tenders[0].id}`);
  assert.equal(r.json.sale.status, "completed");
  const pay = square.payments.get(r.json.sale.tenders[0].square_payment_id)!;

  assert.equal((await call("POST", `/api/sales/${s.id}/void`, {})).status, 400, "a reason is required");
  r = await call("POST", `/api/sales/${s.id}/void`, { reason: "Rang the wrong book" });
  assert.equal(r.json.sale.status, "voided");
  assert.equal(pay.refunded, 530);
  assert.equal((await call("GET", `/api/items/${other}`)).json.item.status, "in_stock");

  r = await call("POST", `/api/sales/${ids.rareSale}/void`, { reason: "Customer changed mind" });
  assert.equal(r.json.cashToReturn, 1717);
  assert.equal((await call("GET", `/api/consignors/${ids.consignor}/ledger`)).json.balance, 0);
});

test("quick-add lines for books not in BOSS; scanning an ISBN with no copy offers quick-add", async () => {
  const s = await newSale();
  const r = await add(s.id, { code: "9780140449136" });
  assert.equal(r.status, 404);
  assert.equal(r.json.quickAdd, true);
  const q = await add(s.id, { quick: { description: "Paperback, uncataloged", price: 300, product_type_id: ids["Used Book"] } });
  assert.equal(q.json.sale.lines[0].quick_add, true);
  assert.equal(q.json.sale.totals.total, 318);
  const done = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 318 });
  assert.equal(done.json.sale.status, "completed");
});

test("email receipt to a typed address", async () => {
  const s = await newSale();
  await add(s.id, { item_id: ids.latte });
  assert.equal((await call("PATCH", `/api/sales/${s.id}`, { receipt: "email", receipt_email: "not an email" })).status, 400);
  await call("PATCH", `/api/sales/${s.id}`, { receipt: "email", receipt_email: "reader@example.com" });
  const r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 500 });
  assert.ok(r.json.sale.receipt_sent_at);
  const m = mailer.sent.at(-1)!;
  assert.equal(m.to, "reader@example.com");
  assert.match(m.text, /Latte/);
  assert.match(m.text, /Change\s+\$0\.23/);
});

test("manual sale: recorded for a card taken on the Square app, dated, no Terminal", async () => {
  const s = await newSale("manual_sale");
  assert.match(s.number, /^M-/);
  await add(s.id, { item_id: ids.latte });
  const before = square.checkouts.size;
  const r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "card", note: "Square app during outage" });
  assert.equal(square.checkouts.size, before, "no Terminal request");
  assert.equal(r.json.sale.status, "completed");
});

test("daily close: cash expected vs counted, card totals, comps; closing locks the day", async () => {
  await call("PUT", "/api/settings/cash_float", { value: 10000 });
  const today = businessDate();
  const c = (await call("GET", `/api/close/${today}`)).json;
  const s = c.summary;
  // Cash kept: 1166 + 243 + 318 + 477 (latte receipt sale, 500 given less 23 change); the voided cash sale is excluded.
  assert.equal(s.cash, 1166 + 243 + 318 + 477);
  assert.equal(s.expectedCash, 10000 + s.cash);
  assert.equal(s.terminalTotal, 1000 + 400);
  assert.equal(s.manualCardTotal, 477);
  assert.equal(s.compTotal, 477);
  assert.equal(s.voided.count, 2);
  assert.ok(c.square, "Square totals were fetched");

  await newSale(); // an open cart blocks the close
  assert.equal((await call("POST", `/api/close/${today}`, { counted_cash: s.expectedCash })).status, 409);
  const open = (await call("GET", "/api/register")).json.openSales;
  for (const o of open) await call("POST", `/api/sales/${o.id}/abandon`);

  const r = await call("POST", `/api/close/${today}`, { counted_cash: s.expectedCash - 100, notes: "Short a dollar" });
  assert.equal(r.json.overShort, -100);
  assert.equal((await call("POST", "/api/sales", {})).status, 409, "no new sales on a closed day");
  const tax = (await call("GET", `/api/reports/tax?month=${today.slice(0, 7)}`)).json;
  assert.equal(tax.totals.tax_collected, s.sales.tax);
  assert.ok(tax.totals.tax_on_comped_sales > 0);
  const csv = (await call("GET", `/api/reports/sales?format=csv`)).body;
  assert.match(csv.split("\r\n")[0]!, /^date,sale,type,sku,description/);

  assert.equal((await call("DELETE", `/api/close/${today}`)).status, 200, "the Manager can reopen a day");
});

test("consignor payout lowers what's owed", async () => {
  // A fresh consigned sale on a reopened day.
  const s = await newSale();
  const item = (await call("POST", "/api/items", { kind: "book", title: "Consigned Two", product_type_id: ids["Consigned Book"], price: 1000, consignor_id: ids.consignor, consignor_split_pct: 50 })).json.item.id;
  await add(s.id, { item_id: item });
  await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 1060 });
  assert.equal((await call("GET", `/api/consignors/${ids.consignor}/ledger`)).json.balance, 500);
  await call("POST", `/api/consignors/${ids.consignor}/payouts`, { amount: 500, note: "Check #1021" });
  const l = (await call("GET", `/api/consignors/${ids.consignor}/ledger`)).json;
  assert.equal(l.balance, 0);
  assert.equal(l.entries[0].kind, "payout");
  const rep = (await call("GET", "/api/reports/consignment")).json.rows.find((x: { name: string }) => x.name === "Mary Consignor");
  assert.equal(rep.paid, 500);
});

test("store day boundaries follow Michigan time", () => {
  const { from, to } = dayBounds("2027-07-04");
  assert.equal(from.toISOString(), "2027-07-04T04:00:00.000Z"); // EDT
  assert.equal(to.toISOString(), "2027-07-05T04:00:00.000Z");
  assert.equal(dayBounds("2027-01-15").from.toISOString(), "2027-01-15T05:00:00.000Z"); // EST
  assert.equal(businessDate(new Date("2027-01-02T04:30:00Z")), "2027-01-01", "11:30 p.m. Friday is still Friday");
});

test("gift cards: a new card is activated when the sale completes; no tax, no discount", async () => {
  const gan = "7783000011112222";
  const s = await newSale();
  assert.equal((await add(s.id, { code: gan })).status, 409, "a gift card scanned into the sale box is pointed to Gift card");
  assert.equal((await add(s.id, { gift_card: { gan: "1234", amount: 2500 } })).status, 400);
  await add(s.id, { item_id: ids.latte });
  let r = await add(s.id, { gift_card: { gan, amount: 2500 } });
  assert.equal(r.status, 200);
  assert.equal((await add(s.id, { gift_card: { gan, amount: 500 } })).status, 409, "the same card twice");
  r = await call("PATCH", `/api/sales/${s.id}`, { cart_discount_pct: 50 });
  const t = r.json.sale.totals;
  assert.equal(t.cartDiscount, 225, "the discount applies to the latte only");
  assert.equal(t.tax, 14, "no tax on the gift card");
  assert.equal(t.total, 2500 + 225 + 14);
  const gcLine = r.json.sale.lines.find((l: { gift_card_gan: string | null }) => l.gift_card_gan);
  assert.equal(gcLine.gift_card_action, "activate");
  assert.equal(gcLine.description, "Gift card ····2222");

  // A gift card or a comp can cover the latte, not the gift card.
  assert.equal((await call("POST", `/api/sales/${s.id}/tenders`, { kind: "comp", note: "x", amount: 1000 })).status, 409);
  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "comp", note: "Staff coffee" });
  assert.equal(r.json.sale.tenders[0].amount, 239, "comp capped at the non-gift-card part");
  assert.equal((await call("POST", `/api/sales/${s.id}/tenders`, { kind: "comp", note: "again" })).status, 409);
  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 2500 });
  assert.equal(r.json.sale.status, "completed");
  const card = square.giftCards.get(gan)!;
  assert.equal(card.state, "ACTIVE");
  assert.equal(card.balance, 2500);
  assert.equal(r.json.sale.lines.find((l: { gift_card_gan: string | null }) => l.gift_card_gan).gift_card_status, "done");
  ids.gcSale = s.id;
});

test("gift cards: an active card is reloaded; a failed load can be retried without loading twice", async () => {
  const gan = "7783000011112222";
  const bal = (await call("GET", `/api/gift-cards/${gan}`)).json;
  assert.equal(bal.card.balance, 2500);
  const s = await newSale();
  let r = await add(s.id, { gift_card: { gan, amount: 1000 } });
  assert.equal(r.json.sale.lines[0].gift_card_action, "load");
  square.failNextFund = true;
  r = await call("POST", `/api/sales/${s.id}/tenders`, { kind: "cash", given: 1000 });
  assert.equal(r.json.sale.status, "completed", "the sale completes; the money was taken");
  assert.equal(r.json.sale.lines[0].gift_card_status, "failed");
  assert.equal(square.giftCards.get(gan)!.balance, 2500);
  r = await call("POST", `/api/sales/${s.id}/gift-cards/retry`);
  assert.equal(r.json.sale.lines[0].gift_card_status, "done");
  await call("POST", `/api/sales/${s.id}/gift-cards/retry`);
  assert.equal(square.giftCards.get(gan)!.balance, 3500, "loaded once");
});

test("gift cards: voiding takes the money back off the card; reported apart from sales", async () => {
  const r = await call("POST", `/api/sales/${ids.gcSale}/void`, { reason: "Wrong amount" });
  assert.equal(r.json.sale.status, "voided");
  assert.equal(square.giftCards.get("7783000011112222")!.balance, 1000);
  const c = (await call("GET", `/api/close/${businessDate()}`)).json.summary;
  assert.equal(c.giftCardsSold, 1000, "the reload still counts; the voided sale doesn't");
  const tax = (await call("GET", `/api/reports/tax?month=${businessDate().slice(0, 7)}`)).json;
  assert.ok(tax.rows.every((row: { exempt_sales: number }) => row.exempt_sales === 0), "gift cards aren't exempt sales");
});
