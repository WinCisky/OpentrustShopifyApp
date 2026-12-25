// Starts the built app on a throwaway database, with a fake Amazon SES, and uses it the way people do:
// a merchant saves the settings, a customer gets the email, writes a review and unsubscribes, the merchant hides the review.
// As on Fly, it is https outside and http between the proxy and the app. Run it after `npm run build`.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const HOST = "opentrust.fly.dev", SHOP = "demo.myshopify.com", OTHER = "other.myshopify.com", KEY = "key", SECRET = "secret", DB_PORT = 55433, PORT = 8098, SES_PORT = 8097;
const db = new PGlite({ extensions: { uuid_ossp } });
await db.exec("create role anon; create role authenticated; create role service_role;");
for (const file of readdirSync("supabase/migrations").sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
const now = Math.floor(Date.now() / 1000);
for (const shop of [SHOP, OTHER]) await db.query("insert into shopify_sessions (id, shop, data) values ($1, $2, $3::jsonb)", [`offline_${shop}`, shop, JSON.stringify([
  ["id", `offline_${shop}`], ["shop", shop], ["state", ""], ["isOnline", false], ["scope", "read_orders"], ["accessToken", "test"], ["expires", (now + 86400) * 1000],
])]);
await db.query("insert into stores (shop, shown_name) values ($1, 'Before') on conflict (shop) do nothing", [SHOP]);
// Due only because the settings saved below ask to wait 30 days.
const order = (await db.query("insert into orders (shop, email, name, customer_locale, shopify_order_id, created_at) values ($1, 'anna@example.com', 'Anna', 'it', 1, now() - interval '31 days') returning id", [SHOP])).rows[0].id;
const sockets = new PGLiteSocketServer({ db, host: "127.0.0.1", port: DB_PORT, maxConnections: 10 });
await sockets.start();

const emails = [];
const ses = http.createServer((request, response) => {
  let body = ""; request.on("data", (chunk) => (body += chunk)); request.on("end", () => {
    emails.push({ path: request.url, signed: /^AWS4-HMAC-SHA256 /.test(request.headers.authorization ?? ""), ...JSON.parse(body) });
    response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ MessageId: "fake-1" }));
  });
}).listen(SES_PORT, "127.0.0.1");

