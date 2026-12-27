import { createHash } from "node:crypto";
import { type Extraction, type MatchInput, type Matching, type Reader, type Usage, CannotRead, classifyFailure, DEMO_ONLY_MESSAGE } from "./ai.ts";
import { audit, SYSTEM_ACTOR, UserError, type Actor } from "./audit.ts";
import { config } from "./config.ts";
import { type Db, one, pool, rows, withOrg, withSystem } from "./db.ts";
import { parseDate } from "./dates.ts";
import { readPdfPages, UnreadablePdf } from "./pdf-text.ts";
import { checkEvidence, quantityOnPage, samePlace } from "./text.ts";

export interface Report {
  id: string; org_id: string; filename: string; page_count: number; status: "queued" | "processing" | "ready" | "failed" | "reviewed";
  attempts: number; error: string | null; reader_notes: string; building: string; address: string; state: string; contact: string;
  inspection_date: string | null; inspection_type: string; review_seconds: number; reviewed_at: Date | null; created_at: Date; ai_model: string | null;
}
export const REPORT_COLUMNS = "id, org_id, filename, page_count, status, attempts, error, reader_notes, building, address, state, contact, inspection_date, inspection_type, review_seconds, reviewed_at, created_at, ai_model";

export async function addReport(orgId: string, actor: Actor, filename: string, bytes: Buffer): Promise<string> {
  await assertMayRead(orgId);
  let pages: string[];
  try {
    pages = await readPdfPages(bytes);
  } catch (err) {
    if (err instanceof UnreadablePdf) throw new UserError(err.message);
    throw err;
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return withOrg(orgId, async (db) => {
    const report = await one<{ id: string }>(db,
      `INSERT INTO reports (org_id, filename, sha256, page_count, pages_text) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (org_id, sha256) DO NOTHING RETURNING id`,
      [orgId, filename.slice(0, 200), sha256, pages.length, JSON.stringify(pages)]);
    if (!report) throw new UserError("This exact file was already uploaded.", 409);
    await db.query("INSERT INTO report_files (report_id, org_id, bytes) VALUES ($1,$2,$3)", [report.id, orgId, bytes]);
    await audit(db, orgId, actor, "uploaded report", filename);
    return report.id;
  });
}

async function assertMayRead(orgId: string): Promise<void> {
  if (!config.ai.demoOnly) return;
  const org = await one<{ is_demo: boolean }>(pool, "SELECT is_demo FROM orgs WHERE id = $1", [orgId]);
  if (!org?.is_demo) throw new UserError(DEMO_ONLY_MESSAGE, 409);
}

const CHUNK = 3 * 1024 * 1024; // a multiple of three, so its base64 has no padding

/** Reads a stored PDF a piece at a time. Fetching it whole takes several times its size in memory. */
export async function* fileChunks(orgId: string, reportId: string): AsyncGenerator<Buffer> {
  for (let at = 1; ; at += CHUNK) {
    const part = await withOrg(orgId, (db) => one<{ part: Buffer }>(db, "SELECT substring(bytes FROM $2 FOR $3) AS part FROM report_files WHERE report_id = $1", [reportId, at, CHUNK]));
    if (!part?.part.length) return;
    yield part.part;
    if (part.part.length < CHUNK) return;
  }
}

async function wholeFile(orgId: string, reportId: string, size: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafeSlow(size);
  let at = 0;
  for await (const part of fileChunks(orgId, reportId)) at += part.copy(bytes, at);
  if (at !== size) throw new Error("the stored file changed while it was being read");
  return bytes;
}

const MAX_ATTEMPTS = 4;

/** Takes one queued report, or one whose worker died, and reads it. Returns false when there is nothing to do. */
export async function processNextReport(reader: Reader, onlyId: string | null = null): Promise<boolean> {
  const job = await withSystem((db) => one<{ id: string; org_id: string; attempts: number }>(db,
    `UPDATE reports SET status = 'processing', locked_at = now(), attempts = attempts + 1
     WHERE id = (SELECT id FROM reports
                 WHERE ((status = 'queued' AND next_attempt_at <= now())
                    OR (status = 'processing' AND locked_at < now() - interval '30 minutes'))
                   AND ($1::uuid IS NULL OR id = $1)
                   AND (NOT $2::boolean OR org_id IN (SELECT id FROM orgs WHERE is_demo))
                 ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, org_id, attempts`, [onlyId, config.ai.demoOnly]));
  if (!job) return false;
  try {
    if (job.attempts > MAX_ATTEMPTS) throw new CannotRead("Reading stopped partway several times. Add the findings by hand, or split the PDF.");
    await readReport(reader, job.org_id, job.id, job.attempts);
  } catch (err) {
    const failure = classifyFailure(err, job.attempts);
    if (!(err instanceof CannotRead)) console.error(`report ${job.id} attempt ${job.attempts}:`, err instanceof Error ? err.message : err);
    const retry = failure.retry && (!failure.countsAsAttempt || job.attempts < MAX_ATTEMPTS);
    await withOrg(job.org_id, (db) => db.query(
      `UPDATE reports SET status = $3, error = $4, locked_at = NULL, attempts = attempts - $5,
         next_attempt_at = now() + make_interval(secs => $6)
       WHERE id = $1 AND status = 'processing' AND attempts = $2`,
      [job.id, job.attempts, retry ? "queued" : "failed",
        failure.retry && !retry ? "Reading failed several times. Press Read again, or add the findings by hand." : failure.message,
        failure.countsAsAttempt ? 0 : 1, failure.waitSeconds]));
    if (failure.pausesQueue) {
      await withSystem((db) => db.query(
        "UPDATE reports SET next_attempt_at = greatest(next_attempt_at, now() + make_interval(secs => $1)) WHERE status = 'queued'", [failure.waitSeconds]));
    }
  }
  return true;
}

async function readReport(reader: Reader, orgId: string, reportId: string, attempt: number): Promise<void> {
  const file = await withOrg(orgId, (db) => one<{ size: number; pages_text: string[]; page_count: number; first_step: FirstStep | null }>(db,
    "SELECT octet_length(f.bytes) AS size, r.pages_text, r.page_count, r.first_step FROM reports r JOIN report_files f ON f.report_id = r.id WHERE r.id = $1", [reportId]));
  if (!file) return; // deleted while queued

  // A limit can be reached between the two AI steps. Keeping the first answer means the retry doesn't pay for it twice.
  const { data, usage } = file.first_step ?? storable(await reader.extract(await wholeFile(orgId, reportId, file.size)));
  if (!data.is_inspection_report) throw new CannotRead("This does not look like an inspection report. Check the file, or add findings by hand.");
  const found = data.findings.filter((f) => f.page >= 1 && f.page <= file.page_count);

  if (!file.first_step) await withOrg(orgId, (db) => db.query("UPDATE reports SET first_step = $2 WHERE id = $1", [reportId, JSON.stringify({ data, usage })]));

  const { past, prices } = await withOrg(orgId, async (db) => ({
    past: await rows<PastQuote>(db, "SELECT id, quote_date, building, address, description FROM past_quotes ORDER BY quote_date DESC NULLS LAST"),
    prices: await rows<{ id: string; name: string; unit: string }>(db, "SELECT id, name, unit FROM price_items WHERE active AND NOT every_quote ORDER BY name"),
  }));
  const place = { building: data.building ?? "", address: data.address ?? "" };
  const input = buildMatchInput(data, found, past.filter((q) => samePlace(q, place)), prices);
  const matched = found.length && (input.request.pastQuotes.length || prices.length) ? storable(await reader.match(input.request)) : undefined;

  await withOrg(orgId, (db) => saveReading(db, { orgId, reportId, attempt, data, found, pages: file.pages_text, matched, input, usage }));
}

/** Postgres cannot store NUL characters or half of a surrogate pair, and the AI could return either. */
const storable = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_key, v) => (typeof v === "string" ? v.replaceAll("\0", "").toWellFormed() : v));

