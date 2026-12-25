-- Security review of 25 December 2026. Only permissions change: no data is touched.

-- The public key needs only the two views behind the website and the theme block (shop_names, shop_reviews).
-- The reviews table also showed the order id, which is what opens a review link.
revoke all on public.reviews, public.orders, public.stores from anon, authenticated;

-- The old app used Supabase's service_role key, which ignores row security. Nothing uses it any more:
-- without these rights, a lost copy of that key opens nothing.
revoke all on all tables in schema public from service_role;
revoke all on all sequences in schema public from anon, authenticated, service_role;
do $$ begin -- left by the old app, only in production
  if to_regprocedure('public.gdpr_change_name_in_reviews(text, text)') is not null then
    revoke all on function public.gdpr_change_name_in_reviews(text, text) from public, anon, authenticated, service_role;
  end if;
end $$;

-- Whatever is added later starts closed, instead of open to the public key.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
