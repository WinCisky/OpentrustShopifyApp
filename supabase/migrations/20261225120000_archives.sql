-- What was moved to Amazon Glacier and removed from here. A row is written together with the removal, or not at all.
create table public.archives (
  kind text not null check (kind in ('month', 'year')),
  period text not null, -- 2026-12 or 2022
  file text not null,
  row_count integer not null,
  size_bytes bigint not null,
  archived_at timestamptz not null default now(),
  primary key (kind, period)
);
-- Privacy requests to carry out in the archive too, by hand: scripts/redact-archive.mjs.
-- Once done, only the store and the dates remain.
create table public.archive_redactions (
  id bigint generated always as identity primary key,
  shop text not null,
  whole_store boolean not null default false,
  email text,
  customer_id bigint,
  order_ids bigint[],
  requested_at timestamptz not null default now(),
  done_at timestamptz
);
alter table public.archives enable row level security;
alter table public.archive_redactions enable row level security;
revoke all on public.archives, public.archive_redactions from anon, authenticated;
grant select, insert on public.archives, public.archive_redactions to opentrust_app;
create policy app_access on public.archives to opentrust_app using (true) with check (true);
create policy app_access on public.archive_redactions to opentrust_app using (true) with check (true);

-- The app cannot delete anything by itself. These two functions remove only old data, and only exactly as many rows
-- as were archived. The conditions are the same as in app/models/archives.server.ts.

-- A month of messages, once it has been over for a week. Privacy requests and messages that failed stay.
create function public.delete_archived_messages(p_month date, p_archived integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  if p_month <> date_trunc('month', p_month)::date or p_month + interval '1 month 7 days' > now() at time zone 'utc' then
    raise exception 'the month of % has not been over for a week', p_month;
  end if;
  delete from public.webhook_events
    where received_at >= p_month::timestamp at time zone 'utc'
      and received_at < (p_month + interval '1 month') at time zone 'utc'
      and topic in ('orders/paid', 'app/uninstalled') and processed_at is not null;
  get diagnostics removed = row_count;
  if removed <> p_archived then
    raise exception '% messages of % archived but % to delete: nothing was deleted', p_archived, p_month, removed;
  end if;
end $$;

-- A year of orders, once they are all more than 3 years old. Orders with a review stay: the review needs them.
create function public.delete_archived_orders(p_year integer, p_archived integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  if p_year > extract(year from now() at time zone 'utc') - 4 then
    raise exception 'orders of % are not all more than 3 years old', p_year;
  end if;
  delete from public.orders o
    where o.created_at >= make_timestamptz(p_year, 1, 1, 0, 0, 0, 'UTC')
      and o.created_at < make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'UTC')
      and not exists (select 1 from public.reviews r where r.order_id = o.id);
  get diagnostics removed = row_count;
  if removed <> p_archived then
    raise exception '% orders of % archived but % to delete: nothing was deleted', p_archived, p_year, removed;
  end if;
end $$;
revoke all on function public.delete_archived_messages(date, integer), public.delete_archived_orders(integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_archived_messages(date, integer), public.delete_archived_orders(integer, integer)
  to opentrust_app;
