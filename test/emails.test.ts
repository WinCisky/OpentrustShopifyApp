import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "../app/db.server";
import { canTryAgain, sender } from "../app/mailer.server";
import { type Email, EmailRejected, findUnsubscribe, sendDueEmails, unsubscribe } from "../app/models/emails.server";
import { redactCustomer } from "../app/models/privacy.server";
import { saveReview } from "../app/models/reviews.server";
import { recordUninstall } from "../app/models/stores.server";
import { asAdmin, asApp, createTestDb, SHOP } from "./helpers";

let admin: PGlite;
let db: Db;
let outbox: Email[];
let nextId: number;

beforeEach(async () => {
  ({ admin, db } = await createTestDb());
  await admin.exec(`insert into stores (shop, name, shown_name, shown_email) values ('${SHOP}', 'Demo', 'Demo & Co', 'hi@shop.com'), ('other.myshopify.com', 'Other', null, null)`);
  await asApp(admin);
  outbox = [];
  nextId = 1;
});

const send = async (email: Email) => `id-${outbox.push(email)}`;
const run = (sender = send, options = {}) =>
  sendDueEmails(db, sender, { dailyLimit: 100, pauseMs: 0, ...options });
const rows = async (sql: string) => (await db.query(sql)).rows;
const statuses = async () => (await rows("select status from review_emails order by created_at, order_id")).map((r) => r.status);

async function addOrder(email: string | null, daysAgo: number, extra: { shop?: string; old?: boolean; locale?: string; name?: string; number?: string } = {}) {
  const { rows } = await db.query<{ id: string }>(
    `insert into orders (shop, email, created_at, shopify_order_id, customer_locale, name, order_name)
     values ($1, $2, now() - make_interval(hours => $3), $4, $5, $6, $7) returning id`,
    [extra.shop ?? SHOP, email, Math.round(daysAgo * 24), extra.old ? null : nextId++, extra.locale ?? "en", extra.name ?? "", extra.number ?? null],
  );
  return rows[0].id;
}

