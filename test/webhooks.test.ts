import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { type Db, setDb } from "../app/db.server";
import { recordInstall } from "../app/models/stores.server";
import { action } from "../app/routes/api.webhooks";
import { asAdmin, asApp, createTestDb, order, SECRET, SHOP, webhookRequest } from "./helpers";

let admin: PGlite;
let db: Db;
const send = (...args: Parameters<typeof webhookRequest>) =>
  action({ request: webhookRequest(...args) } as never) as Promise<Response>;
const rows = async (sql: string) => (await db.query(sql)).rows;

beforeEach(async () => {
  process.env.SHOPIFY_API_SECRET = SECRET;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  ({ admin, db } = await createTestDb());
  setDb(db);
  await asApp(admin);
});

describe("signature", () => {
  it("rejects a wrong signature and saves nothing", async () => {
    expect((await send("orders/paid", order(), { secret: "wrong" })).status).toBe(401);
    expect(await rows("select 1 from webhook_events")).toHaveLength(0);
  });

  it("rejects everything when the secret is missing", async () => {
    process.env.SHOPIFY_API_SECRET = "";
    expect((await send("orders/paid", order(), { secret: "" })).status).toBe(401);
  });
});

describe("orders/paid", () => {
  it("saves the order with details, items and the full payload", async () => {
    expect((await send("orders/paid", order())).status).toBe(200);
    const [saved] = await rows("select *, total_price::text as total, total_shipping::text as shipping from orders");
    expect(saved).toMatchObject({
      shop: SHOP, email: "Anna@Example.com", name: "Anna", customer_locale: "it", sent: false, order_name: "#1001",
      currency: "EUR", total: "59.90", shipping: "5.00", financial_status: "paid", discount_codes: ["WELCOME"],
      country_code: "IT", is_test: false,
    });
    expect(Number(saved.shopify_order_id)).toBe(5001);
    expect(await rows("select title, quantity from order_items order by line_item_id")).toEqual([
      { title: "T-shirt", quantity: 2 },
      { title: "Gift wrap", quantity: 1 },
    ]);
    const [event] = await rows("select payload->>'name' as name, outcome, processed_at from webhook_events");
    expect(event).toMatchObject({ name: "#1001", outcome: "saved" });
    expect(event.processed_at).not.toBeNull();
  });

  it("saves the same order once, for a retry and for a second subscription", async () => {
    await send("orders/paid", order(), { id: "same" });
    await send("orders/paid", order(), { id: "same" });
    await send("orders/paid", order(), { id: "other" });
    expect(await rows("select 1 from orders")).toHaveLength(1);
    expect(await rows("select 1 from order_items")).toHaveLength(2);
    expect(await rows("select webhook_id, attempts, outcome from webhook_events order by id")).toEqual([
      { webhook_id: "same", attempts: 2, outcome: "saved" },
      { webhook_id: "other", attempts: 1, outcome: "already saved" },
    ]);
  });

  it("accepts an order with almost nothing in it", async () => {
    expect((await send("orders/paid", { id: 9 })).status).toBe(200);
    expect(await rows("select email, name, customer_locale, total_price from orders")).toEqual([
      { email: null, name: "", customer_locale: "en", total_price: null },
    ]);
  });

  it("answers 500 when saving fails, leaves nothing half-saved, and works on the retry", async () => {
    const broken = order({ line_items: [{ id: 1, quantity: "not a number" }] });
    expect((await send("orders/paid", broken, { id: "retry" })).status).toBe(500);
    expect(await rows("select 1 from orders")).toHaveLength(0);
    const [event] = await rows("select error, processed_at from webhook_events");
    expect(event.error).toBeTruthy();
    expect(event.processed_at).toBeNull();

    expect((await send("orders/paid", order(), { id: "retry" })).status).toBe(200);
    expect(await rows("select 1 from orders")).toHaveLength(1);
    expect(await rows("select error, attempts from webhook_events")).toEqual([{ error: null, attempts: 2 }]);
  });
});

