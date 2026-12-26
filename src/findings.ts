import { SEVERITIES, SYSTEMS, WORK_TYPES } from "./ai.ts";
import { audit, UserError, type Actor } from "./audit.ts";
import { type Db, one, rows } from "./db.ts";
import { lineTotal, parseQty } from "./money.ts";
import { type Report, REPORT_COLUMNS } from "./reports.ts";
import { samePlace, similarity } from "./text.ts";

export interface FindingLine { id: string; finding_id: string; price_item_id: string; name: string; unit: string; unit_price_cents: number; taxable: boolean; qty_x100: number | null }
export interface Finding {
  id: string; report_id: string; position: number; source: "ai" | "person"; page: number; evidence: string;
  evidence_check: "found" | "not_found" | "no_text" | "person"; system: string; title: string; location: string; severity: string;
  code_ref: string; scope: string; work_type: "priceable" | "needs_detail" | "site_visit"; question: string; quantity_note: string;
  match_status: "unquoted" | "quoted" | "unclear"; match_reason: string; matched_quote_id: string | null;
  matched_ref: string | null; matched_date: string | null; matched_description: string | null;
  review: "pending" | "approved" | "dismissed"; dismiss_reason: string; lines: FindingLine[];
}

export async function getReport(db: Db, id: string, lock = false): Promise<Report> {
  const report = await one<Report>(db, `SELECT ${REPORT_COLUMNS} FROM reports WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id]);
  if (!report) throw new UserError("That report was not found.", 404);
  return report;
}

export async function getFindings(db: Db, where: { reportId: string } | { id: string }): Promise<Finding[]> {
  const [column, value] = "id" in where ? ["f.id", where.id] : ["f.report_id", where.reportId];
  const findings = await rows<Finding>(db,
    `SELECT f.*, p.quote_ref AS matched_ref, p.quote_date AS matched_date, p.description AS matched_description
     FROM findings f LEFT JOIN past_quotes p ON p.id = f.matched_quote_id WHERE ${column} = $1 ORDER BY f.position`, [value]);
  const lines = await rows<FindingLine>(db,
    `SELECT l.id, l.finding_id, l.price_item_id, l.qty_x100, p.name, p.unit, p.unit_price_cents, p.taxable
     FROM finding_lines l JOIN price_items p ON p.id = l.price_item_id JOIN findings f ON f.id = l.finding_id
     WHERE ${column} = $1 ORDER BY l.position`, [value]);
  return findings.map((f) => ({ ...f, lines: lines.filter((l) => l.finding_id === f.id) }));
}

/** What the contractor gets for this finding: a price, or the exact thing that is missing. */
export function outcome(f: Pick<Finding, "work_type" | "lines">): { kind: "priced"; cents: number } | { kind: "question" | "site_visit" } {
  if (f.work_type === "site_visit") return { kind: "site_visit" };
  if (f.work_type === "priceable" && f.lines.length && f.lines.every((l) => l.qty_x100)) {
    return { kind: "priced", cents: f.lines.reduce((sum, l) => sum + lineTotal(l.qty_x100!, l.unit_price_cents), 0) };
  }
  return { kind: "question" };
}

/** Quarterly reports repeat old problems. Finds look-alikes for the same building so nobody quotes a repair twice. */
export async function findRepeats(db: Db, report: Report, findings: Finding[]): Promise<Map<string, { report_id: string; title: string; date: string | null }>> {
  const repeats = new Map<string, { report_id: string; title: string; date: string | null }>();
  if (!report.address && !report.building) return repeats;
  const others = await rows<{ report_id: string; title: string; location: string; system: string; building: string; address: string; inspection_date: string | null }>(db,
    `SELECT f.report_id, f.title, f.location, f.system, r.building, r.address, r.inspection_date
     FROM findings f JOIN reports r ON r.id = f.report_id WHERE r.id <> $1 AND f.review <> 'dismissed'`, [report.id]);
  const here = others.filter((o) => samePlace(o, report));
  for (const f of findings) {
    const twin = here.find((o) => o.system === f.system && similarity(o.title, f.title) >= 0.6
      && (!o.location || !f.location || similarity(o.location, f.location) >= 0.5));
    if (twin) repeats.set(f.id, { report_id: twin.report_id, title: twin.title, date: twin.inspection_date });
  }
  return repeats;
}

export interface FindingForm {
  title: string; location: string; scope: string; question: string; severity: string; system: string; work_type: string; match_status: string;
  page: string; items: string[]; qtys: string[];
}

const pick = <T extends string>(value: string, allowed: readonly T[], label: string): T => {
  if (!allowed.includes(value as T)) throw new UserError(`Choose a valid ${label}.`);
  return value as T;
};

function validate(form: FindingForm, pageCount: number) {
  const title = form.title.trim();
  if (!title) throw new UserError("Give the finding a title.");
  const page = Number(form.page);
  if (!Number.isInteger(page) || page < 1 || page > pageCount) throw new UserError(`Page must be between 1 and ${pageCount}.`);
  const lines = form.items.flatMap((item, i) => {
    if (!item) return [];
    const raw = form.qtys[i]?.trim() ?? "";
    const qty = raw ? parseQty(raw) : null;
    if (raw && !qty) throw new UserError(`"${raw}" is not a quantity. Use a number above zero, such as 2 or 1.5.`);
    return [{ item, qty }];
  });
  return {
    title: title.slice(0, 300), location: form.location.trim().slice(0, 300), scope: form.scope.trim().slice(0, 2000),
    question: form.question.trim().slice(0, 1000), page, lines,
    severity: pick(form.severity, SEVERITIES, "severity"),
    system: pick(form.system, SYSTEMS, "system"),
    work_type: pick(form.work_type, WORK_TYPES, "next step"),
    match_status: pick(form.match_status, ["unquoted", "quoted", "unclear"] as const, "quote status"),
  };
}

async function editableReport(db: Db, reportId: string): Promise<Report> {
  const report = await getReport(db, reportId, true);
  const quote = await one<{ status: string }>(db, "SELECT status FROM quotes WHERE report_id = $1", [reportId]);
  if (quote) throw new UserError("This report has a quote. Change the quote, or delete the draft to edit findings.", 409);
  if (report.status === "processing") throw new UserError("This report is still being read.", 409);
  return report;
}

async function saveLines(db: Db, orgId: string, findingId: string, lines: { item: string; qty: number | null }[]) {
  await db.query("DELETE FROM finding_lines WHERE finding_id = $1", [findingId]);
  for (const [i, line] of lines.entries()) {
    // Selecting through row-level security means another contractor's price item can never be attached.
    const added = await db.query(
      `INSERT INTO finding_lines (org_id, finding_id, price_item_id, position, qty_x100)
       SELECT $1, $2, id, $4, $5 FROM price_items WHERE id = $3`, [orgId, findingId, line.item, i + 1, line.qty]);
    if (!added.rowCount) throw new UserError("That price list entry no longer exists.");
  }
}

export async function addFinding(db: Db, orgId: string, actor: Actor, reportId: string, form: FindingForm): Promise<string> {
  const report = await editableReport(db, reportId);
  const v = validate(form, report.page_count);
  const row = await one<{ id: string }>(db,
    `INSERT INTO findings (org_id, report_id, position, source, page, evidence_check, system, title, location, severity, scope, work_type, question, match_status)
     VALUES ($1,$2,(SELECT coalesce(max(position),0)+1 FROM findings WHERE report_id = $2),'person',$3,'person',$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [orgId, reportId, v.page, v.system, v.title, v.location, v.severity, v.scope, v.work_type, v.question, v.match_status]);
  await saveLines(db, orgId, row!.id, v.lines);
  if (report.status !== "ready") await db.query("UPDATE reports SET status = 'ready', error = NULL, reviewed_at = NULL WHERE id = $1", [reportId]);
  await audit(db, orgId, actor, "added finding", v.title);
  return row!.id;
}

export async function saveFinding(db: Db, orgId: string, actor: Actor, id: string, form: FindingForm, action: "save" | "approve" | "dismiss" | "reopen", dismissReason = ""): Promise<void> {
  const current = await one<{ report_id: string }>(db, "SELECT report_id FROM findings WHERE id = $1", [id]);
  if (!current) throw new UserError("That finding was not found.", 404);
  const report = await editableReport(db, current.report_id);

  if (action === "reopen" || action === "dismiss") {
    await db.query("UPDATE findings SET review = $2, dismiss_reason = $3, reviewed_by = $4 WHERE id = $1",
      [id, action === "dismiss" ? "dismissed" : "pending", action === "dismiss" ? dismissReason.trim().slice(0, 300) : "", actor.id]);
  } else {
    const v = validate(form, report.page_count);
    if (action === "approve") {
      if (v.match_status === "unclear") throw new UserError("Decide whether this was already quoted before approving it.");
      if (v.match_status === "unquoted" && v.work_type === "priceable") {
        if (!v.lines.length) throw new UserError("Add a price list entry, or change the next step to a question or site visit.");
        if (v.lines.some((l) => !l.qty)) throw new UserError("Fill in every quantity, or change the next step to a question.");
      }
      if (v.match_status === "unquoted" && v.work_type !== "priceable" && !v.question) throw new UserError("Write the question the technician must answer.");
    }
    await db.query(
      `UPDATE findings SET title=$2, location=$3, scope=$4, question=$5, page=$6, severity=$7, system=$8, work_type=$9, match_status=$10,
         matched_quote_id = CASE WHEN $10 = 'unquoted' THEN NULL ELSE matched_quote_id END,
         review = CASE WHEN $11 THEN 'approved' ELSE 'pending' END, dismiss_reason = '', reviewed_by = $12 WHERE id = $1`,
      [id, v.title, v.location, v.scope, v.question, v.page, v.severity, v.system, v.work_type, v.match_status, action === "approve", actor.id]);
    await saveLines(db, orgId, id, v.lines);
  }
  if (report.status === "reviewed") await db.query("UPDATE reports SET status = 'ready', reviewed_at = NULL WHERE id = $1", [report.id]);
  if (action !== "save") await audit(db, orgId, actor, `${action === "approve" ? "approved" : action === "dismiss" ? "dismissed" : "reopened"} finding`, `${report.building || report.filename}: ${form.title || id}`);
}

export async function finishReview(db: Db, orgId: string, actor: Actor, reportId: string): Promise<void> {
  const report = await getReport(db, reportId, true);
  if (report.status !== "ready") throw new UserError("This report is not ready to finish.", 409);
  const pending = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM findings WHERE report_id = $1 AND review = 'pending'", [reportId]);
  if (pending!.n) throw new UserError(`${pending!.n} ${pending!.n === 1 ? "finding still needs" : "findings still need"} a decision.`);
  await db.query("UPDATE reports SET status = 'reviewed', reviewed_at = now() WHERE id = $1", [reportId]);
  await audit(db, orgId, actor, "finished review", report.building || report.filename);
}