type FirstStep = { data: Extraction; usage: Usage };
interface PastQuote { id: string; quote_date: string | null; building: string; address: string; description: string }

function buildMatchInput(data: Extraction, found: Extraction["findings"], past: PastQuote[], prices: { id: string; name: string; unit: string }[]) {
  // Customers are told the AI never sees prices, and a quote's wording can contain them.
  const noPrices = (s: string) => s.replace(/\$\s*\d[\d,]*(\.\d+)?/g, "[price]");
  // Short ids keep the request small and let us reject any id the model makes up.
  const quoteIds = new Map(past.slice(0, 40).map((q, i) => [`Q${i + 1}`, q]));
  const priceIds = new Map(prices.map((p, i) => [`P${i + 1}`, p]));
  const request: MatchInput = {
    findings: found.map((f, i) => ({ n: i + 1, title: f.title, scope: f.scope, location: f.location ?? "", quantity: f.quantity, evidence: f.evidence })),
    inspectionDate: data.inspection_date,
    pastQuotes: [...quoteIds].map(([id, q]) => ({ id, date: q.quote_date, building: q.building, description: noPrices(q.description) })),
    priceItems: [...priceIds].map(([id, p]) => ({ id, name: noPrices(p.name), unit: p.unit })),
  };
  return { request, quoteIds, priceIds };
}

