// Local Postgres for development, with the same migrations as production and no real data.
// Data is kept in .dev-db: delete that folder to start again.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const isNew = !existsSync(".dev-db");
const db = new PGlite(".dev-db", { extensions: { uuid_ossp } });
if (isNew) {
  await db.exec("create role anon; create role authenticated; create role service_role;");
  for (const file of readdirSync("supabase/migrations").sort())
    await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
}
await new PGLiteSocketServer({ db, host: "127.0.0.1", port: 55432, maxConnections: 10 }).start();
console.log("Development database ready on 127.0.0.1:55432");
