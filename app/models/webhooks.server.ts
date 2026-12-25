import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db } from "../db.server";
import { saveOrder } from "./orders.server";
import { redactCustomer, redactShop } from "./privacy.server";
import { recordUninstall } from "./stores.server";

export interface Webhook {
  id: string;
  topic: string;
  shop: string;
  apiVersion: string | null;
  triggeredAt: Date;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any;
}

/**
 * Checks the signature here rather than with the Shopify library, which also refreshes the
 * store's token on every webhook: a problem there would stop orders from being saved.
 */
export function parseWebhook(headers: Headers, body: Buffer, secret: string): Webhook | null {
  const expected = createHmac("sha256", secret).update(body).digest();
  const received = Buffer.from(headers.get("x-shopify-hmac-sha256") ?? "", "base64");
  if (!secret || received.length !== expected.length || !timingSafeEqual(received, expected)) return null;

  const id = headers.get("x-shopify-webhook-id");
  const topic = headers.get("x-shopify-topic");
  const shop = headers.get("x-shopify-shop-domain");
  if (!id || !topic || !shop) return null;

  let payload;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (signedShop(topic, payload, shop) !== shop) {
    console.error(`[webhook] refused: signed, but the ${topic} message is not about ${shop}`);
    return null;
  }

  const triggeredAt = new Date(headers.get("x-shopify-triggered-at") ?? Date.now());
  return {
    id,
    topic,
    shop,
    apiVersion: headers.get("x-shopify-api-version"),
    triggeredAt: Number.isNaN(triggeredAt.getTime()) ? new Date() : triggeredAt,
    payload,
  };
}

/**
 * The signature covers the body, not the headers. What can close a store or erase its data must name the store
 * in the body too, so that a signed message can never be reused against another store or as another topic.
 */
function signedShop(topic: string, payload: Record<string, unknown>, shop: string) {
  if (topic === "app/uninstalled") return payload.myshopify_domain;
  if (["customers/data_request", "customers/redact", "shop/redact"].includes(topic)) return payload.shop_domain;
  return shop;
}

/** Throws when something could not be saved: the 500 that follows makes Shopify try again. */
export async function handleWebhook(db: Db, hook: Webhook): Promise<string> {
  const { rows } = await db.query<{ id: string; processed_at: Date | null }>(
    `insert into webhook_events (webhook_id, shop, topic, api_version, payload)
     values ($1, $2, $3, $4, $5::jsonb)
     on conflict (webhook_id) do update set attempts = webhook_events.attempts + 1
     returning id, processed_at`,
    [hook.id, hook.shop, hook.topic, hook.apiVersion, JSON.stringify(hook.payload)],
  );
  if (rows[0].processed_at) return "duplicate";

  try {
    const outcome = await db.tx((tx) => dispatch(tx, hook));
    await db.query(
      "update webhook_events set processed_at = now(), outcome = $2, error = null where id = $1",
      [rows[0].id, outcome],
    );
    return outcome;
  } catch (error) {
    await db
      .query("update webhook_events set error = $2 where id = $1", [rows[0].id, String(error)])
      .catch(() => {});
    throw error;
  }
}

async function dispatch(db: Db, hook: Webhook): Promise<string> {
  switch (hook.topic) {
    case "orders/paid":
      return saveOrder(db, hook.shop, hook.payload);
    case "app/uninstalled":
      return (await recordUninstall(db, hook.shop, hook.triggeredAt)) ? "uninstalled" : "skipped: reinstalled";
    case "customers/data_request":
      // Answered by hand within 30 days: the request is kept in webhook_events.
      console.warn(`[privacy] data request from ${hook.shop}, webhook ${hook.id}`);
      return "to answer by hand";
    case "customers/redact":
      await redactCustomer(db, hook.shop, hook.payload);
      return "redacted";
    case "shop/redact":
      return redactShop(db, hook.shop);
    default:
      return "ignored";
  }
}
