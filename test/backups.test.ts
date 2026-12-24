import { beforeEach, expect, test, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "../app/db.server";
import { backUpIfDue } from "../app/models/backups.server";
import { asAdmin, asApp, createTestDb } from "./helpers";

let admin: PGlite, db: Db;
const make = vi.fn(async () => ({ file: "daily/copy.dump", sizeBytes: 1234 }));
const row = async () => {
  await asAdmin(admin);
  const { rows } = await admin.query<Record<string, unknown>>("select status, attempts, file, size_bytes, error from backups");
  await asApp(admin);
  return rows;
};
const change = async (sql: string) => {
  await asAdmin(admin);
  await admin.exec(sql);
  await asApp(admin);
};
/** The hour is read from the database clock: this replaces it, only for the app's queries. */
const at = async (time: string) =>
  change(`create schema if not exists clock; grant usage on schema clock to opentrust_app;
    create or replace function clock.now() returns timestamptz language sql as $$ select '${time}'::timestamptz $$;
    set search_path = clock, pg_catalog, public`);

beforeEach(async () => {
  ({ admin, db } = await createTestDb());
  make.mockClear();
  await asApp(admin);
  await at("2026-12-26 03:05:00+00");
});

test("one backup a day, after 3:00 UTC", async () => {
  await at("2026-12-26 02:59:00+00");
  expect(await backUpIfDue(db, make)).toBeNull();
  await at("2026-12-26 03:05:00+00");
  expect(await backUpIfDue(db, make)).toEqual({ file: "daily/copy.dump", sizeBytes: 1234 });
  await at("2026-12-26 23:50:00+00");
  expect(await backUpIfDue(db, make)).toBeNull();
  await at("2026-12-27 03:01:00+00");
  expect(await backUpIfDue(db, make)).not.toBeNull();
  expect(make).toHaveBeenCalledTimes(2);
  expect(await row()).toHaveLength(2);
});

test("a failed backup is recorded and tried again after an hour, 5 times at most", async () => {
  make.mockRejectedValue(new Error("no space"));
  await expect(backUpIfDue(db, make)).rejects.toThrow("no space");
  expect(await row()).toMatchObject([{ status: "failed", attempts: 1, error: "Error: no space" }]);
  await at("2026-12-26 03:50:00+00");
  expect(await backUpIfDue(db, make)).toBeNull();
  for (const hour of ["05", "07", "09", "11"]) {
    await at(`2026-12-26 ${hour}:00:00+00`);
    await expect(backUpIfDue(db, make)).rejects.toThrow();
  }
  await at("2026-12-26 13:00:00+00");
  expect(await backUpIfDue(db, make)).toBeNull();
  expect(make).toHaveBeenCalledTimes(5);
  make.mockResolvedValue({ file: "daily/copy.dump", sizeBytes: 1234 });
});

test("two machines never make the same backup, and an interrupted one is made again", async () => {
  let finish = () => {};
  const slow = vi.fn(() => new Promise<{ file: string; sizeBytes: number }>((done) => (finish = () => done({ file: "a", sizeBytes: 1 }))));
  const first = backUpIfDue(db, slow);
  await vi.waitFor(() => expect(slow).toHaveBeenCalled());
  expect(await backUpIfDue(db, make)).toBeNull();
  await at("2026-12-26 04:10:00+00");
  expect(await backUpIfDue(db, make)).not.toBeNull();
  finish();
  await first;
  expect(await row()).toMatchObject([{ status: "done", attempts: 2 }]);
});

test("the backup role reads every table, also future ones, and writes nothing", async () => {
  await asAdmin(admin);
  await admin.exec("create table later (id serial primary key)");
  await admin.exec("insert into stores (shop) values ('demo.myshopify.com')");
  const { rows } = await admin.query<{ missing: string[] | null }>(
    `select array_agg(c.relname) as missing from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'S')
       and not has_table_privilege('opentrust_backup', c.oid, 'select')`,
  );
  expect(rows[0].missing).toBeNull();
  await admin.exec("set role opentrust_backup");
  expect((await admin.query("select shop from stores")).rows).toHaveLength(1);
  await expect(admin.query("update stores set name = 'x'")).rejects.toThrow(/permission denied/);
  await expect(admin.query("delete from orders")).rejects.toThrow(/permission denied/);
});
