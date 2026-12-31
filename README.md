# FairBill

A small GST billing app that runs in the browser.

- **Data lives in the browser** (IndexedDB), one database per Google account.
- **Backup goes to the user's own Google Drive**, in a folder named `FairBill`.
- **The server keeps nothing.** It only serves the files, so hosting is cheap or free.

## What it has

Every list is a table of one constant size: 10 rows show at a time, and a longer page (25, 50 or 100 rows) scrolls inside the table under a fixed header. The signed-in user's Google profile picture shows in the sidebar. Open work is in `TODO.md`.

| Screen | What you can do |
|---|---|
| Analytics (home page: click the FairBill logo) | Per company: time range (presets or dates), period (daily, weekly, biweekly, monthly, quarterly, yearly), and filters for customer, item, customer state and reverse charge. Totals, then stacked bar charts (taxable amount and tax) by period, by item line value and by customer state. Hover or focus a bar for its numbers; click it to list its invoices in the table below (view, PDF, CSV, bulk actions). Each chart has a table view. Counts generated invoices only. |
| Invoices (B2B) | Table of all invoices: search, sort, pages. Each row has its main action as an icon (edit draft or view invoice) and the rest in a three-dot menu, showing only what applies: generate invoice, download PDF, duplicate, delete draft, cancel invoice. Select rows (shift-click for a range, or all matching a search) for bulk download PDF, export CSV, delete drafts |
| Bill editor | Type straight onto a page that looks like the printed bill, laid out like a standard GST invoice: copy marks, GSTIN, invoice details, transport and supply details, bill to and ship to parties, line table with CGST/SGST or IGST per line and a TOTAL row, amount in words, tax totals, bank details, terms, checked by, signatory, jurisdiction. HSN/SAC (search by code or words), unit and GST % can be changed on each line. Add a new customer or item from the bill itself, in a popup. HSN/SAC, unit and GST % come from the item and open with a pencil, so they are not changed by accident; a changed value is highlighted. Terms start as the company's and can be edited for one bill. Drafts save themselves and get a draft ID (DRAFT-0001). **Generate invoice** gives the invoice number and freezes the bill. **Cancel** keeps the number. Transport mode is chosen from a list (road, rail, air, ship, courier, post, hand delivery, pickup) or typed. GST % is picked from the notified rates. The bill shows one number: the draft ID while it is a draft, the invoice number once generated. A company without a GSTIN shows no GSTIN line (and cannot generate an invoice until one is added). If Generate is refused, its list of problems stays on screen and shrinks as each is fixed. |
| Items & Services | Table with edit, generate invoice (new bill with the item), export CSV, delete; bulk new bill with several items. Name, goods or service, HSN/SAC (searched from the official list), unit (official GST UQC list), default rate, GST % (0, 0.1, 0.25, 1.5, 3, 5, 12, 18, 28, 40) |
| Customers | Table with edit, new bill for the customer, export CSV, delete. Name, GSTIN (checked, fills the state), address, PIN, phone, email |
| Companies | As many companies as you like, in a table (search, sort, edit, new bill from this company, export CSV, delete; a company with bills cannot be deleted). Each has its own business details, logo, jurisdiction city, invoice prefix and numbering, bank details (holder, bank, account, IFSC, branch, UPI) and default terms. Warns before leaving with unsaved changes |

## Tax rules the engine follows (`web/js/calc.js`)

- Line discounts come **before** GST (CGST Act s.15(3)(a)). New invoices have no invoice-level discount; older invoices that have one still show it, shared across lines by value.
- Same state: CGST + SGST. Other state (place of supply): IGST. Place of supply is the bill to party's state, also when goods are shipped to another party (IGST Act s.10(1)(b)). It can be changed, and is highlighted when it differs.
- Reverse charge: the tax is shown on the bill ("GST on reverse charge") but not added to the amount payable, because the buyer pays it; a note under the TOTAL row says so.
- Exact money math (no floating point). Total rounded to the rupee, with a round-off line.
- Bill number `PREFIX/26-27/0001`: consecutive per company and financial year (April to March), at most 16 characters (so the prefix is at most 5 characters, and each company has its own). Numbers belong to the prefix: if a company later takes over a prefix that was used before, it carries on from the last number, so an invoice number is never issued twice.
- Safe with several tabs open: every save checks the stored bill first, so an old tab can never turn an invoice back into a draft, delete it, cancel it twice or number it again, and two tabs editing one draft never silently overwrite each other. Typing that has not been saved when the page closes is kept and applied the next time the draft opens.
- Restoring a backup checks the whole file first and replaces the data all at once or not at all, so a damaged file never leaves half the data behind.
- One business registered in several states can be added once per GSTIN under the same name; the bill's company picker then shows the GSTIN.
- Each bill is from one company, chosen at the top of the bill (it starts with the company used last). Changing it on a draft switches the company details, bank details, terms (unless edited on the bill) and the numbering.
- A generated invoice keeps its own copy of the company, bank details, parties, item lines and terms as they were that day. Later edits to the company, customers or items never change it. Drafts follow the live company details.

