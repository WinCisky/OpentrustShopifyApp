import type { Db } from "../db.server";
import { looksLikeLink } from "./emails.server";

export interface StoreSettings {
  shown_name: string;
  shown_email: string;
  shown_shop: string;
  review_delay_days: number;
}

/** Safe to call more than once: only a new install, or a reinstall, changes the date. */
export async function recordInstall(
  db: Db,
  shop: string,
  info: { name?: string | null; email?: string | null },
  at = new Date(),
) {
  await db.tx(async (tx) => {
    await tx.query("insert into stores (shop) values ($1) on conflict (shop) do nothing", [shop]);
    const { rows } = await tx.query<{ is_new: boolean }>(
      `select installed_at is null or uninstalled_at is not null as is_new
       from stores where shop = $1 for update`,
      [shop],
    );
    await tx.query(
      `update stores set name = coalesce($2, name), email = coalesce($3, email) where shop = $1`,
      [shop, info.name ?? null, info.email ?? null],
    );
    if (!rows[0].is_new) return;
    await tx.query("update stores set installed_at = $2, uninstalled_at = null where shop = $1", [shop, at]);
    await addEvent(tx, shop, "installed", at);
  });
}

/** Returns false when the message is older than the current install, i.e. it arrived late. */
export async function recordUninstall(db: Db, shop: string, at: Date) {
  await db.query("insert into stores (shop) values ($1) on conflict (shop) do nothing", [shop]);
  // Shopify can send the same uninstall twice, a moment apart: only the first one counts.
  const { rows } = await db.query<{ is_new: boolean }>(
    `update stores s set uninstalled_at = coalesce(old.uninstalled_at, $2)
     from (select shop, uninstalled_at from stores where shop = $1 for update) old
     where s.shop = old.shop and (s.installed_at is null or s.installed_at <= $2)
     returning old.uninstalled_at is null as is_new`,
    [shop, at],
  );
  if (!rows.length) return false;
  if (rows[0].is_new) await addEvent(db, shop, "uninstalled", at);
  await db.query("delete from shopify_sessions where shop = $1", [shop]);
  return true;
}

function addEvent(db: Db, shop: string, event: "installed" | "uninstalled", at: Date) {
  return db.query(
    "insert into store_events (shop, event, occurred_at) values ($1, $2, $3) on conflict do nothing",
    [shop, event, at],
  );
}

export async function getStorePage(db: Db, shop: string) {
  const { rows } = await db.query<StoreSettings & { orders_30d: number; reviews: number }>(
    `select coalesce(shown_name, name, '') as shown_name,
       coalesce(shown_email, email, '') as shown_email,
       coalesce(shown_shop, shop) as shown_shop,
       review_delay_days,
       (select count(*)::int from orders o
         where o.shop = s.shop and o.created_at > now() - interval '30 days') as orders_30d,
       (select count(*)::int from reviews r join orders o on o.id = r.order_id
         where o.shop = s.shop) as reviews
     from stores s where shop = $1`,
    [shop],
  );
  return rows[0] ?? { shown_name: "", shown_email: "", shown_shop: shop, review_delay_days: 7, orders_30d: 0, reviews: 0 };
}

export function parseSettings(form: FormData) {
  const text = (key: string) => String(form.get(key) ?? "").trim();
  const settings: StoreSettings = {
    shown_name: text("shown_name"),
    shown_email: text("shown_email"),
    shown_shop: text("shown_shop").replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase(),
    review_delay_days: /^\d{1,2}$/.test(text("review_delay_days")) ? Number(text("review_delay_days")) : 0,
  };
  const errors: Partial<Record<keyof StoreSettings, string>> = {};
  if (!settings.shown_name || settings.shown_name.length > 60 || /[<>]/.test(settings.shown_name) || looksLikeLink(settings.shown_name))
    errors.shown_name = "Enter a name of up to 60 characters, without links, < or >";
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(settings.shown_email))
    errors.shown_email = "Enter a valid email address";
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(settings.shown_shop))
    errors.shown_shop = "Enter a valid domain, for example myshop.com";
  if (settings.review_delay_days < 3 || settings.review_delay_days > 90)
    errors.review_delay_days = "Enter a whole number of days from 3 to 90";
  return { settings, errors, valid: Object.keys(errors).length === 0 };
}

export async function saveSettings(db: Db, shop: string, settings: StoreSettings) {
  await db.query(
    `insert into stores (shop, shown_name, shown_email, shown_shop, review_delay_days) values ($1, $2, $3, $4, $5)
     on conflict (shop) do update set shown_name = excluded.shown_name, shown_email = excluded.shown_email,
       shown_shop = excluded.shown_shop, review_delay_days = excluded.review_delay_days`,
    [shop, settings.shown_name, settings.shown_email, settings.shown_shop, settings.review_delay_days],
  );
}
