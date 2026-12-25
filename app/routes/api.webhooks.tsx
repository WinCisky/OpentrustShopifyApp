import type { ActionFunctionArgs } from "react-router";
import { readBody } from "../body.server";
import { getDb } from "../db.server";
import { handleWebhook, parseWebhook } from "../models/webhooks.server";

/** The largest order received so far is under 40 KB: this leaves room for orders with hundreds of products. */
const MAX_BYTES = 1_000_000;

export const loader = () => new Response("Method not allowed", { status: 405 });

export const action = async ({ request }: ActionFunctionArgs) => {
  const body = await readBody(request, MAX_BYTES);
  if (!body) {
    console.error("[webhook] refused: too large");
    return new Response("Too large", { status: 413 });
  }
  const hook = parseWebhook(request.headers, body, process.env.SHOPIFY_API_SECRET ?? "");
  if (!hook) return new Response("Unauthorized", { status: 401 });

  try {
    const outcome = await handleWebhook(getDb(), hook);
    console.log(`[webhook] ${hook.topic} ${hook.shop}: ${outcome}`);
    return new Response();
  } catch (error) {
    console.error(`[webhook] ${hook.topic} ${hook.shop} failed, Shopify will retry:`, error);
    return new Response("Try again", { status: 500 });
  }
};
