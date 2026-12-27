import { UserError } from "./audit.ts";
import { config } from "./config.ts";

// Alerts to the operator's own Telegram. They leave our systems, so they name a company and a count, never a building, a file or a person.

export interface Chat { id: number; name: string }
interface Reply<T> { ok: boolean; result: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }

class TelegramError extends Error {
  constructor(message: string, public code: number, public retryAfter = 0) {
    super(message);
  }
}

async function call<T>(method: string, body: object): Promise<T> {
  let reply: Reply<T>;
  try {
    const response = await fetch(`https://api.telegram.org/bot${config.telegram.token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    reply = await response.json() as Reply<T>;
  } catch {
    throw new TelegramError("Telegram could not be reached", 0); // the original error may hold the address, and the address holds the token
  }
  if (!reply.ok) throw new TelegramError(reply.description ?? "Telegram refused the request", reply.error_code ?? 0, reply.parameters?.retry_after);
  return reply.result;
}

const send = (text: string) => call("sendMessage", { chat_id: config.telegram.chatId, text, link_preview_options: { is_disabled: true } });
const line = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 80);

/** Never throws and is never waited for, so Telegram being down cannot affect a contractor. */
async function alert(text: string): Promise<void> {
  if (!config.telegram.token || !config.telegram.chatId) return;
  for (let attempt = 1; ; attempt++) {
    try {
      await send(text);
      return;
    } catch (err) {
      const { message, code, retryAfter } = err as TelegramError;
      const passing = code === 0 || code === 429 || code >= 500;
      if (!passing || attempt === 3) return console.error("Telegram alert not sent:", message);
      await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter || attempt * 5, 60) * 1000).unref());
    }
  }
}

const QUIET_MS = 60_000;
const uploads = new Map<string, { name: string; count: number; timer: NodeJS.Timeout }>();

/** Waits for a quiet minute, so a folder of reports makes one message. */
export function reportUploaded(orgId: string, name: string): void {
  if (!config.telegram.token || !config.telegram.chatId) return;
  const waiting = uploads.get(orgId);
  clearTimeout(waiting?.timer);
  uploads.set(orgId, { name, count: (waiting?.count ?? 0) + 1, timer: setTimeout(() => void sendUploads(orgId), QUIET_MS).unref() });
}

async function sendUploads(orgId: string): Promise<void> {
  const batch = uploads.get(orgId);
  if (!batch) return;
  clearTimeout(batch.timer);
  uploads.delete(orgId);
  await alert(`${line(batch.name)} uploaded ${batch.count} ${batch.count === 1 ? "report" : "reports"}.\n${config.origin}/operator`);
}

/** Sends what is still waiting. Called before the app stops. */
export const flushAlerts = () => Promise.all([...uploads.keys()].map(sendUploads));

export const requestReceived = (company: string) => void alert(`New request from the website: ${line(company)}.\n${config.origin}/operator`);
export const quoteApproved = (name: string) => void alert(`${line(name)} approved a quote.\n${config.origin}/operator`);

const explain = (err: unknown): UserError => {
  const { code, message } = err as TelegramError;
  if (code === 401 || code === 404) return new UserError("Telegram doesn't know this bot token. Copy it again from BotFather into TELEGRAM_BOT_TOKEN in Render.");
  if (code === 400 || code === 403) return new UserError("Telegram can't write to this chat. Open your bot in Telegram and press Start, then check TELEGRAM_CHAT_ID in Render.");
  if (code === 0) return new UserError("Telegram could not be reached. Wait a minute and try again.");
  return new UserError(`Telegram said: ${message}`);
};

export async function sendTest(): Promise<void> {
  if (!config.telegram.token || !config.telegram.chatId) throw new UserError("Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Render first.");
  await send("RiserQuote alerts are working.").catch((err) => { throw explain(err); });
}

/** Lists who wrote to the bot in the last day, which is as long as Telegram keeps messages. */
export async function findChats(): Promise<Chat[]> {
  if (!config.telegram.token) throw new UserError("Add TELEGRAM_BOT_TOKEN in Render first.");
  type Update = { message?: { chat: { id: number; title?: string; first_name?: string; last_name?: string; username?: string } } };
  const updates = await call<Update[]>("getUpdates", { timeout: 3 }).catch((err) => { throw explain(err); });
  const chats = new Map(updates.flatMap(({ message }) => (message ? [[message.chat.id, message.chat] as const] : [])));
  if (!chats.size) {
    const { username } = await call<{ username: string }>("getMe", {}).catch((err) => { throw explain(err); });
    throw new UserError(`The token in Render belongs to @${username}, and that bot has no new messages. If that is your alerts bot, send it any message and press Find my chat id again. If it isn't, copy the right token from BotFather into Render.`);
  }
  return [...chats.values()].map((c) => ({ id: c.id, name: [c.title ?? [c.first_name, c.last_name].filter(Boolean).join(" "), c.username && `@${c.username}`].filter(Boolean).join(", ") }));
}
