import { audit, UserError, type Actor } from "./audit.ts";
import type { PastQuoteRow, PriceRow } from "./csv.ts";
import { type Db, rows } from "./db.ts";

export interface PriceItem extends PriceRow { id: string; active: boolean }
export const listPrices = (db: Db) => rows<PriceItem>(db, "SELECT * FROM price_items WHERE active ORDER BY every_quote DESC, name");

/**
 * Updates entries in place, matched by code or else by name, so findings already priced pick up the new price.
 * Entries missing from the file are hidden from new work.
 */
export async function importPrices(db: Db, orgId: string, actor: Actor, list: PriceRow[]): Promise<void> {
  const key = (p: { code: string; name: string }) => (p.code ? `c:${p.code}` : `n:${p.name}`).toLowerCase();
  const seen = new Set<string>();
  for (const p of list) {
    if (seen.has(key(p))) throw new UserError(`"${p.code || p.name}" is in the file twice. Keep one and upload again.`);
    seen.add(key(p));
  }
  const existing = new Map((await rows<PriceItem>(db, "SELECT * FROM price_items FOR UPDATE")).map((p) => [key(p), p.id]));
  await db.query("UPDATE price_items SET active = false");
  const columns = "code, name, unit, unit_price_cents, taxable, every_quote", types = "id uuid, code text, name text, unit text, unit_price_cents bigint, taxable boolean, every_quote boolean";
  const [known, fresh] = [list.filter((p) => existing.has(key(p))).map((p) => ({ ...p, id: existing.get(key(p)) })), list.filter((p) => !existing.has(key(p)))];
  await db.query(`UPDATE price_items i SET (${columns}, active) = (n.code, n.name, n.unit, n.unit_price_cents, n.taxable, n.every_quote, true)
    FROM jsonb_to_recordset($1) AS n(${types}) WHERE i.id = n.id`, [JSON.stringify(known)]);
  await db.query(`INSERT INTO price_items (org_id, ${columns}) SELECT $1, ${columns} FROM jsonb_to_recordset($2) AS n(${types})`, [orgId, JSON.stringify(fresh)]);
  await audit(db, orgId, actor, "uploaded price list", `${list.length} entries`);
}

export async function addPrice(db: Db, orgId: string, actor: Actor, p: PriceRow): Promise<void> {
  await db.query("INSERT INTO price_items (org_id, code, name, unit, unit_price_cents, taxable, every_quote) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [orgId, p.code, p.name, p.unit, p.unit_price_cents, p.taxable, p.every_quote]);
  await audit(db, orgId, actor, "added price", p.name);
}

/** Replaces earlier uploads. Quotes approved inside the app stay in the log. */
export async function importPastQuotes(db: Db, orgId: string, actor: Actor, list: PastQuoteRow[]): Promise<void> {
  await db.query("DELETE FROM past_quotes WHERE quote_id IS NULL");
  const columns = "quote_ref, quote_date, building, address, description, amount_cents";
  for (let i = 0; i < list.length; i += 2000) {
    await db.query(`INSERT INTO past_quotes (org_id, ${columns}) SELECT $1, ${columns}
      FROM jsonb_to_recordset($2) AS n(quote_ref text, quote_date date, building text, address text, description text, amount_cents bigint)`, [orgId, JSON.stringify(list.slice(i, i + 2000))]);
  }
  await audit(db, orgId, actor, "uploaded quote log", `${list.length} quotes`);
}
