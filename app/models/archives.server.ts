import type { Db } from "../db.server";

/** Saves the lines in a file and reads it back: it throws unless the saved copy is the same. */
export type SaveForGood = (file: string, lines: AsyncIterable<string>) => Promise<{ sizeBytes: number }>;

interface Period {
  kind: "month" | "year";
  period: string;
  from: string;
  to: string;
}

const PAGE = 500;
// Privacy requests stay, as proof, and so do messages that failed, to be looked into.
const MESSAGES = "topic in ('orders/paid', 'app/uninstalled') and processed_at is not null";
/** Files have one JSON object per line: {"table": "orders", "row": {...}}. */
const lineOf = (table: string, row: string) => `{"table":"${table}","row":${row}}`;

/**
 * Moves old data out of the database, all of it: the messages received from Shopify, one file a month, a week after the
 * month is over; and everything about the orders of a year, in one file, once they are all more than 3 years old.
 * Reviews, and the orders they belong to, are in the file and stay in the database too.
 */
export async function archiveOldData(db: Db, save: SaveForGood) {
  const done = [];
  for (const due of await duePeriods(db)) {
    const file = `${due.kind}s/${due.period}.jsonl.gz`;
    const tally = { lines: 0, toDelete: 0 };
    const { sizeBytes } = await save(file, due.kind === "month" ? monthOf(db, due, tally) : yearOf(db, due, tally));
    await db.tx(async (tx) => {
      if (due.kind === "month") await tx.query("select delete_archived_messages($1::date, $2::int)", [`${due.period}-01`, tally.toDelete]);
      else await tx.query("select delete_archived_orders($1::int, $2::int)", [Number(due.period), tally.toDelete]);
      await tx.query("insert into archives (kind, period, file, row_count, size_bytes) values ($1, $2, $3, $4, $5)", [
        due.kind,
        due.period,
        file,
        tally.lines,
        sizeBytes,
      ]);
    });
    done.push({ file, lines: tally.lines, deleted: tally.toDelete, sizeBytes });
  }
  return done;
}

/** A period already archived is never due again: saving it a second time would replace the file with what little is left. */
async function duePeriods(db: Db) {
  const { rows } = await db.query<Period>(
    `select * from (
       select 'month' as kind, to_char(m, 'YYYY-MM') as period,
         (m at time zone 'utc')::text as "from", ((m + interval '1 month') at time zone 'utc')::text as "to"
       from (select distinct date_trunc('month', received_at at time zone 'utc') as m from webhook_events where ${MESSAGES}) months
       where m + interval '1 month 7 days' <= now() at time zone 'utc'
       union all
       select 'year', to_char(y, 'YYYY'), (y at time zone 'utc')::text, ((y + interval '1 year') at time zone 'utc')::text
       from (select distinct date_trunc('year', created_at at time zone 'utc') as y from orders
         where created_at < now() - interval '3 years') years
       where y + interval '4 years' <= now() at time zone 'utc'
     ) due
     where not exists (select 1 from archives a where a.kind = due.kind and a.period = due.period)
     order by kind, period`,
  );
  return rows;
}

interface Tally {
  lines: number;
  toDelete: number;
}

async function* monthOf(db: Db, { from, to }: Period, tally: Tally) {
  for (let last = "0"; ; ) {
    const { rows } = await db.query<{ id: string; row: string }>(
      `select w.id::text as id, to_jsonb(w)::text as row from webhook_events w
       where received_at >= $1 and received_at < $2 and ${MESSAGES} and w.id > $3::bigint order by w.id limit ${PAGE}`,
      [from, to, last],
    );
    for (const { row } of rows) {
      tally.lines++;
      tally.toDelete++;
      yield lineOf("webhook_events", row);
    }
    if (rows.length < PAGE) return;
    last = rows[rows.length - 1].id;
  }
}

async function* yearOf(db: Db, { from, to }: Period, tally: Tally) {
  for (let last = "00000000-0000-0000-0000-000000000000"; ; ) {
    const { rows } = await db.query<{ id: string; row: string; reviewed: boolean }>(
      `select o.id, to_jsonb(o)::text as row, exists (select 1 from reviews r where r.order_id = o.id) as reviewed
       from orders o where o.created_at >= $1 and o.created_at < $2 and o.id > $3::uuid order by o.id limit ${PAGE}`,
      [from, to, last],
    );
    for (const { row, reviewed } of rows) {
      tally.lines++;
      if (!reviewed) tally.toDelete++;
      yield lineOf("orders", row);
    }
    // After their orders: scripts/redact-archive.mjs relies on this.
    for (const table of ["order_items", "reviews", "review_emails"]) {
      const related = await db.query<{ row: string }>(
        `select to_jsonb(t)::text as row from ${table} t where t.order_id = any($1::uuid[]) order by t.order_id`,
        [rows.map((order) => order.id)],
      );
      for (const { row } of related.rows) {
        tally.lines++;
        yield lineOf(table, row);
      }
    }
    if (rows.length < PAGE) break;
    last = rows[rows.length - 1].id;
  }
  // They stay in the database too: they are few, and unsubscribed people must never be emailed again.
  for (const [table, date] of [["store_events", "occurred_at"], ["redacted", "created_at"]]) {
    const { rows } = await db.query<{ row: string }>(
      `select to_jsonb(t)::text as row from ${table} t where t.${date} >= $1 and t.${date} < $2 order by t.id`,
      [from, to],
    );
    for (const { row } of rows) {
      tally.lines++;
      yield lineOf(table, row);
    }
  }
}
