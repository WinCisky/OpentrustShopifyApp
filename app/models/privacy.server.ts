import type { Db } from "../db.server";

export const REDACTED_EMAIL = "redacted@opentrust.it";
const REDACTED_NAME = "Anonymous";

interface CustomerRequest {
  customer?: { id?: number; email?: string };
  orders_to_redact?: number[];
}

/** Removes one customer's personal data and keeps orders and reviews, now anonymous. The archive is done by hand: scripts/redact-archive.mjs. */
export async function redactCustomer(db: Db, shop: string, payload: CustomerRequest) {
  const params = [
    shop,
    payload.customer?.email?.toLowerCase() ?? null,
    payload.customer?.id ?? null,
    payload.orders_to_redact ?? [],
  ];
  const match = `o.shop = $1 and (lower(o.email) = $2::text or o.customer_id = $3::bigint
    or o.shopify_order_id = any($4::bigint[]))`;

  await db.query(
    `update reviews r set name = '${REDACTED_NAME}' from orders o where o.id = r.order_id and ${match}`,
    params,
  );
  await db.query(
    `update webhook_events e set payload = null
     where e.shop = $1 and e.payload is not null and (
       lower(e.payload->>'email') = $2::text
       or lower(e.payload->'customer'->>'email') = $2::text
       or e.payload->'customer'->>'id' = ($3::bigint)::text
       or (e.topic like 'orders/%' and e.payload->>'id' = any($4::bigint[]::text[])))`,
    params,
  );
  await db.query(
    "insert into archive_redactions (shop, email, customer_id, order_ids) values ($1, $2, $3::bigint, $4::bigint[])",
    params,
  );
  // "sent" keeps the order out of any future mailing.
  await db.query(
    `update orders o set email = '${REDACTED_EMAIL}', name = '', customer_id = null, sent = true where ${match}`,
    params,
  );
}

/** Sent by Shopify 48 hours after an uninstall. Keeps the store row, for its install dates. */
export async function redactShop(db: Db, shop: string) {
  const { rows } = await db.query(
    "select 1 from stores where shop = $1 and uninstalled_at is null and installed_at > now() - interval '48 hours'",
    [shop],
  );
  if (rows.length) return "skipped: reinstalled";

  await db.query(
    `update reviews r set name = '${REDACTED_NAME}' from orders o where o.id = r.order_id and o.shop = $1`,
    [shop],
  );
  await db.query(
    `update orders set email = '${REDACTED_EMAIL}', name = '', customer_id = null, sent = true
     where shop = $1 and email is distinct from '${REDACTED_EMAIL}'`,
    [shop],
  );
  await db.query("update webhook_events set payload = null where shop = $1 and payload is not null", [shop]);
  await db.query("insert into archive_redactions (shop, whole_store) values ($1, true)", [shop]);
  await db.query(
    "update stores set name = null, email = null, shown_name = null, shown_email = null where shop = $1",
    [shop],
  );
  await db.query("delete from shopify_sessions where shop = $1", [shop]);
  return "redacted";
}
