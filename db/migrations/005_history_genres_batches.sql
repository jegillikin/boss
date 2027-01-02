-- Release 1 close-out: cancellable batches with who did what, item history, genre taxonomy.

-- ---------- Batches ----------
ALTER TABLE intake_batch DROP CONSTRAINT intake_batch_status_check;
ALTER TABLE intake_batch ADD CONSTRAINT intake_batch_status_check CHECK (status IN ('open', 'in_review', 'committed', 'cancelled'));
ALTER TABLE intake_batch
  ADD COLUMN committed_by bigint REFERENCES staff_user(id),
  ADD COLUMN cancelled_by bigint REFERENCES staff_user(id),
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_drafts int;
UPDATE intake_batch SET name = 'Batch ' || id WHERE name IS NULL OR name = '';

-- ---------- Item history ----------
-- One row per thing that happened to a stocked item. Sales join in Release 2 (txn_id).
CREATE TABLE item_event (
  id        bigserial PRIMARY KEY,
  item_id   bigint NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL DEFAULT now(),
  kind      text NOT NULL CHECK (kind IN (
              'added', 'stocked', 'price', 'location', 'quantity', 'consignor', 'category', 'condition',
              'removed', 'restocked', 'sold', 'returned')),
  reason    text,          -- for removed: consignment_returned, damaged, lost, donated, pulled, count_correction, other
  quantity  int,           -- copies affected (removed, restocked, sold)
  detail    jsonb,         -- before/after values
  staff_id  bigint REFERENCES staff_user(id),
  txn_id    bigint REFERENCES txn(id),
  note      text
);
CREATE INDEX item_event_item_idx ON item_event (item_id, at);

ALTER TABLE item ADD COLUMN stocked_at timestamptz;   -- date added to inventory
ALTER TABLE item ADD COLUMN removed_at timestamptz;   -- date the last copy left

-- Backfill what's already there (café items keep no history).
UPDATE item i SET stocked_at = coalesce(b.committed_at, i.created_at)
FROM product_type pt, intake_batch b
WHERE pt.id = i.product_type_id AND pt.tracks_inventory AND i.status IN ('in_stock', 'held') AND b.id = i.intake_batch_id;
UPDATE item i SET stocked_at = i.created_at
FROM product_type pt
WHERE pt.id = i.product_type_id AND pt.tracks_inventory AND i.status IN ('in_stock', 'held') AND i.stocked_at IS NULL;

INSERT INTO item_event (item_id, at, kind, quantity, staff_id, note)
SELECT i.id, i.created_at, 'added', i.quantity, i.created_by, 'Recorded before item history began'
FROM item i JOIN product_type pt ON pt.id = i.product_type_id WHERE pt.tracks_inventory;
INSERT INTO item_event (item_id, at, kind, quantity, note)
SELECT i.id, i.stocked_at, 'stocked', i.quantity, 'Recorded before item history began'
FROM item i WHERE i.stocked_at IS NOT NULL;

-- ---------- Genre taxonomy ----------
CREATE TABLE category (
  id        bigserial PRIMARY KEY,
  num       int NOT NULL UNIQUE,
  code      text NOT NULL UNIQUE,      -- machine ID, e.g. FIC-MYST
  name      text NOT NULL,
  grp       text NOT NULL,             -- taxonomy section
  includes  text,
  active    boolean NOT NULL DEFAULT true
);

