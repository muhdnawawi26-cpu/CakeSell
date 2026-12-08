# Admin panel for banners and vouchers: design

## Intent
The platform owner wants to change home page banners and vouchers without editing code.

## Goals
- An `#/admin` page inside the existing app, visible only to the owner.
- Manage slideshow banners: image, optional link, order, on/off.
- Manage vouchers: code, type, value, minimum spend, maximum discount, expiry date, on/off.

## Not in scope
- Voucher usage limits (total or per customer).
- Changing who pays for a discount. The shop's order total is reduced, as today.
- Editing other site text, categories, shops, products or users.
- Announcement strip, banner scheduling, multiple admins.
- Deploying. That is a separate step the owner approves.

## Approaches
1. **Admin page inside the current app (chosen).** Reuses login and styling. Grows the front end.
2. **Separate `admin.html`.** Isolated, but duplicates login handling and layout.

An external CMS was ruled out: vouchers must be validated by this app's server at checkout.
The owner picked option 1.

## Admin access
- A server setting, `ADMIN_EMAIL`, names the one admin account. Local: `.dev.vars`. Live: a Wrangler secret.
- Compared case-insensitively with the logged-in user's email. Unset means nobody is admin.
- The demo emails in `src/seed.js` are never admin, because their passwords are in the code.
- Sign-up does not verify email, so the owner must register the account before setting `ADMIN_EMAIL`.
- Every `/api/admin/*` request is checked on the server (401 logged out, 403 not admin). The bootstrap response carries an `isAdmin` flag, used only to show the menu link.
- An admin account stays a normal buyer or seller too.

## Data (migration `0009_admin.sql`)
- `banners`: id, title, image, link, position, active, updated.
- `vouchers`: code (primary key), type (`percent`, `fixed`, `ship`), value, min_spend, max_discount, expires (date, optional), active.
- The migration inserts CAKE10, NEW5 and FREESHIP with their current rules. The list in `src/seed.js` is removed.

## Banners
- The admin can add, edit, delete, reorder (up/down) and switch on or off. At most 10.
- Title is required and used as the image's alt text.
- Image is required, resized in the browser to at most 1200 px wide, stored in the database like product photos, and limited to about 700 KB. JPEG, PNG or WebP only.
- Link is optional: an in-app `#/...` address or an `https://` address. Anything else is rejected.
- The home slideshow shows active banners in order. With none active, it shows product photos as today.
- The headline and buttons beside the slideshow do not change.

## Vouchers
- The admin can add, edit, delete and switch on or off.
- Code: 3 to 20 letters or digits, stored in capitals, unique, fixed after creation.
- Value: percent is 1 to 100; fixed is above 0; free shipping has none. Maximum discount applies to percent only and is optional.
- A voucher is usable when it is on and today (Malaysia time) is not past its expiry date. The expiry date itself still counts.
- Buyers receive only usable vouchers. The description shown to them is generated from the rules, for example "10% off (min. spend RM50, max RM30)".
- A discount never exceeds the subtotal.
- **Behaviour change:** if an order sends a code that is no longer usable, or is below its minimum spend, the server rejects the order with a message. Today it silently charges full price. The browser then drops an unusable code.
- Existing orders keep their stored amounts, so editing or deleting a voucher does not affect them.
- The home page code line and the footer "Offers" list are built from usable vouchers, and hidden when there are none. Any other hard-coded mention of a code is handled the same way.

## Screens
```
Admin   [Banners] [Vouchers]
Banners:  image | title | On/Off | up/down | Edit | Delete     [+ Add banner]
Vouchers: code | rule | expires | On/Off | Edit | Delete       [+ Add voucher]
```
Add and edit use pop-up forms like the product form. Delete asks for confirmation. A non-admin who opens `#/admin` sees "page not found".

## Testing
- Automated tests (Node's built-in runner) for the voucher rules: each type, minimum spend, cap, expiry boundary, off.
- Local run with `wrangler dev`: admin and non-admin access, add a banner and see it on the home page, add a voucher and check out with it, expired code rejected.

## Left to the builder
- File layout. Preferred: admin server code and screens in their own files, voucher rules in one small testable module.
- API route names, validation messages, and the cache-busting version on scripts.
