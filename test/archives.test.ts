import { beforeEach, expect, test, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "../app/db.server";
import { archiveOldData, type SaveForGood } from "../app/models/archives.server";
import { redactor } from "../scripts/redact-archive.mjs";
import { redactCustomer, redactShop } from "../app/models/privacy.server";
import { asAdmin, asApp, createTestDb, order, SHOP } from "./helpers";

let admin: PGlite, db: Db;
let files: Record<string, string[]>;
const save = vi.fn<SaveForGood>(async (file, lines) => {
  files[file] = [];
  for await (const line of lines) files[file].push(line);
  return { sizeBytes: 10 };
});
interface Line {
  table: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  row: any;
}
const saved = (file: string): Line[] => files[file].map((line) => JSON.parse(line));
const rowsOf = (file: string, table: string) => saved(file).filter((line) => line.table === table).map((line) => line.row);
const count = async (sql: string) => {
  await asAdmin(admin);
  const { rows } = await admin.query<{ n: number }>(`select count(*)::int as n from ${sql}`);
  await asApp(admin);
  return rows[0].n;
};
const year = new Date().getUTCFullYear();
const old = year - 4;

beforeEach(async () => {
  files = {};
  save.mockClear();
  ({ admin, db } = await createTestDb());
  await admin.exec(`insert into stores (shop, name) values ('${SHOP}', 'Demo')`);
  await admin.exec(`
    insert into orders (shop, email, name, created_at) select '${SHOP}', 'anna@example.com', 'Anna', '${old}-06-01'::timestamptz + n * interval '1 minute' from generate_series(1, 1200) n;
    insert into orders (id, shop, email, name, created_at) values
      ('11111111-1111-1111-1111-111111111111', '${SHOP}', 'reviewed@example.com', 'Rita', '${old}-12-31 23:59:59+00'),
      ('22222222-2222-2222-2222-222222222222', '${SHOP}', 'recent@example.com', 'Remo', '${old + 1}-01-01 00:00:00+00');
    insert into reviews (order_id, name, description) values ('11111111-1111-1111-1111-111111111111', 'Rita', 'Ottimo');
    insert into order_items (order_id, line_item_id, title) select id, 1, 'T-shirt' from orders where email = 'anna@example.com';
    insert into review_emails (order_id, status) select id, 'sent' from orders where email = 'anna@example.com' limit 5;`);
  await asApp(admin);
});

const message = async (id: string, received: string, topic = "orders/paid", processed = true) => {
  await asAdmin(admin);
  await admin.query("insert into webhook_events (webhook_id, shop, topic, payload, received_at, processed_at, outcome) values ($1, $2, $3, $4, $5, $6, 'saved')", [
    id, SHOP, topic, JSON.stringify({ ...order(), browser_ip: "1.2.3.4", note: "Ring twice", shipping_address: { country_code: "IT", address1: "Via Roma 1" } }), received, processed ? received : null,
  ]);
  await asApp(admin);
};

const YEAR = `years/${old}.jsonl.gz`;

test("a year of orders goes in one file with everything about it, and only orders without a review leave the database", async () => {
  await admin.exec(`reset role; insert into redacted (created_at, email_hash) values ('${old}-03-01', 'hash'); set role opentrust_app`);
  const all = await db.query("select count(*)::int as n from orders where created_at < $1", [`${old + 1}-01-01`]);
  // 1201 orders, their 1200 items, 1 review, 5 emails and 1 unsubscribed person.
  expect(await archiveOldData(db, save)).toEqual([{ file: YEAR, lines: 2408, deleted: 1200, sizeBytes: 10 }]);
  expect(all.rows[0].n).toBe(1201);
  expect(new Set(rowsOf(YEAR, "orders").map((row) => row.id)).size).toBe(1201);
  expect(rowsOf(YEAR, "orders").find((row) => row.name === "Anna")).toMatchObject({ shop: SHOP, email: "anna@example.com" });
  expect(rowsOf(YEAR, "reviews")).toMatchObject([{ name: "Rita", description: "Ottimo" }]);
  expect([rowsOf(YEAR, "order_items").length, rowsOf(YEAR, "review_emails").length, rowsOf(YEAR, "redacted").length]).toEqual([1200, 5, 1]);

  expect([await count("orders"), await count("order_items"), await count("review_emails"), await count("redacted")]).toEqual([2, 0, 0, 1]);
  expect((await db.query("select r.name, o.shop from reviews r join orders o on o.id = r.order_id")).rows).toEqual([{ name: "Rita", shop: SHOP }]);
  expect((await db.query("select kind, period, file, row_count from archives")).rows).toEqual([{ kind: "year", period: String(old), file: YEAR, row_count: 2408 }]);
  // The order with a review is still there: the year must not be saved again over the full file.
  expect(await archiveOldData(db, save)).toEqual([]);
});

const monthBack = (back: number, day: number) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, day)).toISOString();
};
const noOldOrders = () =>
  admin.exec("reset role; delete from reviews; delete from order_items; delete from review_emails; delete from orders; set role opentrust_app");

