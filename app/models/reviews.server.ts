import type { Db } from "../db.server";
import { isUuid } from "./emails.server";

/** Returns the HTTP status and message for the review page on opentrust.it. */
export async function saveReview(db: Db, orderId: string, body: unknown): Promise<{ status: number; message: string }> {
  const { description, score, name } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const text = typeof description === "string" ? description.trim() : "";
  const stars = Number(score);
  const author = typeof name === "string" ? name.trim() : "";
  if (!text || text.length > 2_000) return { status: 400, message: "Write a review of up to 2000 characters." };
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { status: 400, message: "Give a score from 1 to 5." };
  if (author.length > 100) return { status: 400, message: "The name is too long." };

  const { rows } = isUuid(orderId)
    ? await db.query<{ name: string }>("select name from orders where id = $1", [orderId])
    : { rows: [] };
  if (!rows.length) return { status: 404, message: "Order not found." };

  const saved = await db.query(
    "insert into reviews (order_id, name, description, score) values ($1, $2, $3, $4) on conflict (order_id) do nothing returning order_id",
    [orderId, author || rows[0].name, text, stars],
  );
  return saved.rows.length ? { status: 201, message: "ok" } : { status: 409, message: "This order already has a review." };
}