const app = spawn("node_modules/.bin/react-router-serve", ["./build/server/index.js"], {
  env: { PATH: process.env.PATH, NODE_ENV: "production", PORT, DATABASE_URL: `postgres://postgres@127.0.0.1:${DB_PORT}/postgres`, SHOPIFY_API_KEY: KEY, SHOPIFY_API_SECRET: SECRET, SCOPES: "read_orders", SHOPIFY_APP_URL: `https://${HOST}`,
    EMAILS: "on", AWS_REGION: "eu-north-1", AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test", AWS_ENDPOINT_URL_SESV2: `http://127.0.0.1:${SES_PORT}` },
});
let log = "";
for (const stream of [app.stdout, app.stderr]) stream.on("data", (chunk) => (log += chunk));

const send = (method, path, headers = {}, body = "") => new Promise((resolve, reject) => {
  const request = http.request({ host: "127.0.0.1", port: PORT, method, path, headers: { host: HOST, "x-forwarded-proto": "https", ...headers } }, (response) => {
    let text = ""; response.on("data", (chunk) => (text += chunk)); response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, text }));
  });
  request.on("error", reject); request.end(body);
});
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const unsignedFor = (shop) => `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: `https://${shop}/admin`, dest: `https://${shop}`, aud: KEY, sub: "1", iat: now, nbf: now - 5, exp: now + 60, jti: "1", sid: "1" })}`;
const tokenFor = (shop) => `${unsignedFor(shop)}.${createHmac("sha256", SECRET).update(unsignedFor(shop)).digest("base64url")}`;
const post = (origin, bearer, form) => send("POST", "/app.data?index", { origin, authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded" }, new URLSearchParams(form).toString());
const save = (name, origin, bearer = tokenFor(SHOP)) => post(origin, bearer, { shown_name: name, shown_email: "shop@example.com", shown_shop: "example.com", review_delay_days: "30" });
const saved = async () => (await db.query("select shown_name, review_delay_days from stores where shop = $1", [SHOP])).rows[0];
const savedName = async () => (await saved()).shown_name;

let failed = false;
const check = (name, ok, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (${detail})`}`); failed ||= !ok; };
try {
  for (let i = 0; i < 80 && !(await send("GET", "/healthz").catch(() => null)); i++) await new Promise((done) => setTimeout(done, 250));
  const good = await save("After", `https://${HOST}`);
  check("settings are saved from the Shopify admin", good.status === 200 && (await savedName()) === "After" && (await saved()).review_delay_days === 30, `status ${good.status}, name ${await savedName()}`);
  const foreign = await save("Attack", "https://evil.example");
  check("a request from another site is refused", foreign.status === 400 && (await savedName()) !== "Attack", `status ${foreign.status}`);
  const forged = await save("Attack", `https://${HOST}`, `${unsignedFor(SHOP)}.wrong`);
  check("a forged token is refused", (await savedName()) !== "Attack", `status ${forged.status}`);

  for (let i = 0; i < 60 && !(await db.query("select 1 from orders where sent")).rows.length; i++) await new Promise((done) => setTimeout(done, 250));
  const [email] = emails;
  const simple = email?.Content?.Simple;
  const link = simple?.Headers?.find((header) => header.Name === "List-Unsubscribe")?.Value.slice(1, -1) ?? "";
  check("the due email is sent once, signed and to the right person", emails.length === 1 && email.signed && email.path === "/v2/email/outbound-emails"
    && email.FromEmailAddress === '"After via Opentrust" <review@opentrust.it>' && email.Destination.ToAddresses[0] === "anna@example.com" && simple.Body.Html.Data.includes(`https://opentrust.it/review/${SHOP}/${order}`), JSON.stringify(emails).slice(0, 600));

  const site = { origin: "https://opentrust.it", "content-type": "application/json" };
  const asked = await send("OPTIONS", `/api/reviews/${order}`, { origin: site.origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" });
  check("opentrust.it may send reviews", asked.status === 204 && asked.headers["access-control-allow-origin"] === site.origin && asked.headers["access-control-allow-headers"] === "content-type", `status ${asked.status}`);
  const review = await send("POST", `/api/reviews/${order}`, site, JSON.stringify({ description: "Ottimo", score: 5, name: "" }));
  const again = await send("POST", `/api/reviews/${order}`, site, JSON.stringify({ description: "Again", score: 1 }));
  const [row] = (await db.query("select name, description, score from reviews")).rows;
  check("a review is saved once", review.status === 201 && again.status === 409 && row?.description === "Ottimo" && row.name === "Anna", `status ${review.status} and ${again.status}`);

  const page = await send("GET", "/app.data", { authorization: `Bearer ${tokenFor(SHOP)}` });
  check("the merchant sees the review, without the customer's email", page.status === 200 && page.text.includes("Ottimo") && page.text.includes("ann•••") && !page.text.includes("anna@example.com"), `status ${page.status}`);
  const hide = (hidden, shop = SHOP) => post(`https://${HOST}`, tokenFor(shop), { review: order, hidden });
  const published = async () => (await db.query("select 1 from shop_reviews")).rows.length;
  const theirs = await hide(true, OTHER);
  check("another store cannot hide it", theirs.status === 400 && (await published()) === 1, `status ${theirs.status}`);
  const hiding = await hide(true);
  check("the merchant hides it from the public", hiding.status === 200 && (await published()) === 0, `status ${hiding.status}`);
  const showing = await hide(false, OTHER);
  check("another store cannot show it", showing.status === 400 && (await published()) === 0, `status ${showing.status}`);
  const shown = await hide(false);
  check("the merchant shows it again", shown.status === 200 && (await published()) === 1, `status ${shown.status}`);

  // opentrust.it passes these on to the app (public/_redirects in the site's repository).
  const path = new URL(link).pathname;
  const removed = async () => (await db.query("select count(*)::int as n from redacted")).rows[0].n;
  const opened = await send("GET", path);
  check("opening the unsubscribe link changes nothing", opened.status === 200 && opened.text.includes("<button>") && (await removed()) === 0, `status ${opened.status}`);
  const oneClick = await send("POST", path, { "content-type": "application/x-www-form-urlencoded" }, "List-Unsubscribe=One-Click");
  const button = await send("POST", path, { origin: site.origin, "content-type": "application/x-www-form-urlencoded" });
  check("unsubscribing works from the email app and from the page", oneClick.status === 200 && button.status === 200 && (await removed()) === 1, `status ${oneClick.status} and ${button.status}`);
} catch (error) {
  check("the checks run to the end", false, error.message);
} finally {
  ses.close(); app.kill(); await sockets.stop();
}
if (failed) console.log(log.slice(-1500));
process.exit(failed ? 1 : 0);
