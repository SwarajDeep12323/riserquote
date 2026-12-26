import { createHash } from "node:crypto";
import { audit, UserError, type Actor } from "./audit.ts";
import { type Db, one, rows } from "./db.ts";
import { addDays, FOLLOWUP_DAYS, showDate, todayIn } from "./dates.ts";
import { getFindings, getReport, outcome } from "./findings.ts";
import { formatMoney, lineTotal, parseMoney, parseQty, quoteTotals } from "./money.ts";

export interface Org {
  id: string; name: string; address: string; phone: string; email: string; license_no: string; logo_mime: string | null; timezone: string;
  quote_prefix: string; next_quote_no: number; quote_valid_days: number; quote_terms: string; tax_rate: number; plan: string; is_demo: boolean;
}
export const ORG_COLUMNS = "id, name, address, phone, email, license_no, logo_mime, timezone, quote_prefix, next_quote_no, quote_valid_days, quote_terms, tax_rate, plan, is_demo";

export type Issuer = Pick<Org, "name" | "address" | "phone" | "email" | "license_no" | "quote_terms">;
export interface OpenItem { title: string; location: string; page: number; question: string; site_visit: boolean }
export interface Quote {
  id: string; report_id: string; number: string; status: "draft" | "ready" | "approved" | "sent" | "won" | "lost"; recipient: string; notes: string;
  open_items: OpenItem[]; tax_rate: number; subtotal_cents: number; tax_cents: number; total_cents: number; issuer: Issuer | null;
  approved_on: string | null; valid_until: string | null; approval_note: string; sent_on: string | null; closed_on: string | null;
  building: string; address: string; contact: string; inspection_date: string | null; inspection_type: string;
}
export interface QuoteLine { id: string; finding_id: string | null; position: number; heading: string; description: string; qty_x100: number; unit: string; unit_price_cents: number; taxable: boolean; total_cents: number }

const QUOTE_SELECT = `SELECT q.id, q.report_id, q.number, q.status, q.recipient, q.notes, q.open_items, q.tax_rate, q.subtotal_cents, q.tax_cents,
  q.total_cents, q.issuer, q.approved_on, q.valid_until, q.approval_note, q.sent_on, q.closed_on,
  r.building, r.address, r.contact, r.inspection_date, r.inspection_type FROM quotes q JOIN reports r ON r.id = q.report_id`;

export const listQuotes = (db: Db) => rows<Quote>(db, `${QUOTE_SELECT} ORDER BY q.created_at DESC`);

export async function getQuote(db: Db, id: string): Promise<{ quote: Quote; lines: QuoteLine[] }> {
  const quote = await one<Quote>(db, `${QUOTE_SELECT} WHERE q.id = $1`, [id]);
  if (!quote) throw new UserError("That quote was not found.", 404);
  return { quote, lines: await rows<QuoteLine>(db, "SELECT * FROM quote_lines WHERE quote_id = $1 ORDER BY position", [id]) };
}

