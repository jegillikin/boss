# BOSS

BOSS (Bookstore Operations and Sales System) runs inventory and sales for Jason's Books & Coffee. It's a web app (installable on Mac, iPhone, iPad and Android) packaged for Cloudron.

**Status:** Phase 0 tests complete (see [RESULTS.md](RESULTS.md)). **Release 1** (intake and consignors) is in this repo: staff sign-in, intake batches with barcode and camera scanning, automatic metadata and pricing, review and commit, item search and editing, books without ISBNs, gift and café items, consignors, DYMO label CSV export, and settings. Checkout comes in Release 2.

## Deploy to Cloudron

Needs the Cloudron CLI (`npm install -g cloudron`) signed in to your server (`cloudron login my.yourdomain`), the same way as Tribe Tracker.

```sh
cloudron install --location boss.jasonsbooksandcoffee.com   # uploads the code; your Cloudron builds and starts it
cloudron exec --app boss.jasonsbooksandcoffee.com -- cat /app/data/FIRST-LOGIN.txt
```

The last command shows the first Manager login (`manager@boss.local` and a temporary password). Sign in, set your own password (the note is then deleted), and change the sign-in email under **Staff**.

Add the API keys. This restarts BOSS:

```sh
cloudron env set --app boss.jasonsbooksandcoffee.com ISBNDB_API_KEY=… \
  AMAZON_LWA_CLIENT_ID=… AMAZON_LWA_CLIENT_SECRET=… AMAZON_REFRESH_TOKEN=… \
  EBAY_CLIENT_ID=… EBAY_CLIENT_SECRET=…
```

Any key left out just means that source isn't used. Without ISBNdb, titles come from Open Library and Google Books, but book formats (and so the paperback and hardcover minimums) often won't be known.

To update after pulling new code: `cloudron update --app boss.jasonsbooksandcoffee.com` (it rebuilds on the server; no registry or local Docker needed). Database changes apply automatically on start. Cloudron's backups include the database and uploaded photos.

## Using it

