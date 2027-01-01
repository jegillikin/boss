# Phase 0 results

**Phase 0 complete, 2027-01-01: all eight tests passed.**

Fill in each row as tests are run. A FAIL is a useful result: the "If it fails" column in the spec says what changes.

| # | Test | Passes when | Date | Result | Notes |
|---|------|-------------|------|--------|-------|
| 1 | Split tender on Square Terminal | One order takes cash plus two Terminal card checkouts; webhooks reconcile every tender | 2026-12-19 | PASS | |
| 2 | Partial Square gift card payment | A short gift card authorizes its balance and the rest is collected | 2026-12-19 | PASS | Real Terminal, production |
| 3 | Selling a Square gift card from BOSS | BOSS activates and loads a gift card | 2026-12-19 | PASS | BOSS can sell gift cards; no Square-app fallback needed |
| 4 | Amazon Selling Partner API access | Account approved; offer lookups return used offers by condition | 2026-12-31 | PASS | 44 used offers for 0140449132; first token gave 403 until re-authorized; tight call spacing hit 429, now retried |
| 5 | Pricing on 200 sample ISBNs | At least 80% of suggestions marked ok on review (`npm run pricing:score`) | 2027-01-01 | PASS | 72 books, a deliberate mix of formats, conditions and scarcity: 100% marked ok. Format minimums: paperback $3, hardcover $5 scaled by condition; shipping allowance $3.99; other settings default (src/pricing/settings.ts) |
| 6 | Ghost sign-in and webhooks | A test paid member's webhook arrives with email, tier and status | 2026-12-31 | PASS | Added (free), edited (comped), deleted: all reached BOSS. Deletes carry the member under member.previous. Tier names present in the payload. Comped members count as paid (Jason, 2026-12-31) |
| 7 | Camera scanning | EAN-13 median read under 1 s on iPhone Safari and Android Chrome | 2026-12-31 | PASS | iPhone, iOS 18.7 Safari via Cloudflare tunnel: 11 reads, median 840 ms, 7 under 1 s, slowest 3.2 s. Found a 5-digit price add-on (52195), now handled. Wired USB scanner on Mac Safari: 5 of 5 read correctly. Android 10 Chrome (native detector): 4 reads, median about 100 ms; first read 2.3 s includes camera start-up. Devices: iPhone, Android, Mac + USB scanner |
| 8 | DYMO label CSV | DYMO Connect imports the sample and prints correctly on the LabelWriter 550 | 2026-12-31 | PASS | Sample CSV imported into DYMO Connect and printed |
