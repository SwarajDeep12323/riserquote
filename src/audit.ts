import type { Db } from "./db.ts";

export interface Actor { id: string | null; name: string; role: "operator" | "contractor" | "system" }
export const SYSTEM_ACTOR: Actor = { id: null, name: "RiserQuote", role: "system" };

export const audit = (db: Db, orgId: string, actor: Actor, action: string, detail = "") =>
  db.query("INSERT INTO audit_log (org_id, user_id, who, action, detail) VALUES ($1,$2,$3,$4,$5)",
    [orgId, actor.id, actor.name, action, detail]);

/** A message safe to show to the person using the app. */
export class UserError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 | 413 | 503 = 400) {
    super(message);
  }
}
