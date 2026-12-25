import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "../app/db.server";
import { redactCustomer } from "../app/models/privacy.server";
import { getReviews, maskEmail, saveReview, setReviewHidden } from "../app/models/reviews.server";
import { asAdmin, asApp, createTestDb, SHOP } from "./helpers";

const OTHER = "other.myshopify.com";
let admin: PGlite;
let db: Db;
const rows = async (sql: string, params?: unknown[]) => (await db.query(sql, params)).rows;
const open = (address = "", shop = SHOP) => getReviews(db, shop, new URLSearchParams(address));
const texts = async (address = "") => (await open(address)).list.map((review) => review.text);

/** `day` is in December 2026. Returns the review's id. */
async function addReview(text: string, { shop = SHOP, email = "anna@example.com" as string | null, score = 5, day = 1 } = {}) {
  const [{ id }] = await rows("insert into orders (shop, email) values ($1, $2) returning id", [shop, email]);
  await rows("insert into reviews (order_id, description, score, created_at) values ($1, $2, $3, $4)", [id, text, score, new Date(Date.UTC(2026, 11, day))]);
  return id as string;
}

/** What the website and the theme block receive, with the public key. */
async function publicTexts() {
  await admin.exec("set role anon");
  const found = await rows("select description from shop_reviews order by created_at");
  await asApp(admin);
  return found.map((review) => review.description);
}

beforeEach(async () => {
  ({ admin, db } = await createTestDb());
  await db.query("insert into stores (shop) values ($1), ($2)", [SHOP, OTHER]);
  await asApp(admin);
});

describe("the list", () => {
  it("has every review of the store, hidden ones too, and none of the others", async () => {
    await addReview("first", { day: 1, score: 4 });
    const hidden = await addReview("second", { day: 2 });
    await addReview("foreign", { shop: OTHER });
    await setReviewHidden(db, SHOP, hidden, true);
    const { list, ...totals } = await open();
    expect(totals).toEqual({ total: 2, hidden: 1, average: "4.5", sort: "newest", page: 1, pages: 1 });
    expect(list).toEqual([
      { id: hidden, text: "second", score: 5, date: "2 Dec 2026", email: "ann•••", hidden: true },
      expect.objectContaining({ text: "first", hidden: false }),
    ]);
  });

  it("is empty, without an average, for a store with no reviews or not known yet", async () => {
    const empty = { total: 0, hidden: 0, average: null, sort: "newest", page: 1, pages: 1, list: [] };
    expect(await open()).toEqual(empty);
    expect(await open("page=3", "unknown.myshopify.com")).toEqual(empty);
  });

  it("writes the date in the language of the merchant", async () => {
    await addReview("text", { day: 24 });
    const date = async (locale: string) => (await open(`locale=${locale}`)).list[0].date;
    expect([await date("it"), await date("it-IT"), await date("en-US"), await date("fr"), await date("")])
      .toEqual(["24 dic 2026", "24 dic 2026", "24 Dec 2026", "24 Dec 2026", "24 Dec 2026"]);
  });

  it("shows the average with one decimal", async () => {
    for (const score of [5, 4, 4]) await addReview("text", { score });
    expect((await open()).average).toBe("4.3");
  });

  it("sorts by date and by score, the newest first when the score is the same", async () => {
    await addReview("old 3", { day: 1, score: 3 });
    await addReview("mid 5", { day: 2, score: 5 });
    await addReview("new 3", { day: 3, score: 3 });
    expect(await texts()).toEqual(["new 3", "mid 5", "old 3"]);
    expect(await texts("sort=newest")).toEqual(["new 3", "mid 5", "old 3"]);
    expect(await texts("sort=oldest")).toEqual(["old 3", "mid 5", "new 3"]);
    expect(await texts("sort=highest")).toEqual(["mid 5", "new 3", "old 3"]);
    expect(await texts("sort=lowest")).toEqual(["new 3", "old 3", "mid 5"]);
  });

  it("shows each review once across the pages, even with the same date and score", async () => {
    for (let i = 0; i < 23; i++) await addReview(`review ${i}`);
    for (const sort of ["newest", "oldest", "highest", "lowest"]) {
      const pages = await Promise.all([1, 2, 3].map((page) => texts(`sort=${sort}&page=${page}`)));
      expect(pages.map((page) => page.length)).toEqual([10, 10, 3]);
      expect(new Set(pages.flat()).size, sort).toBe(23);
      // The same order every time, whatever the database finds first.
      const ids = (await Promise.all([1, 2, 3].map((page) => open(`sort=${sort}&page=${page}`)))).flatMap(({ list }) => list.map(({ id }) => id));
      expect(ids).toEqual([...ids].sort());
    }
  });

  it("ignores strange values in the address", async () => {
    for (let i = 0; i < 11; i++) await addReview(`review ${i}`, { day: i + 1 });
    for (const sort of ["", "NEWEST", "score", "constructor", "__proto__", "r.score; drop table reviews"])
      expect((await open(new URLSearchParams({ sort }).toString())).sort, sort).toBe("newest");
    for (const [page, expected] of [["0", 1], ["-5", 1], ["abc", 1], ["", 1], ["1.9", 1], ["2", 2], ["3", 2], ["1e99", 2], ["Infinity", 2]] as const)
      expect((await open(`page=${page}`)).page, page).toBe(expected);
  });
});

