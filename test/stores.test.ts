import { expect, it } from "vitest";
import { Session } from "@shopify/shopify-api";
import { setDb } from "../app/db.server";
import { getStorePage, parseSettings, saveSettings } from "../app/models/stores.server";
import { sessionStorage } from "../app/session-storage.server";
import { asApp, createTestDb, SHOP } from "./helpers";

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

it("keeps existing data and estimates the install date from the first order", async () => {
  const { db } = await createTestDb((admin) =>
    admin.exec(`
      insert into stores (shop, name, email) values ('${SHOP}', 'Demo', 'owner@demo.com'), ('new.myshopify.com', 'New', 'x@y.com');
      insert into orders (shop, email, created_at) values ('${SHOP}', 'a@b.com', '2024-05-01'), ('${SHOP}', 'c@d.com', now());`),
  );
  const { rows } = await db.query("select shop, installed_at, orders_total::int, orders_30d::int, installed from store_status order by shop");
  expect(rows).toEqual([
    { shop: SHOP, installed_at: new Date("2024-05-01"), orders_total: 2, orders_30d: 1, installed: true },
    { shop: "new.myshopify.com", installed_at: null, orders_total: 0, orders_30d: 0, installed: true },
  ]);
});

it("saves store settings and shows them again", async () => {
  const { admin, db } = await createTestDb();
  await asApp(admin);
  const { settings, valid } = parseSettings(form({ shown_name: " My Shop ", shown_email: "hi@shop.com", shown_shop: "https://Shop.com/it", review_delay_days: "14" }));
  expect(valid).toBe(true);
  expect((await getStorePage(db, SHOP)).review_delay_days).toBe(7);
  await saveSettings(db, SHOP, settings);
  expect(await getStorePage(db, SHOP)).toEqual({
    shown_name: "My Shop", shown_email: "hi@shop.com", shown_shop: "shop.com", review_delay_days: 14, orders_30d: 0, reviews: 0,
  });
});

it("refuses settings that would break emails or pages", () => {
  const { errors } = parseSettings(form({ shown_name: "<b>x</b>", shown_email: "nope", shown_shop: "java script", review_delay_days: "2" }));
  expect(Object.keys(errors)).toEqual(["shown_name", "shown_email", "shown_shop", "review_delay_days"]);
  const refused = (shown_name: string) => Boolean(parseSettings(form({ shown_name })).errors.shown_name);
  expect(["Win at https://evil.com", "www.evil.com", "evil.com/prize", "x".repeat(61), ""].every(refused)).toBe(true);
  expect(["Caffè & Tè 24.it", "Tom/Jerry", "O'Neil \"Best\" Shop"].some(refused)).toBe(false);
});

it("accepts a wait from 3 to 90 days, also in the database", async () => {
  const accepted = (days: string) => !parseSettings(form({ review_delay_days: days })).errors.review_delay_days;
  expect(["3", "90"].every(accepted)).toBe(true);
  expect(["2", "91", "", "7.5", "-7", "abc"].some(accepted)).toBe(false);
  const { admin } = await createTestDb();
  await expect(admin.query("insert into stores (shop, review_delay_days) values ('a', 2)")).rejects.toThrow(/review_delay_days/);
});

it("keeps sessions, including the refresh token and its expiry", async () => {
  const { admin, db } = await createTestDb();
  await asApp(admin);
  setDb(db);
  const session = new Session({
    id: `offline_${SHOP}`, shop: SHOP, state: "", isOnline: false, scope: "read_orders", accessToken: "token",
    expires: new Date("2030-01-01T00:00:00Z"), refreshToken: "refresh", refreshTokenExpires: new Date("2030-03-01T00:00:00Z"),
  });
  await sessionStorage.storeSession(session);
  await sessionStorage.storeSession(session);
  const loaded = await sessionStorage.loadSession(session.id);
  expect(loaded).toMatchObject({ accessToken: "token", refreshToken: "refresh", scope: "read_orders" });
  expect(loaded?.expires).toEqual(session.expires);
  expect(loaded?.refreshTokenExpires).toEqual(session.refreshTokenExpires);
  expect(await sessionStorage.findSessionsByShop(SHOP)).toHaveLength(1);
  await sessionStorage.deleteSessions([session.id]);
  expect(await sessionStorage.loadSession(session.id)).toBeUndefined();
});
