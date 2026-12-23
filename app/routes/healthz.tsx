import { getDb } from "../db.server";

export const loader = async () => {
  try {
    await getDb().query("select 1");
    return new Response("ok");
  } catch (error) {
    console.error("[healthz]", error);
    return new Response("database unavailable", { status: 503 });
  }
};
