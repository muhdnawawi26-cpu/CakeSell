# CakeSell

A cake marketplace on Cloudflare Workers with a D1 database. Buyers order from sellers' shops, and the platform owner manages home page banners and vouchers at `#/admin`.

## Run it on your computer

1. Create the local database (again after pulling new files in `migrations/`):
   `npx wrangler d1 migrations apply cakesell-db --local`
2. Create a file named `.dev.vars` with your admin email:
   `ADMIN_EMAIL=you@example.com`
3. Start: `npx wrangler dev`, then open the address it prints.
4. Sign up with that email, then choose **Admin** in the account menu.

## Admin access

The account whose email equals `ADMIN_EMAIL` is the admin. Sign-up does not verify email addresses, so **register the account first, then set `ADMIN_EMAIL`**. Otherwise someone else could claim the address. The demo accounts in `src/seed.js` can never be admin.

## Go live

Follow this order.

1. Register your admin account on the live site.
2. Update the live database. This must happen **before** deploying, or the site shows errors:
   `npx wrangler d1 migrations apply cakesell-db --remote`
3. Deploy: `npx wrangler deploy`
4. Set the admin email: `npx wrangler secret put ADMIN_EMAIL`

`DEMO_PAYMENTS` in `wrangler.jsonc` simulates FPX and card payments. Set it to `off` before taking real orders.

## Tests

- Rules: `node --test`
- End to end: `node scripts/smoke.mjs`. It needs `wrangler dev` on port 8787 with `ADMIN_EMAIL=owner@example.test`. It creates test accounts, a shop and orders, so use a throwaway database: add `--persist-to <new folder>` to both the migration and `wrangler dev` commands.

## Use of AI

I used Claude Code (an AI coding assistant by Anthropic) in this project. It helped to:

- plan and write the admin panel for banners and vouchers (planning notes are in `docs/`)
- restructure the code to make it easier to read, and test that the app behaved the same afterwards

Commits that Claude helped with are marked `Co-Authored-By: Claude`.
