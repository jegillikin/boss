/**
 * Loads db/migrations/001_init.sql into an in-memory PostgreSQL (PGlite) and runs a
 * buyback -> sale-with-credit -> consignment scenario to check the ledgers.
 *
 *   npm run schema:check
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
await db.exec(readFileSync("db/migrations/001_init.sql", "utf8"));
console.log("Schema loaded.");

const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]!;

const staff = await one<{ id: number }>(
  "INSERT INTO staff_user (name, email, password_hash, is_manager, is_sales) VALUES ('Jason', 'jason@example.com', 'x', true, true) RETURNING id",
);
const cust = await one<{ id: number }>("INSERT INTO customer (name, email) VALUES ('Reader', 'reader@example.com') RETURNING id");
const consignor = await one<{ id: number }>("INSERT INTO consignor (name, default_split_pct) VALUES ('Local Author', 60) RETURNING id");
const used = await one<{ id: number }>("SELECT id FROM product_type WHERE name = 'Used Book'");
const consignedType = await one<{ id: number }>("SELECT id FROM product_type WHERE name = 'Consigned Book'");

// Buyback credits $5.00
const bb = await one<{ id: number }>(
  "INSERT INTO txn (number, type, status, customer_id, staff_id) VALUES ('T1', 'buyback', 'completed', $1, $2) RETURNING id",
  [cust.id, staff.id],
);
await db.query("INSERT INTO store_credit_entry (customer_id, amount, reason, txn_id, staff_id) VALUES ($1, 500, 'buyback', $2, $3)", [cust.id, bb.id, staff.id]);

// Sale of a consigned book for $15.00 + tax, paid $5 credit + rest card
const w = await one<{ id: number }>("INSERT INTO work (isbn13, title, authors) VALUES ('9780140449136', 'The Odyssey', '{Homer}') RETURNING id");
const item = await one<{ id: number }>(
  `INSERT INTO item (sku, work_id, product_type_id, condition, price, status, consignor_id, consignor_split_pct, location_area)
   VALUES ('B000001', $1, $2, 'good', 1500, 'in_stock', $3, 60, 'floor') RETURNING id`,
  [w.id, consignedType.id, consignor.id],
);
const sale = await one<{ id: number }>(
  "INSERT INTO txn (number, type, status, customer_id, staff_id, receipt) VALUES ('T2', 'sale', 'completed', $1, $2, 'email') RETURNING id",
  [cust.id, staff.id],
);
await db.query(
  `INSERT INTO txn_line (txn_id, item_id, description, list_price, unit_price, taxable, tax_rate, tax_amount, consignor_id, consignor_share)
   VALUES ($1, $2, 'The Odyssey', 1500, 1500, true, 0.06, 90, $3, 900)`,
  [sale.id, item.id, consignor.id],
);
await db.query("INSERT INTO tender (txn_id, kind, amount) VALUES ($1, 'store_credit', 500), ($1, 'card', 1090)", [sale.id]);
await db.query("INSERT INTO store_credit_entry (customer_id, amount, reason, txn_id) VALUES ($1, -500, 'sale_applied', $2)", [cust.id, sale.id]);
await db.query("INSERT INTO consignment_entry (consignor_id, item_id, txn_id, kind, gross_sale, amount) VALUES ($1, $2, $3, 'sale', 1500, 900)", [consignor.id, item.id, sale.id]);
await db.query("UPDATE item SET status = 'sold', sold_at = now() WHERE id = $1", [item.id]);

// Payout recorded
await db.query("INSERT INTO consignment_entry (consignor_id, kind, amount, note) VALUES ($1, 'payout', -900, 'Paid by check')", [consignor.id]);

const credit = await one<{ balance: number }>("SELECT balance FROM store_credit_balance WHERE customer_id = $1", [cust.id]);
const owed = await one<{ balance_owed: number }>("SELECT balance_owed FROM consignment_balance WHERE consignor_id = $1", [consignor.id]);
const tenders = await one<{ total: number }>("SELECT sum(amount)::int AS total FROM tender WHERE txn_id = $1", [sale.id]);

let appendOnly = false;
try {
  await db.query("UPDATE store_credit_entry SET amount = 1 WHERE customer_id = $1", [cust.id]);
} catch {
  appendOnly = true;
}

const checks: [string, boolean][] = [
  ["store credit balance is $0.00 after buyback and use", credit.balance === 0],
  ["consignor balance is $0.00 after sale and payout", owed.balance_owed === 0],
  ["sale tenders equal price + tax ($15.90)", tenders.total === 1590],
  ["ledger rows cannot be edited", appendOnly],
];
// A used-book type is seeded and taxable by default
const usedTaxable = await one<{ taxable_default: boolean }>("SELECT taxable_default FROM product_type WHERE id = $1", [used.id]);
checks.push(["product types seeded with the tax flag", usedTaxable.taxable_default === true]);

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed++;
}
await db.close();
process.exit(failed ? 1 : 0);
