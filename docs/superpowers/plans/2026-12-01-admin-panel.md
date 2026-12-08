# Admin Panel (Banners and Vouchers) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The platform owner manages home page banners and vouchers from an `#/admin` page.

**Architecture:** New D1 tables replace the hard-coded voucher list. Pure rule modules (`src/voucher.js`, `src/banner.js`) are tested with Node; `src/admin.js` holds the admin gate and handlers; `public/js/admin.js` holds the admin screens and receives helpers from `app.js`.

**Tech Stack:** Cloudflare Workers, D1, plain JavaScript (ES modules on the server, IIFE scripts in the browser), `node --test` (Node 26), Wrangler via `npx`. No new packages in the project.

**Spec:** `docs/superpowers/specs/2026-12-01-admin-panel-design.md`

## Global Constraints

- Admin is the account whose email equals `ADMIN_EMAIL` (case-insensitive). Unset means nobody. Emails in `SEED.users` are never admin.
- Every `/api/admin/*` request: 401 logged out, 403 not admin. `isAdmin` in bootstrap only shows the menu link.
- At most 10 banners. Image: JPEG, PNG or WebP data URL, at most 700000 characters, resized in the browser to at most 1200 px.
- Banner link: empty, `#/...`, or `https://...`. Title required.
- Voucher code: 3 to 20 letters or digits, stored in capitals, unique, fixed after creation. Types `percent`, `fixed`, `ship`. Percent 1 to 100; fixed above 0.
- Expiry is optional `YYYY-MM-DD`, inclusive, Malaysia time (UTC+8).
- A discount never exceeds the subtotal. The shop's order total absorbs it, as today.
- Any value shown in HTML goes through `esc()`.
- Work on branch `feature/admin-panel`. Do not deploy, and do not run any command with `--remote`.
- `.dev.vars` is never committed.

## Review Focus

1. A voucher expires or is switched off while the buyer is on checkout: the order is rejected with a message, never silently charged full price (Task 4).
2. A saved code is below minimum spend: checkout still works at full price, with the "Min. spend" notice shown (Task 4).
3. A banner link such as `javascript:alert(1)`, `//evil.test` or `http://x`: rejected (Task 3).
4. A non-image or broken file chosen as a banner: a message appears and nothing is saved (Task 5).
5. Blank or non-numeric voucher fields (value, minimum, maximum, expiry like `2026-02-31`): rejected or treated as absent, never stored as `NaN` (Task 1).

---

### Task 1: Voucher rules module

**Files:**
- Create: `src/voucher.js`
- Test: `test/voucher.test.js`

**Interfaces (Produces):**
- A voucher row is `{ code, type, value, min_spend, max_discount, expires, active }` (`max_discount` 0 = no cap, `expires` '' = never, `active` 0/1).
- `todayMY(now = Date.now()): string` returns `YYYY-MM-DD` in UTC+8.
- `isUsable(row, now = Date.now()): boolean`
- `calcDiscount(row, subtotal, shipFee): { discount, shipDisc }` (assumes minimum already met)
- `describe(row): string`
- `publicVoucher(row): { code, type, value, min, max, desc }`
- `parseVoucher(input): row` takes `{ code, type, value, min, max, expires, active }`, throws `Error` with a user-readable message.

- [ ] **Step 1: Create the branch**: `git switch -c feature/admin-panel`

- [ ] **Step 2: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayMY, isUsable, calcDiscount, describe, parseVoucher } from '../src/voucher.js';

const v = o => ({ code: 'X10', type: 'percent', value: 10, min_spend: 50, max_discount: 30, expires: '', active: 1, ...o });
const base = { code: 'abc', type: 'fixed', value: '5', min: '', max: '', expires: '', active: true };