INSERT INTO category (num, code, name, grp, includes) VALUES
 (1,  'FIC-GEN',     'General & Contemporary Fiction', 'Fiction & literature', 'Literary fiction, mainstream novels, contemporary stories'),
 (2,  'FIC-HIST',    'Historical Fiction', 'Fiction & literature', 'Historical novels, period fiction, historical epics'),
 (3,  'FIC-MYST',    'Mystery & Detective', 'Fiction & literature', 'Whodunits, detective fiction, cozy mysteries, amateur sleuths'),
 (4,  'FIC-THRILL',  'Crime & Thrillers', 'Fiction & literature', 'Crime fiction, psychological thrillers, legal thrillers, espionage'),
 (5,  'FIC-ROM',     'Romance', 'Fiction & literature', 'Contemporary, historical, paranormal romance, romantic comedy'),
 (6,  'FIC-SCI-FI',  'Science Fiction', 'Fiction & literature', 'Space opera, cyberpunk, futuristic fiction, hard science fiction'),
 (7,  'FIC-FANT',    'Fantasy', 'Fiction & literature', 'Epic fantasy, urban fantasy, magical realism, sword and sorcery'),
 (8,  'FIC-HORR',    'Horror & Gothic', 'Fiction & literature', 'Supernatural horror, gothic fiction, dark fiction, psychological horror'),
 (9,  'FIC-ADV',     'Adventure & Action', 'Fiction & literature', 'Exploration, survival, military adventure, action-oriented fiction'),
 (10, 'FIC-WEST',    'Western', 'Fiction & literature', 'Western novels, frontier fiction, cowboy stories'),
 (11, 'LIT-SHORT',   'Short Stories & Anthologies', 'Fiction & literature', 'Short fiction, literary anthologies, themed collections'),
 (12, 'LIT-POETRY',  'Poetry', 'Fiction & literature', 'Poetry collections, individual poets, verse'),
 (13, 'LIT-DRAMA',   'Drama & Plays', 'Fiction & literature', 'Stage plays, dramatic literature, screenplays'),
 (14, 'LIT-GRAPHIC', 'Comics & Graphic Novels', 'Fiction & literature', 'Comics, graphic literature, manga, illustrated narratives'),
 (15, 'FIC-CHILD',   'Children''s Literature', 'Fiction & literature', 'Picture books, early readers, children''s novels, middle-grade fiction'),
 (16, 'FIC-YA',      'Young Adult Fiction', 'Fiction & literature', 'Teen fiction, coming-of-age, YA fantasy, YA romance'),
 (17, 'REL-SACRED',  'Sacred Texts & Religious Reference', 'Religion, spirituality & mythology', 'Bibles, Qurans, Torah, scriptures, concordances, religious dictionaries'),
 (18, 'REL-THEOL',   'Theology & Religious Studies', 'Religion, spirituality & mythology', 'Doctrine, apologetics, comparative religion, religious philosophy, church history'),
 (19, 'REL-FAITH',   'Faith, Devotion & Religious Practice', 'Religion, spirituality & mythology', 'Devotionals, prayer, worship, sermons, religious living, spiritual formation'),
 (20, 'REL-SPIRIT',  'Spirituality, Metaphysics & Esotericism', 'Religion, spirituality & mythology', 'New Age, mysticism, astrology, divination, occultism, paranormal spirituality'),
 (21, 'SOC-HIST',    'History & Archaeology', 'History, society & human thought', 'World history, regional history, ancient civilizations, military history, archaeology'),
 (22, 'BIO-MEM',     'Biography & Memoir', 'History, society & human thought', 'Autobiography, memoir, personal histories, collective biographies'),
 (23, 'SOC-POL',     'Politics & Government', 'History, society & human thought', 'Political theory, public policy, government, diplomacy, international relations'),
 (24, 'SOC-SOC',     'Society & Social Sciences', 'History, society & human thought', 'Sociology, anthropology, cultural studies, demographics, social issues'),
 (25, 'SOC-PHIL',    'Philosophy & Ethics', 'History, society & human thought', 'Philosophy, logic, moral philosophy, existentialism, applied ethics'),
 (26, 'SOC-PSYCH',   'Psychology & Personal Development', 'History, society & human thought', 'Psychology, self-help, motivation, behavioral science, personal growth'),
 (27, 'SOC-LAW',     'Law & Criminal Justice', 'History, society & human thought', 'Legal studies, jurisprudence, criminology, policing, corrections'),
 (28, 'SOC-FAMILY',  'Family & Relationships', 'History, society & human thought', 'Marriage, parenting, child development, family dynamics, dating, interpersonal relationships'),
 (29, 'SCI-GEN',     'Science & Mathematics', 'Science, technology & practical knowledge', 'Physics, chemistry, biology, astronomy, mathematics, general science'),
 (30, 'SCI-NATURE',  'Nature, Environment & Agriculture', 'Science, technology & practical knowledge', 'Ecology, conservation, geology, climate, farming, forestry, zoology, pets, veterinary care, animal behavior'),
 (31, 'SCI-HEALTH',  'Medicine & Health', 'Science, technology & practical knowledge', 'Medical reference, anatomy, nutrition, public health, wellness'),
 (32, 'TECH-COMP',   'Technology & Computing', 'Science, technology & practical knowledge', 'Computers, programming, engineering, electronics, emerging technologies'),
 (33, 'BUS-FIN',     'Business, Finance & Economics', 'Science, technology & practical knowledge', 'Entrepreneurship, management, investing, accounting, economics'),
 (34, 'EDU-LANG',    'Education & Language', 'Science, technology & practical knowledge', 'Teaching, pedagogy, linguistics, grammar, language learning, dictionaries'),
 (35, 'ART-DESIGN',  'Art, Architecture & Design', 'Arts, culture & lifestyle', 'Fine arts, drawing, painting, sculpture, photography, architecture, graphic design'),
 (36, 'ART-MUSIC',   'Music & Performing Arts', 'Arts, culture & lifestyle', 'Music history, theory, instruments, dance, theater, performance'),
 (37, 'LIFE-FOOD',   'Food & Cooking', 'Arts, culture & lifestyle', 'Cookbooks, culinary history, food culture, beverages, food science'),
 (38, 'LIFE-HOME',   'Home, Garden & Crafts', 'Arts, culture & lifestyle', 'Gardening, DIY, home improvement, interior design, sewing, woodworking, crafts'),
 (39, 'LIFE-TRAVEL', 'Travel & Geography', 'Arts, culture & lifestyle', 'Travel guides, travel writing, maps, geography, exploration, regional guides'),
 (40, 'LIFE-SPORT',  'Sports, Games & Recreation', 'Arts, culture & lifestyle', 'Athletics, fitness, outdoor recreation, games, hobbies, leisure activities');

-- Genre sits on the item (the copy being routed), with how it was set.
ALTER TABLE item
  ADD COLUMN category_id      bigint REFERENCES category(id),
  ADD COLUMN category_source  text CHECK (category_source IN ('auto', 'manual')),
  ADD COLUMN category_review  boolean NOT NULL DEFAULT false,  -- BOSS wasn't sure: a person should check
  ADD COLUMN category_basis   text;                            -- short explanation of the auto choice
CREATE INDEX item_category_idx ON item (category_id);
CREATE INDEX item_category_review_idx ON item (id) WHERE category_review;

-- Classification evidence from the lookups.
ALTER TABLE work ADD COLUMN dewey text;
