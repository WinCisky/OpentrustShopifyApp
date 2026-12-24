import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { findUnsubscribe, unsubscribe } from "../models/emails.server";

const TEXTS = {
  it: {
    title: "Non vuoi più ricevere le nostre email?",
    button: "Non inviarmi più email",
    done: "Fatto: non riceverai più email da Opentrust.",
    invalid: "Questo link non è valido.",
  },
  en: {
    title: "Stop receiving our emails?",
    button: "Stop sending me emails",
    done: "Done: you will not receive any more emails from Opentrust.",
    invalid: "This link is not valid.",
  },
};

function page(lang: "it" | "en", content: string, status = 200) {
  const html = `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Opentrust</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f6f8;color:#222;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:8px;padding:32px;max-width:380px;margin:16px;text-align:center}
h1{font-size:20px;margin:0 0 20px}p{margin:0}
button{font:inherit;font-weight:600;color:#fff;background:#2563eb;border:0;border-radius:6px;padding:12px 20px;cursor:pointer}</style></head>
<body><main>${content}</main></body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    },
  });
}

const invalid = () => page("en", `<p>${TEXTS.it.invalid}<br>${TEXTS.en.invalid}</p>`, 404);

/** Opening the link changes nothing: antivirus software opens links too. */
export const loader = async ({ params }: LoaderFunctionArgs) => {
  const link = await findUnsubscribe(getDb(), params.token ?? "");
  if (!link) return invalid();
  const t = TEXTS[link.lang];
  return page(link.lang, `<h1>${t.title}</h1><form method="post"><button>${t.button}</button></form>`);
};

/** Used by the button above and by the "unsubscribe" button of Gmail, Outlook and others. */
export const action = async ({ params }: ActionFunctionArgs) => {
  const link = await findUnsubscribe(getDb(), params.token ?? "");
  if (!link) return invalid();
  await unsubscribe(getDb(), params.token!);
  return page(link.lang, `<p>${TEXTS[link.lang].done}</p>`);
};
