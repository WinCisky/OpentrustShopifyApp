import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getDb } from "./db.server";
import { backUpIfDue, type MakeBackup } from "./models/backups.server";
import supabaseCa from "./supabase-ca.crt?raw";

const EVERY_MS = 15 * 60_000;
const SECRETS = ["BACKUP_DATABASE_URL", "BACKUP_BUCKET", "BACKUP_AWS_ACCESS_KEY_ID", "BACKUP_AWS_SECRET_ACCESS_KEY"] as const;

/** Saves the whole database to S3 once a day, after 3:00 UTC. S3 deletes each copy after 7 days. */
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
      if (made) console.log(`[backup] saved ${made.file}, ${(made.sizeBytes / 1e6).toFixed(1)} MB`);
    } catch (error) {
      console.error("[backup] failed, will try again:", error);
    } finally {
      running = false;
    }
  };
  setTimeout(run, 30_000);
  setInterval(run, EVERY_MS);
}

const makeBackup: MakeBackup = async (startedAt) => {
  const folder = await mkdtemp(join(tmpdir(), "backup-"));
  try {
    const path = join(folder, "database.dump");
    await dump(process.env.BACKUP_DATABASE_URL!, path, folder);
    const { size } = await stat(path);
    const file = `daily/${startedAt.toISOString().slice(0, 19).replaceAll(":", "-")}.dump`;
    await upload(path, size, file);
    return { file, sizeBytes: size };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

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

async function upload(path: string, size: number, file: string) {
  const client = new S3Client({
    region: process.env.AWS_REGION,
    // Can only add new files: not read, replace or delete them.
    credentials: {
      accessKeyId: process.env.BACKUP_AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.BACKUP_AWS_SECRET_ACCESS_KEY!,
    },
  });
  await client.send(
    new PutObjectCommand({
      Bucket: process.env.BACKUP_BUCKET,
      Key: file,
      Body: createReadStream(path),
      ContentLength: size,
      IfNoneMatch: "*",
    }),
    { abortSignal: AbortSignal.timeout(5 * 60_000) },
  );
}