test("messages move out a week after the end of the month, exactly as they were", async () => {
  await noOldOrders();
  await message("a", monthBack(2, 1));
  await message("b", monthBack(2, 28), "app/uninstalled");
  await message("privacy", monthBack(2, 3), "customers/data_request");
  await message("failed", monthBack(2, 4), "orders/paid", false);
  await message("now", new Date().toISOString());
  const before = (await db.query("select to_jsonb(w) as row from webhook_events w where webhook_id in ('a', 'b') order by id")).rows;
  const file = `months/${monthBack(2, 1).slice(0, 7)}.jsonl.gz`;
  expect(await archiveOldData(db, save)).toEqual([{ file, lines: 2, deleted: 2, sizeBytes: 10 }]);
  expect(saved(file)).toEqual(before.map(({ row }) => ({ table: "webhook_events", row })));
  expect(rowsOf(file, "webhook_events")[0].payload).toMatchObject({ email: "Anna@Example.com", browser_ip: "1.2.3.4", note: "Ring twice" });
  expect((await db.query("select webhook_id from webhook_events order by id")).rows.map((row) => row.webhook_id)).toEqual(["privacy", "failed", "now"]);
});

test("privacy requests are listed for the archive, where they remove that customer and nobody else", async () => {
  await noOldOrders();
  await admin.exec(`reset role; insert into orders (id, shop, email, name, customer_id, shopify_order_id, created_at) values
    ('33333333-3333-3333-3333-333333333333', '${SHOP}', 'Anna@Example.com', 'Anna', 77, 5001, '${old}-02-01'),
    ('44444444-4444-4444-4444-444444444444', '${SHOP}', 'other@example.com', 'Olga', 78, 5002, '${old}-02-02');
    insert into reviews (order_id, name, description) select id, name, 'Ottimo' from orders; set role opentrust_app`);
  await message("a", monthBack(2, 1));
  await archiveOldData(db, save);
  await redactCustomer(db, SHOP, { customer: { id: 77, email: "anna@example.com" }, orders_to_redact: [5001] });
  const requests = async () =>
    (await db.query("select id::text, shop, whole_store, email, customer_id::text, order_ids::text[] from archive_redactions order by id")).rows;
  expect(await requests()).toMatchObject([{ shop: SHOP, whole_store: false, email: "anna@example.com", customer_id: "77", order_ids: ["5001"] }]);

  const clean = (file: string, list: unknown[]) => files[file].map(redactor(list));
  const month = `months/${monthBack(2, 1).slice(0, 7)}.jsonl.gz`;
  const year = clean(YEAR, await requests());
  expect(year.join() + clean(month, await requests()).join()).not.toMatch(/anna|1\.2\.3\.4|Via Roma/i);
  expect(year.filter((line, i) => line !== files[YEAR][i])).toHaveLength(2);
  expect(year.join()).toMatch(/other@example\.com.*Olga/);
  expect(year.map(redactor(await requests()))).toEqual(year);
  const elsewhere = (await requests()).map((request) => ({ ...request, shop: "another.myshopify.com" }));
  expect(clean(YEAR, elsewhere)).toEqual(files[YEAR]);

  await redactShop(db, SHOP);
  expect((await requests())[1]).toMatchObject({ shop: SHOP, whole_store: true });
  expect(clean(YEAR, await requests()).join()).not.toMatch(/Anna|Olga|@example/i);
});

test("nothing is deleted when the file was not saved, or when the numbers differ", async () => {
  save.mockRejectedValueOnce(new Error("not saved correctly"));
  await expect(archiveOldData(db, save)).rejects.toThrow("not saved correctly");
  expect(await count("orders")).toBe(1202);

  save.mockImplementationOnce(async (_file, lines) => {
    for await (const line of lines) void line;
    await asAdmin(admin);
    await admin.exec(`insert into orders (shop, email, created_at) values ('${SHOP}', 'late@example.com', '${old}-07-01')`);
    await asApp(admin);
    return { sizeBytes: 1 };
  });
  await expect(archiveOldData(db, save)).rejects.toThrow(/1200 orders of \d+ archived but 1201 to delete/);
  expect(await count("orders")).toBe(1203);
  expect(await count("archives")).toBe(0);
});

test("the app can delete only through the archive, and never recent data", async () => {
  await expect(db.query("delete from orders")).rejects.toThrow(/permission denied/);
  await expect(db.query("delete from reviews")).rejects.toThrow(/permission denied/);
  await expect(db.query("delete from webhook_events")).rejects.toThrow(/permission denied/);
  await expect(db.query("select delete_archived_messages(date_trunc('month', now())::date, 0)")).rejects.toThrow(/has not been over for a week/);
  await expect(db.query("select delete_archived_orders($1::int, 1)", [old + 1])).rejects.toThrow(/not all more than 3 years old/);
  await admin.exec("reset role; set role anon");
  await expect(admin.query(`select delete_archived_orders(${old}, 1200)`)).rejects.toThrow(/permission denied/);
  await expect(admin.query("select delete_archived_messages('2026-01-01', 0)")).rejects.toThrow(/permission denied/);
});
