-- Release 1: intake, items, consignors, labels, staff sessions.

-- Drafts can exist before a price is set.
ALTER TABLE item ALTER COLUMN price DROP NOT NULL;
ALTER TABLE item ADD CONSTRAINT item_price_when_stocked CHECK (status = 'draft' OR price IS NOT NULL);

ALTER TABLE item
  ADD COLUMN suggested_price   int,
  ADD COLUMN price_overridden  boolean NOT NULL DEFAULT false,
  ADD COLUMN metadata_status   text NOT NULL DEFAULT 'none' CHECK (metadata_status IN ('none', 'pending', 'done', 'not_found', 'failed')),
  ADD COLUMN pricing_status    text NOT NULL DEFAULT 'none' CHECK (pricing_status IN ('none', 'pending', 'done', 'failed')),
  ADD COLUMN pricing_error     text,
  ADD COLUMN pricing_flags     text[] NOT NULL DEFAULT '{}',
  ADD COLUMN created_by        bigint REFERENCES staff_user(id),
  ADD COLUMN updated_at        timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN isbn_raw          text;      -- what was scanned or typed, for ISBNs that fail their check digit

-- Quotes can come from several sources, or from a recent lookup of the same title.
ALTER TABLE price_quote DROP CONSTRAINT price_quote_source_check;

CREATE INDEX item_batch_idx ON item (intake_batch_id);
CREATE INDEX item_pending_idx ON item (id) WHERE metadata_status = 'pending' OR pricing_status = 'pending';

ALTER TABLE work
  ADD COLUMN format            text CHECK (format IN ('paperback', 'hardcover', 'other')),
  ADD COLUMN addon_list_price  int,          -- from a scanned 5-digit price add-on
  ADD COLUMN metadata_status   text NOT NULL DEFAULT 'pending' CHECK (metadata_status IN ('pending', 'done', 'not_found', 'failed')),
  ADD COLUMN metadata_fetched_at timestamptz;

-- Search across title, authors and publisher.
CREATE FUNCTION work_search_vector(title text, authors text[], publisher text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT to_tsvector('simple'::regconfig, coalesce(title, '') || ' ' || coalesce(array_to_string(authors, ' '), '') || ' ' || coalesce(publisher, '')) $$;
ALTER TABLE work ADD COLUMN search tsvector
  GENERATED ALWAYS AS (work_search_vector(title, authors, publisher)) STORED;
CREATE INDEX work_search_idx ON work USING gin (search);

ALTER TABLE intake_batch
  ADD COLUMN name  text,
  ADD COLUMN notes text;

-- Which SKU prefix each product type uses: B = books, G = gifts, C = café.
ALTER TABLE product_type ADD COLUMN sku_prefix text NOT NULL DEFAULT 'B';
UPDATE product_type SET sku_prefix = 'G' WHERE name = 'Gift';
UPDATE product_type SET sku_prefix = 'C' WHERE name IN ('Café Food', 'Café Drink');

CREATE TABLE sku_counter (
  prefix text PRIMARY KEY,
  next   int NOT NULL
);
INSERT INTO sku_counter (prefix, next) VALUES ('B', 1), ('G', 1), ('C', 1);

CREATE TABLE staff_session (
  token_hash  text PRIMARY KEY,
  staff_id    bigint NOT NULL REFERENCES staff_user(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  user_agent  text
);
CREATE INDEX staff_session_staff_idx ON staff_session (staff_id);

ALTER TABLE staff_user ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

CREATE TABLE label_template (
  id      bigserial PRIMARY KEY,
  name    text NOT NULL UNIQUE,
  fields  text[] NOT NULL
);
INSERT INTO label_template (name, fields) VALUES
  ('Spine label', '{SKU,Barcode,Price}'),
  ('Full label', '{SKU,Barcode,Title,Author,Price,Condition,Location}');

INSERT INTO setting (key, value) VALUES
  ('store_name', '"Jason''s Books & Coffee"')
ON CONFLICT (key) DO NOTHING;
