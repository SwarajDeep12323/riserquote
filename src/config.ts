import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See .env.example.`);
  return value;
}

const baseUrl = new URL(process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000");

export const config = {
  databaseUrl: required("DATABASE_URL"),
  origin: baseUrl.origin,
  secureCookies: baseUrl.protocol === "https:",
  port: Number(process.env.PORT || 3000),
  aiKey: process.env.ANTHROPIC_API_KEY || "",
  aiModel: process.env.AI_MODEL || "claude-opus-5-6",
  aiEffort: (process.env.AI_EFFORT || "medium") as "low" | "medium" | "high",
  /** Set only where the host overwrites this header itself. Otherwise a visitor could invent their address. */
  trustedIpHeader: process.env.TRUSTED_IP_HEADER || "",
  contactEmail: process.env.CONTACT_EMAIL || "",
  legalName: process.env.LEGAL_NAME || "RiserQuote",
};

/** Base64 adds a third, and the AI provider accepts requests up to 32 MB. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
