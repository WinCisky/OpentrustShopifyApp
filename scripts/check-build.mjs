// Starts the built app on a throwaway database and saves the settings the way the Shopify admin does:
// https outside, http between Fly's proxy and the app. Run it after `npm run build`.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const HOST = "opentrust.fly.dev", SHOP = "demo.myshopify.com", KEY = "key", SECRET = "secret", DB_PORT = 55433, PORT = 8098;
const db = new PGlite({ extensions: { uuid_ossp } });
await db.exec("create role anon; create role authenticated; create role service_role;");
for (const file of readdirSync("supabase/migrations").sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
const now = Math.floor(Date.now() / 1000);
await db.query("insert into shopify_sessions (id, shop, data) values ($1, $2, $3::jsonb)", [`offline_${SHOP}`, SHOP, JSON.stringify([
  ["id", `offline_${SHOP}`], ["shop", SHOP], ["state", ""], ["isOnline", false], ["scope", "read_orders"], ["accessToken", "test"], ["expires", (now + 86400) * 1000],
])]);
await db.query("insert into stores (shop, shown_name) values ($1, 'Before') on conflict (shop) do nothing", [SHOP]);
const sockets = new PGLiteSocketServer({ db, host: "127.0.0.1", port: DB_PORT, maxConnections: 10 });
await sockets.start();

const app = spawn("node_modules/.bin/react-router-serve", ["./build/server/index.js"], {
  env: { PATH: process.env.PATH, NODE_ENV: "production", PORT, DATABASE_URL: `postgres://postgres@127.0.0.1:${DB_PORT}/postgres`, SHOPIFY_API_KEY: KEY, SHOPIFY_API_SECRET: SECRET, SCOPES: "read_orders", SHOPIFY_APP_URL: `https://${HOST}` },
});
let log = "";
for (const stream of [app.stdout, app.stderr]) stream.on("data", (chunk) => (log += chunk));

const send = (method, path, headers = {}, body = "") => new Promise((resolve, reject) => {
  const request = http.request({ host: "127.0.0.1", port: PORT, method, path, headers: { host: HOST, "x-forwarded-proto": "https", ...headers } }, (response) => {
    let text = ""; response.on("data", (chunk) => (text += chunk)); response.on("end", () => resolve({ status: response.statusCode, text }));
  });
  request.on("error", reject); request.end(body);
});
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: `https://${SHOP}/admin`, dest: `https://${SHOP}`, aud: KEY, sub: "1", iat: now, nbf: now - 5, exp: now + 60, jti: "1", sid: "1" })}`;
const token = `${unsigned}.${createHmac("sha256", SECRET).update(unsigned).digest("base64url")}`;
const save = (name, origin, bearer = token) => send("POST", "/app.data?index", { origin, authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded" },
  new URLSearchParams({ shown_name: name, shown_email: "shop@example.com", shown_shop: "example.com" }).toString());
const savedName = async () => (await db.query("select shown_name from stores where shop = $1", [SHOP])).rows[0].shown_name;

let failed = false;
const check = (name, ok, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (${detail})`}`); failed ||= !ok; };
try {
  for (let i = 0; i < 80 && !(await send("GET", "/healthz").catch(() => null)); i++) await new Promise((done) => setTimeout(done, 250));
  const good = await save("After", `https://${HOST}`);
  check("settings are saved from the Shopify admin", good.status === 200 && (await savedName()) === "After", `status ${good.status}, name ${await savedName()}`);
  const foreign = await save("Attack", "https://evil.example");
  check("a request from another site is refused", foreign.status === 400 && (await savedName()) !== "Attack", `status ${foreign.status}`);
  const forged = await save("Attack", `https://${HOST}`, `${unsigned}.wrong`);
  check("a forged token is refused", (await savedName()) !== "Attack", `status ${forged.status}`);
} finally {
  app.kill(); await sockets.stop();
}
if (failed) console.log(log.slice(-1500));
process.exit(failed ? 1 : 0);
