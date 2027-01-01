-- Locations become a list the Manager controls (carts, shelves, back room...).
CREATE TABLE location (
  id     bigserial PRIMARY KEY,
  name   text NOT NULL UNIQUE,
  sort   int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);
INSERT INTO location (name, sort) VALUES ('Sales floor', 10), ('Back room', 20);

ALTER TABLE item ADD COLUMN location_id bigint REFERENCES location(id);
CREATE INDEX item_location_idx ON item (location_id);

-- Carry over anything entered with the old area + shelf fields.
WITH old AS (
  SELECT DISTINCT
    CASE WHEN location_shelf IS NULL OR location_shelf = '' THEN
           CASE location_area WHEN 'floor' THEN 'Sales floor' WHEN 'back_room' THEN 'Back room' END
         WHEN location_area IS NULL THEN location_shelf
         ELSE (CASE location_area WHEN 'floor' THEN 'Sales floor' ELSE 'Back room' END) || ' / ' || location_shelf
    END AS name
  FROM item WHERE location_area IS NOT NULL OR (location_shelf IS NOT NULL AND location_shelf <> '')
)
INSERT INTO location (name, sort) SELECT name, 100 FROM old WHERE name IS NOT NULL ON CONFLICT (name) DO NOTHING;

UPDATE item i SET location_id = l.id
FROM location l
WHERE l.name = CASE WHEN i.location_shelf IS NULL OR i.location_shelf = '' THEN
                      CASE i.location_area WHEN 'floor' THEN 'Sales floor' WHEN 'back_room' THEN 'Back room' END
                    WHEN i.location_area IS NULL THEN i.location_shelf
                    ELSE (CASE i.location_area WHEN 'floor' THEN 'Sales floor' ELSE 'Back room' END) || ' / ' || i.location_shelf
               END;

-- Several copies of one title (common for consignments) live on one item row.
ALTER TABLE item ADD CONSTRAINT item_quantity_max CHECK (quantity <= 9999);