describe("who gets an email", () => {
  it("sends each due order once, with its links", async () => {
    const id = await addOrder("anna@example.com", 8, { locale: "it", name: "Anna", number: "#1001" });
    expect(await run()).toEqual({ sent: 1, failed: 0, stopped: null });
    expect(await run()).toEqual({ sent: 0, failed: 0, stopped: null });

    const [{ token, message_id }] = await rows("select token, message_id from review_emails");
    expect(message_id).toBe("id-1");
    expect(await rows("select sent from orders")).toEqual([{ sent: true }]);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      to: "anna@example.com", replyTo: "hi@shop.com", fromName: "Demo & Co via Opentrust",
      subject: "Com'è andato il tuo ordine su Demo & Co?",
      unsubscribeUrl: `https://opentrust.it/unsubscribe/${token}`,
    });
    for (const body of [outbox[0].html, outbox[0].text]) {
      expect(body).toContain(`https://opentrust.it/review/${SHOP}/${id}?lang=it`);
      expect(body).toContain("Ciao Anna,");
      expect(body).toContain("un ordine (#1001) su Demo");
      expect(body).toContain(`https://opentrust.it/unsubscribe/${token}`);
      // Only links to the domain that sends the email.
      expect([...body.matchAll(/https?:\/\/([^/"\s]+)/g)].map((m) => m[1])).toEqual(["opentrust.it", "opentrust.it"]);
    }
    expect(outbox[0].html).toContain("Demo &amp; Co");
    expect(outbox[0].html).not.toContain("Demo & Co");
  });

  it("respects the wait chosen by each store", async () => {
    await admin.exec("update stores set review_delay_days = 30 where shop = 'other.myshopify.com'");
    await addOrder("early@example.com", 6.5);
    await addOrder("due@example.com", 7.5);
    await addOrder("other-early@example.com", 29, { shop: "other.myshopify.com" });
    await addOrder("other-due@example.com", 31, { shop: "other.myshopify.com" });
    await run();
    expect(outbox.map((e) => e.to).sort()).toEqual(["due@example.com", "other-due@example.com"]);
  });

  it("skips the old backlog, late orders, missing emails, unsubscribed, redacted and uninstalled", async () => {
    await addOrder("backlog@example.com", 8, { old: true });
    await addOrder("late@example.com", 22);
    await addOrder(null, 8);
    await addOrder(" Gone@Example.com ", 8);
    await addOrder("privacy@example.com", 8);
    await addOrder("other@example.com", 8, { shop: "other.myshopify.com" });
    // The hash written by the previous script for gone@example.com.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("gone@example.com"));
    await db.query("insert into redacted (email_hash) values ($1)", [Buffer.from(digest).toString("hex")]);
    await redactCustomer(db, SHOP, { customer: { email: "privacy@example.com" } });
    await recordUninstall(db, "other.myshopify.com", new Date());
    expect(await run()).toEqual({ sent: 0, failed: 0, stopped: null });
    expect(await statuses()).toEqual([]);
  });

  it("asks the same person only once a month for each store", async () => {
    await addOrder("Anna@example.com", 9);
    await addOrder("anna@example.com ", 8);
    await addOrder("anna@example.com", 8, { shop: "other.myshopify.com" });
    expect((await run()).sent).toBe(2);
    expect((await run()).sent).toBe(0);
    await admin.exec("update review_emails set updated_at = now() - interval '31 days'");
    expect((await run()).sent).toBe(1);
  });

  it("in a trial writes only to that store, without waiting", async () => {
    await addOrder("me@example.com", 0);
    await addOrder("me@example.com", 0);
    await addOrder("customer@example.com", 8, { shop: "other.myshopify.com" });
    await run(send, { onlyShop: SHOP });
    expect(outbox.map((e) => e.to)).toEqual(["me@example.com", "me@example.com"]);
  });

  it("stops at the daily limit", async () => {
    for (let i = 0; i < 5; i++) await addOrder(`c${i}@example.com`, 8);
    expect((await run(send, { dailyLimit: 3 })).sent).toBe(3);
    expect((await run(send, { dailyLimit: 3 })).sent).toBe(0);
    await admin.exec("update review_emails set sent_at = now() - interval '25 hours'");
    expect((await run(send, { dailyLimit: 3 })).sent).toBe(2);
  });
});

describe("a new sender grows slowly", () => {
  const sentBefore = (n: number, ago: string) => admin.exec(`reset role;
    with o as (insert into orders (shop, email, sent, customer_locale, name) select '${SHOP}', 'x', true, 'en', '' from generate_series(1, ${n}) returning id)
    insert into review_emails (order_id, status, sent_at) select id, 'sent', now() - interval '${ago}' from o; set role opentrust_app;`);
  const sentToday = async () => (await run(send, { dailyLimit: 1000, batch: 5 })).sent;

  it("sends 200 a day, then 500, then the chosen limit", async () => {
    for (let i = 0; i < 30; i++) await addOrder(`c${i}@example.com`, 8);
    await sentBefore(197, "1 hour");
    expect([await sentToday(), await sentToday()]).toEqual([3, 0]);
    await sentBefore(1_200, "3 days"); // 1400 in all, 200 of them today
    expect(await sentToday()).toBe(5);
    await sentBefore(293, "1 hour");
    expect([await sentToday(), await sentToday()]).toEqual([2, 0]);
    await sentBefore(3_300, "3 days"); // 5000 in all, 500 of them today
    expect(await sentToday()).toBe(5);
    await sentBefore(492, "1 hour");
    expect([await sentToday(), await sentToday()]).toEqual([3, 0]);
  });
});

describe("when something goes wrong", () => {
  it("marks nothing as sent while SES is down, then tries again", async () => {
    await addOrder("a@example.com", 8);
    await addOrder("b@example.com", 8);
    let calls = 0;
    const down = async () => { calls++; throw new Error("no answer for a@example.com"); };
    expect(await run(down)).toEqual({ sent: 0, failed: 0, stopped: "no answer for <address>" });
    expect(calls).toBe(1);
    expect(await rows("select 1 from orders where sent")).toHaveLength(0);
    await admin.exec("update review_emails set next_attempt_at = now()");
    expect((await run()).sent).toBe(2);
    expect((await rows("select max(attempts) as n from review_emails"))[0].n).toBe(2);
  });

  it("gives up on a refused address and goes on with the others", async () => {
    await addOrder("bad@example.com", 9);
    await addOrder("good@example.com", 8);
    const picky = async (email: Email) => {
      if (email.to.startsWith("bad")) throw new EmailRejected("BadRequestException: bad@example.com");
      return send(email);
    };
    expect(await run(picky)).toEqual({ sent: 1, failed: 1, stopped: null });
    expect((await run()).sent).toBe(0);
    expect((await rows("select error from review_emails where status = 'failed'"))[0].error).toBe("BadRequestException: <address>");
  });

  it("does not send again an email interrupted halfway", async () => {
    const id = await addOrder("a@example.com", 8);
    await db.query("insert into review_emails (order_id) values ($1)", [id]);
    expect((await run()).sent).toBe(0);
    await admin.exec("update review_emails set updated_at = now() - interval '11 minutes'");
    expect((await run()).sent).toBe(0);
    expect(await statuses()).toEqual(["failed"]);
  });

  it("sends once even if two copies of the app run together", async () => {
    for (let i = 0; i < 6; i++) await addOrder(`c${i}@example.com`, 8);
    await Promise.all([run(), run()]);
    expect(outbox.map((e) => e.to).sort()).toEqual([0, 1, 2, 3, 4, 5].map((i) => `c${i}@example.com`));
  });

  it("ignores a broken store address instead of failing", async () => {
    await admin.exec("update stores set shown_email = 'not an address'");
    await addOrder("a@example.com", 8);
    await run();
    expect(outbox[0].replyTo).toBeNull();
  });

  it("never asks to reply to a free mailbox", async () => {
    for (const [i, address] of ["shop@gmail.com", "shop@yahoo.co.uk", "shop@me.com", "help@live.example.com"].entries()) {
      await admin.query("update stores set shown_email = $1", [address]);
      await addOrder(`c${i}@example.com`, 8);
      await run();
      expect(outbox[i].replyTo).toBe(i === 3 ? address : null);
    }
  });

  it("writes a sender name that every mail app can read", () => {
    expect(sender('Bob "B" via Opentrust')).toBe('"Bob \\"B\\" via Opentrust" <review@opentrust.it>');
    const name = `${"Caffè 🌿 ".repeat(9)}via Opentrust`;
    const words = sender(name).replace(" <review@opentrust.it>", "").split(" ");
    expect(words.length).toBeGreaterThan(1);
    expect(words.every((word) => word.length <= 75)).toBe(true);
    expect(words.map((word) => Buffer.from(word.slice(10, -2), "base64").toString()).join("")).toBe(name);
  });

  it("knows which SES errors can be tried again", () => {
    const error = (name: string, message = "", extra = {}) => Object.assign(new Error(message), { name }, extra);
    const status = (httpStatusCode: number) => ({ $metadata: { httpStatusCode } });
    expect(canTryAgain(error("TooManyRequestsException", "", status(429)))).toBe(true);
    expect(canTryAgain(error("SendingPausedException", "", status(400)))).toBe(true);
    expect(canTryAgain(error("UnrecognizedClientException", "", status(403)))).toBe(true);
    expect(canTryAgain(error("MessageRejected", "Email address is not verified.", status(400)))).toBe(true);
    expect(canTryAgain(error("Error", "", { code: "ENOTFOUND" }))).toBe(true);
    expect(canTryAgain(error("MessageRejected", "Invalid content", status(400)))).toBe(false);
    expect(canTryAgain(error("BadRequestException", "", status(400)))).toBe(false);
    expect(canTryAgain(error("AbortError"))).toBe(false);
  });
});

describe("unsubscribe and reviews", () => {
  it("stops every future email to that person, from any store", async () => {
    await addOrder("Anna@example.com", 8, { locale: "it" });
    await run();
    const [{ token }] = await rows("select token from review_emails");
    expect(await findUnsubscribe(db, token)).toEqual({ lang: "it" });
    expect(await findUnsubscribe(db, "nope")).toBeNull();
    expect(await findUnsubscribe(db, crypto.randomUUID())).toBeNull();
    await unsubscribe(db, token);
    await unsubscribe(db, token);
    expect(await rows("select 1 from redacted")).toHaveLength(1);
    await addOrder("anna@example.com", 8, { shop: "other.myshopify.com" });
    expect((await run()).sent).toBe(0);
  });

  it("saves one review per order and explains what is wrong", async () => {
    const id = await addOrder("anna@example.com", 8, { name: "Anna" });
    const status = async (order: string, body: unknown) => (await saveReview(db, order, body)).status;
    const good = { description: " Great <b>shop</b> ", score: 4, name: "" };
    expect(await status(id, { ...good, description: "  " })).toBe(400);
    expect(await status(id, { ...good, description: "x".repeat(2001) })).toBe(400);
    for (const score of [0, 6, 4.5, "abc", null]) expect(await status(id, { ...good, score })).toBe(400);
    expect(await status(id, null)).toBe(400);
    expect(await status(crypto.randomUUID(), good)).toBe(404);
    expect(await status("1 or 1=1", good)).toBe(404);
    expect(await status(id, good)).toBe(201);
    expect(await status(id, good)).toBe(409);
    expect(await rows("select name, description, score from reviews")).toEqual([{ name: "Anna", description: "Great <b>shop</b>", score: 4 }]);
  });

  it("keeps unsubscribe links and hashes away from the public key", async () => {
    await asAdmin(admin);
    await admin.exec("set role anon");
    await expect(admin.query("select * from review_emails")).rejects.toThrow(/permission denied/);
    await expect(admin.query("select * from redacted")).rejects.toThrow(/permission denied/);
  });
});