## Printed invoice (A4)

- Every page is exactly A4 (210 x 297 mm), however many lines there are. The line table stretches to the bottom of the page.
- When the lines do not fit on one page, the invoice continues the way printed tax invoices do: each later page has a short continued header (company, GSTIN, invoice number, date, bill to, "Page x of y"), each page ends with a **Carried forward** subtotal row and the next starts with **Brought forward**. Totals, amount in words, tax totals, bank details, terms and signatures come once, on the last page.
- While editing, a dashed "Page N starts here" line shows where each new page will begin, worked out from the same layout the PDF uses.
- The title is "Tax Invoice" (CGST Rule 46). A draft prints as "Draft (not a tax invoice)" with a DRAFT stamp; a cancelled invoice with a CANCELLED stamp.
- Copies: tick Original / Duplicate / Triplicate on the bill; Download PDF prints one set per ticked copy, each marked at the top ("Original for recipient" and so on).

## Look and feel

The app has a left sidebar (Invoices, Items & Services, Customers, Companies) with icons; it folds to icons on narrow screens or with Collapse menu, and becomes a top bar on phones. The FairBill logo opens the home page (Analytics). Every list is a table with search, sort, pages, row actions and bulk actions in a floating bar.


The UI uses **Graphite UI** (`web/vendor/graphite/`, the same copy as the old Billing app, saved 2026-11-03). `web/app.css` only adds layout and the bill paper. The bill paper stays white in dark mode because it is what gets printed.

## HSN/SAC list

