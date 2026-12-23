import { Session } from "@shopify/shopify-app-react-router/server";
import { getDb } from "./db.server";

type Row = { data: [string, string | number | boolean][] };

const toSession = (row: Row) => Session.fromPropertyArray(row.data, true);

/** Keeps Shopify sessions in Postgres, so a restart no longer logs every store out. */
export const sessionStorage = {
  async storeSession(session: Session) {
    await getDb().query(
      `insert into shopify_sessions (id, shop, data) values ($1, $2, $3::jsonb)
       on conflict (id) do update set shop = excluded.shop, data = excluded.data, updated_at = now()`,
      [session.id, session.shop, JSON.stringify(session.toPropertyArray(true))],
    );
    return true;
  },
  async loadSession(id: string) {
    const { rows } = await getDb().query<Row>("select data from shopify_sessions where id = $1", [id]);
    return rows[0] && toSession(rows[0]);
  },
  async deleteSession(id: string) {
    await getDb().query("delete from shopify_sessions where id = $1", [id]);
    return true;
  },
  async deleteSessions(ids: string[]) {
    await getDb().query("delete from shopify_sessions where id = any($1::text[])", [ids]);
    return true;
  },
  async findSessionsByShop(shop: string) {
    const { rows } = await getDb().query<Row>("select data from shopify_sessions where shop = $1", [shop]);
    return rows.map(toSession);
  },
};
