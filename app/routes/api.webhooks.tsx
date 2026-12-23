import type { ActionFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { handleWebhook, parseWebhook } from "../models/webhooks.server";

export const loader = () => new Response("Method not allowed", { status: 405 });

export const action = async ({ request }: ActionFunctionArgs) => {
  const body = Buffer.from(await request.arrayBuffer());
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
