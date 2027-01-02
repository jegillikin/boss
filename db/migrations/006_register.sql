-- Release 2: the register. Sales, manual sales, comps, voids, daily close.

-- A comp writes a sale off without cash or card; it's tracked separately.
ALTER TYPE tender_kind ADD VALUE IF NOT EXISTS 'comp';

-- ---------- Sales ----------
ALTER TABLE txn
  ADD COLUMN business_date   date,            -- the store day (America/Detroit) the sale counts toward
  ADD COLUMN cart_discount   int NOT NULL DEFAULT 0,  -- manual cart discount, in cents, as applied
  ADD COLUMN cart_discount_pct numeric(5,2),  -- when the cart discount was entered as a percent
  ADD COLUMN receipt_email   text,            -- typed at checkout; not saved as a customer
  ADD COLUMN receipt_sent_at timestamptz,
  ADD COLUMN voided_at       timestamptz,
  ADD COLUMN voided_by       bigint REFERENCES staff_user(id),
  ADD COLUMN void_reason     text,
  ADD COLUMN subtotal        int,             -- frozen at completion: lines after line discounts
  ADD COLUMN discount_total  int,             -- line + cart discounts
  ADD COLUMN tax_total       int,
  ADD COLUMN total           int;
CREATE INDEX txn_business_date_idx ON txn (business_date) WHERE status <> 'open';
CREATE INDEX txn_open_idx ON txn (status) WHERE status = 'open';

-- Lines: quick-add lines have no item; they name a product type for tax and reporting.
ALTER TABLE txn_line
  ADD COLUMN product_type_id    bigint REFERENCES product_type(id),
  ADD COLUMN line_discount_pct  numeric(5,2),
  ADD COLUMN consignor_split_pct numeric(5,2),
  ADD COLUMN quick_add          boolean NOT NULL DEFAULT false,
  ADD COLUMN sort               int NOT NULL DEFAULT 0;
CREATE INDEX txn_line_txn_idx ON txn_line (txn_id);
CREATE INDEX txn_line_item_idx ON txn_line (item_id);

-- Tenders: Terminal checkouts move through states; cash records what was handed over.
ALTER TABLE tender
  ADD COLUMN status          text NOT NULL DEFAULT 'approved'
                             CHECK (status IN ('pending', 'approved', 'captured', 'canceled', 'failed', 'refunded')),
  ADD COLUMN requested       int,            -- what was asked for on the Terminal (a gift card may approve less)
  ADD COLUMN cash_given      int,            -- cash handed over, before change
  ADD COLUMN card_brand      text,
  ADD COLUMN last4           text,
  ADD COLUMN square_refund_id text,
  ADD COLUMN note            text,           -- comp reason, or how a manual sale was paid
  ADD COLUMN staff_id        bigint REFERENCES staff_user(id),
  ADD COLUMN error           text;
CREATE INDEX tender_txn_idx ON tender (txn_id);

-- ---------- Daily close ----------
CREATE TABLE day_close (
  business_date    date PRIMARY KEY,
  float_cents      int NOT NULL,
  cash_sales       int NOT NULL,   -- cash kept (tendered minus change), less cash refunded on voids
  expected_cash    int NOT NULL,   -- float + cash_sales
  counted_cash     int NOT NULL,
  over_short       int NOT NULL,   -- counted - expected
  card_total       int NOT NULL,   -- BOSS card + gift card captured, less refunds
  square_total     int,            -- Square's completed payments for the day, if it could be reached
  square_note      text,
  comp_total       int NOT NULL,
  tax_total        int NOT NULL,
  sales_count      int NOT NULL,
  notes            text,
  closed_by        bigint NOT NULL REFERENCES staff_user(id),
  closed_at        timestamptz NOT NULL DEFAULT now()
);

INSERT INTO setting (key, value) VALUES
  ('cash_float', '10000'),           -- cents: $100 until set in Settings
  ('store_address', '""'),
  ('store_email', '""'),
  ('receipt_footer', '"Thank you for shopping at Jason''s Books & Coffee."')
ON CONFLICT (key) DO NOTHING;

-- Sale numbers: S-1001, M-1002 (manual sales) from one counter.
INSERT INTO sku_counter (prefix, next) VALUES ('TXN', 1001) ON CONFLICT (prefix) DO NOTHING;
