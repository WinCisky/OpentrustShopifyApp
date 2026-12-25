import type { Db } from "../db.server";

const SITE = "https://opentrust.it";
/** An order is dropped if its email is this late, so a long stop never ends in a flood of old emails. */
const MAX_LATE_DAYS = 14;
/** Who orders often from the same store is asked only once in this time: repeated requests end up marked as spam. */
const ONE_EVERY_DAYS = 30;
/** Older orders are never emailed. The indexes orders_due_idx and orders_person_idx start from the same date. */
const SINCE = "'2026-11-01 00:00:00+00'";
/**
 * Mail providers distrust a new sender that starts big. Until this many emails have been sent, at most so many a day.
 * It takes about three weeks, then EMAIL_DAILY_LIMIT applies.
 */
const WARM_UP = [
  { until: 60, perDay: 20 },
  { until: 210, perDay: 50 },
  { until: 510, perDay: 100 },
  { until: 1_500, perDay: 200 },
  { until: 5_000, perDay: 500 },
];

export interface Email {
  to: string;
  fromName: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
}
/** Returns the provider's message id. Throws EmailRejected when trying again would be useless or unsafe. */
export type SendEmail = (email: Email) => Promise<string>;
export class EmailRejected extends Error {}

interface Job {
  order_id: string;
  token: string;
  email: string;
  name: string;
  locale: string;
  shop: string;
  store: string;
  reply_to: string | null;
  order_name: string | null;
}

/** Same hash the previous email script used, so old unsubscribes still count. */
const hashOf = (column: string) => `encode(sha256(convert_to(lower(trim(${column})), 'UTF8')), 'hex')`;

/** How many emails may leave now: the ones allowed in a day are spread over its 24 hours. */
export async function allowance(db: Db, maxPerDay: number) {
  const { rows: [{ hour, day, total }] } = await db.query<{ hour: number; day: number; total: number }>(
    `select count(*) filter (where sent_at > now() - interval '1 hour')::int as hour, count(*)::int as day,
       (select count(*)::int from (select 1 from review_emails where sent_at is not null limit ${WARM_UP.at(-1)!.until}) e) as total
     from review_emails where sent_at > now() - interval '24 hours'`,
  );
  const perDay = Math.min(maxPerDay, WARM_UP.find((step) => total < step.until)?.perDay ?? maxPerDay);
  return Math.max(0, Math.min(perDay - day, Math.ceil(perDay / 24) - hour));
}

/**
 * Books the next email. Even with two copies of the app running, only one gets each order.
 * The latest due order goes first: when not all can be asked, it is better to ask who remembers the order best.
 */
async function claimNext(db: Db, onlyShop: string | null): Promise<Job | undefined> {
  const { rows } = await db.query<Job>(
    `with due as (
       select o.id from orders o join stores s on s.shop = o.shop
       where not o.sent and o.email is not null and o.created_at >= ${SINCE}
         and s.uninstalled_at is null
         -- The old app missed some uninstalls: a store counts only once the new app has received an order from it.
         and exists (select 1 from orders n where n.shop = o.shop and n.shopify_order_id is not null)
         and case when $1::text is null
           then o.is_test is not true
             and o.created_at <= now() - make_interval(days => s.review_delay_days)
             and o.created_at > now() - make_interval(days => s.review_delay_days + ${MAX_LATE_DAYS})
             and not exists (select 1 from orders p join review_emails e on e.order_id = p.id
               where p.shop = o.shop and lower(trim(p.email)) = lower(trim(o.email))
                 and p.email is not null and p.created_at >= ${SINCE}
                 and e.status in ('sending', 'sent') and e.updated_at > now() - interval '${ONE_EVERY_DAYS} days')
           else o.shop = $1 and o.created_at > now() - make_interval(days => ${MAX_LATE_DAYS}) end
         and not exists (select 1 from redacted r where r.email_hash = ${hashOf("o.email")})
         and not exists (select 1 from review_emails e where e.order_id = o.id
           and (e.status <> 'waiting' or e.next_attempt_at > now()))
       order by o.created_at desc limit 1
       for update of o skip locked
     ), claimed as (
       insert into review_emails (order_id) select id from due
       on conflict (order_id) do update set status = 'sending', attempts = review_emails.attempts + 1, updated_at = now()
         where review_emails.status = 'waiting'
       returning order_id, token
     )
     select c.order_id, c.token, o.email, o.name, coalesce(o.customer_locale, 'en') as locale, o.shop, o.order_name,
       coalesce(nullif(trim(s.shown_name), ''), nullif(trim(s.name), ''), o.shop) as store, s.shown_email as reply_to
     from claimed c join orders o on o.id = c.order_id join stores s on s.shop = o.shop`,
    [onlyShop],
  );
  return rows[0];
}