describe("the customer's email", () => {
  it("is cut to its first characters", () => {
    expect(["anna@example.com", "anna.rossi@example.com", "ann@example.com", "an@example.com", "a@example.com"].map(maskEmail))
      .toEqual(["ann•••", "ann•••", "a•••", "a•••", "a•••"]);
    expect([null, "", "redacted@opentrust.it"].map(maskEmail)).toEqual([null, null, null]);
  });

  it("takes the place of the missing name in public, with the same rule", async () => {
    const emails = ["anna@example.com", "ann@example.com", "a@example.com", "@", "no-at-sign", "", null, "redacted@opentrust.it"];
    for (const [i, email] of emails.entries()) await addReview("text", { email, day: i + 1 });
    await admin.exec("reset role; update reviews set name = ''");
    await addReview("text", { email: "luca@example.com", day: 20 }); // from when Shopify sent the names
    await admin.exec("update reviews set name = 'Luca' where name <> ''; set role anon");
    const names = (await rows("select name from shop_reviews order by created_at")).map((review) => review.name);
    expect(names).toEqual([...emails.map(maskEmail).map((name) => name ?? "Anonymous"), "Luca"]);
    expect(JSON.stringify(await rows("select * from shop_reviews"))).not.toMatch(/example|@/);
  });

  it("is never in what the page receives", async () => {
    await addReview("text", { email: "anna.rossi@example.com" });
    await addReview("text", { email: null });
    const page = JSON.stringify(await open());
    expect(page).toContain("ann•••");
    expect(page).toContain('"email":null');
    expect(page).not.toMatch(/anna|rossi|example\.com|@/);
  });
});

describe("hide and show", () => {
  it("takes a review away from the public and brings it back", async () => {
    const id = await addReview("rude", { day: 1 });
    await addReview("kind", { day: 2 });
    expect(await publicTexts()).toEqual(["rude", "kind"]);
    expect(await setReviewHidden(db, SHOP, id, true)).toBe(true);
    expect(await publicTexts()).toEqual(["kind"]);
    expect(await setReviewHidden(db, SHOP, id, false)).toBe(true);
    expect(await publicTexts()).toEqual(["rude", "kind"]);
  });

  it("does not change the public average and total", async () => {
    await addReview("good", { score: 5, day: 2 });
    await addReview("foreign", { score: 1, shop: OTHER });
    await setReviewHidden(db, SHOP, await addReview("bad", { score: 2 }), true);
    await admin.exec("set role anon");
    expect(await rows("select description, average::float, total::int from shop_reviews where shop = $1", [SHOP])).toEqual([{ description: "good", average: 3.5, total: 2 }]);
  });

  it("can be repeated: the first date stays", async () => {
    const id = await addReview("rude");
    const hiddenAt = async () => (await rows("select hidden_at from reviews"))[0].hidden_at;
    await setReviewHidden(db, SHOP, id, true);
    const first = await hiddenAt();
    expect(first).toBeInstanceOf(Date);
    expect(await setReviewHidden(db, SHOP, id, true)).toBe(true);
    expect(await hiddenAt()).toEqual(first);
    for (let i = 0; i < 2; i++) expect(await setReviewHidden(db, SHOP, id, false)).toBe(true);
    expect(await hiddenAt()).toBeNull();
  });

  it("changes nothing for another store's review, or one that does not exist", async () => {
    const visible = await addReview("theirs", { shop: OTHER, day: 1 });
    const hidden = await addReview("theirs, hidden", { shop: OTHER, day: 2 });
    await setReviewHidden(db, OTHER, hidden, true);
    const before = await rows("select * from reviews order by order_id");
    expect(await setReviewHidden(db, SHOP, visible, true)).toBe(false);
    expect(await setReviewHidden(db, SHOP, hidden, false)).toBe(false);
    for (const id of ["00000000-0000-4000-8000-000000000000", "", "1", `${visible}' or true --`])
      expect(await setReviewHidden(db, SHOP, id, true), id).toBe(false);
    expect(await rows("select * from reviews order by order_id")).toEqual(before);
  });

  it("stays hidden when the customer is removed for privacy", async () => {
    await setReviewHidden(db, SHOP, await addReview("rude"), true);
    await redactCustomer(db, SHOP, { customer: { id: 77, email: "anna@example.com" } });
    expect((await open()).list).toMatchObject([{ text: "rude", email: null, hidden: true }]);
    expect(await publicTexts()).toEqual([]);
  });

  it("does not let a hidden review be written again", async () => {
    const id = await addReview("rude");
    await rows("update orders set sent = true");
    await setReviewHidden(db, SHOP, id, true);
    expect((await saveReview(db, id, { description: "again", score: 1 })).status).toBe(409);
    expect(await publicTexts()).toEqual([]);
  });
});

it("does not let the app change the text or the score of a review", async () => {
  await addReview("text");
  for (const change of ["description = 'x'", "score = 1", "created_at = now()", "order_id = gen_random_uuid()"])
    await expect(db.query(`update reviews set ${change}`), change).rejects.toThrow(/permission denied/);
  await db.query("update reviews set name = 'Anonymous', hidden_at = now()");
  await asAdmin(admin);
  expect(await rows("select name, description, score from reviews")).toEqual([{ name: "Anonymous", description: "text", score: 5 }]);
});