async function saveReading(db: Db, r: {
  orgId: string; reportId: string; attempt: number; data: Extraction; found: Extraction["findings"]; pages: string[];
  matched: { data: Matching; usage: Usage } | undefined; input: ReturnType<typeof buildMatchInput>; usage: Usage;
}): Promise<void> {
  const { data, usage, matched } = r;
  const updated = await db.query(
    `UPDATE reports SET status = 'ready', error = NULL, locked_at = NULL, first_step = NULL, building = $3, address = $4, state = $5, contact = $6,
       inspection_date = $7, inspection_type = $8, reader_notes = $9, ai_model = $10,
       ai_input_tokens = ai_input_tokens + $11, ai_output_tokens = ai_output_tokens + $12
     WHERE id = $1 AND status = 'processing' AND attempts = $2`,
    [r.reportId, r.attempt, data.building ?? "", data.address ?? "", stateCode(data.state), data.contact ?? "",
      parseDate(data.inspection_date ?? ""), data.inspection_type ?? "", data.notes ?? "", usage.model,
      usage.input + (matched?.usage.input ?? 0), usage.output + (matched?.usage.output ?? 0)]);
  if (!updated.rowCount) return; // another attempt took over

  await db.query("DELETE FROM findings WHERE report_id = $1 AND source = 'ai' AND review = 'pending'", [r.reportId]);
  for (const [i, f] of r.found.entries()) {
    const m = matched?.data.findings.find((x) => x.n === i + 1);
    const pastQuote = m?.past_quote ? r.input.quoteIds.get(m.past_quote) : undefined;
    // "Quoted" hides money from the contractor, so it needs a real past quote behind it.
    const status = !m ? (r.input.quoteIds.size ? "unclear" : "unquoted") : m.quote_status === "quoted" && !pastQuote ? "unclear" : m.quote_status;
    const stated = quantityOnPage(f, r.pages[f.page - 1]);
    const finding = await one<{ id: string }>(db,
      `INSERT INTO findings (org_id, report_id, position, source, page, evidence, evidence_check, system, title, location, severity,
         code_ref, scope, work_type, question, quantity_note, match_status, match_reason, matched_quote_id)
       VALUES ($1,$2,$3,'ai',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
      [r.orgId, r.reportId, i + 1, f.page, f.evidence, checkEvidence(f.evidence, r.pages[f.page - 1]), f.system, f.title, f.location ?? "",
        f.severity, f.code_ref ?? "", f.scope, f.work_type, f.question ?? "",
        stated ? `Report says: ${f.quantity_quote}` : "The report does not clearly state a quantity.",
        status, m?.reason ?? "", pastQuote?.id ?? null]);
    const chosen = new Map(m?.price_items.flatMap((p) => {
      const item = r.input.priceIds.get(p.id);
      return item ? [[item.id, p.quantity] as const] : [];
    }));
    let position = 0;
    for (const [itemId, basis] of chosen) {
      const qty = basis === "one" ? 100 : basis === "finding_quantity" && stated ? Math.round(f.quantity! * 100) : null;
      await db.query("INSERT INTO finding_lines (org_id, finding_id, price_item_id, position, qty_x100) VALUES ($1,$2,$3,$4,$5)",
        [r.orgId, finding!.id, itemId, ++position, qty && qty <= 10_000_000 ? qty : null]);
    }
  }
  await audit(db, r.orgId, SYSTEM_ACTOR, "read report", `${r.found.length} findings`);
}

export const stateCode = (s: string | null) => (/^[a-z]{2}$/i.test(s?.trim() ?? "") ? s!.trim().toUpperCase() : "");

export async function readAgain(db: Db, reportId: string): Promise<void> {
  const quote = await one(db, "SELECT 1 FROM quotes WHERE report_id = $1", [reportId]);
  if (quote) throw new UserError("This report already has a quote, so it can't be read again.", 409);
  const result = await db.query(
    "UPDATE reports SET status = 'queued', attempts = 0, error = NULL, first_step = NULL, next_attempt_at = now() WHERE id = $1 AND status IN ('ready','failed')", [reportId]);
  if (!result.rowCount) throw new UserError("This report is already waiting or has been reviewed.", 409);
}
