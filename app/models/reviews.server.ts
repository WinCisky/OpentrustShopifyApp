import type { Db } from "../db.server";
import { isUuid } from "./emails.server";

/** Reviews come within a few months. Older links are refused, and so are orders whose customer was never asked. */
const OPEN_DAYS = 180;
/** Invisible characters that can reverse or hide the text around them. Line breaks and emoji are kept. */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const clean = (value: unknown) => (typeof value === "string" ? value.replace(INVISIBLE, "").trim() : "");

/** Returns the HTTP status and message for the review page on opentrust.it. */
export async function saveReview(db: Db, orderId: string, body: unknown): Promise<{ status: number; message: string }> {
  const { description, score, name } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const text = clean(description);
  const stars = Number(score);
  const author = clean(name);
  if (!text || text.length > 2_000) return { status: 400, message: "Write a review of up to 2000 characters." };
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { status: 400, message: "Give a score from 1 to 5." };
  if (author.length > 100) return { status: 400, message: "The name is too long." };

  const { rows } = isUuid(orderId)
    ? await db.query<{ name: string }>(
        `select name from orders o where id = $1 and created_at > now() - interval '${OPEN_DAYS} days'
           and (sent or exists (select 1 from review_emails e where e.order_id = o.id))`,
        [orderId],
      )
    : { rows: [] };
  if (!rows.length) return { status: 404, message: "Order not found." };

  const saved = await db.query(
    "insert into reviews (order_id, name, description, score) values ($1, $2, $3, $4) on conflict (order_id) do nothing returning order_id",
    [orderId, author || rows[0].name, text, stars],
  );
  return saved.rows.length ? { status: 201, message: "ok" } : { status: 409, message: "This order already has a review." };
}