export async function sendDueEmails(
  db: Db,
  send: SendEmail,
  options: { limit: number; onlyShop?: string | null; pauseMs?: number },
) {
  const { limit, onlyShop = null, pauseMs = 1_100 } = options;
  const result = { sent: 0, failed: 0, stopped: null as string | null };

  // The app stopped halfway through these: they may have left, and nobody should get two.
  await db.query(
    `update review_emails set status = 'failed', error = 'interrupted, not sent again', updated_at = now()
     where status = 'sending' and updated_at < now() - interval '10 minutes'`,
  );

  for (let left = limit; left > 0; left--) {
    const job = await claimNext(db, onlyShop);
    if (!job) break;

    let messageId: string;
    try {
      messageId = await send(buildEmail(job));
    } catch (error) {
      const reason = withoutAddresses(error instanceof Error ? error.message : String(error));
      if (error instanceof EmailRejected) {
        await db.query(
          "update review_emails set status = 'failed', error = $2, updated_at = now() where order_id = $1",
          [job.order_id, reason],
        );
        result.failed++;
        continue;
      }
      // The provider is unavailable or misconfigured: the others would fail too, so try again later.
      await db.query(
        `update review_emails set status = 'waiting', error = $2, updated_at = now(),
           next_attempt_at = now() + make_interval(mins => least(attempts * 10, 360)) where order_id = $1`,
        [job.order_id, reason],
      );
      result.stopped = reason;
      break;
    }

    await db.tx(async (tx) => {
      await tx.query(
        `update review_emails set status = 'sent', sent_at = now(), message_id = $2, error = null, updated_at = now()
         where order_id = $1`,
        [job.order_id, messageId],
      );
      await tx.query("update orders set sent = true where id = $1", [job.order_id]);
    });
    result.sent++;
    if (left > 1) await new Promise((done) => setTimeout(done, pauseMs)); // slowly: mail providers distrust bursts
  }
  return result;
}

