// Removes from the Glacier archive the personal data of customers, or stores, that asked for it. Run it by hand.
// Shopify allows 30 days. Without --apply it only shows what would change.
//
//   node scripts/redact-archive.mjs <supabase project> <archive bucket> [--apply]
//
// It uses your own access: sign in first with `supabase login` and `aws login`.
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createGunzip, createGzip } from "node:zlib";

/** The same rules as app/models/privacy.server.ts. The function returned gives back the same line when nothing has to go. */
export function redactor(requests) {
  const orders = new Set();
  const concerns = (shop, emails, customerId, orderId) =>
    requests.some(
      (request) =>
        request.shop === shop &&
        (request.whole_store ||
          (request.email && emails.some((email) => email?.toLowerCase() === request.email)) ||
          (request.customer_id && String(customerId) === request.customer_id) ||
          request.order_ids?.includes(String(orderId))),
    );
  return (line) => {
    const { table, row } = JSON.parse(line);
    if (table === "webhook_events" && row.payload) {
      const { email, contact_email, customer, id } = row.payload;
      if (!concerns(row.shop, [email, contact_email, customer?.email], customer?.id, id)) return line;
      row.payload = null;
    } else if (table === "orders" && row.email !== "redacted@opentrust.it") {
      if (!concerns(row.shop, [row.email], row.customer_id, row.shopify_order_id)) return line;
      orders.add(row.id);
      Object.assign(row, { email: "redacted@opentrust.it", name: "", customer_id: null });
    } else if (table === "reviews" && orders.has(row.order_id) && row.name !== "Anonymous") {
      row.name = "Anonymous";
    } else return line;
    return JSON.stringify({ table, row });
  };
}

/** Writes the file again without that data, and returns how many lines there are and how many changed. */
export async function redactFile(from, to, requests) {
  const redact = redactor(requests);
  const count = { lines: 0, changed: 0 };
  await pipeline(
    createReadStream(from),
    createGunzip(),
    async function* (text) {
      for await (const line of createInterface({ input: text, crlfDelay: Infinity })) {
        const clean = redact(line);
        count.lines++;
        if (clean !== line) count.changed++;
        yield `${clean}\n`;
      }
    },
    createGzip(),
    createWriteStream(to),
  );
  return count;
}

async function main([project, bucket, flag]) {
  if (!project || !bucket || (flag && flag !== "--apply")) throw new Error("usage: node scripts/redact-archive.mjs <supabase project> <archive bucket> [--apply]");
  const env = { ...process.env, PATH: `${process.env.PATH}:${homedir()}/.local/bin` }; // where the AWS tool installs itself
  const run = async (command, args) => (await promisify(execFile)(command, args, { maxBuffer: 64e6, env })).stdout;
  const query = async (sql, ...options) =>
    JSON.parse((await run("supabase", ["db", "query", `--remote=${project}`, "--output-format", "json", ...options, sql])).replace(/^[^{]*/, "")).rows;
  const s3 = (action, file, ...args) => run("aws", ["s3api", action, "--region", "eu-north-1", "--bucket", bucket, "--key", file, "--output", "json", ...args]);

  const requests = await query(
    "select id::text, shop, whole_store, email, customer_id::text, order_ids::text[], requested_at::date::text as day from archive_redactions where done_at is null order by id",
    "--read-only",
  );
  if (!requests.length) return console.log("No request to carry out.");
  for (const { id, shop, whole_store, day } of requests) console.log(`request ${id} of ${day}: ${whole_store ? "the whole store" : "one customer"} of ${shop}`);
  const archives = await query("select file, row_count from archives order by file", "--read-only");

  const folder = await mkdtemp(join(tmpdir(), "redact-"));
  try {
    for (const { file, row_count } of archives) {
      const old = join(folder, "old.gz"), clean = join(folder, "clean.gz"), saved = join(folder, "saved.gz");
      await s3("get-object", file, old);
      const { lines, changed } = await redactFile(old, clean, requests);
      if (lines !== row_count) throw new Error(`${file} has ${lines} rows instead of ${row_count}: look at its previous versions in S3 before going on`);
      console.log(`${file}: ${changed} of ${lines} rows ${flag ? "cleaned" : "to clean"}`);
      if (!flag) continue;
      if (changed) {
        await s3("put-object", file, "--body", clean, "--storage-class", "GLACIER_IR");
        await s3("get-object", file, saved);
        const check = await redactFile(saved, clean, requests);
        if (check.lines !== lines || check.changed) throw new Error(`${file} was not saved correctly: the previous version is still in S3`);
      }
      // The file is complete and clean: older versions, which may still have the data, go for ever.
      const { Versions } = JSON.parse(await run("aws", ["s3api", "list-object-versions", "--region", "eu-north-1", "--bucket", bucket, "--prefix", file, "--output", "json"]));
      for (const { Key, VersionId, IsLatest } of Versions) if (Key === file && !IsLatest) await s3("delete-object", file, "--version-id", VersionId);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  if (!flag) return console.log("Nothing was changed. Add --apply to do it.");
  await query(`update archive_redactions set done_at = now(), email = null, customer_id = null, order_ids = null where id in (${requests.map(({ id }) => Number(id)).join()})`, "--yes");
  console.log("Done.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
