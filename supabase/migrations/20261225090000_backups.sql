-- One row per day: which backup was made and how it went.
create table public.backups (
  day date primary key,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  attempts integer not null default 1,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  file text,
  size_bytes bigint,
  error text
);
alter table public.backups enable row level security;
revoke all on public.backups from anon, authenticated;
grant select, insert, update on public.backups to opentrust_app;
create policy app_access on public.backups to opentrust_app using (true) with check (true);

-- Makes the backups: it reads every table of the app, future ones included, and writes nothing.
create role opentrust_backup login bypassrls;
alter role opentrust_backup set default_transaction_read_only = on;
create schema if not exists supabase_migrations;
grant usage on schema public, supabase_migrations to opentrust_backup;
grant select on all tables in schema public, supabase_migrations to opentrust_backup;
grant select on all sequences in schema public to opentrust_backup;
alter default privileges in schema public grant select on tables to opentrust_backup;
alter default privileges in schema public grant select on sequences to opentrust_backup;
