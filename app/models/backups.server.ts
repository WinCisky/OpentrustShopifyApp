import type { Db } from "../db.server";

export type MakeBackup = (startedAt: Date) => Promise<{ file: string; sizeBytes: number }>;

/**
 * Makes today's backup, if it is time and nobody made it yet. The row in `backups` is what prevents two at once.
 * One that failed, or that a restart interrupted, is tried again after an hour, 5 times a day at most:
 * each attempt downloads the whole database, and Supabase counts it.
 */
export async function backUpIfDue(db: Db, make: MakeBackup) {
  const { rows } = await db.query<{ day: string; started_at: Date }>(
    `insert into backups as b (day, started_at)
     select (now() at time zone 'utc')::date, now() where extract(hour from now() at time zone 'utc') >= 3
     on conflict (day) do update
       set status = 'running', attempts = b.attempts + 1, started_at = now(), error = null
       where b.status <> 'done' and b.started_at < now() - interval '1 hour' and b.attempts < 5
     returning day::text, started_at`,
  );
  if (!rows[0]) return null;
  const { day, started_at } = rows[0];
  try {
    const { file, sizeBytes } = await make(new Date(started_at));
    await db.query(
      "update backups set status = 'done', finished_at = now(), file = $2, size_bytes = $3 where day = $1",
      [day, file, sizeBytes],
    );
    return { file, sizeBytes };
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    await db.query("update backups set status = 'failed', finished_at = now(), error = $2 where day = $1", [
      day,
      message.slice(0, 1000),
    ]);
    throw error;
  }
}
