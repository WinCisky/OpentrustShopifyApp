-- The emails also cover the orders saved by the old app, from November 2026 on. These two indexes
-- replace the ones that covered only the new orders.
create index orders_due_idx on public.orders (created_at)
  where not sent and email is not null and created_at >= '2026-11-01 00:00:00+00';
create index orders_person_idx on public.orders (shop, lower(trim(email)))
  where email is not null and created_at >= '2026-11-01 00:00:00+00';
drop index public.orders_to_email_idx;
drop index public.orders_customer_idx;
