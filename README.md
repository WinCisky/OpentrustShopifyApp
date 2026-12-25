# Opentrust

Shopify app that saves paid orders, so customers can be asked for a review, and shows the reviews on the store.

- `app/`: the app (React Router, Shopify's official template), hosted on Fly.io
- `extensions/reviews-listings/`: the theme block with the reviews
- `supabase/migrations/`: the database, on Supabase

## Development

```
npm install
npm run dev:db   # local database, in its own terminal
npm run dev      # choose the development app, never the production one
npm test
npm run typecheck
npm run build && npm run check:build   # settings, emails, reviews, hiding them and unsubscribe on the built app
```

## Rules

- The only Shopify permission is `read_orders`. Adding one makes every merchant approve the app again.
- The app must run in `fra`: Shopify only accepts requests from the static IP allocated there.
- Production migrations only add. The app's database user cannot delete orders, stores or reviews, except what it has just archived (see Archive). Of a review it can change only `name` and `hidden_at`.
- Merchants can hide a review from the app's page and show it again (`reviews.hidden_at`). A hidden review stays in the database and in the average, but not in `shop_reviews`, which is what the theme block and opentrust.it read.
- Shopify no longer sends customers' names, because the app has no access to that field. `shop_reviews` shows the first letters of the email in their place: the whole address must never leave the server.
- The theme block takes fonts and colors from the theme. Its texts are in `extensions/reviews-listings/locales/`: the `.schema.json` files are for the theme editor, the others for the store.
- The app's page is in English and in Italian: every text is in `app/texts.ts`. Shopify writes the merchant's language in the address, as `locale`.
- `webhook_events` is a log of incoming webhooks, emptied every month (see Archive). Nothing else in the app reads its `payload`.

## Backups

Once a day, after 3:00 UTC, the app copies the database to a private S3 bucket (`app/backup.server.ts`), which deletes each copy after 7 days. The table `backups` says how each one went. The copy leaves out the content of `webhook_events` and what belongs to Supabase itself, such as its login users.

The app's key can only add copies, and read back the archive: for anything else, sign in to AWS as the owner. To restore into a new Supabase project:

1. Set `EMAILS = "off"` and release: emails sent after the copy was made would be sent again.
2. `aws s3 ls s3://<bucket>/daily/`, then `aws s3 cp s3://<bucket>/daily/<file> copy.dump`
3. `scripts/restore-backup.sh copy.dump "<address of the new database>"`. Do not use `pg_restore` alone: a new Supabase project would make the customers' data public. At the end it lists what the public can read: only `shop_names` and `shop_reviews`.
4. Give `opentrust_app` and `opentrust_backup` a new password, and put the new addresses in the Fly secrets `DATABASE_URL` and `BACKUP_DATABASE_URL`.
5. Put the new project's address and public key in the site and in the theme block.

## Archive

Right after a good backup, the app moves old data, all of it, to a second private bucket on S3 Glacier Instant Retrieval and removes it from the database (`app/models/archives.server.ts`):

- `months/2026-12.jsonl.gz`: the messages from Shopify, a week after the end of the month. Privacy requests and messages that failed stay in the database.
- `years/2022.jsonl.gz`: one file with the orders of the year, their items, reviews and emails, and that year's installs and unsubscribed people, once the orders are all more than 3 years old. Only orders without a review leave the database: a review needs its order.

Each file is read back and compared before anything is deleted, and the database deletes exactly as many rows as were archived, or none. The table `archives` lists the files. They are compressed, with one JSON object per line: `{"table": "orders", "row": {...}}`.

The files hold customers' personal data. When Shopify sends a privacy request, the app cleans the database and adds it to `archive_redactions`. The archive is cleaned by hand, within 30 days of the request:

```
supabase login && aws login
node scripts/redact-archive.mjs <supabase project> <archive bucket>           # shows what would change
node scripts/redact-archive.mjs <supabase project> <archive bucket> --apply   # does it
```

A customer who asks a store for their data (`customers/data_request`) may be in the archive too: search the files for the email address.

## Release

1. New migrations, in small steps, then `fly deploy --strategy bluegreen`, then check that orders arrive in `webhook_events`.
2. `shopify app deploy --no-release`, then `shopify app release --version=<name>`. Before confirming, `reviews-listings` must not be listed as new or removed: the block would disappear from merchants' themes.

To go back: `fly releases --image`, then `fly deploy --image <previous image> --strategy bluegreen`, and `shopify app release --version=<previous version>`.
