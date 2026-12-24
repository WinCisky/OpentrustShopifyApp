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
npm run build && npm run check:build   # settings, emails, reviews and unsubscribe on the built app
```

## Rules

- The only Shopify permission is `read_orders`. Adding one makes every merchant approve the app again.
- The app must run in `fra`: Shopify only accepts requests from the static IP allocated there.
- Production migrations only add. The app's database user cannot delete orders, stores or reviews.
- `webhook_events` is a temporary log of incoming webhooks. Nothing else in the app reads its `payload`.

## Backups

Once a day, after 3:00 UTC, the app copies the database to a private S3 bucket (`app/backup.server.ts`), which deletes each copy after 7 days. The table `backups` says how each one went. The copy leaves out the content of `webhook_events` and what belongs to Supabase itself, such as its login users.

The app's key can only add copies: to read them, sign in to AWS as the owner. To restore into a new Supabase project:

1. Set `EMAILS = "off"` and release: emails sent after the copy was made would be sent again.
2. `aws s3 ls s3://<bucket>/daily/`, then `aws s3 cp s3://<bucket>/daily/<file> copy.dump`
3. `scripts/restore-backup.sh copy.dump "<address of the new database>"`. Do not use `pg_restore` alone: a new Supabase project would make the customers' data public. At the end it lists what the public can read: only `reviews`, `shop_names` and `shop_reviews`.
4. Give `opentrust_app` and `opentrust_backup` a new password, and put the new addresses in the Fly secrets `DATABASE_URL` and `BACKUP_DATABASE_URL`.
5. Put the new project's address and public key in the site and in the theme block.

## Release

1. New migrations, in small steps, then `fly deploy --strategy bluegreen`, then check that orders arrive in `webhook_events`.
2. `shopify app deploy --no-release`, then `shopify app release --version=<name>`. Before confirming, `reviews-listings` must not be listed as new or removed: the block would disappear from merchants' themes.

To go back: `fly releases --image`, then `fly deploy --image <previous image> --strategy bluegreen`, and `shopify app release --version=<previous version>`.
