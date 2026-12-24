import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import type { Db } from "../app/db.server";

export const SHOP = "demo.myshopify.com";
export const SECRET = "test-secret";
const MIGRATIONS = new URL("../supabase/migrations/", import.meta.url);

type Queryable = Pick<PGlite, "query">;
const wrap = (client: Queryable, tx: Db["tx"]): Db => ({
  query: (text, params) => client.query(text, params as never) as never,
  tx,
});

const REWRITE = "20261224000000_orders_stores_events.sql";

/** Runs every migration on an empty database. `beforeRewrite` adds data as if the old app had saved it. */
export async function createTestDb(beforeRewrite?: (admin: PGlite) => Promise<unknown>) {
  const admin = new PGlite({ extensions: { uuid_ossp } });
  await admin.exec("create role anon; create role authenticated; create role service_role;");
  const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    if (file === REWRITE) await beforeRewrite?.(admin);
    await admin.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  const db: Db = wrap(admin, (fn) =>
    admin.transaction(async (client) => {
      const inner: Db = wrap(client as unknown as Queryable, (nested) => nested(inner));
      return fn(inner);
    }) as never,
  );
  return { admin, db };
}

export const asApp = (admin: PGlite) => admin.exec("set role opentrust_app");
export const asAdmin = (admin: PGlite) => admin.exec("reset role");

let counter = 0;
export function webhookRequest(topic: string, payload: unknown, options: { id?: string; secret?: string; at?: string } = {}) {
  const body = JSON.stringify(payload);
  return new Request("https://app.test/api/webhooks", {
    method: "POST",
    body,
    headers: {
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": SHOP,
      "x-shopify-webhook-id": options.id ?? `webhook-${++counter}`,
      "x-shopify-api-version": "2026-10",
      "x-shopify-triggered-at": options.at ?? new Date().toISOString(),
      "x-shopify-hmac-sha256": createHmac("sha256", options.secret ?? SECRET).update(body).digest("base64"),
    },
  });
}

export const order = (overrides: Record<string, unknown> = {}) => ({
  id: 5001,
  name: "#1001",
  email: "Anna@Example.com",
  customer_locale: "it-IT",
  processed_at: "2026-12-20T10:00:00Z",
  currency: "EUR",
  total_price: "59.90",
  subtotal_price: "54.90",
  total_discounts: "5.00",
  total_tax: "9.90",
  total_shipping_price_set: { shop_money: { amount: "5.00", currency_code: "EUR" } },
  financial_status: "paid",
  source_name: "web",
  discount_codes: [{ code: "WELCOME", amount: "5.00", type: "fixed_amount" }],
  customer: { id: 77, email: "anna@example.com", first_name: "Anna" },
  billing_address: { first_name: "Anna", country_code: "IT" },
  buyer_accepts_marketing: false,
  test: false,
  line_items: [
    { id: 1, product_id: 10, variant_id: 100, sku: "A-1", title: "T-shirt", variant_title: "M", vendor: "Demo", quantity: 2, price: "27.45" },
    { id: 2, product_id: null, variant_id: null, sku: "", title: "Gift wrap", quantity: 1, price: "0.00" },
  ],
  ...overrides,
});
