-- Days to wait after an order before asking for a review. Each store chooses its own.
alter table public.stores add column review_delay_days smallint not null default 7
  constraint stores_review_delay_days_check check (review_delay_days between 3 and 90);

-- One row per order whose email was picked up: the primary key is what prevents a second email.
create table public.review_emails (
  order_id uuid primary key references public.orders (id) on delete cascade,
  token uuid not null unique default gen_random_uuid(), -- for the unsubscribe link
  status text not null default 'sending' check (status in ('sending', 'sent', 'waiting', 'failed')),
  attempts integer not null default 1,
  next_attempt_at timestamptz,
  sent_at timestamptz,
  message_id text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index review_emails_sent_at_idx on public.review_emails (sent_at) where sent_at is not null;

-- Only orders saved by the new app: the old backlog is never emailed.
create index orders_to_email_idx on public.orders (created_at)
  where not sent and shopify_order_id is not null and email is not null;
-- To find the other orders of the same person: nobody is asked too often.
create index orders_customer_idx on public.orders (shop, lower(trim(email)))
  where shopify_order_id is not null and email is not null;

alter table public.review_emails enable row level security;
revoke all on public.review_emails from anon, authenticated;
grant select, insert, update on public.review_emails to opentrust_app;
create policy app_access on public.review_emails to opentrust_app using (true) with check (true);

-- Customers who unsubscribed, as hashes. RLS already hid them from the public key: now it has no access at all.
revoke all on public.redacted from anon, authenticated;
grant select, insert on public.redacted to opentrust_app;
create policy app_access on public.redacted to opentrust_app using (true) with check (true);