const withoutAddresses = (text: string) => text.replace(/[^\s<>"',:;]+@[^\s<>"',:;]+/g, "<address>").slice(0, 500);

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const TEXTS = {
  it: {
    subject: (store: string) => `Com'è andato il tuo ordine su ${store}?`,
    hello: "Ciao",
    intro: (store: string, order: string) => `di recente hai fatto un ordine${order} su ${store}. Com'è andata?`,
    ask: "Scrivi due righe e dai un voto da 1 a 5: basta un minuto. La recensione sarà pubblica.",
    button: "Scrivi la recensione",
    why: (store: string) => `Ti scriviamo una volta sola per questo ordine. Opentrust (opentrust.it) raccoglie le recensioni per conto di ${store}.`,
    unsubscribe: "Non voglio più ricevere queste email",
  },
  en: {
    subject: (store: string) => `How was your order from ${store}?`,
    hello: "Hello",
    intro: (store: string, order: string) => `you recently placed an order${order} with ${store}. How did it go?`,
    ask: "Write a few words and give a score from 1 to 5: it only takes a minute. Your review will be public.",
    button: "Write your review",
    why: (store: string) => `We write only once about this order. Opentrust (opentrust.it) collects reviews on behalf of ${store}.`,
    unsubscribe: "Stop receiving these emails",
  },
};

/** Names are written by stores and customers: a link in a name would become a link in an email sent from our address. */
export const looksLikeLink = (name: string) => /https?:|www\.|\/\/|@|\.[a-z]{2,}\//i.test(name);
const safeName = (name: string, otherwise: string) => {
  const line = name.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  return line.length > 60 || looksLikeLink(line) ? otherwise : line;
};

/** Saved by the old app without checks: a wrong address would make every email of the store fail. */
const VALID_ADDRESS = /^[\x21-\x7e]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
/** Spam filters distrust an email from one domain that asks to reply to a free mailbox. */
const FREE_MAILBOX = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|gmx|web|libero|virgilio|alice|tiscali|proton|protonmail|qq|163)\.[a-z]{2,3}(\.[a-z]{2})?$/i;

export function buildEmail(job: Job): Email {
  const lang = job.locale.startsWith("it") ? "it" : "en";
  const t = TEXTS[lang];
  const store = safeName(job.store, job.shop);
  const name = safeName(job.name, "");
  const order = /^[\w#.-]{1,20}$/.test(job.order_name ?? "") ? ` (${job.order_name})` : "";
  const hello = `${t.hello}${name && ` ${name}`},`;
  const reviewUrl = `${SITE}/review/${encodeURIComponent(job.shop)}/${job.order_id}?lang=${lang}`;
  // The site passes this address on to the app: every link stays on the domain that sends the email.
  const unsubscribeUrl = `${SITE}/unsubscribe/${job.token}`;
  const html = `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(t.subject(store))}</title></head>
<body style="margin:0;background:#f5f6f8;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#222">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="background:#fff;border-radius:8px;padding:28px">
<p style="margin:0 0 12px">${escapeHtml(hello)}</p>
<p style="margin:0 0 12px">${escapeHtml(t.intro(store, order))}</p>
<p style="margin:0 0 24px">${escapeHtml(t.ask)}</p>
<p style="margin:0"><a href="${escapeHtml(reviewUrl)}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px">${escapeHtml(t.button)}</a></p>
</div>
<p style="font-size:13px;color:#666;margin:16px 4px 0">${escapeHtml(t.why(store))}<br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">${escapeHtml(t.unsubscribe)}</a></p>
</div>
</body>
</html>`;
  const text = `${hello}\n\n${t.intro(store, order)}\n${t.ask}\n\n${t.button}: ${reviewUrl}\n\n--\n${t.why(store)}\n${t.unsubscribe}: ${unsubscribeUrl}\n`;
  const replyTo = VALID_ADDRESS.test(job.reply_to ?? "") && !FREE_MAILBOX.test(job.reply_to!) ? job.reply_to : null;
  return { to: job.email, fromName: `${store} via Opentrust`, replyTo, subject: t.subject(store), html, text, unsubscribeUrl };
}

/** Language of the customer behind an unsubscribe link, or null if the link is not valid. */
export async function findUnsubscribe(db: Db, token: string) {
  if (!isUuid(token)) return null;
  const { rows } = await db.query<{ locale: string }>(
    "select o.customer_locale as locale from review_emails e join orders o on o.id = e.order_id where e.token = $1",
    [token],
  );
  return rows[0] ? { lang: rows[0].locale.startsWith("it") ? ("it" as const) : ("en" as const) } : null;
}

export async function unsubscribe(db: Db, token: string) {
  await db.query(
    `insert into redacted (email_hash)
     select ${hashOf("o.email")} from review_emails e join orders o on o.id = e.order_id
     where e.token = $1 and o.email is not null
     on conflict (email_hash) do nothing`,
    [token],
  );
}

export const isUuid = (value: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
