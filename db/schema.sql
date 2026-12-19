-- BOSS database schema, first draft (PostgreSQL 15+).
-- Follows the "Data model" section of the BOSS spec.
-- Money is integer cents. Ledgers are append-only; balances are views.

-- ---------- Staff, customers, settings ----------

CREATE TABLE staff_user (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  is_manager    boolean NOT NULL DEFAULT false,
  is_inventory  boolean NOT NULL DEFAULT false,
  is_sales      boolean NOT NULL DEFAULT false,
  totp_secret   text,
  totp_required boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE membership_status AS ENUM ('none', 'active', 'lapsed');

CREATE TABLE customer (
  id                bigserial PRIMARY KEY,
  name              text NOT NULL,
  email             text,
  phone             text,
  address           text,
  ghost_member_id   text UNIQUE,
  ghost_tier        text,
  membership_status membership_status NOT NULL DEFAULT 'none',
  marketing_opt_in  boolean NOT NULL DEFAULT false,
  notes             text,
  needs_review      boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customer_email_uq ON customer (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE setting (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

-- ---------- Catalog and inventory ----------

CREATE TABLE product_type (
  id               bigserial PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  taxable_default  boolean NOT NULL DEFAULT true,
  is_book          boolean NOT NULL DEFAULT false
);

CREATE TABLE work (
  id              bigserial PRIMARY KEY,
  isbn13          char(13) UNIQUE,
  isbn10          char(10),
  asin            text,
  title           text NOT NULL,
  subtitle        text,
  authors         text[] NOT NULL DEFAULT '{}',
  publisher       text,
  pub_year        int,
  edition         text,
  binding         text,
  pages           int,
  language        text,
  subjects        text[] NOT NULL DEFAULT '{}',
  description     text,
  list_price      int CHECK (list_price >= 0),
  cover_path      text,
  metadata_source text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE item_condition AS ENUM ('new', 'fine', 'very_good', 'good', 'fair', 'poor');
CREATE TYPE item_status AS ENUM ('draft', 'in_stock', 'held', 'sold', 'removed');

CREATE TABLE consignor (
  id                 bigserial PRIMARY KEY,
  name               text NOT NULL,
  email              text,
  phone              text,
  address            text,
  default_split_pct  numeric(5,2) NOT NULL CHECK (default_split_pct BETWEEN 0 AND 100),
  payout_notes       text,
  active             boolean NOT NULL DEFAULT true
);

CREATE TABLE intake_batch (
  id           bigserial PRIMARY KEY,
  created_by   bigint NOT NULL REFERENCES staff_user(id),
  kind         text NOT NULL DEFAULT 'intake' CHECK (kind IN ('intake', 'buyback')),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'committed')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz
);

CREATE TABLE item (
  id                    bigserial PRIMARY KEY,
  sku                   text NOT NULL UNIQUE,
  work_id               bigint REFERENCES work(id),
  name                  text,             -- for non-book items
  product_type_id       bigint NOT NULL REFERENCES product_type(id),
  condition             item_condition,
  jacket_condition      item_condition,
  condition_notes       text,
  signed                boolean NOT NULL DEFAULT false,
  first_edition         boolean NOT NULL DEFAULT false,
  rare                  boolean NOT NULL DEFAULT false,
  price                 int NOT NULL CHECK (price >= 0),
  cost                  int CHECK (cost >= 0),
  quantity              int NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  location_area         text CHECK (location_area IN ('floor', 'back_room')),
  location_shelf        text,
  status                item_status NOT NULL DEFAULT 'draft',
  consignor_id          bigint REFERENCES consignor(id),
  consignor_split_pct   numeric(5,2) CHECK (consignor_split_pct BETWEEN 0 AND 100),
  taxable_override      boolean,          -- null = use the product type's default
  intake_batch_id       bigint REFERENCES intake_batch(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  sold_at               timestamptz,
  CHECK (work_id IS NOT NULL OR name IS NOT NULL)
);
CREATE INDEX item_status_idx ON item (status);
CREATE INDEX item_work_idx ON item (work_id);

CREATE TABLE item_photo (
  id       bigserial PRIMARY KEY,
  item_id  bigint NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  path     text NOT NULL,
  is_cover boolean NOT NULL DEFAULT false
);

CREATE TABLE price_quote (
  id              bigserial PRIMARY KEY,
  item_id         bigint NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  source          text NOT NULL CHECK (source IN ('amazon', 'ebay')),
  offer_count     int NOT NULL,
  offers          jsonb NOT NULL,        -- the raw offers seen
  basis           text NOT NULL,         -- trimmed_mean | median | none
  suggested_price int,
  settings        jsonb NOT NULL,        -- formula settings used
  fetched_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE channel AS ENUM ('abebooks', 'biblio', 'alibris', 'amazon', 'ebay');
CREATE TYPE listing_status AS ENUM ('pending_upload', 'listed', 'needs_delist', 'delisted', 'needs_price_update', 'sold');

CREATE TABLE channel_listing (
  id            bigserial PRIMARY KEY,
  item_id       bigint NOT NULL REFERENCES item(id),
  channel       channel NOT NULL,
  status        listing_status NOT NULL DEFAULT 'pending_upload',
  listed_price  int,
  listed_at     timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, channel)
);
CREATE INDEX channel_listing_action_idx ON channel_listing (status) WHERE status IN ('needs_delist', 'needs_price_update', 'pending_upload');

-- ---------- Transactions ----------

CREATE TYPE txn_type AS ENUM (
  'sale', 'manual_sale', 'return', 'buyback', 'channel_sale',
  'inventory_adjustment', 'store_credit_adjustment', 'consignment_payout', 'invoice_payment'
);
CREATE TYPE txn_status AS ENUM ('open', 'completed', 'voided');

CREATE TABLE txn (
  id              bigserial PRIMARY KEY,
  number          text NOT NULL UNIQUE,
  type            txn_type NOT NULL,
  status          txn_status NOT NULL DEFAULT 'open',
  customer_id     bigint REFERENCES customer(id),
  staff_id        bigint REFERENCES staff_user(id),
  channel         channel,                 -- channel_sale only
  channel_order   text,
  channel_fees    int,
  channel_shipping int,
  reverses_txn_id bigint REFERENCES txn(id), -- returns
  adjustment_reason text,                  -- inventory / credit adjustments
  receipt         text CHECK (receipt IN ('email', 'terminal', 'none')),
  notes           text,
  offline_queued  boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  CHECK (type <> 'channel_sale' OR channel IS NOT NULL),
  CHECK (type <> 'return' OR customer_id IS NOT NULL OR status = 'open')
);

CREATE TABLE txn_line (
  id                  bigserial PRIMARY KEY,
  txn_id              bigint NOT NULL REFERENCES txn(id),
  item_id             bigint REFERENCES item(id),
  description         text NOT NULL,     -- frozen at sale time
  quantity            int NOT NULL DEFAULT 1,
  list_price          int NOT NULL,
  unit_price          int NOT NULL,      -- after overrides
  line_discount       int NOT NULL DEFAULT 0,
  cart_discount_share int NOT NULL DEFAULT 0,
  taxable             boolean NOT NULL,
  tax_rate            numeric(6,4) NOT NULL,
  tax_amount          int NOT NULL DEFAULT 0,
  consignor_id        bigint REFERENCES consignor(id),
  consignor_share     int NOT NULL DEFAULT 0,
  adjustment_qty      int                -- inventory_adjustment lines: signed change
);

CREATE TYPE tender_kind AS ENUM ('cash', 'card', 'square_gift_card', 'store_credit', 'credit_account', 'channel_payout');

CREATE TABLE tender (
  id                   bigserial PRIMARY KEY,
  txn_id               bigint NOT NULL REFERENCES txn(id),
  kind                 tender_kind NOT NULL,
  amount               int NOT NULL,       -- negative for refunds
  change_given         int NOT NULL DEFAULT 0,
  square_checkout_id   text,
  square_payment_id    text UNIQUE,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE override (
  id          bigserial PRIMARY KEY,
  txn_id      bigint NOT NULL REFERENCES txn(id),
  txn_line_id bigint REFERENCES txn_line(id),
  field       text NOT NULL CHECK (field IN ('price', 'line_discount', 'cart_discount', 'buyback_rate', 'buyback_amount', 'store_credit_applied', 'tax')),
  old_value   numeric,
  new_value   numeric,
  staff_id    bigint NOT NULL REFERENCES staff_user(id),
  reason      text,
  at          timestamptz NOT NULL DEFAULT now()
);

-- ---------- Discounts ----------

CREATE TABLE discount_rule (
  id                 bigserial PRIMARY KEY,
  name               text NOT NULL,
  code               text UNIQUE,
  scope              text NOT NULL CHECK (scope IN ('cart', 'line')),
  kind               text NOT NULL CHECK (kind IN ('percent', 'amount')),
  value              numeric(10,2) NOT NULL CHECK (value > 0),
  eligibility        jsonb NOT NULL DEFAULT '{"everyone": true}',
  auto_apply         boolean NOT NULL DEFAULT false,
  stackable          boolean NOT NULL DEFAULT false,
  starts_at          timestamptz,
  ends_at            timestamptz,
  active             boolean NOT NULL DEFAULT true
);

CREATE TABLE txn_discount (
  txn_id           bigint NOT NULL REFERENCES txn(id),
  discount_rule_id bigint NOT NULL REFERENCES discount_rule(id),
  amount           int NOT NULL,
  PRIMARY KEY (txn_id, discount_rule_id)
);

-- ---------- Ledgers (append-only) ----------

CREATE TABLE store_credit_entry (
  id          bigserial PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customer(id),
  amount      int NOT NULL CHECK (amount <> 0),
  reason      text NOT NULL CHECK (reason IN ('buyback', 'sale_applied', 'return', 'manual_adjustment', 'void_reversal')),
  txn_id      bigint REFERENCES txn(id),
  staff_id    bigint REFERENCES staff_user(id),
  note        text,
  at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE consignment_entry (
  id           bigserial PRIMARY KEY,
  consignor_id bigint NOT NULL REFERENCES consignor(id),
  item_id      bigint REFERENCES item(id),
  txn_id       bigint REFERENCES txn(id),
  kind         text NOT NULL CHECK (kind IN ('sale', 'return_reversal', 'payout', 'adjustment')),
  gross_sale   int,
  amount       int NOT NULL,   -- + owed to consignor, - paid out or reversed
  note         text,
  at           timestamptz NOT NULL DEFAULT now()
);

-- Ledger rows are never updated or deleted.
CREATE FUNCTION forbid_ledger_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER store_credit_entry_append_only BEFORE UPDATE OR DELETE ON store_credit_entry
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();
CREATE TRIGGER consignment_entry_append_only BEFORE UPDATE OR DELETE ON consignment_entry
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();

CREATE VIEW store_credit_balance AS
  SELECT customer_id, sum(amount)::int AS balance
  FROM store_credit_entry GROUP BY customer_id;

CREATE VIEW consignment_balance AS
  SELECT consignor_id, sum(amount)::int AS balance_owed
  FROM consignment_entry GROUP BY consignor_id;

-- ---------- Credit accounts and invoices ----------

CREATE TABLE credit_account (
  id           bigserial PRIMARY KEY,
  customer_id  bigint NOT NULL UNIQUE REFERENCES customer(id),
  credit_limit int,
  billing_day  int NOT NULL CHECK (billing_day BETWEEN 1 AND 28),
  active       boolean NOT NULL DEFAULT true
);

CREATE TABLE invoice (
  id                bigserial PRIMARY KEY,
  credit_account_id bigint NOT NULL REFERENCES credit_account(id),
  period_start      date NOT NULL,
  period_end        date NOT NULL,
  total             int NOT NULL,
  square_invoice_id text UNIQUE,
  payment_link      text,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'paid', 'overdue', 'cancelled')),
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- ---------- Requests, messages, calendar, audit ----------

CREATE TABLE special_request (
  id              bigserial PRIMARY KEY,
  customer_id     bigint NOT NULL REFERENCES customer(id),
  isbn13          char(13),
  title           text,
  author          text,
  notes           text,
  max_price       int,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'fulfilled', 'cancelled')),
  matched_item_id bigint REFERENCES item(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (isbn13 IS NOT NULL OR title IS NOT NULL)
);

CREATE TABLE message_thread (
  id          bigserial PRIMARY KEY,
  customer_id bigint REFERENCES customer(id),
  subject     text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'closed')),
  assigned_to bigint REFERENCES staff_user(id),
  related_request_id bigint REFERENCES special_request(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE message (
  id              bigserial PRIMARY KEY,
  thread_id       bigint NOT NULL REFERENCES message_thread(id),
  direction       text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  via             text NOT NULL CHECK (via IN ('app', 'email')),
  staff_id        bigint REFERENCES staff_user(id),
  body            text NOT NULL,
  imap_message_id text UNIQUE,
  at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE calendar_event (
  id          bigserial PRIMARY KEY,
  title       text NOT NULL,
  description text,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz,
  location    text,
  visibility  text NOT NULL DEFAULT 'all_signed_in' CHECK (visibility IN ('staff', 'all_signed_in')),
  created_by  bigint NOT NULL REFERENCES staff_user(id)
);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  actor      text NOT NULL,          -- 'staff:12', 'customer:40', 'system'
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_id  bigint,
  before     jsonb,
  after      jsonb,
  at         timestamptz NOT NULL DEFAULT now()
);

-- ---------- Seed ----------

INSERT INTO product_type (name, taxable_default, is_book) VALUES
  ('Used Book', true, true),
  ('New Book', true, true),
  ('Consigned Book', true, true),
  ('Gift', true, false),
  ('Café Food', true, false),
  ('Café Drink', true, false);

INSERT INTO setting (key, value) VALUES
  ('tax_rate', '0.06'),
  ('buyback_pct_of_list', '0.25'),
  ('channel_sale_taxed_default', 'false');
