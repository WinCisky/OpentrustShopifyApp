import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { getDb } from "./db.server";
import { allowance, type Email, EmailRejected, type SendEmail, sendDueEmails } from "./models/emails.server";

const FROM = "review@opentrust.it";
const EVERY_MS = 60_000;

/**
 * Sends the due emails every minute. EMAILS decides what happens:
 * "off" nothing, "on" every store, "name.myshopify.com" only that store and without waiting, to try it out.
 */
export function startMailer() {
  const mode = process.env.EMAILS || "off";
  const started = globalThis as { opentrustMailer?: boolean };
  if (mode === "off" || started.opentrustMailer) return;
  if (mode !== "on" && !/^[a-z0-9-]+\.myshopify\.com$/.test(mode)) {
    console.error(`[email] EMAILS must be "off", "on" or a store address, not "${mode}": nothing will be sent`);
    return;
  }
  started.opentrustMailer = true;
  const send = createSender();
  const onlyShop = mode === "on" ? null : mode;
  const maxPerDay = Number(process.env.EMAIL_DAILY_LIMIT) || 1000;
  console.log(`[email] sending for ${onlyShop ?? "every store"}, up to ${maxPerDay} a day`);

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const { sent, failed, stopped } = await sendDueEmails(getDb(), send, {
        limit: onlyShop ? 20 : await allowance(getDb(), maxPerDay),
        onlyShop,
      });
      if (sent || failed) console.log(`[email] sent ${sent}, failed ${failed}`);
      if (stopped) console.error(`[email] stopped, will try again: ${stopped}`);
    } catch (error) {
      console.error("[email]", error);
    } finally {
      running = false;
    }
  };
  setTimeout(run, 3_000);
  setInterval(run, EVERY_MS);
}

function createSender(): SendEmail {
  // One attempt only: our queue decides when to try again, so that nobody gets two emails.
  const client = new SESv2Client({ region: process.env.AWS_REGION, maxAttempts: 1 });
  return async (email) => {
    try {
      const { MessageId } = await client.send(new SendEmailCommand(toCommand(email)), {
        abortSignal: AbortSignal.timeout(15_000),
      });
      return MessageId ?? "";
    } catch (error) {
      if (canTryAgain(error)) throw error;
      throw new EmailRejected(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  };
}

const utf8 = (Data: string) => ({ Data, Charset: "UTF-8" });

/** The name people read as the sender. Letters outside plain ASCII must be encoded, in pieces of 75 characters at most. */
export function sender(name: string) {
  if (/^[\x20-\x7e]*$/.test(name)) return `"${name.replace(/["\\]/g, "\\$&")}" <${FROM}>`;
  const pieces = [""];
  for (const letter of name) {
    if (Buffer.byteLength(pieces[pieces.length - 1] + letter) > 45) pieces.push("");
    pieces[pieces.length - 1] += letter;
  }
  return `${pieces.map((piece) => `=?UTF-8?B?${Buffer.from(piece).toString("base64")}?=`).join(" ")} <${FROM}>`;
}

const toCommand = (email: Email) => ({
  FromEmailAddress: sender(email.fromName),
  Destination: { ToAddresses: [email.to] },
  ReplyToAddresses: email.replyTo ? [email.replyTo] : undefined,
  Content: {
    Simple: {
      Subject: utf8(email.subject),
      Body: { Html: utf8(email.html), Text: utf8(email.text) },
      Headers: [
        { Name: "List-Unsubscribe", Value: `<${email.unsubscribeUrl}>` },
        { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
      ],
    },
  },
});

/** False when this email is refused, or when it may have left even though we got no answer. */
export function canTryAgain(error: unknown) {
  const { name, message, code, $metadata } = error as Error & { code?: string; $metadata?: { httpStatusCode?: number } };
  // While the account is in the SES sandbox every customer is "not verified": that is not the customer's fault.
  if (name === "MessageRejected") return /not verified/i.test(message);
  if (name === "BadRequestException") return false;
  if ($metadata?.httpStatusCode) return true;
  return name === "CredentialsProviderError" || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH"].includes(code ?? "");
}
