-- A store can hide a review from its Shopify admin, and show it again: empty means visible.
alter table public.reviews add column hidden_at timestamptz;

-- The website and the theme block read only this view: a review hidden here is hidden everywhere.
-- Since 2024 Shopify no longer sends customers' names: in their place, the first letters of the email.
-- The same rule is in maskEmail (app/models/reviews.server.ts). The whole address never leaves the database.
-- Average and total count every review, hidden ones too: hiding bad reviews must not raise the score.
create or replace view public.shop_reviews as
  select name, description, score, shop, created_at, average, total
  from (
    select
      case
        when trim(r.name) <> '' then r.name
        when coalesce(o.email, '') in ('', 'redacted@opentrust.it') then 'Anonymous'
        else left(split_part(o.email, '@', 1), case when length(split_part(o.email, '@', 1)) > 3 then 3 else 1 end) || '•••'
      end as name,
      r.description, r.score, o.shop, r.created_at, r.hidden_at,
      round(avg(r.score) over store, 1) as average,
      count(*) over store as total
    from public.reviews r left join public.orders o on o.id = r.order_id
    window store as (partition by o.shop)
  ) every_review
  where hidden_at is null;

-- Of a saved review the app can change only the name, for privacy, and this: not even a bug can alter its text or score.
revoke update on public.reviews from opentrust_app;
grant update (name, hidden_at) on public.reviews to opentrust_app;
