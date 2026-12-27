import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See .env.example.`);
  return value;
}

export type Provider = "gemini" | "claude";

/** Takes the first key when several are listed, without the quotes or spaces that often come along when a key is pasted. */
const firstKey = (value = "") => value.split(",")[0]!.replace(/["'\s]/g, "");

/** Gemini reads reports when its key is set, otherwise Claude. */
function aiSettings() {
  const gemini = firstKey(process.env.GEMINI_API_KEYS) || firstKey(process.env.GEMINI_API_KEY);
  const claude = firstKey(process.env.ANTHROPIC_API_KEY);
  const provider: Provider = gemini || !claude ? "gemini" : "claude";
  if (provider === "gemini" && process.env.AI_MODEL?.startsWith("claude")) {
    throw new Error("AI_MODEL names a Claude model, but reports are read by Gemini. Delete the AI_MODEL line from .env.");
  }
  return {
    provider,
    key: gemini || claude,
    model: process.env.AI_MODEL || (provider === "gemini" ? "gemini-3.8-flash" : "claude-opus-5-6"),
    effort: (process.env.AI_EFFORT || "medium") as "low" | "medium" | "high",
    /** Google may keep and review what a free key sends, so until billing is on, only the demo company's reports are read. */
    demoOnly: provider === "gemini" && process.env.GEMINI_BILLING !== "on",
  };
}

const baseUrl = new URL(process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000");

export const config = {
  databaseUrl: required("DATABASE_URL"),
  origin: baseUrl.origin,
  secureCookies: baseUrl.protocol === "https:",
  port: Number(process.env.PORT || 3000),
  ai: aiSettings(),
  /** Set only where the host overwrites this header itself. Otherwise a visitor could invent their address. */
  trustedIpHeader: process.env.TRUSTED_IP_HEADER || "",
  contactEmail: process.env.CONTACT_EMAIL || "",
  /** Alerts to the operator. Off until both are set. */
  telegram: { token: firstKey(process.env.TELEGRAM_BOT_TOKEN), chatId: firstKey(process.env.TELEGRAM_CHAT_ID) },
  legalName: process.env.LEGAL_NAME || "RiserQuote",
};

/** Base64 adds a third, and Claude, the stricter provider, accepts requests up to 32 MB. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
