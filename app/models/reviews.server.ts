import type { Db } from "../db.server";
import { isUuid } from "./emails.server";
import { languageOf } from "../texts";
import { REDACTED_EMAIL } from "./privacy.server";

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

const PER_PAGE = 10;
/** The only sort orders: what is written in the address never ends up in the SQL. */
const SORTS = {
  newest: "r.created_at desc, r.order_id",
  oldest: "r.created_at, r.order_id",
  highest: "r.score desc, r.created_at desc, r.order_id",
  lowest: "r.score, r.created_at desc, r.order_id",
};
export type ReviewSort = keyof typeof SORTS;

/** Enough to recognize a customer, or null when the email was removed. The full address must never reach the browser. The public view shop_reviews has the same rule. */
export function maskEmail(email: string | null) {
  if (!email || email === REDACTED_EMAIL) return null;
  const name = [...email.split("@")[0]];
  return `${name.slice(0, name.length > 3 ? 3 : 1).join("")}•••`;
}

/** One page of a store's reviews, hidden ones included. `params` come from the address: unknown values are ignored. */
export async function getReviews(db: Db, shop: string, params: URLSearchParams) {
  const wanted = params.get("sort") ?? "";
  const sort = Object.hasOwn(SORTS, wanted) ? (wanted as ReviewSort) : "newest";
  const { rows: [totals] } = await db.query<{ total: number; hidden: number; average: string | null }>(
    `select count(*)::int as total, count(r.hidden_at)::int as hidden, round(avg(r.score), 1)::text as average
     from reviews r join orders o on o.id = r.order_id where o.shop = $1`,
    [shop],
  );
  const pages = Math.max(1, Math.ceil(totals.total / PER_PAGE));
  const page = Math.min(Math.max(Math.trunc(Number(params.get("page"))) || 1, 1), pages);
  const { rows } = await db.query<{ id: string; text: string; score: number; at: Date; email: string | null; hidden: boolean }>(
    `select r.order_id as id, r.description as text, r.score, r.hidden_at is not null as hidden, o.email, r.created_at as at
     from reviews r join orders o on o.id = r.order_id where o.shop = $1
     order by ${SORTS[sort]} limit ${PER_PAGE} offset $2`,
    [shop, (page - 1) * PER_PAGE],
  );
  // Written here and not in the browser, so that the page is the same in both.
  const dates = new Intl.DateTimeFormat(languageOf(params) === "it" ? "it" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const list = rows.map(({ at, email, ...review }) => ({ ...review, date: dates.format(at), email: maskEmail(email) }));
  return { ...totals, sort, page, pages, list };
}

/** Returns false, and changes nothing, when the store has no such review. */
export async function setReviewHidden(db: Db, shop: string, id: string, hidden: boolean) {
  if (!isUuid(id)) return false;
  const { rows } = await db.query(
    `update reviews r set hidden_at = case when $3::boolean then coalesce(r.hidden_at, now()) end
     from orders o where o.id = r.order_id and r.order_id = $1 and o.shop = $2 returning r.order_id`,
    [id, shop, hidden],
  );
  return rows.length > 0;
}
