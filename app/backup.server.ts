import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { getDb } from "./db.server";
import { archiveOldData, type SaveForGood } from "./models/archives.server";
import { backUpIfDue, type MakeBackup } from "./models/backups.server";
import { addBackup, writeArchive } from "./storage.server";
import supabaseCa from "./supabase-ca.crt?raw";

const EVERY_MS = 15 * 60_000;
const SECRETS = ["BACKUP_DATABASE_URL", "BACKUP_BUCKET", "ARCHIVE_BUCKET", "BACKUP_AWS_ACCESS_KEY_ID", "BACKUP_AWS_SECRET_ACCESS_KEY"] as const;

/**
 * Saves the whole database to S3 once a day, after 3:00 UTC. S3 deletes each copy after 7 days.
 * Right after a good backup, and only then, old data moves to Amazon Glacier: if that fails, it is tried again the next day.
 */
export function startBackups() {
  const started = globalThis as { opentrustBackups?: boolean };
  if (process.env.BACKUPS !== "on" || started.opentrustBackups) return;
  const missing = SECRETS.filter((name) => !process.env[name]);
  if (missing.length) {
    console.error(`[backup] no backups: ${missing.join(", ")} not set`);
    return;
  }
  started.opentrustBackups = true;
  console.log("[backup] one a day, after 3:00 UTC");

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const made = await backUpIfDue(getDb(), makeBackup);
      if (made) {
        console.log(`[backup] saved ${made.file}, ${(made.sizeBytes / 1e6).toFixed(1)} MB`);
        await archive();
      }
    } catch (error) {
      console.error("[backup] failed, will try again:", error);
    } finally {
      running = false;
    }
  };
  setTimeout(run, 30_000);
  setInterval(run, EVERY_MS);
}

async function archive() {
  try {
    for (const { file, lines, deleted, sizeBytes } of await archiveOldData(getDb(), saveForGood))
      console.log(`[archive] ${file}: ${lines} rows saved, ${(sizeBytes / 1e6).toFixed(1)} MB, ${deleted} removed from the database`);
  } catch (error) {
    console.error("[archive] failed, will try again tomorrow:", error);
  }
}

const makeBackup: MakeBackup = (startedAt) =>
  inTemporaryFolder(async (folder) => {
    const path = join(folder, "database.dump");
    await dump(process.env.BACKUP_DATABASE_URL!, path, folder);
    const file = `daily/${startedAt.toISOString().slice(0, 19).replaceAll(":", "-")}.dump`;
    return { file, sizeBytes: await addBackup(file, path) };
  });

const saveForGood: SaveForGood = (file, lines) =>
  inTemporaryFolder(async (folder) => {
    const path = join(folder, "archive.jsonl.gz");
    const withEnds = async function* () {
      for await (const line of lines) yield `${line}\n`;
    };
    await pipeline(withEnds, createGzip(), createWriteStream(path));
    return { sizeBytes: await writeArchive(file, path) };
  });

async function inTemporaryFolder<T>(work: (folder: string) => Promise<T>) {
  const folder = await mkdtemp(join(tmpdir(), "backup-"));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function dump(databaseUrl: string, path: string, folder: string) {
  const url = new URL(databaseUrl);
  const ca = join(folder, "ca.crt");
  await writeFile(ca, supabaseCa);
  const child = spawn(
    "pg_dump",
    [
      "--format=custom",
      "--schema=public",
      "--schema=supabase_migrations",
      // Raw messages from Shopify, kept only for debugging: the orders read from them are saved.
      "--exclude-table-data=public.webhook_events",
      "--lock-wait-timeout=60s",
      `--file=${path}`,
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      signal: AbortSignal.timeout(10 * 60_000),
      // Not the app's own environment: it holds secrets that pg_dump does not need.
      env: {
        PATH: process.env.PATH,
        PGHOST: url.hostname,
        PGPORT: url.port || "5432",
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: url.pathname.slice(1),
        // Encrypted, and only to a server that proves it is Supabase, as in db.server.ts.
        ...(url.hostname.endsWith(".supabase.com") ? { PGSSLMODE: "verify-full", PGSSLROOTCERT: ca } : {}),
      },
    },
  );
  let problems = "";
  child.stderr.on("data", (chunk) => (problems = (problems + chunk).slice(-800)));
  await new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump ended with ${code}: ${problems.trim()}`))));
    // The app answers Shopify and the merchants first.
    if (child.pid) setPriority(child.pid, 10);
  });
}
