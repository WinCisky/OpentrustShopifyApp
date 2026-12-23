-- The public key is read-only, and only on what the website and the theme block show.
revoke all on public.order_names, public.user_reviews from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon, authenticated;