export async function getOrg(db: Db, orgId: string, lock = false): Promise<Org> {
  return (await one<Org>(db, `SELECT ${ORG_COLUMNS} FROM orgs WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [orgId]))!;
}

async function retotal(db: Db, quoteId: string): Promise<void> {
  const quote = await one<{ tax_rate: number }>(db, "SELECT tax_rate FROM quotes WHERE id = $1", [quoteId]);
  const lines = await rows<{ total_cents: number; taxable: boolean }>(db, "SELECT total_cents, taxable FROM quote_lines WHERE quote_id = $1", [quoteId]);
  const t = quoteTotals(lines, quote!.tax_rate);
  await db.query("UPDATE quotes SET subtotal_cents = $2, tax_cents = $3, total_cents = $4 WHERE id = $1", [quoteId, t.subtotal, t.tax, t.total]);
}

/** Copies approved, unquoted findings into a draft at today's price list. Later price changes do not alter it. */
export async function buildQuote(db: Db, orgId: string, actor: Actor, reportId: string): Promise<string> {
  const org = await getOrg(db, orgId, true); // serialises quote numbers
  const report = await getReport(db, reportId, true);
  if (report.status !== "reviewed") throw new UserError("Finish the review before drafting a quote.", 409);
  if (!report.building && !report.address) throw new UserError("Add the building name or address first, under Edit report details.");
  if (await one(db, "SELECT 1 FROM quotes WHERE report_id = $1", [reportId])) throw new UserError("This report already has a quote.", 409);

  const findings = (await getFindings(db, { reportId })).filter((f) => f.review === "approved" && f.match_status === "unquoted");
  const priced = findings.filter((f) => outcome(f).kind === "priced");
  if (!priced.length) throw new UserError("Nothing here can be priced yet. Answer the open questions first.");
  const open: OpenItem[] = findings.filter((f) => outcome(f).kind !== "priced")
    .map((f) => ({ title: f.title, location: f.location, page: f.page, question: f.question, site_visit: f.work_type === "site_visit" }));

  const quote = await one<{ id: string }>(db,
    "INSERT INTO quotes (org_id, report_id, number, recipient, open_items, tax_rate) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [orgId, reportId, `${org.quote_prefix}${org.next_quote_no}`, report.contact, JSON.stringify(open), org.tax_rate]);
  await db.query("UPDATE orgs SET next_quote_no = next_quote_no + 1 WHERE id = $1", [orgId]);

  const always = await rows<{ name: string; unit: string; unit_price_cents: number; taxable: boolean }>(db,
    "SELECT name, unit, unit_price_cents, taxable FROM price_items WHERE active AND every_quote ORDER BY name");
  const lines = [
    ...priced.flatMap((f) => f.lines.map((l, i) => ({
      finding: f.id as string | null, qty: l.qty_x100!, unit: l.unit, price: l.unit_price_cents, taxable: l.taxable, description: l.name,
      heading: i ? "" : [sentence(f.scope || f.title), f.location && `Location: ${f.location}.`, `Inspection report page ${f.page}.`].filter(Boolean).join(" "),
    }))),
    ...always.map((p, i) => ({ finding: null, qty: 100, unit: p.unit, price: p.unit_price_cents, taxable: p.taxable, description: p.name, heading: i ? "" : "Charges for this job" })),
  ];
  for (const [i, l] of lines.entries()) {
    await db.query(
      `INSERT INTO quote_lines (org_id, quote_id, finding_id, position, heading, description, qty_x100, unit, unit_price_cents, taxable, total_cents)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [orgId, quote!.id, l.finding, i + 1, l.heading, l.description, l.qty, l.unit, l.price, l.taxable, lineTotal(l.qty, l.price)]);
  }
  await retotal(db, quote!.id);
  await audit(db, orgId, actor, "drafted quote", `${org.quote_prefix}${org.next_quote_no}`);
  return quote!.id;
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

async function lockQuote(db: Db, id: string, allowed: Quote["status"][], problem: string): Promise<Quote> {
  await db.query("SELECT 1 FROM quotes WHERE id = $1 FOR UPDATE", [id]);
  const { quote } = await getQuote(db, id);
  if (!allowed.includes(quote.status)) throw new UserError(problem, 409);
  return quote;
}

export interface QuoteForm { recipient: string; notes: string; lines: { id: string; heading: string; description: string; qty: string; price: string; remove: boolean }[] }

/** Only the contractor may type a price. The operator changes prices through the price list. */
export async function editQuote(db: Db, orgId: string, actor: Actor, id: string, form: QuoteForm): Promise<void> {
  await lockQuote(db, id, ["draft", "ready"], "An approved quote can't be edited.");
  const { lines } = await getQuote(db, id);
  for (const line of lines) {
    const edit = form.lines.find((l) => l.id === line.id);
    if (!edit) continue;
    if (edit.remove) {
      await db.query("DELETE FROM quote_lines WHERE id = $1", [line.id]);
      // The heading describes the whole repair, so it moves to the repair's next line.
      const next = line.heading && lines.find((l) => l.position > line.position && l.finding_id === line.finding_id && !form.lines.find((x) => x.id === l.id)?.remove);
      const kept = next && form.lines.find((x) => x.id === next.id);
      if (kept) kept.heading ||= edit.heading;
      continue;
    }
    const qty = parseQty(edit.qty);
    if (!qty) throw new UserError(`"${edit.qty}" is not a quantity.`);
    const price = actor.role === "contractor" ? parseMoney(edit.price) : line.unit_price_cents;
    if (price === null) throw new UserError(`"${edit.price}" is not a price.`);
    if (!edit.description.trim()) throw new UserError("Every line needs a description.");
    if (price !== line.unit_price_cents) {
      await audit(db, orgId, actor, "changed price", `${line.description}: ${formatMoney(line.unit_price_cents)} to ${formatMoney(price)}`);
    }
    await db.query("UPDATE quote_lines SET heading=$2, description=$3, qty_x100=$4, unit_price_cents=$5, total_cents=$6 WHERE id=$1",
      [line.id, edit.heading.trim().slice(0, 2000), edit.description.trim().slice(0, 500), qty, price, lineTotal(qty, price)]);
  }
  if (!(await one(db, "SELECT 1 FROM quote_lines WHERE quote_id = $1", [id]))) throw new UserError("A quote needs at least one line. Delete the draft instead.");
  await db.query("UPDATE quotes SET recipient = $2, notes = $3 WHERE id = $1", [id, form.recipient.trim().slice(0, 300), form.notes.trim().slice(0, 4000)]);
  await retotal(db, id);
}

export async function submitQuote(db: Db, orgId: string, actor: Actor, id: string): Promise<void> {
  const quote = await lockQuote(db, id, ["draft"], "This quote is not a draft.");
  await db.query("UPDATE quotes SET status = 'ready' WHERE id = $1", [id]);
  await audit(db, orgId, actor, "asked for approval", quote.number);
}

/** Identifies everything an approver can see, so an approval counts only for the version that was on screen. */
export function fingerprint(quote: Quote, lines: QuoteLine[], org: Org): string {
  const shown = [
    quote.id, quote.number, quote.recipient, quote.notes, quote.open_items, quote.tax_rate, quote.total_cents,
    quote.building, quote.address, quote.inspection_date, quote.inspection_type,
    lines.map((l) => [l.heading, l.description, l.qty_x100, l.unit, l.unit_price_cents, l.taxable, l.total_cents]),
    org.name, org.address, org.phone, org.email, org.license_no, org.quote_terms, org.quote_valid_days,
  ];
  return createHash("sha256").update(JSON.stringify(shown)).digest("hex");
}

/** The contractor approves. The operator may record an approval given by email or phone, and must say who gave it. */
export async function approveQuote(db: Db, orgId: string, actor: Actor, id: string, note: string, seen: string): Promise<void> {
  const quote = await lockQuote(db, id, ["draft", "ready"], "This quote was already approved.");
  if (actor.role !== "contractor" && note.trim().length < 10) {
    throw new UserError("Write who at the contractor approved this quote, how, and when.");
  }
  const org = await getOrg(db, orgId, true);
  const { lines } = await getQuote(db, id);
  if (fingerprint(quote, lines, org) !== seen) throw new UserError("This quote changed after you opened it. Here is the current version. Check it again before approving.", 409);
  if (!org.address || !(org.phone || org.email)) throw new UserError("Add the company address and a phone or email in Settings before approving. They appear on the quote.");
  const issuer: Issuer = { name: org.name, address: org.address, phone: org.phone, email: org.email, license_no: org.license_no, quote_terms: org.quote_terms };
  const today = todayIn(org.timezone);
  await db.query("UPDATE quotes SET status='approved', issuer=$2, approved_on=$3, valid_until=$4, approval_note=$5 WHERE id=$1",
    [id, JSON.stringify(issuer), today, addDays(today, org.quote_valid_days), note.trim().slice(0, 500)]);
  // Joins the quote log so the next report for this building is compared with it.
  await db.query(
    `INSERT INTO past_quotes (org_id, quote_ref, quote_date, building, address, description, amount_cents, quote_id)
     SELECT $1, $3, $4, $5, $6, string_agg(CASE WHEN heading <> '' THEN heading || ' ' ELSE '' END || description, '; ' ORDER BY position), $7, $2
     FROM quote_lines WHERE quote_id = $2`,
    [orgId, id, quote.number, today, quote.building, quote.address, quote.total_cents]);
  await audit(db, orgId, actor, "approved quote", [quote.number, note.trim()].filter(Boolean).join(": "));
}

const MOVES = { sent: ["approved"], won: ["approved", "sent"], lost: ["approved", "sent"] } as const;

export async function moveQuote(db: Db, orgId: string, actor: Actor, id: string, to: keyof typeof MOVES): Promise<void> {
  const quote = await lockQuote(db, id, [...MOVES[to]], "That step doesn't fit this quote's current status.");
  const today = todayIn((await getOrg(db, orgId)).timezone);
  await db.query(`UPDATE quotes SET status = $2, ${to === "sent" ? "sent_on" : "closed_on"} = $3 WHERE id = $1`, [id, to, today]);
  await audit(db, orgId, actor, `marked quote ${to}`, quote.number);
}

export async function deleteDraft(db: Db, orgId: string, actor: Actor, id: string): Promise<string> {
  const quote = await lockQuote(db, id, ["draft", "ready"], "An approved quote can't be deleted.");
  await db.query("DELETE FROM quotes WHERE id = $1", [id]);
  await audit(db, orgId, actor, "deleted draft", quote.number);
  return quote.report_id;
}

export async function recordFollowup(db: Db, orgId: string, actor: Actor, id: string, day: number): Promise<void> {
  if (!(FOLLOWUP_DAYS as readonly number[]).includes(day)) throw new UserError("Unknown follow-up.");
  const quote = await lockQuote(db, id, ["sent"], "Only a sent quote has follow-ups.");
  await db.query("INSERT INTO followups (org_id, quote_id, day, done_on) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [orgId, id, day, todayIn((await getOrg(db, orgId)).timezone)]);
  await audit(db, orgId, actor, `followed up, day ${day}`, quote.number);
}

export function emailDraft(quote: Quote, org: Issuer, followupDay?: number): { subject: string; body: string } {
  const place = quote.building || quote.address || "your building";
  const greeting = `Hello${quote.recipient ? ` ${quote.recipient}` : ""},`;
  const kind = quote.inspection_type ? quote.inspection_type[0]!.toLowerCase() + quote.inspection_type.slice(1) : "inspection";
  const sign = [org.name, org.phone, org.email].filter(Boolean).join("\n");
  if (followupDay) {
    return {
      subject: `Following up: quote ${quote.number} for ${place}`,
      body: `${greeting}\n\nI'm following up on quote ${quote.number} for the repairs found during your ${kind}${quote.inspection_date ? ` on ${showDate(quote.inspection_date)}` : ""}. The total is ${formatMoney(quote.total_cents)}${quote.valid_until ? `, and the price is good until ${showDate(quote.valid_until)}` : ""}.\n\nWould you like us to schedule the work, or is there a question I can answer first?\n\n${sign}`,
    };
  }
  const open = quote.open_items.length
    ? `\n\nThe report also lists ${quote.open_items.length === 1 ? "one item" : `${quote.open_items.length} items`} we need to check before pricing. ${quote.open_items.length === 1 ? "It is" : "They are"} noted on the quote.` : "";
  return {
    subject: `Repair quote ${quote.number} for ${place}`,
    body: `${greeting}\n\nAttached is quote ${quote.number} for repairs found during the ${kind} at ${place}${quote.inspection_date ? ` on ${showDate(quote.inspection_date)}` : ""}. The total is ${formatMoney(quote.total_cents)}.${open}\n\nTo go ahead, sign the last page and send it back, or reply to this email. ${quote.valid_until ? `The price is good until ${showDate(quote.valid_until)}.` : ""}\n\n${sign}`,
  };
}

/** Totals for the pilot summary. Counts only findings a person approved. */
export async function backlog(db: Db) {
  const findings = await rows<{ id: string; report_id: string; building: string; address: string; filename: string; inspection_date: string | null; quote_number: string | null; quote_status: Quote["status"] | null }>(db,
    `SELECT f.id, r.id AS report_id, r.building, r.address, r.filename, r.inspection_date, q.number AS quote_number, q.status AS quote_status
     FROM findings f JOIN reports r ON r.id = f.report_id LEFT JOIN quotes q ON q.report_id = r.id
     WHERE f.review = 'approved' AND f.match_status = 'unquoted' ORDER BY r.building, f.position`);
  const byReport = new Map<string, Awaited<ReturnType<typeof getFindings>>>();
  for (const id of new Set(findings.map((f) => f.report_id))) byReport.set(id, await getFindings(db, { reportId: id }));
  const items = findings.map((row) => {
    const finding = byReport.get(row.report_id)!.find((f) => f.id === row.id)!;
    return { ...row, finding, outcome: outcome(finding) };
  });
  const counts = await one<{ reports: number; reviewed: number; quoted: number; pending: number }>(db,
    `SELECT count(*)::int AS reports, count(*) FILTER (WHERE status = 'reviewed')::int AS reviewed,
       (SELECT count(*)::int FROM findings WHERE review = 'approved' AND match_status = 'quoted') AS quoted,
       (SELECT count(*)::int FROM findings WHERE review = 'pending') AS pending FROM reports`);
  return { items, counts: counts!, valueCents: items.reduce((sum, i) => sum + (i.outcome.kind === "priced" ? i.outcome.cents : 0), 0) };
}
