-- Additive only: every new column is optional, so the current app keeps working.

-- Stores: when the app was installed and removed.
alter table public.stores
  add column installed_at timestamptz,
  add column uninstalled_at timestamptz;

create table public.store_events (
  id bigint generated always as identity primary key,
  shop text not null,
  event text not null check (event in ('installed', 'uninstalled')),
  occurred_at timestamptz not null default now(),
  source text not null default 'app',
  unique (shop, event, occurred_at)
);

-- Orders: details. Orders without an email (e.g. point of sale) are saved too.
alter table public.orders
  alter column email drop not null,
  add column shopify_order_id bigint,
  add column order_name text,
  add column processed_at timestamptz,
  add column currency text,
  add column total_price numeric(14, 2),
  add column subtotal_price numeric(14, 2),
  add column total_discounts numeric(14, 2),
  add column total_tax numeric(14, 2),
  add column total_shipping numeric(14, 2),
  add column financial_status text,
  add column source_name text,
  add column discount_codes text[],
  add column customer_id bigint,
  add column country_code text,
  add column accepts_marketing boolean,
  add column is_test boolean;

create unique index orders_shop_shopify_order_id_key on public.orders (shop, shopify_order_id);
create index orders_shop_created_at_idx on public.orders (shop, created_at desc);

create table public.order_items (
  order_id uuid not null references public.orders (id) on delete cascade,
  line_item_id bigint not null,
  product_id bigint,
  variant_id bigint,
  sku text,
  title text,
  variant_title text,
  vendor text,
  quantity integer,
  price numeric(14, 2),
  primary key (order_id, line_item_id)
);

-- Everything Shopify sends, as received. For debugging the first release:
-- the second release will stop saving full payloads and empty this column.
create table public.webhook_events (
  id bigint generated always as identity primary key,
  webhook_id text not null unique,
  shop text not null,
  topic text not null,
  api_version text,
  payload jsonb,
  attempts integer not null default 1,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text,
  error text
);
create index webhook_events_shop_received_at_idx on public.webhook_events (shop, received_at desc);
create index webhook_events_failed_idx on public.webhook_events (received_at) where processed_at is null;

create table public.shopify_sessions (
  id text primary key,
  shop text not null,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index shopify_sessions_shop_idx on public.shopify_sessions (shop);

-- Best guess for stores installed before we recorded it: the first order.
insert into public.store_events (shop, event, occurred_at, source)
  select shop, 'installed', min(created_at), 'estimate'
  from public.orders where shop is not null group by shop;
update public.stores s set installed_at = e.occurred_at
  from public.store_events e where e.shop = s.shop and e.event = 'installed';

create view public.store_status with (security_invoker = on) as
  select s.shop,
    coalesce(s.shown_name, s.name) as name,
    s.email,
    s.installed_at,
    s.uninstalled_at,
    s.uninstalled_at is null as installed,
    o.last_order_at,
    coalesce(o.orders_30d, 0) as orders_30d,
    coalesce(o.orders_total, 0) as orders_total
  from public.stores s
  left join (
    select shop, max(created_at) as last_order_at, count(*) as orders_total,
      count(*) filter (where created_at > now() - interval '30 days') as orders_30d
    from public.orders group by shop
  ) o on o.shop = s.shop;

-- Supabase grants new tables to the public roles by default: remove it.
alter table public.store_events enable row level security;
alter table public.order_items enable row level security;
alter table public.webhook_events enable row level security;
alter table public.shopify_sessions enable row level security;
revoke all on public.store_events, public.order_items, public.webhook_events,
  public.shopify_sessions, public.store_status from anon, authenticated;

-- Dedicated role for the app: it cannot delete orders, stores or reviews.
-- The password is set at release time, outside the repository.
create role opentrust_app login noinherit;
grant usage on schema public, extensions to opentrust_app;
grant select, insert, update on public.stores, public.orders, public.order_items,
  public.reviews, public.store_events, public.webhook_events to opentrust_app;
grant select on public.store_status to opentrust_app;
grant select, insert, update, delete on public.shopify_sessions to opentrust_app;
create policy app_access on public.stores to opentrust_app using (true) with check (true);
create policy app_access on public.orders to opentrust_app using (true) with check (true);
create policy app_access on public.order_items to opentrust_app using (true) with check (true);
create policy app_access on public.reviews to opentrust_app using (true) with check (true);
create policy app_access on public.store_events to opentrust_app using (true) with check (true);
create policy app_access on public.webhook_events to opentrust_app using (true) with check (true);
create policy app_access on public.shopify_sessions to opentrust_app using (true) with check (true);