test('percent is capped', () => {
  assert.deepEqual(calcDiscount(v(), 100, 8), { discount: 10, shipDisc: 0 });
  assert.deepEqual(calcDiscount(v(), 1000, 8), { discount: 30, shipDisc: 0 });
  assert.deepEqual(calcDiscount(v({ max_discount: 0 }), 1000, 8), { discount: 100, shipDisc: 0 });
});
test('fixed never exceeds subtotal', () => assert.deepEqual(calcDiscount(v({ type: 'fixed', value: 50 }), 20, 8), { discount: 20, shipDisc: 0 }));
test('ship removes the shipping fee', () => assert.deepEqual(calcDiscount(v({ type: 'ship', value: 0 }), 70, 16), { discount: 0, shipDisc: 16 }));
test('expiry day counts, in Malaysia time', () => {
  const row = v({ expires: '2026-12-31' });
  assert.equal(todayMY(Date.parse('2026-12-31T16:00:00Z')), '2027-01-01');
  assert.equal(isUsable(row, Date.parse('2026-12-31T15:59:59Z')), true);
  assert.equal(isUsable(row, Date.parse('2026-12-31T16:00:00Z')), false);
});
test('switched off is unusable', () => assert.equal(isUsable(v({ active: 0 })), false));
test('descriptions', () => {
  assert.equal(describe(v()), '10% off (min. spend RM50, max RM30)');
  assert.equal(describe(v({ type: 'fixed', value: 5, min_spend: 30, max_discount: 0 })), 'RM5 off (min. spend RM30)');
  assert.equal(describe(v({ type: 'ship', value: 0, min_spend: 0, max_discount: 0 })), 'Free shipping');
});
test('parse normalises', () => assert.deepEqual(parseVoucher(base),
  { code: 'ABC', type: 'fixed', value: 5, min_spend: 0, max_discount: 0, expires: '', active: 1 }));
