-- 0.3.1: selling and reloading Square gift cards at the register.

-- Gift cards aren't merchandise: no sales tax, no stock, and they're reported apart from sales.
INSERT INTO product_type (name, taxable_default, is_book, sku_prefix, tracks_inventory)
VALUES ('Gift Card', false, false, 'G', false)
ON CONFLICT (name) DO NOTHING;

ALTER TABLE txn_line
  ADD COLUMN gift_card_gan    text,          -- the 16-digit number on the card
  ADD COLUMN gift_card_action text CHECK (gift_card_action IN ('activate', 'load')),
  ADD COLUMN gift_card_id     text,          -- Square's id, once known
  ADD COLUMN gift_card_status text CHECK (gift_card_status IN ('pending', 'done', 'failed', 'reversed')),
  ADD COLUMN gift_card_error  text;
CREATE INDEX txn_line_gift_card_idx ON txn_line (gift_card_gan) WHERE gift_card_gan IS NOT NULL;
