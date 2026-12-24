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

## Release

1. New migrations, in small steps, then `fly deploy --strategy bluegreen`, then check that orders arrive in `webhook_events`.
2. `shopify app deploy --no-release`, then `shopify app release --version=<name>`. Before confirming, `reviews-listings` must not be listed as new or removed: the block would disappear from merchants' themes.

To go back: `fly releases --image`, then `fly deploy --image <previous image> --strategy bluegreen`, and `shopify app release --version=<previous version>`.
