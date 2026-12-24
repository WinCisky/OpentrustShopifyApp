#!/bin/sh
# Restores a backup into a new, empty Supabase project. It never touches a database that already has orders.
# Needs psql and pg_restore, version 17 or newer.
# usage: scripts/restore-backup.sh copy.dump "postgres://postgres.<project>:<password>@<host>:5432/postgres"
set -eu
copy=$1
database=$2
list=$(mktemp)
trap 'rm -f "$list"' EXIT

if [ "$(psql "$database" -qAtc "select to_regclass('public.orders') is null")" != "t" ]; then
  echo "This database already has the orders table: nothing was changed." >&2
  exit 1
fi

psql "$database" -q -v ON_ERROR_STOP=1 --single-transaction <<'SQL'
do $$ begin
  if to_regrole('opentrust_app') is null then create role opentrust_app login noinherit; end if;
  if to_regrole('opentrust_backup') is null then create role opentrust_backup login bypassrls; end if;
end $$;
alter role opentrust_backup set default_transaction_read_only = on;
-- A new Supabase project gives the public key access to every new table, customers' data included.
-- The backup brings its own permissions, so these must go first.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
SQL

# Left out: what a new project already has, and rules that belong to Supabase itself.
pg_restore --list "$copy" | grep -vE ' SCHEMA - public | COMMENT - SCHEMA public | DEFAULT ACL .* supabase_admin$' > "$list"
pg_restore --dbname="$database" --no-owner --exit-on-error --single-transaction --use-list="$list" "$copy"

echo "Restored. With the public key anyone can read rows from:"
psql "$database" -q -v ON_ERROR_STOP=1 <<'SQL' 2>&1 | sed 's/^NOTICE: //'
set role anon;
do $$ declare name text; found boolean; begin
  for name in select relname from pg_class where relnamespace = 'public'::regnamespace
    and relkind in ('r', 'v', 'm', 'p') and has_table_privilege(oid, 'select') order by 1
  loop
    execute format('select exists (select 1 from public.%I)', name) into found;
    if found then raise notice '%', name; end if;
  end loop;
end $$;
SQL