test('parse ignores value and cap where they do not apply', () => {
  assert.equal(parseVoucher({ ...base, max: '9' }).max_discount, 0);
  assert.equal(parseVoucher({ ...base, type: 'ship', value: '7' }).value, 0);
});
test('parse rejects bad input', () => {
  for (const bad of [{ code: 'ab' }, { code: 'A'.repeat(21) }, { code: 'NO SPACE' }, { type: 'bogo' },
    { value: '' }, { value: 'abc' }, { value: 0 }, { value: -1 }, { type: 'percent', value: 101 }, { type: 'percent', value: 0.5 },
    { min: -1 }, { min: 'x' }, { type: 'percent', value: 5, max: -2 }, { expires: '2026-02-31' }, { expires: 'soon' }])
    assert.throws(() => parseVoucher({ ...base, ...bad }), Error, JSON.stringify(bad));
});
```

- [ ] **Step 3: Run** `node --test` . Expected: FAIL, cannot find `src/voucher.js`.
- [ ] **Step 4: Implement the six functions in `src/voucher.js`.** Money in descriptions is formatted like `money()` at `public/js/app.js:7`.
- [ ] **Step 5: Run** `node --test` . Expected: all pass.
- [ ] **Step 6: Commit** `src/voucher.js test/voucher.test.js` as `feat: voucher rules module`.

### Task 2: Vouchers come from the database

**Files:**
- Create: `migrations/0009_admin.sql`, `src/http.js`
- Modify: `src/index.js` (imports; remove local `HttpError`, `json`, `str`, `uid`, `voucherCalc` at lines 15-25 and 98-105; `bootstrap` line 120; `placeOrder` line 321), `src/seed.js:18-22`

**Interfaces:**
- Consumes: Task 1.
- Produces: `src/http.js` exports `HttpError`, `json`, `str`, `uid` (moved unchanged). Tables `vouchers` and `banners`.
- Bootstrap `vouchers` is `publicVoucher` of usable rows only, ordered by code.

- [ ] **Step 1: Write the migration**

```sql
CREATE TABLE vouchers (
  code TEXT PRIMARY KEY, type TEXT NOT NULL, value REAL NOT NULL DEFAULT 0, min_spend REAL NOT NULL DEFAULT 0,
  max_discount REAL NOT NULL DEFAULT 0, expires TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO vouchers (code, type, value, min_spend, max_discount) VALUES
  ('CAKE10', 'percent', 10, 50, 30), ('NEW5', 'fixed', 5, 30, 0), ('FREESHIP', 'ship', 0, 60, 0);
CREATE TABLE banners (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, image TEXT NOT NULL, link TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL DEFAULT 0
);
```

- [ ] **Step 2: Create `src/http.js`** and import from it in `src/index.js`.
- [ ] **Step 3: Switch bootstrap and checkout to the table.** In `placeOrder`, trim and uppercase `b.voucher`. If it is non-empty, check before any stock statement runs:
  - no row or not `isUsable`: `HttpError(400, 'This voucher is no longer available')`
  - subtotal below `min_spend`: `HttpError(400, 'Voucher <CODE> needs a minimum spend of RM<min>')`

  Otherwise use `calcDiscount`. An empty code means no discount.
- [ ] **Step 4: Delete `vouchers` from `SEED`.**
- [ ] **Step 5: Verify**: `node --test` passes, and `grep -rn "SEED.vouchers\|voucherCalc" src` prints nothing.
- [ ] **Step 6: Apply and start locally on a throwaway database** (downloads Wrangler through `npx` if needed). `<state>` is a new folder in the session scratchpad.

```bash
npx --yes wrangler d1 migrations apply cakesell-db --local --persist-to <state>
npx --yes wrangler dev --port 8787 --persist-to <state>     # run in background
curl -s http://localhost:8787/api/bootstrap
```

Expected: all 9 migrations apply; the JSON `vouchers` array lists CAKE10, FREESHIP, NEW5 with the descriptions in `describe`.
- [ ] **Step 7: Commit** as `feat: vouchers stored in the database`.

### Task 3: Admin API and banners on the server

**Files:**
- Create: `src/banner.js`, `src/admin.js`, `test/admin.test.js`, `scripts/smoke.mjs`
- Modify: `src/index.js` (router, `bootstrap`, `serveImage`)

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:
  - `src/banner.js`: `parseBanner({ title, link, active, img }, isNew): { title, link, active, image }` (`image` is `null` to keep the current one; throws `Error`). `MAX_BANNERS = 10`. Title at most 80 characters.
  - `src/admin.js`: `isAdmin(env, user): boolean` (`user.email`), `handleAdmin(env, user, method, path, body): Promise<Response>` for paths starting `admin/`. Rule-module errors become `HttpError(400, message)`.
  - `GET admin/data` returns `{ banners: [{ id, title, link, active, img }], vouchers: [{ code, type, value, min, max, expires, active, desc }] }`, every row, banners in position order.
  - `POST admin/banners` `{ id?, title, link, active, img? }` (new ones go last; 11th is 400; unknown id is 404)
  - `POST admin/banners/<id>/move` `{ dir: 'up' | 'down' }` (no-op at either end)
  - `DELETE admin/banners/<id>`
  - `POST admin/vouchers` `{ isNew, code, type, value, min, max, expires, active }` (new with an existing code is 409; editing a missing code is 404)
  - `DELETE admin/vouchers/<code>`
  - Bootstrap gains `isAdmin: boolean` and `banners: [{ id, title, link, img }]` (active only, in order).
  - Public `GET bannerimg/<id>`; `img` is `/api/bannerimg/<id>?v=<updated>`.

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBanner } from '../src/banner.js';
import { isAdmin } from '../src/admin.js';

const env = { ADMIN_EMAIL: 'Owner@Example.test' };
const img = 'data:image/jpeg;base64,AAAA';
const ok = { title: 'Raya sale', link: '', active: true, img };

test('admin gate', () => {
  assert.equal(isAdmin(env, { email: 'owner@example.test' }), true);
  assert.equal(isAdmin(env, { email: 'other@example.test' }), false);
  assert.equal(isAdmin(env, null), false);
  assert.equal(isAdmin({}, { email: '' }), false);
  assert.equal(isAdmin({ ADMIN_EMAIL: 'seller@cake.com' }, { email: 'seller@cake.com' }), false);
  assert.equal(isAdmin({ ADMIN_EMAIL: 'demo@cake.com' }, { email: 'demo@cake.com' }), false);
});
test('links allowed', () => {
  for (const link of ['', '#/search?cat=cake', 'https://example.test/x']) assert.equal(parseBanner({ ...ok, link }, true).link, link);
});
test('links rejected', () => {
  for (const link of ['javascript:alert(1)', '//evil.test', 'http://x.test', 'data:text/html,x', '/search', 'https://'])
    assert.throws(() => parseBanner({ ...ok, link }, true), Error, link);
});
test('image rules', () => {
  assert.throws(() => parseBanner({ ...ok, img: undefined }, true));
  assert.equal(parseBanner({ ...ok, img: undefined }, false).image, null);
  assert.throws(() => parseBanner({ ...ok, img: '' }, true));
  assert.throws(() => parseBanner({ ...ok, img: 'data:image/svg+xml;base64,AAAA' }, true));
  assert.throws(() => parseBanner({ ...ok, img: img + 'A'.repeat(700000) }, true));
});
test('title required', () => assert.throws(() => parseBanner({ ...ok, title: '  ' }, true)));
```

- [ ] **Step 2: Run** `node --test` . Expected: FAIL, modules missing.
- [ ] **Step 3: Implement `src/banner.js` and `src/admin.js`**, then wire the router. The `admin/` branch goes after the JSON content-type check and after `currentUser`. `serveImage` reads `banners.image` when asked for banners.
- [ ] **Step 4: Run** `node --test` . Expected: all pass.
- [ ] **Step 5: Write `scripts/smoke.mjs`**, an end-to-end check against `http://localhost:8787` using `fetch`, keeping each account's cookie. The server runs with `.dev.vars` containing `ADMIN_EMAIL=owner@example.test`. The script registers that account and a normal one (or logs in if they exist), and asserts:
  - `GET admin/data`: 401 logged out, 403 normal user, 200 owner
  - `isAdmin` true only for the owner
  - add two banners, move the second up, bootstrap order is reversed; switching one off removes it from bootstrap; `bannerimg` returns 200 `image/jpeg`; delete both
  - a `javascript:` link returns 400
  - create voucher `SMOKE5`, it appears in bootstrap; creating it again is 409; set `expires: '2020-01-01'`, it leaves bootstrap; delete it
  - it cleans up what it created and exits non-zero on any failure
- [ ] **Step 6: Run** `node scripts/smoke.mjs` with the dev server from Task 2 restarted. Expected: every check passes.
- [ ] **Step 7: Commit** as `feat: admin API for banners and vouchers`.

### Task 4: Storefront uses live banners and vouchers

**Files:**
- Modify: `public/js/app.js` (lines 16, 28, 115-122, 173-190, 452, 642, `V.checkout`, `placeOrders`), `public/index.html:86-89`, `public/css/theme.css` (near line 68)

**Interfaces (Consumes):** bootstrap `banners`, `vouchers`, `isAdmin` from Tasks 2 and 3.

- [ ] **Step 1: Defaults and stale codes.** Add `banners: []`, `isAdmin: false` to `DB`. In `refresh()`, clear `DB.voucher` when it is not in `DB.vouchers`.
- [ ] **Step 2: Client discount.** In `voucherCalc`, a fixed discount is `Math.min(v.value, subtotal)`, matching the server.
- [ ] **Step 3: Send what was shown.** `V.checkout` sets `CK.voucher = vc.ok ? DB.voucher : ''`; `placeOrders` sends `CK.voucher`, not `DB.voucher`. This keeps a background refresh from silently dropping the discount. The existing submit error path already toasts, refreshes and redraws.
- [ ] **Step 4: Slideshow.** `heroSlider(list)` takes `{ href, img, alt }` items. `V.home` passes `DB.banners` when there are any, otherwise product photos as now. A banner with no link is a `div`; an `https://` link opens in a new tab with `rel="noopener"`. Existing `.hero2-slide` behaviour (autoplay, pause on hover) applies to both.
- [ ] **Step 5: Voucher text.** Home line (`.hero2-codes`) and footer list (new `id="footOffers"` wrapper, filled on each `refresh()`) show `<b>CODE</b> – desc` per usable voucher. The help page "Vouchers" answer lists `CODE (desc)`. With none, the home line, the footer "Offers" column and the help question are all absent; the product page and cart voucher rows are hidden too.
- [ ] **Step 6: Bump** the `?v=` on `app.js` and `theme.css` in `public/index.html` to `20261201a`.
- [ ] **Step 7: Verify** `grep -rn "CAKE10\|NEW5\|FREESHIP" public/index.html public/js/app.js` prints nothing, and `node --check public/js/app.js` passes.
- [ ] **Step 8: Check in the browser** against the dev server: with a product over RM60 in the cart,
  - apply CAKE10 and open checkout, switch CAKE10 off through the admin API in another session, place the order: toast "This voucher is no longer available", no order created
  - with a saved code below its minimum, the "Min. spend" notice shows and the order goes through at full price
- [ ] **Step 9: Commit** as `feat: storefront shows live banners and vouchers`.

### Task 5: Admin screens

**Files:**
- Create: `public/js/admin.js`
- Modify: `public/js/app.js` (`V.admin`, user menu at line 134, click and submit handlers, `readImage` at line 649), `public/index.html:96`

**Interfaces:**
- Consumes: the API from Task 3.
- Produces: `window.CakeAdmin(ctx)` where `ctx = { api, esc, money, modal, closeModal, toast, refresh, rerender, readImage }`; returns `{ view(q): string, click(act, el): Promise<void>, submit(name, form): Promise<void> }`. Actions are prefixed `adm-`, forms are named `adm-banner` and `adm-voucher`. `readImage(file, cb, max = 500, onError)`.

- [ ] **Step 1: Load and wire.** `admin.js?v=20261201a` loads before `app.js`. `V.admin` returns `V.notfound()` unless `DB.isAdmin`. The user menu shows an "Admin" link to `#/admin` when `DB.isAdmin`.
- [ ] **Step 2: Build the screens** as in the spec's sketch, using existing classes (`tabs`, `card`, `dtable`, `btn`, `form`) and pop-up forms like `prodModal`. Tabs are `#/admin?tab=banners` and `?tab=vouchers`. `view` shows a loading line, fetches `admin/data` once, then redraws; after every change it refetches and calls `refresh()` so the storefront matches.
  - Banner form: title, picture (hint: "Nearly square, about 880 × 780. Edges may be cropped."), link, On.
  - Voucher form: code (read-only when editing), type, value (hidden for free shipping), minimum spend, maximum discount (percent only), expiry date, On.
  - An expired voucher shows "Expired" beside its date. Delete asks `confirm()` first.
- [ ] **Step 3: Images.** Banner pictures use `readImage` with `max = 1200`; the canvas is filled white before drawing so transparent PNGs do not turn black. A file that fails to load calls `onError`, which toasts "That file is not a picture we can read" and leaves no picture selected.
- [ ] **Step 4: Verify** `node --check public/js/admin.js` and `node --check public/js/app.js` pass.
- [ ] **Step 5: Check in the browser** as the owner: add, edit, reorder, switch off and delete a banner; add, edit and delete a voucher; upload a text file renamed `.jpg` and see the message. As a normal user, `#/admin` shows "page not found" and the menu has no link.
- [ ] **Step 6: Commit** as `feat: admin screens for banners and vouchers`.

### Task 6: Full check and handover

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write `README.md`** with: how to run locally; `ADMIN_EMAIL` setup (register the account **first**, then set it); and go-live order, to be run by the owner or with their approval:
  1. register the admin account on the live site
  2. `npx wrangler d1 migrations apply cakesell-db --remote` (must precede deploy, or the site errors)
  3. `npx wrangler deploy`
  4. `npx wrangler secret put ADMIN_EMAIL`
- [ ] **Step 2: Run** `node --test` and `node scripts/smoke.mjs`. Expected: all pass.
- [ ] **Step 3: Walk through in the browser**, desktop and phone width: banner appears on the home page, a new voucher applies at checkout, and with no active banners the product photos return.
- [ ] **Step 4: Confirm** `git status` shows no `.dev.vars` and nothing from `.wrangler/`, then stop the dev server.
- [ ] **Step 5: Commit** as `docs: admin setup and go-live steps`.