`web/data/hsn-sac.json` is the government HSN/SAC master (`HSN_SAC.xlsx`, 22,468 codes) as converted to JSON by [mhdstk/gst-master-data](https://github.com/mhdstk/gst-master-data) (MIT licence, see `web/data/hsn-sac.LICENSE`). It ships with the app, so search works offline and needs no outside service. The GST portal itself offers no public API and could not be reached from here. To refresh the list, download the newer `master_hsn_sac.json` from that repository and run `python3 tools/convert_hsn.py master_hsn_sac.json web/data/hsn-sac.json`.

The list has no GST rates, so the GST % is typed by you (0 to 100).

## Settings (`.env`)

Settings live in `.env` (a copy of `.env.example`): `GOOGLE_CLIENT_ID`, `SUPPORT_EMAIL` (contact address on the privacy policy page), `GOOGLE_DRIVE_BACKUP` (on/off) and `PORT`. The server reads `.env` from the folder it starts in; a real environment variable wins over the file. `.env` is kept out of the Docker image (`.dockerignore`) and out of git (`.gitignore`). Put only the client ID there: FairBill never uses the client secret.

## Run it

```bash
go run .
```

Open http://localhost:8080. With `GOOGLE_CLIENT_ID` empty it runs in **local-only mode** (no sign-in; the backup file download still works).

While editing the web files, serve them from disk so no rebuild is needed:

```bash
BILLDESK_WEB_DIR=$PWD/web go run .
```

Tests:

```bash
npm test
```

```bash
go test ./...
```

## Docker

```bash
docker build -t fairbill .
```

```bash
docker run -p 8080:8080 --env-file .env fairbill
```

Or with Compose, which builds the image and reads `.env`:

```bash
docker compose up --build
```

The image is about 16 MB.

### Many users on one server (multi-tenant)

One container serves any number of users. The server keeps no data and has no database, so tenants cannot see each other's data on it:

- Each user signs in with Google. Their data is kept in their own browser, in a database named after their Google account, so two people on one computer stay separate too.
- Backups are not offered in the app for now; how data is stored and backed up is still to be decided (`TODO.md`).
- A user can have any number of companies inside their account.
- Scaling is just running more copies of the same container behind a load balancer: there is no shared state to keep in sync.

## Google sign-in setup (one time)

Google is used only to sign people in (OpenID Connect). Each Google account gets its own data in the browser.

1. Open Google Cloud Console and create a project.
2. **OAuth consent screen** (Google Auth Platform): app name, support email, audience **External**. While it is in "Testing", add the Google emails of the people who will sign in under **Test users**.
3. **Clients → Create client → Web application**.
   - Authorised JavaScript origins: every address the app is opened from, for example `http://localhost:8080` and `https://billdesk.example.com` (scheme and port must match).
   - No redirect URI and no client secret are needed.
4. Put the client ID in `.env` as `GOOGLE_CLIENT_ID=...`, then restart the server. For static hosting, put it in `web/config.js` instead.

### Google Drive backup (not shown for now)

The Backup page and Drive backup are taken out of the app until the storage method is decided (see `TODO.md`). The code is still there: `GOOGLE_DRIVE_BACKUP=on` (with the Drive API enabled and the `.../auth/drive.file` scope added) brings back the backup status badge, but there is no Backup page to restore from.

## Deploy on Railway (customer trial)

Railway builds the `Dockerfile` and runs the container; `railway.json` tells it to and sets `/healthz` as the health check. Railway sets `PORT` itself.

1. Install the Railway command-line tool and sign in (opens the browser):

   ```bash
   brew install railway
   ```

   ```bash
   railway login
   ```

2. From this folder, create the project and deploy. `railway up` uploads the folder (skipping what `.gitignore` lists, so `.env` and `dist/` stay here), builds the image and starts it:

   ```bash
   railway init
   ```

   ```bash
   railway up
   ```

3. In the Railway dashboard, open the service → **Variables**, and add `GOOGLE_CLIENT_ID` (the same value as in `.env`), `SUPPORT_EMAIL` (your support address) and `GOOGLE_DRIVE_BACKUP=off`. Railway redeploys with them. Do not add the client secret.
4. Service → **Settings → Networking → Generate domain** gives an address like `https://fairbill-production.up.railway.app` (or run `railway domain`). A custom domain can be added there too.
5. In Google Cloud Console, add that address to the OAuth client's **Authorised JavaScript origins**.
6. To let anyone sign in, fill in **Google Auth Platform → Branding**: app name FairBill, user support email, **home page** `https://<your address>/`, **privacy policy** `https://<your address>/privacy.html`, and the address's domain under **Authorised domains**. Then **Audience → Publish app**. With sign-in only (no extra scopes) Google does not review the app. Until then, only listed **Test users** can sign in.
7. To ship changes later, run `railway up` again (or push to GitHub if Railway deploys from the repository).

The Hobby plan (about $5 a month, usage included) keeps the app always on; the trial runs it free for a limited time.

## Host on Cloudflare Pages (static alternative)

The app is static files, so Cloudflare Pages hosts it free, with HTTPS, no server to run, and no card.

1. **Build** (reads `GOOGLE_CLIENT_ID` from `.env`, writes `dist/`):

   ```bash
   npm run build:pages
   ```

   `dist/` is `web/` plus `config.js` (the client ID) and `_headers` (the same security headers as `main.go`; the CSP is read from `main.go`).
2. **Deploy `dist/`**, either way:
   - Dashboard: Cloudflare → **Workers & Pages → Create → Pages → Upload assets**, project name `fairbill`, upload the `dist` folder.
   - Command line: `npx wrangler login`, then `npx wrangler pages deploy dist --project-name fairbill`.

   The site is at `https://fairbill.pages.dev` (Cloudflare adds a suffix if that name is taken; use the address it shows).
3. **Google Cloud Console** (the OAuth client):
   - Add the site address (for example `https://fairbill.pages.dev`) to **Authorised JavaScript origins**.
   - Set the app name on the consent screen to FairBill.
   - While the app is in "Testing", add each tester's Google email under **Test users** (up to 100), or publish the app: sign-in alone (email and profile) needs no Google review.
4. **Updates:** build and deploy again. Open pages pick up the new version on the next load.

Tell testers that their data stays in the browser they use (one computer, one browser) and is not backed up yet; see `TODO.md`.

## Files

```
main.go            static server, CSP headers, /config.js, /healthz, reads .env
.env.example       settings template (copy to .env)
compose.yaml       docker compose up --build
railway.json       Railway build and health check settings
web/index.html     page shell
web/privacy.html   privacy policy (public; contact address from SUPPORT_EMAIL via privacy.js)
web/logo.svg       the FairBill logo (favicon, app icon); the sidebar draws the same shape inline (js/app.js)
web/icons/         PNG copies for phones and installs (192, 512, maskable 512, Apple 180, favicon 32)
web/app.css        screen and print (A4) styles
web/js/calc.js     the bill engine (all money math)
web/js/gst.js      states, GST rates, official units (UQC), GSTIN, HSN and GST % checks
web/js/hsn.js      HSN/SAC search over web/data/hsn-sac.json
web/vendor/graphite  Graphite UI theme
web/js/db.js       IndexedDB storage, bill numbering, export/import
web/js/auth.js     Google sign-in
web/js/drive.js    Drive backup and restore
web/js/billEditor.js  WYSIWYG bill
web/js/combo.js    type-ahead picker with "Add new" popup
web/js/entities.js Items & Services and Customers
web/js/company.js  Companies (table and editor) and backup
web/js/bills.js    bills table
web/js/analytics.js  per-company analytics (charts in plain SVG)
web/js/ui.js       table, dialogs, toasts
tests/             engine tests (node --test)
```