- **Intake:** start a batch, set condition, location and consignor in the scan bar (they stick until changed), then scan with a USB scanner or tap **Camera** on a phone. Each row fills in its title and price within seconds. Fix anything in place, then **Commit batch** and **Download CSV for DYMO**.
- **Books BOSS can't find:** a row says "Not found: add a title" and shows fields to type it in. An ISBN with a wrong check digit offers "Add it anyway".
- **Gift items** (including crafters' wares, consigned or not): **Add item by hand → Gift**. They get G SKUs and are stocked like books.
- **Café items:** **Items → Café menu → Add café item**. They get C SKUs and are menu entries, not stock: no condition, location, quantity, consignor or labels.
- **Batches** have a name (BOSS suggests one) and record who started, committed or cancelled them. **Cancel this batch** discards its drafts; anything already committed from it stays in stock.
- **Camera scans:** a barcode is read once while it's in view and for 10 seconds after. For several copies of one title, set **Qty** before scanning.
- **Genres:** BOSS files each book into one of the 40 genre clusters from its Library of Congress subjects, BISAC codes and Dewey number. When the evidence is thin or split it shows **Check genre**. Pick a genre on the row or the item page to override; choose **Automatic** to hand it back. The batch page totals books by genre and can sort by genre, and **Items** filters by genre or **Genre to check**. Labels can include **Genre** or **Genre code**.
- **History:** every item page lists when it was added, put in stock, changed (price, quantity, location, condition, consignor, genre), and removed. **Remove from inventory** takes copies out for a reason (returned to consignor, damaged, lost, donated, pulled, count correction, other); **Put back in stock** reverses it. Sales and returns join the history in Release 2.
- **Replacement label:** open the item and use **Replacement label** to download a one-label CSV for DYMO Connect.
- **Install as an app:** open BOSS in Safari and choose Share → Add to Home Screen (iPhone, iPad), or Install in Chrome (Android, Mac).

## Local development

```sh
npm install
npm run dev        # API on :8000, with an in-process database in .local-data/
npm run web:dev    # web app on :5174, forwarding to the API
npm test           # unit and API tests
npm run typecheck
```

The first `npm run dev` prints a Manager login. Keys in `.env` (see `.env.example`) enable live lookups.

# Phase 0 test kit

The Phase 0 tests remain here for re-running. Their results are in [RESULTS.md](RESULTS.md).

## Setup

Requires Node.js 20.6 or later.

```sh
npm install
cp .env.example .env    # then fill in the keys you have
npm test                # unit tests (pricing formula, ISBN, CSV, webhook signatures)
npm run typecheck
```

## The tests

| # | Test | Command | Needs |
|---|------|---------|-------|
| 1 | Split tender on Square Terminal | `npm run square -- split-tender 30 10` | Square sandbox token, location, device ID |
| 2 | Partial Square gift card payment | `npm run square -- partial-gift-card 20` | A real Terminal and a gift card worth less than $20 |
| 3 | Selling a Square gift card from BOSS | `npm run square -- gift-card-sell 25 [GAN]` | Square sandbox token, location |
| 4 | Amazon pricing data | `npm run amazon:probe -- <ISBN>` | Amazon SP-API keys |
| 5 | Pricing review on 200 books | `npm run pricing`, then `npm run pricing:score` | Amazon and/or eBay keys; ISBNdb for titles |
| 6 | Ghost webhooks | `npm run webhooks` | A public URL for the receiver |
| 7 | Camera and scanner reads | `npm run scanner:tunnel` + `cloudflared` | `brew install cloudflared`; or a Cloudron Surfer app |
| 8 | DYMO label import | `npm run dymo:sample` | DYMO Connect and the LabelWriter 550 |

`npm run schema:check` also loads the first draft database schema ([db/migrations/001_init.sql](db/migrations/001_init.sql)) into an in-memory PostgreSQL and checks the store-credit and consignment ledgers balance.

### 1–3. Square

1. In the [Square Developer Dashboard](https://developer.squareup.com/apps), open your app and copy the **sandbox** access token into `SQUARE_ACCESS_TOKEN`.
2. `npm run square -- locations` and copy a location ID into `SQUARE_LOCATION_ID`.
3. Set `SQUARE_DEVICE_ID`:
   - **Sandbox:** use one of the test device IDs from Square's Terminal API sandbox testing page. They complete or cancel checkouts automatically.
   - **Real Terminal (production only):** a physical Terminal cannot pair with the sandbox; sandbox codes are always rejected as "incorrect device code". Set `SQUARE_ENV=production` with your **production** access token and production location ID, then `npm run square -- pair`. On the Terminal, sign out, then tap the **Device code** button on the sign-in screen itself (not the field behind **Sign in**, which is for Square Point of Sale) and type the 6-character code within 5 minutes. Then `npm run square -- device <code ID>` gives the device ID. Real Terminals take real money, so use production only for test 2; the script cancels the test payment afterward.
4. Run the tests. Each prints `PASS`, `FAIL` or `INCONCLUSIVE` with the evidence.

What each test proves:
- **split-tender:** one Square order takes a cash payment plus two Terminal card checkouts, then is paid as a whole (`PayOrder`) with three tenders that add up. If Square refuses to attach Terminal payments to the order, the script says so; BOSS would then keep the split in its own records.
- **partial-gift-card:** a short gift card authorizes only its balance, so BOSS can collect the rest another way. The sandbox may not simulate gift cards on a device; if so, run this one on the real Terminal.
- **gift-card-sell:** BOSS creates (or registers a physical card by its GAN), activates and loads a Square gift card backed by the buyer's payment.

### 4–5. Pricing

Fill `data/sample-isbns.csv` with about 200 books from the shelves, a realistic mix of common and rare titles and conditions:

```csv
isbn,condition,my_price
9780140449136,good,
```

`condition` is one of `new, fine, very_good, good, fair, poor`. Leave `my_price` empty: the store doesn't price books individually yet, and setting those prices is BOSS's job.

1. `npm run pricing` writes a review sheet, `data/pricing-results.csv`, with BOSS's suggested price for each book and the low and high offers it was built from.
2. Open it in Numbers or Excel. For each book, put `ok`, `high` or `low` in the **verdict** column. Where it's off, put what you'd charge in **your_price**. (A your_price alone is enough; the verdict is then worked out from it.) Save as CSV.
3. `npm run pricing:score` reports the share marked ok (target 80%) and, from your prices, suggests a new market factor and condition multipliers.
4. Edit [src/pricing/settings.ts](src/pricing/settings.ts) (trim %, condition multipliers, market factor, shipping allowance, minimum offers, format minimums, floor, price ending), then price and review a **fresh** batch of books to confirm. Rescoring the same books overstates the result.

eBay keys come from the [eBay Developers Program](https://developer.ebay.com/) (production application keys). Amazon is used when its keys are in `.env`. `npm run amazon:probe -- <ISBN>` shows Amazon's raw reply for one book if anything looks wrong.

### 6. Ghost webhooks

`npm run webhooks` starts a receiver on port 8787 that logs every Square and Ghost webhook to `data/webhooks.jsonl`. Expose it publicly (for example as a temporary Cloudron app or a `cloudflared` tunnel), then:
- In Ghost Admin → Settings → Integrations, add a custom integration with webhooks for member added, edited and deleted pointing at `<public URL>/webhooks/ghost`.
- In Square, subscribe `<public URL>/webhooks/square` to `terminal.checkout.updated`, `payment.updated` and `order.updated`, and set `SQUARE_WEBHOOK_SIGNATURE_KEY` and `SQUARE_WEBHOOK_URL` so signatures are checked.

Join a paid tier with a test email and confirm the payload arrives with the member's email, tier and status.

### 7. Scanner

Phones only allow the camera on pages served over HTTPS, and recent iOS Safari refuses self-signed certificates ("the network connection was lost"). Use one of these:

- **Cloudflare tunnel (iPhone and iPad):** install once with `brew install cloudflared`. In one Terminal tab run `npm run scanner:tunnel`; in a second run `cloudflared tunnel --url http://localhost:5173`. Open the `https://…trycloudflare.com` address it prints on each device. The address changes every time and stops working when you quit.
- **Cloudron static site:** `npm run scanner:build`, then upload the contents of `dist/scanner` to a Surfer app on Cloudron. It gets a real certificate and stays up.
- **Local network (Android only):** `npm run scanner`, open the printed `https://<your-mac-ip>:5173` address and accept the certificate warning.

Press **Start camera**, then **Next book** before each barcode. The page reports the median read time and PASS when it is under 1 second. The text field tests a USB or Bluetooth scanner. **Copy results** puts the reads on the clipboard for RESULTS.md.

### 8. DYMO labels

`npm run dymo:sample` writes `data/dymo-sample.csv` with five awkward labels (accents, quotes, long titles). In DYMO Connect, design a label with text objects and a **Code 128** barcode object, use **Import Data** to load the CSV, link each object to a column, and print. If accents print wrong, rerun with `npm run dymo:sample -- --bom`. The LabelWriter 550 only prints on genuine DYMO labels.

## Layout

```
src/pricing/   formula (tested), settings, sources (ISBNdb, eBay, Amazon), CLI
src/square/    REST client, Terminal checkout helpers, test CLI
src/server/    webhook receiver and Square signature check
src/dymo/      sample label CSV
src/db/        schema check with PGlite
src/lib/       CSV, ISBN, HTTP helpers
db/migrations/001_init.sql  first-draft PostgreSQL schema
scanner/       camera and scanner test page (Vite)
```
