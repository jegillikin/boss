-- Café items are menu entries sold by SKU, not stock: no condition, location,
-- quantity or consignor. Gifts (including local crafters' wares) stay inventory.
ALTER TABLE product_type ADD COLUMN tracks_inventory boolean NOT NULL DEFAULT true;
UPDATE product_type SET tracks_inventory = false WHERE name IN ('Café Food', 'Café Drink');

-- Clear inventory fields on any café items already entered.
UPDATE item SET condition = NULL, jacket_condition = NULL, location_id = NULL, location_area = NULL,
       location_shelf = NULL, consignor_id = NULL, consignor_split_pct = NULL, quantity = 1
WHERE product_type_id IN (SELECT id FROM product_type WHERE NOT tracks_inventory);
