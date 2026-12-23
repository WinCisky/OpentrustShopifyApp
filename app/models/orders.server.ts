import type { Db } from "../db.server";

// Payloads come from Shopify and any field can be missing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Payload = Record<string, any>;

const amount = (value: unknown) =>
  value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : String(value);

export function mapOrder(p: Payload) {
  return {
    shopify_order_id: p.id,
    email: p.email || p.contact_email || p.customer?.email || null,
    customer_locale: String(p.customer_locale || "en").slice(0, 2).toLowerCase(),
    name: p.billing_address?.first_name || p.billing_address?.last_name || p.customer?.first_name || "",
    order_name: p.name ?? null,
    processed_at: p.processed_at ?? null,
    currency: p.currency ?? null,
    total_price: amount(p.total_price),
    subtotal_price: amount(p.subtotal_price),
    total_discounts: amount(p.total_discounts),
    total_tax: amount(p.total_tax),
    total_shipping: amount(p.total_shipping_price_set?.shop_money?.amount),
    financial_status: p.financial_status ?? null,
    source_name: p.source_name ?? null,
    discount_codes: (p.discount_codes ?? []).map((d: Payload) => d.code).filter(Boolean),
    customer_id: p.customer?.id ?? null,
    country_code: p.shipping_address?.country_code ?? p.billing_address?.country_code ?? null,
    accepts_marketing: p.buyer_accepts_marketing ?? null,
    is_test: p.test ?? null,
  };
}

export function mapItems(p: Payload) {
  return (p.line_items ?? [])
    .filter((item: Payload) => item.id)
    .map((item: Payload) => ({
      line_item_id: item.id,
      product_id: item.product_id ?? null,
      variant_id: item.variant_id ?? null,
      sku: item.sku || null,
      title: item.title ?? null,
      variant_title: item.variant_title ?? null,
      vendor: item.vendor ?? null,
      quantity: item.quantity ?? null,
      price: amount(item.price),
    }));
}

/** The same order can arrive more than once: Shopify retries, and old and new subscriptions overlap. */
export async function saveOrder(db: Db, shop: string, payload: Payload) {
  if (!payload.id) throw new Error("Order without an id");
  const order = mapOrder(payload);
  const columns = Object.keys(order);

  await db.query("insert into stores (shop) values ($1) on conflict (shop) do nothing", [shop]);
  const { rows } = await db.query<{ id: string }>(
    `insert into orders (shop, ${columns.join(", ")})
     values ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")})
     on conflict (shop, shopify_order_id) do nothing returning id`,
    [shop, ...Object.values(order)],
  );
  if (!rows.length) return "already saved";

  await db.query(
    `insert into order_items (order_id, line_item_id, product_id, variant_id, sku, title, variant_title, vendor, quantity, price)
     select $1, i.* from jsonb_to_recordset($2::jsonb) as i(line_item_id bigint, product_id bigint, variant_id bigint,
       sku text, title text, variant_title text, vendor text, quantity int, price numeric)
     on conflict do nothing`,
    [rows[0].id, JSON.stringify(mapItems(payload))],
  );
  return "saved";
}
