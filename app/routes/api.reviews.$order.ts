import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { readBody } from "../body.server";
import { getDb } from "../db.server";
import { saveReview } from "../models/reviews.server";

const SITES = ["https://opentrust.it", "https://www.opentrust.it"];
/** A review of 2000 characters, the most allowed, takes 6 KB at worst. */
const MAX_BYTES = 10_000;

function reply(request: Request, status: number, message?: string) {
  const origin = request.headers.get("origin") ?? "";
  const headers = {
    Vary: "Origin",
    ...(SITES.includes(origin) && {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "86400",
    }),
  };
  return message ? Response.json({ message }, { status, headers }) : new Response(null, { status, headers });
}

/** Browsers ask for permission with OPTIONS before sending a review from opentrust.it. */
export const loader = ({ request }: LoaderFunctionArgs) =>
  request.method === "OPTIONS" ? reply(request, 204) : reply(request, 405, "Use POST.");

export const action = async ({ request, params }: ActionFunctionArgs) => {
  if (request.method !== "POST") return reply(request, 405, "Use POST.");
  try {
    const body = await readBody(request, MAX_BYTES);
    if (!body) return reply(request, 413, "The review is too long.");
    let review: unknown;
    try {
      review = JSON.parse(body.toString("utf8"));
    } catch {
      return reply(request, 400, "Invalid request.");
    }
    const { status, message } = await saveReview(getDb(), params.order ?? "", review);
    return reply(request, status, message);
  } catch (error) {
    console.error("[review]", error);
    return reply(request, 500, "Please try again later.");
  }
};