describe("install and uninstall", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));

  it("records install, uninstall and reinstall", async () => {
    await recordInstall(db, SHOP, { name: "Demo", email: "owner@demo.com" }, day(1));
    await recordInstall(db, SHOP, { name: "Demo 2" }, day(2)); // new token, not a new install
    expect((await rows("select name, email, installed_at from stores"))[0]).toEqual({
      name: "Demo 2", email: "owner@demo.com", installed_at: day(1),
    });

    await db.query("insert into shopify_sessions (id, shop, data) values ('s', $1, '[]')", [SHOP]);
    await send("app/uninstalled", { domain: SHOP }, { at: day(3).toISOString() });
    await send("app/uninstalled", { domain: SHOP }, { at: new Date(day(3).getTime() + 177).toISOString() }); // sent twice
    expect((await rows("select uninstalled_at from stores"))[0].uninstalled_at).toEqual(day(3));
    expect(await rows("select 1 from shopify_sessions")).toHaveLength(0);

    await recordInstall(db, SHOP, {}, day(4));
    expect((await rows("select installed_at, uninstalled_at from stores"))[0]).toEqual({ installed_at: day(4), uninstalled_at: null });
    expect((await rows("select event from store_events order by occurred_at")).map((r) => r.event)).toEqual([
      "installed", "uninstalled", "installed",
    ]);
  });

  it("ignores an uninstall that arrives after a reinstall", async () => {
    await recordInstall(db, SHOP, {}, day(4));
    await db.query("insert into shopify_sessions (id, shop, data) values ('s', $1, '[]')", [SHOP]);
    await send("app/uninstalled", {}, { at: day(3).toISOString() });
    expect((await rows("select uninstalled_at from stores"))[0].uninstalled_at).toBeNull();
    expect(await rows("select 1 from shopify_sessions")).toHaveLength(1);
  });
});

describe("privacy", () => {
  beforeEach(async () => {
    await send("orders/paid", order());
    await send("orders/paid", order({ id: 5002, email: "bob@example.com", customer: { id: 88 }, billing_address: { first_name: "Bob" } }));
    await db.query("insert into reviews (order_id, name, description, score) select id, name, 'Great', 5 from orders");
  });

  it("anonymizes only the customer who asked, payloads included", async () => {
    const payload = { customer: { id: 77, email: "ANNA@example.com" }, orders_to_redact: [5001] };
    expect((await send("customers/redact", payload)).status).toBe(200);
    expect(await rows("select email, name, sent from orders order by shopify_order_id")).toEqual([
      { email: "redacted@opentrust.it", name: "", sent: true },
      { email: "bob@example.com", name: "Bob", sent: false },
    ]);
    expect((await rows("select name from reviews order by name")).map((r) => r.name)).toEqual(["Anonymous", "Bob"]);
    const left = JSON.stringify(await rows("select payload from webhook_events"));
    expect(left.toLowerCase()).not.toContain("anna");
    expect(left).toContain("bob@example.com");
  });

  it("anonymizes a whole store and keeps its rows and dates", async () => {
    await recordInstall(db, SHOP, { name: "Demo", email: "owner@demo.com" }, new Date("2026-01-01"));
    await send("app/uninstalled", {}, { at: "2026-02-01T00:00:00Z" });
    expect((await send("shop/redact", { shop_domain: SHOP })).status).toBe(200);
    expect(await rows("select 1 from orders where email <> 'redacted@opentrust.it'")).toHaveLength(0);
    expect(await rows("select 1 from orders")).toHaveLength(2);
    expect(await rows("select 1 from webhook_events where payload is not null")).toHaveLength(0);
    const [store] = await rows("select * from stores");
    expect(store).toMatchObject({ name: null, email: null });
    expect(store.uninstalled_at).not.toBeNull();
  });

  it("keeps data requests to be answered by hand", async () => {
    await send("customers/data_request", { customer: { id: 77, email: "anna@example.com" } });
    expect(await rows("select outcome from webhook_events where topic = 'customers/data_request'")).toEqual([
      { outcome: "to answer by hand" },
    ]);
  });
});

describe("permissions", () => {
  it("does not let the app delete orders, stores or reviews", async () => {
    await send("orders/paid", order());
    for (const table of ["order_items", "reviews", "orders", "stores", "webhook_events"])
      await expect(db.query(`delete from ${table}`)).rejects.toThrow(/permission denied/);
  });

  it("gives the public key published reviews and nothing personal", async () => {
    await send("orders/paid", order());
    await db.query("insert into reviews (order_id, name, description, score) select id, name, 'Great', 5 from orders");
    await asAdmin(admin);
    await admin.exec("set role anon");
    expect(await rows("select shop, name, score from shop_reviews")).toEqual([{ shop: SHOP, name: "Anna", score: 5 }]);
    expect(await rows("select shop from shop_names")).toHaveLength(1);
    for (const relation of ["user_reviews", "order_names", "order_items", "webhook_events", "shopify_sessions", "store_events", "store_status"])
      await expect(db.query(`select * from ${relation}`)).rejects.toThrow(/permission denied/);
    expect(await rows("select * from orders")).toHaveLength(0);
    await expect(db.query("delete from shop_names")).rejects.toThrow(/permission denied/);
  });
});
