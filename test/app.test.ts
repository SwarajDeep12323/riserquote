import "./setup.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createDeflate, deflateSync } from "node:zlib";
import { after, before, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import PDFDocument from "pdfkit";
import { createOperator } from "../src/accounts.ts";
import { classifyFailure, Extraction, GeminiError, geminiReader, geminiSchema, Matching, type Reader } from "../src/ai.ts";
import { config } from "../src/config.ts";
import { createApp } from "../src/app.tsx";
import { SYSTEM_ACTOR } from "../src/audit.ts";
import { assertIsolationEnforced, migrate, one, pool, rows, withOrg, withSystem } from "../src/db.ts";
import { preparedReader, samplePath, samplePdf, SAMPLES } from "../src/cli/samples.ts";
import { readPdfPages } from "../src/pdf-text.ts";
import { flushAlerts } from "../src/telegram.ts";
import { addReport, processNextReport } from "../src/reports.ts";

const ORIGIN = "http://localhost:3000";
const app = createApp();
const [harborview, cedar, magnolia] = SAMPLES as [typeof SAMPLES[0], typeof SAMPLES[0], typeof SAMPLES[0]];

/** A browser stand-in: keeps the session cookie and sends the headers a browser would. */
class Browser {
  cookie = "";
  org = "";
  async get(path: string) { return this.keep(await app.request(path, { headers: { cookie: this.cookie } })); }
  async post(path: string, body: Record<string, string | File> | FormData = {}, headers: Record<string, string> = {}) {
    const data = body instanceof FormData ? body : new FormData();
    if (!(body instanceof FormData)) for (const [k, v] of Object.entries(body)) data.append(k, v);
    if (path.startsWith("/app") && !path.includes("?")) path += `?org=${this.org}`;
    return this.keep(await app.request(path, { method: "POST", body: data, headers: { cookie: this.cookie, origin: ORIGIN, ...headers } }));
  }
  keep(res: Response) {
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return res;
  }
}
const location = (r: Response) => { assert.equal(r.status, 303, `expected a redirect, got ${r.status}`); return r.headers.get("location")!; };
const csv = async (name: string) => new File([await readFile(samplePath(name))], name, { type: "text/csv" });

const founder = new Browser(), alice = new Browser(), bob = new Browser();
let orgA = "", orgB = "";

async function addContractor(name: string, email: string, browser: Browser): Promise<string> {
  location(await founder.post("/operator/orgs", { name }));
  const org = await one<{ id: string }>(pool, "SELECT id FROM orgs WHERE name = $1", [name]);
  const page = await (await founder.post(`/operator/orgs/${org!.id}/users`, { name: "Owner", email })).text();
  const link = /\/set-password\/[\w-]{43}/.exec(page)![0];
  assert.equal((await browser.post(link, { password: "short" })).status, 400);
  assert.equal(location(await browser.post(link, { password: "a long enough password" })), "/app");
  assert.equal((await new Browser().get(link)).status, 404, "a password link works once");
  browser.org = org!.id;
  return org!.id;
}

const seen = async (browser: Browser, quote: string) => /name="seen" value="(\w+)"/.exec(await (await browser.get(`/app/quotes/${quote}`)).text())?.[1] ?? "";

async function upload(browser: Browser, sample = harborview): Promise<string> {
  location(await browser.post("/app/reports", { file: new File([await samplePdf(sample)], sample.file, { type: "application/pdf" }) }));
  return (await withSystem((db) => one<{ id: string }>(db, "SELECT id FROM reports ORDER BY created_at DESC LIMIT 1")))!.id;
}

before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await assertIsolationEnforced();
  await migrate();
  await createOperator("founder@example.com", "Founder", "operator password");
  location(await founder.post("/login", { email: "Founder@Example.com", password: "operator password" }));
  orgA = await addContractor("Alpha Fire", "alice@example.com", alice);
  orgB = await addContractor("Bravo Fire", "bob@example.com", bob);
});
after(() => pool.end());

test("signed-out visitors reach only the public pages", async () => {
  const visitor = new Browser();
  for (const path of ["/", "/data", "/login", "/healthz", "/static/app.css", "/static/pdfjs/pdf.min.mjs"]) assert.equal((await visitor.get(path)).status, 200, path);
  for (const path of ["/app", "/app/reports", "/app/backlog.csv", "/operator"]) assert.equal(location(await visitor.get(path)), "/login", path);
  assert.equal((await visitor.get("/static/..%2f.env")).status, 404);
  assert.equal((await visitor.post("/login", { email: "alice@example.com", password: "wrong" })).status, 401);
});

test("forms sent from another site are refused", async () => {
  assert.equal((await alice.post("/app/settings", { name: "Hacked" }, { origin: "https://evil.example" })).status, 400);
  assert.equal((await alice.post("/app/settings", { name: "Hacked" }, { origin: "null" })).status, 400);
});

test("the sample page and every file it links to are public", async () => {
  const visitor = new Browser(), page = await (await visitor.get("/sample/")).text();
  assert.equal((await visitor.get("/sample")).headers.get("location"), "/sample/", "relative links need the slash");
  const files = [...page.matchAll(/(?:href|src)="([^":]+)"/g)].map((m) => m[1]!);
  assert.ok(files.includes("report.pdf") && files.includes("quote.pdf") && files.includes("presentation.pdf"));
  assert.ok(files.includes("video.mp4"));
  for (const file of [...files, "video.html"]) assert.equal((await visitor.get(`/sample/${file}`)).status, file === "video.mp4" ? 302 : 200, file);
});

test("the public site shows none of RiserQuote's own prices", async () => {
  const visitor = new Browser();
  for (const path of ["/", "/data"]) {
    const page = (await (await visitor.get(path)).text()).replace(/<figure class="proof">.*?<\/figure>/s, "");
    assert.doesNotMatch(page, /\$\d|pilot/i, path);
  }
});

test("repeated wrong passwords are slowed down", async () => {
  const guesser = new Browser();
  for (let i = 0; i < 10; i++) assert.equal((await guesser.post("/login", { email: "nobody@example.com", password: "x" })).status, 401);
  assert.equal((await guesser.post("/login", { email: "nobody@example.com", password: "x" })).status, 429);
});

test("contractors cannot use operator pages", async () => {
  assert.equal((await alice.get("/operator")).status, 404);
  assert.equal((await alice.post(`/operator/orgs/${orgB}/open`)).status, 404);
  assert.equal((await alice.post(`/operator/orgs/${orgB}/delete`, { confirm: "Bravo Fire" })).status, 404);
});

test("people change their own password, which logs out their other devices", async () => {
  const [email, old, next] = ["changer@example.com", "the first long password", "the second long password"];
  await createOperator(email, "Changer", old);
  const laptop = new Browser(), phone = new Browser();
  for (const b of [laptop, phone]) location(await b.post("/login", { email, password: old }));
  assert.equal(location(await new Browser().post("/password", { current: old, password: next, repeat: next })), "/login");
  assert.match(await (await laptop.get("/operator")).text(), /href="\/password"/);

  const attempt = async (current: string, password: string, repeat = password) => { const r = await laptop.post("/password", { current, password, repeat }); return [r.status, await r.text()] as const; };
  for (const [args, message] of [
    [["not the password", next], /current password isn&#39;t right/], [[old, "short"], /at least 12/],
    [[old, next, next + "x"], /don&#39;t match/], [[old, old], /aren&#39;t using now/],
  ] as const) {
    const [status, page] = await attempt(...args as [string, string]);
    assert.equal(status, 400);
    assert.match(page, message);
  }
  assert.equal((await phone.get("/operator")).status, 200, "a refused change logs nobody out");

  const stolen = laptop.cookie;
  assert.equal(location(await laptop.post("/password", { current: old, password: next, repeat: next })), "/password?ok=password");
  assert.match(await (await laptop.get("/password?ok=password")).text(), /Password changed/);
  assert.equal(location(await phone.get("/operator")), "/login");
  phone.cookie = stolen;
  assert.equal(location(await phone.get("/operator")), "/login", "the old cookie is dead too");
  assert.equal((await new Browser().post("/login", { email, password: old })).status, 401);
  location(await new Browser().post("/login", { email, password: next }));

  for (let i = 0; i < 10; i++) await attempt("guess", next);
  assert.equal((await attempt("guess", next))[0], 429);
  await pool.query("DELETE FROM users WHERE email = $1", [email]);
});

let reportId = "", quoteId = "";

test("full path: price list, report, review, quote, approval, sent, won", async () => {
  location(await alice.post("/app/prices/import", { file: await csv("price-list.csv") }));
  location(await alice.post("/app/history/import", { file: await csv("quote-log.csv") }));
  location(await alice.post("/app/settings", { name: "Alpha Fire", address: "1 Main St", phone: "555", tax_rate: "7", quote_valid_days: "30", quote_prefix: "A-", timezone: "America/New_York" }));
  reportId = await upload(alice);
  assert.ok(await processNextReport(preparedReader(harborview)));

  const page = await (await alice.get(`/app/reports/${reportId}`)).text();
  assert.match(page, /Riser gauges past five years/);
  assert.match(page, /\$186\.00/); // 2 x 38 + 2 x 55
  const findings = await withOrg(orgA, (db) => rows<{ id: string; title: string; evidence_check: string }>(db, "SELECT id, title, evidence_check FROM findings WHERE report_id = $1 ORDER BY position", [reportId]));
  assert.ok(findings.every((f) => f.evidence_check === "found"));

  assert.equal((await alice.post(`/app/reports/${reportId}/finish`)).status, 400, "cannot finish with undecided findings");
  for (const f of findings) {
    const res = await approve(alice, f.id);
    assert.equal(res.status, 200, `${f.title}: ${await res.clone().text()}`);
  }
  location(await alice.post(`/app/reports/${reportId}/finish`));
  quoteId = /quotes\/([\w-]+)/.exec(location(await alice.post(`/app/reports/${reportId}/quote`)))![1]!;
  assert.equal((await alice.post(`/app/reports/${reportId}/quote`)).status, 400, "one quote per report");

  const quote = await withOrg(orgA, (db) => one<{ number: string; subtotal_cents: number; tax_cents: number; total_cents: number; open_items: unknown[] }>(db, "SELECT * FROM quotes WHERE id = $1", [quoteId]));
  // 186 + 685 + 165 + 95 trip; tax is 7% of 76 gauges + 165 cabinet
  assert.deepEqual([quote!.number, quote!.subtotal_cents, quote!.tax_cents, quote!.total_cents, quote!.open_items.length], ["A-1001", 113100, 1687, 114787, 2]);

  assert.equal((await alice.post(`/app/quotes/${quoteId}/move`, { to: "sent" })).status, 400, "cannot send before approval");
  assert.equal((await alice.post(`/app/quotes/${quoteId}/approve`, { seen: "1" })).status, 400, "approval is for the version on screen");
  location(await alice.post(`/app/quotes/${quoteId}/approve`, { seen: await seen(alice, quoteId) }));
  assert.equal((await alice.post(`/app/quotes/${quoteId}/edit`, { recipient: "x" })).status, 400, "approved quotes are frozen");
  const pdf = await alice.get(`/app/quotes/${quoteId}/pdf`);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  location(await alice.post(`/app/quotes/${quoteId}/move`, { to: "sent" }));
  location(await alice.post(`/app/quotes/${quoteId}/followup`, { day: "3" }));
  location(await alice.post(`/app/quotes/${quoteId}/move`, { to: "won" }));
  const logged = await withOrg(orgA, (db) => one<{ n: number }>(db, "SELECT count(*)::int AS n FROM past_quotes WHERE quote_id = $1", [quoteId]));
  assert.equal(logged!.n, 1, "the approved quote joins the log");
  assert.match(await (await alice.get("/app/backlog.csv")).text(), /"Harborview Office Park".*"186\.00"/);
});

/** Submits a finding's form as shown on the page, with changes. */
async function approve(browser: Browser, id: string, change: Record<string, string> = {}, action = "approve") {
  const { f, lines } = await withSystem(async (db) => ({
    f: (await one<Record<string, string>>(db, "SELECT title, location, scope, question, severity, system, work_type, match_status, page::text FROM findings WHERE id = $1", [id]))!,
    lines: await rows<{ price_item_id: string; qty: string | null }>(db, "SELECT price_item_id, (qty_x100 / 100.0)::float::text AS qty FROM finding_lines WHERE finding_id = $1 ORDER BY position", [id]),
  }));
  const body = new FormData();
  for (const [k, v] of Object.entries({ ...f, ...change, action })) body.append(k, v);
  for (const l of lines) { body.append("item", l.price_item_id); body.append("qty", l.qty ?? ""); }
  return browser.post(`/app/findings/${id}`, body, { accept: "application/json" });
}

test("one contractor cannot see or change another's records", async () => {
  const finding = await withOrg(orgA, (db) => one<{ id: string }>(db, "SELECT id FROM findings LIMIT 1"));
  for (const path of [`/app/reports/${reportId}`, `/app/reports/${reportId}/file`, `/app/quotes/${quoteId}`, `/app/quotes/${quoteId}/pdf`]) assert.equal((await bob.get(path)).status, 404, path);
  for (const path of [`/app/reports/${reportId}/delete`, `/app/reports/${reportId}/details`, `/app/reports/${reportId}/read-again`, `/app/quotes/${quoteId}/delete`, `/app/quotes/${quoteId}/approve`]) {
    assert.equal((await bob.post(path)).status, 404, path);
  }
  assert.equal((await approve(bob, finding!.id)).status, 404);
  assert.doesNotMatch(await (await bob.get("/app/backlog.csv")).text(), /Harborview/);

  // Bob tries to price his own finding with Alice's price list entry.
  const bobReport = await upload(bob, cedar);
  const aliceItem = await withOrg(orgA, (db) => one<{ id: string }>(db, "SELECT id FROM price_items LIMIT 1"));
  const res = await bob.post(`/app/reports/${bobReport}/findings`, { title: "x", page: "1", severity: "critical", system: "alarm", work_type: "priceable", match_status: "unquoted", item: aliceItem!.id, qty: "1" });
  assert.equal(res.status, 400);
});

test("the database itself enforces isolation, whatever the query says", async () => {
  const tables = ["price_items", "past_quotes", "reports", "report_files", "findings", "finding_lines", "quotes", "quote_lines", "followups", "audit_log"];
  for (const t of tables) {
    const seen = await withOrg(orgB, (db) => one<{ n: number }>(db, `SELECT count(*)::int AS n FROM ${t} WHERE org_id = $1`, [orgA]));
    assert.equal(seen!.n, 0, t);
    const real = await withOrg(orgA, (db) => one<{ n: number }>(db, `SELECT count(*)::int AS n FROM ${t}`));
    assert.ok(real!.n > 0, `${t} should have rows to hide`);
  }
  const uncovered = await rows<{ relname: string }>(pool,
    `SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
     WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND NOT (c.relrowsecurity AND c.relforcerowsecurity) AND c.relname <> 'users'`);
  assert.deepEqual(uncovered, [], "every table with org_id must have row-level security");
  await assert.rejects(withOrg(orgB, (db) => db.query("INSERT INTO price_items (org_id, name, unit_price_cents) VALUES ($1, 'x', 1)", [orgA])), /row-level security/);
});

test("past quotes: quoted, unclear and repeat findings", async () => {
  await withSystem((db) => db.query("DELETE FROM reports WHERE org_id = $1", [orgB]));
  const id = await upload(alice, cedar);
  await processNextReport(preparedReader(cedar));
  const page = await (await alice.get(`/app/reports/${id}`)).text();
  assert.match(page, /Already quoted/);
  assert.match(page, /Q-2288/);

  const second = await upload(alice, magnolia);
  await processNextReport(preparedReader(magnolia));
  const unclear = await withOrg(orgA, (db) => one<{ id: string }>(db, "SELECT id FROM findings WHERE report_id = $1 AND match_status = 'unclear' LIMIT 1", [second]));
  const refused = await approve(alice, unclear!.id);
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /already quoted/);
  assert.equal((await approve(alice, unclear!.id, { match_status: "unquoted" })).status, 200);
});

const oddReader = (findings: Partial<Extraction["findings"][number]>[], match: Awaited<ReturnType<Reader["match"]>>["data"]["findings"]): Reader => {
  const usage = { input: 1, output: 1, model: "test" };
  return {
    extract: async () => ({ usage, data: { is_inspection_report: true, building: "Odd", address: "88 Cedar Mill Road", state: "Florida", contact: null, inspection_date: "soon", inspection_type: null, notes: null,
      findings: findings.map((f) => ({ page: 1, evidence: "(2) 12V 7Ah batteries dated 2019 failed load test.", system: "alarm", title: "t", location: null, severity: "not_stated", code_ref: null, quantity: null, quantity_quote: null, work_type: "priceable", question: null, scope: "s", ...f })) } }),
    match: async () => ({ usage, data: { findings: match } }),
  };
};
const pdfWith = (text: string) => new Promise<Buffer>((resolve) => {
  const doc = new PDFDocument(), chunks: Buffer[] = [];
  doc.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks)));
  if (text) doc.text(text); else doc.rect(0, 0, 50, 50).fill();
  doc.end();
});

test("AI mistakes are caught by code, not trusted", async () => {
  const id = await addReport(orgA, SYSTEM_ACTOR, "odd.pdf", await pdfWith("(2) 12V 7Ah batteries dated 2019 failed load test."));
  await processNextReport(oddReader([
    { title: "invented evidence", evidence: "Pump room flooded" },
    { title: "invented quantity", quantity: 9, quantity_quote: "(2) 12V 7Ah batteries" },
    { title: "page that does not exist", page: 40 },
    { title: "quoted with a made-up quote" },
  ], [
    { n: 2, quote_status: "unquoted", past_quote: null, reason: null, price_items: [{ id: "P1", quantity: "finding_quantity" }, { id: "P999", quantity: "one" }] },
    { n: 3, quote_status: "quoted", past_quote: "Q77", reason: "made up", price_items: [] },
  ]), id);
  const saved = await withOrg(orgA, (db) => rows<{ title: string; evidence_check: string; match_status: string; lines: number; qty: number | null }>(db,
    `SELECT title, evidence_check, match_status, (SELECT count(*)::int FROM finding_lines WHERE finding_id = f.id) AS lines,
       (SELECT qty_x100 FROM finding_lines WHERE finding_id = f.id LIMIT 1) AS qty FROM findings f WHERE report_id = $1 ORDER BY position`, [id]));
  assert.deepEqual(saved.map((f) => f.title), ["invented evidence", "invented quantity", "quoted with a made-up quote"]);
  assert.equal(saved[0]!.evidence_check, "not_found");
  assert.equal(saved[0]!.match_status, "unclear", "no answer from the matcher is not the same as unquoted");
  assert.deepEqual([saved[1]!.lines, saved[1]!.qty], [1, null]);
  assert.equal(saved[2]!.match_status, "unclear");
  const report = await withOrg(orgA, (db) => one<{ state: string; inspection_date: string | null }>(db, "SELECT state, inspection_date FROM reports WHERE id = $1", [id]));
  assert.deepEqual(report, { state: "", inspection_date: null });
});

test("the AI is sent no prices", async () => {
  await withOrg(orgA, (db) => db.query("INSERT INTO past_quotes (org_id, building, address, description, amount_cents) VALUES ($1,'Odd','88 Cedar Mill Road','Replace strobe for $540.00 plus labor',54000)", [orgA]));
  const id = await addReport(orgA, SYSTEM_ACTOR, "p.pdf", await pdfWith("(2) 12V 7Ah batteries dated 2019 failed load test. x"));
  let sent = "";
  const reader = oddReader([{}], []);
  await processNextReport({ ...reader, match: (input) => { sent = JSON.stringify(input); return reader.match(input); } }, id);
  assert.match(sent, /Replace strobe for \[price\] plus labor/);
  assert.doesNotMatch(sent, /\$|540|unit_price|amount/);
});

test("scanned pages are flagged and bad files are refused in plain words", async () => {
  const id = await addReport(orgA, SYSTEM_ACTOR, "scan.pdf", await pdfWith(""));
  await processNextReport(oddReader([{}], []), id);
  assert.match(await (await alice.get(`/app/reports/${id}`)).text(), /Page 1 is a scan/);
  const send = async (bytes: Buffer) => (await alice.post("/app/reports", { file: new File([new Uint8Array(bytes)], "a.pdf") }, { accept: "application/json" })).json();
  assert.match((await send(Buffer.from("hello"))).error, /not a PDF/);
  assert.match((await send(Buffer.from("%PDF-1.7 broken"))).error, /damaged/);
  assert.match((await send(await samplePdf(harborview))).error, /already uploaded/);
});

test("temporary failures retry, permanent ones stop, a bad key never uses up attempts", async () => {
  const id = await addReport(orgA, SYSTEM_ACTOR, "fail.pdf", await pdfWith("some report text that is long enough"));
  const state = () => withOrg(orgA, (db) => one<{ status: string; attempts: number; error: string }>(db, "SELECT status, attempts, error FROM reports WHERE id = $1", [id]));
  const failing = (err: Error): Reader => ({ extract: () => Promise.reject(err), match: () => Promise.reject(err) });
  const hurry = () => withSystem((db) => db.query("UPDATE reports SET next_attempt_at = now() WHERE id = $1", [id]));
  const apiError = (status: number) => Anthropic.APIError.generate(status, { error: { message: "no" } }, "no", new Headers());
  await processNextReport(failing(apiError(401)), id);
  assert.deepEqual([(await state())!.status, (await state())!.attempts], ["queued", 0]);
  assert.match((await state())!.error, /API key/);
  for (let i = 0; i < 4; i++) { await hurry(); await processNextReport(failing(new Error("boom")), id); }
  assert.equal((await state())!.status, "failed");
  location(await alice.post(`/app/reports/${id}/read-again`));
  assert.equal((await state())!.status, "queued");
  assert.equal(classifyFailure(apiError(400), 1).retry, false);

  const gemini = (status: number, message: string) => classifyFailure(new GeminiError(status, message), 1);
  assert.match(gemini(400, "API key not valid. Please pass a valid API key.").message, /API key/);
  assert.equal(gemini(400, "Invalid JSON payload received.").retry, false);
  assert.deepEqual([gemini(429, "quota").retry, gemini(429, "quota").countsAsAttempt], [true, false]);
  assert.equal(gemini(500, "internal").countsAsAttempt, true);
  for (const status of [402, 503]) assert.equal(gemini(status, "").countsAsAttempt, false, `${status} must never use up attempts`);
  assert.equal(gemini(402, "").pausesQueue, true);
});

test("a used-up AI limit keeps every report in line and doesn't repeat finished work", async () => {
  const ids = [await addReport(orgA, SYSTEM_ACTOR, "q1.pdf", await pdfWith("first report waiting for the AI limit")), await addReport(orgA, SYSTEM_ACTOR, "q2.pdf", await pdfWith("second report waiting for the AI limit"))] as const;
  const state = (id: string) => withOrg(orgA, (db) => one<{ status: string; attempts: number; error: string | null; wait: number }>(db,
    "SELECT status, attempts, error, extract(epoch FROM next_attempt_at - now())::int AS wait FROM reports WHERE id = $1", [id]));
  // The shape Google sends, through the real reader.
  const limited = geminiReader("k", async () => Response.json({ error: { message: "quota", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34.5s" }] } }, { status: 429 }));
  let extracted = 0;
  const good = oddReader([{ title: "Kept" }], []);
  const reader = (match: Reader["match"]): Reader => ({ extract: (pdf) => { extracted++; return good.extract(pdf); }, match });

  await processNextReport(reader(limited.match), ids[0]);
  const first = (await state(ids[0]))!, second = (await state(ids[1]))!;
  assert.deepEqual([first.status, first.attempts], ["queued", 0]);
  assert.match(first.error!, /daily limit/);
  assert.match(await (await alice.get("/app/reports")).text(), /daily limit/);
  assert.ok(first.wait > 3500 && second.wait > 3500, "the other report waits too");
  assert.equal(await processNextReport(reader(good.match), ids[0]), false);

  await withSystem((db) => db.query("UPDATE reports SET next_attempt_at = now() WHERE id = ANY($1)", [ids]));
  await processNextReport(reader(good.match), ids[0]);
  assert.equal((await state(ids[0]))!.status, "ready");
  assert.equal(extracted, 1);

  const minute = classifyFailure(new GeminiError(429, "slow down", { daily: false, retrySeconds: 90 }), 1);
  assert.deepEqual([minute.waitSeconds, minute.countsAsAttempt], [90, false]);
  await withOrg(orgA, (db) => db.query("DELETE FROM reports WHERE id = ANY($1)", [ids]));
});

test("Gemini is asked with the PDF and a schema it supports, and its answer is checked", async () => {
  const report = { is_inspection_report: false, building: null, address: null, state: null, contact: null, inspection_date: null, inspection_type: null, notes: null, findings: [] };
  let sent: { url: string; init: RequestInit } | undefined;
  const reader = (reply: object, status = 200) => geminiReader("test-key", async (url, init) => {
    sent = { url: String(url), init: init! };
    return Response.json(reply, { status });
  });
  const answer = (text: string, finishReason = "STOP") => ({
    candidates: [{ finishReason, content: { parts: [{ text: "thinking", thought: true }, { text }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 }, modelVersion: "gemini-x",
  });

  const { data, usage } = await reader(answer(JSON.stringify(report))).extract(Buffer.from("pdf"));
  assert.deepEqual([data, usage], [report, { model: "gemini-x", input: 10, output: 12 }]);
  assert.ok(!sent!.url.includes("test-key"), "a key in the address would end up in logs");
  const body = JSON.parse(Buffer.from(sent!.init.body as Uint8Array).toString());
  assert.equal(body.contents[0].parts[0].inlineData.data, Buffer.from("pdf").toString("base64"));
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "MEDIUM");

  await assert.rejects(reader(answer('{"findings":')).extract(Buffer.from("x")));
  await assert.rejects(reader(answer("{}")).extract(Buffer.from("x")), "an answer missing fields is refused");
  await assert.rejects(reader(answer("{", "MAX_TOKENS")).extract(Buffer.from("x")), /too long/);
  await assert.rejects(reader({ promptFeedback: { blockReason: "OTHER" } }).extract(Buffer.from("x")), /declined/);
  await assert.rejects(reader({ error: { message: "quota" } }, 429).extract(Buffer.from("x")), (err: GeminiError) => err.status === 429);

  const supported = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "anyOf", "description"]);
  const check = (node: Record<string, any>) => {
    for (const key of Object.keys(node)) assert.ok(supported.has(key), `${key} is not in Gemini's schema subset`);
    for (const child of [...Object.values(node.properties ?? {}), ...(node.anyOf ?? []), ...(node.items ? [node.items] : [])]) check(child as Record<string, any>);
  };
  check(geminiSchema(Extraction));
  check(geminiSchema(Matching));
});

test("a free key reads only the demo company's reports", async () => {
  const waiting = await addReport(orgA, SYSTEM_ACTOR, "waiting.pdf", await pdfWith("a customer report that was queued before the free key was set"));
  const demo = (await one<{ id: string }>(pool, "INSERT INTO orgs (name, is_demo) VALUES ('Made-up Co.', true) RETURNING id"))!.id;
  config.ai.demoOnly = true;
  try {
    const refused = await alice.post("/app/reports", { file: new File([new Uint8Array(await pdfWith("another customer report with words"))], "b.pdf") }, { accept: "application/json" });
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /switched off/);
    const reader: Reader = { extract: () => assert.fail("a customer's report reached the AI"), match: () => assert.fail() };
    assert.equal(await processNextReport(reader, waiting), false);
    const allowed = await addReport(demo, SYSTEM_ACTOR, "demo.pdf", await pdfWith("a made-up report for the demo company"));
    assert.equal(await processNextReport(oddReader([], []), allowed), true);
    assert.match(await (await app.request("/data")).text(), /Uploads aren(?:'|&#39;)t open yet/);
  } finally {
    config.ai.demoOnly = false;
  }
  await withOrg(orgA, (db) => db.query("DELETE FROM reports WHERE id = $1", [waiting]));
  await pool.query("DELETE FROM orgs WHERE id = $1", [demo]);
});

test("only the contractor can type a price, and the operator must say who approved", async () => {
  location(await founder.post(`/operator/orgs/${orgA}/open`));
  founder.org = orgA;
  const report = await withOrg(orgA, (db) => one<{ id: string }>(db, "SELECT id FROM reports WHERE building = 'Cedar Mill Self Storage'"));
  const findings = await withOrg(orgA, (db) => rows<{ id: string; title: string }>(db, "SELECT id, title FROM findings WHERE report_id = $1", [report!.id]));
  for (const f of findings) assert.equal((await approve(founder, f.id)).status, 200, f.title);
  location(await founder.post(`/app/reports/${report!.id}/finish`));
  const id = /quotes\/([\w-]+)/.exec(location(await founder.post(`/app/reports/${report!.id}/quote`)))![1]!;
  const line = (await withOrg(orgA, (db) => one<{ id: string; description: string }>(db, "SELECT id, description FROM quote_lines WHERE quote_id = $1 ORDER BY position LIMIT 1", [id])))!;
  const price = async () => (await withOrg(orgA, (db) => one<{ unit_price_cents: number }>(db, "SELECT unit_price_cents FROM quote_lines WHERE id = $1", [line.id])))!.unit_price_cents;
  const edit = { id_0: line.id, heading_0: "", description_0: line.description, qty_0: "2", price_0: "60.00" };
  location(await founder.post(`/app/quotes/${id}/edit`, edit));
  assert.equal(await price(), 4850);
  location(await alice.post(`/app/quotes/${id}/edit`, edit));
  assert.equal(await price(), 6000);

  // The operator rewords the quote, same total, while Alice still has the old page open.
  const old = await seen(alice, id);
  location(await founder.post(`/app/quotes/${id}/edit`, { ...edit, notes: "Reworded" }));
  assert.match(await (await alice.post(`/app/quotes/${id}/approve`, { seen: old })).text(), /changed after you opened it/);

  const now = await seen(founder, id);
  assert.equal((await founder.post(`/app/quotes/${id}/approve`, { seen: now })).status, 400);
  location(await founder.post(`/app/quotes/${id}/approve`, { seen: now, note: "Alice by phone, Dec 26" }));
  assert.match(await (await alice.post(`/app/reports/${report!.id}/delete`)).text(), /kept as a record/);
});

test("a tab left open on one contractor cannot write into another", async () => {
  location(await founder.post(`/operator/orgs/${orgB}/open`));
  const file = () => new File([new Uint8Array([1])], "x.pdf");
  for (const path of ["/app/reports", "/app/settings", "/app/prices/import", "/app/history/import"]) {
    const res = await founder.post(`${path}?org=${orgA}`, { file: file(), name: "Wrong company" });
    assert.equal(res.status, 409, path);
  }
  assert.equal((await founder.post("/app/settings?x=1", { name: "No company named" })).status, 409);
  const page = await (await founder.get("/app/settings")).text();
  assert.ok([...page.matchAll(/<form[^>]*action="(\/app[^"]*)"/g)].every((m) => m[1]!.endsWith(`?org=${orgB}`)));
  location(await founder.post(`/operator/orgs/${orgA}/open`));
});

test("removing a repair's first line keeps its heading, and a refused save keeps what was typed", async () => {
  const id = await addReport(orgA, SYSTEM_ACTOR, "again.pdf", await pdfWith("Both riser gauges dated 2020. Qty 2, 0-300 psi, 1/4 in. NPT. Another building."));
  await processNextReport(preparedReader({ ...harborview, report: { ...harborview.report, building: null, address: null }, findings: harborview.findings.slice(0, 1).map((f) => ({ ...f, page: 1 })) }), id);
  const finding = (await withOrg(orgA, (db) => one<{ id: string }>(db, "SELECT id FROM findings WHERE report_id = $1", [id])))!;
  assert.equal((await approve(alice, finding.id, {}, "dismiss")).status, 200);
  assert.match(await (await alice.get(`/app/reports/${id}`)).text(), /value="reopen"/);
  assert.equal((await approve(alice, finding.id, {}, "reopen")).status, 200);
  assert.equal((await approve(alice, finding.id)).status, 200);
  location(await alice.post(`/app/reports/${id}/finish`));
  assert.match(await (await alice.post(`/app/reports/${id}/quote`)).text(), /Add the building name or address first/);
  location(await alice.post(`/app/reports/${id}/details`, { building: "Annex" }));
  const quote = /quotes\/([\w-]+)/.exec(location(await alice.post(`/app/reports/${id}/quote`)))![1]!;
  const lines = await withOrg(orgA, (db) => rows<{ id: string; heading: string; description: string }>(db, "SELECT * FROM quote_lines WHERE quote_id = $1 ORDER BY position", [quote]));
  const form = (qty: string) => Object.fromEntries(lines.flatMap((l, i) => [[`id_${i}`, l.id], [`heading_${i}`, l.heading], [`description_${i}`, l.description], [`qty_${i}`, qty], [`price_${i}`, "10"]]));
  assert.match(await (await alice.post(`/app/quotes/${quote}/edit`, { ...form("lots"), notes: "typed notes" })).text(), /typed notes/);
  location(await alice.post(`/app/quotes/${quote}/edit`, { ...form("1"), remove_0: "on", notes: "a\r\nb" }));
  const left = await withOrg(orgA, (db) => rows<{ heading: string }>(db, "SELECT heading FROM quote_lines WHERE quote_id = $1 ORDER BY position", [quote]));
  assert.deepEqual(left.map((l) => l.heading), [lines[0]!.heading, "Charges for this job"]);
  assert.equal((await withOrg(orgA, (db) => one<{ notes: string }>(db, "SELECT notes FROM quotes WHERE id = $1", [quote])))!.notes, "a\nb");
});

test("oversized or hostile files are refused without taking the server down", async () => {
  const visitor = new Browser();
  assert.equal((await visitor.post("/free-proof", { name: "x".repeat(100_000) })).status, 413);
  const settings = { name: "Alpha Fire", address: "1 Main St", phone: "555", tax_rate: "7", quote_valid_days: "30", quote_prefix: "A-", timezone: "America/New_York" };
  const png = (width: number, height: number, pixels: Buffer) => {
    const chunk = (type: string, data: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4, "latin1"); return Buffer.concat([head, data, Buffer.alloc(4)]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
  };
  const good = png(4, 4, deflateSync(Buffer.alloc(4 * 17)));
  const send = (b: Buffer) => alice.post("/app/settings", { ...settings, logo: new File([new Uint8Array(b)], "l.png") });
  assert.match(await (await send(png(8000, 8000, Buffer.alloc(10)))).text(), /2000 pixels/);
  assert.match(await (await send(png(4, 4, Buffer.from("junk")))).text(), /damaged/);
  assert.match(await (await send(png(4, 4, deflateSync(Buffer.alloc(5_000_000))))).text(), /damaged/, "more pixels than the header admits");
  location(await send(good));

  const bomb = await pdfBomb(700);
  assert.ok(bomb.length < 2_000_000);
  const res = await alice.post("/app/reports", { file: new File([new Uint8Array(bomb)], "bomb.pdf") }, { accept: "application/json" });
  assert.match((await res.json()).error, /too complex|damaged/);
  assert.ok(process.memoryUsage().rss < 600 * 1024 * 1024);
});

/** A small PDF whose page unpacks to the given number of megabytes. */
async function pdfBomb(megabytes: number): Promise<Buffer> {
  const zip = createDeflate(), parts: Buffer[] = [];
  zip.on("data", (d) => parts.push(d));
  const block = Buffer.alloc(1024 * 1024, " ");
  for (let i = 0; i < megabytes; i++) if (!zip.write(block)) await once(zip, "drain");
  zip.end();
  await once(zip, "end");
  const data = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents 4 0 R>>endobj\n4 0 obj<</Length ${data.length}/Filter/FlateDecode>>stream\n`), data, Buffer.from("\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF")]);
}

test("a report comes back byte for byte, and one that is too large is refused", async () => {
  const doc = new PDFDocument(), parts: Buffer[] = [];
  doc.on("data", (d) => parts.push(d));
  doc.text("a large report with enough words on it");
  doc.file(randomBytes(7 * 1024 * 1024), { name: "photos.bin" });
  doc.end();
  await once(doc, "end");
  const big = Buffer.concat(parts);
  const id = await addReport(orgA, SYSTEM_ACTOR, "big.pdf", big);
  const file = await alice.get(`/app/reports/${id}/file`);
  assert.equal(file.headers.get("content-length"), String(big.length));
  assert.ok(big.equals(Buffer.from(await file.arrayBuffer())));
  const res = await alice.post("/app/reports", { file: new File([new Uint8Array(22 * 1024 * 1024)], "huge.pdf") }, { accept: "application/json" });
  assert.deepEqual([res.status, (await res.json()).error], [413, "Use a file under 20 MB."]);
});

test("answers typed into a fillable form are read with the page", async () => {
  const doc = new PDFDocument(), parts: Buffer[] = [];
  doc.on("data", (d) => parts.push(d));
  doc.font("Helvetica").text("Comments on the riser", 72, 72);
  doc.initForm();
  doc.formText("comments", 72, 100, 400, 20, { value: "Replace both gauges, qty 2" });
  doc.end();
  await once(doc, "end");
  const [page] = await readPdfPages(Buffer.concat(parts));
  assert.match(page!, /Comments on the riser[\s\S]*Replace both gauges, qty 2/);
});

test("a stopped file never answers for the next one", async () => {
  const [bomb, next] = await Promise.allSettled([readPdfPages(await pdfBomb(700)), readPdfPages(await pdfWith("only my own words"))]);
  assert.equal(bomb.status, "rejected");
  assert.match((next as PromiseFulfilledResult<string[]>).value.join(), /^only my own words/);
});

test("an Excel workbook, an incomplete form and an unknown plan get a plain answer", async () => {
  const workbook = await alice.post("/app/prices/import", { file: new File(["PK\x03\x04rest"], "prices.xlsx") });
  assert.equal(workbook.status, 400);
  assert.match(await workbook.text(), /This is an Excel workbook/);
  const broken = await app.request("/login", { method: "POST", body: "abcde", headers: { origin: ORIGIN, "content-type": "multipart/form-data; boundary=x" } });
  assert.equal(broken.status, 400);
  assert.equal((await founder.post(`/operator/orgs/${orgB}/plan`, { plan: "toString" })).status, 400);
});

test("someone who leaves a contractor can be removed", async () => {
  const leaver = new Browser(), email = "leaver@example.com";
  const page = await (await founder.post(`/operator/orgs/${orgB}/users`, { name: "Leaver", email })).text();
  location(await leaver.post(/\/set-password\/[\w-]{43}/.exec(page)![0], { password: "a long enough password" }));
  assert.equal((await leaver.get("/app")).status, 200);
  const { id } = (await one<{ id: string }>(pool, "SELECT id FROM users WHERE email = $1", [email]))!;
  assert.equal((await bob.post(`/operator/users/${id}/remove`)).status, 404, "only the operator can");
  location(await founder.post(`/operator/users/${id}/remove`));
  assert.equal(location(await leaver.get("/app")), "/login");
  assert.equal((await leaver.post("/login", { email, password: "a long enough password" })).status, 401);
  const operator = await one<{ id: string }>(pool, "SELECT id FROM users WHERE role = 'operator'");
  assert.equal((await founder.post(`/operator/users/${operator!.id}/remove`)).status, 404, "an operator cannot be removed this way");
});

test("a dropped database connection fails one request, not the app", async () => {
  const cut = pool.connect().then(async (client) => {
    try {
      await client.query("SELECT pg_terminate_backend(pg_backend_pid())");
    } finally {
      client.release(true);
    }
  });
  await assert.rejects(cut);
  assert.equal((await alice.get("/app")).status, 200);
});

test("text from reports is shown as text, never as markup", async () => {
  const id = await addReport(orgA, SYSTEM_ACTOR, '"><script>alert(1)</script>.pdf', await pdfWith("a page with enough words on it to read"));
  await processNextReport(oddReader([{ title: "<img src=x onerror=alert(1)>", evidence: '"><script>x</script>' }], []), id);
  const page = await (await alice.get(`/app/reports/${id}`)).text();
  assert.doesNotMatch(page, /<img src=x|<script>/);
});

test("website requests are saved, bots are ignored, floods are stopped", async () => {
  const visitor = new Browser();
  const lead = { name: "Dana", company: "D Fire", email: "dana@example.com" };
  location(await visitor.post("/free-proof", { ...lead, website: "spam" }));
  for (let i = 0; i < 5; i++) location(await visitor.post("/free-proof", lead));
  assert.equal((await visitor.post("/free-proof", lead)).status, 429);
  assert.equal((await one<{ n: number }>(pool, "SELECT count(*)::int AS n FROM leads"))!.n, 5);
});

test("deleting a contractor removes everything it owned", async () => {
  assert.equal((await founder.post(`/operator/orgs/${orgA}/delete`, { confirm: "wrong" })).status, 400);
  location(await founder.post(`/operator/orgs/${orgA}/delete`, { confirm: "Alpha Fire" }));
  const left = await withSystem((db) => one<{ n: number }>(db, "SELECT (SELECT count(*) FROM reports) + (SELECT count(*) FROM report_files) + (SELECT count(*) FROM quotes) + (SELECT count(*) FROM audit_log WHERE org_id = $1) AS n", [orgA]));
  assert.equal(left!.n, 0);
  assert.equal(location(await alice.get("/app")), "/login");
});

test("Telegram alerts say who and how many, and never get in a contractor's way", async (t) => {
  const real = globalThis.fetch, sent: { url: string; body: { chat_id?: string; text?: string } }[] = [];
  let answer: (url: string) => Promise<Response> = async (url) => Response.json({ ok: true, result: url.endsWith("/getMe") ? { username: "wrong_bot" } : [] });
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(String(init!.body)) }); return answer(String(url)); };
  t.after(() => { globalThis.fetch = real; Object.assign(config.telegram, { token: "", chatId: "" }); });
  const upload = async (words: string) => bob.post("/app/reports", { file: new File([new Uint8Array(await pdfWith(words))], "Secret Tower.pdf") }, { accept: "application/json" });

  assert.equal((await upload("before any setup")).status, 200);
  assert.match(await (await founder.get("/operator")).text(), /Off\. To turn them on/);
  assert.equal((await founder.post("/operator/telegram/test")).status, 400);
  assert.equal(sent.length, 0, "with nothing set, nothing is sent");

  config.telegram.token = "123:secret";
  assert.match(await (await founder.post("/operator/telegram/find")).text(), /belongs to @wrong_bot, and that bot has no new messages/);
  answer = async () => Response.json({ ok: true, result: [{ message: { chat: { id: 77, first_name: "<b>Sam" } } }] });
  const found = await (await founder.post("/operator/telegram/find")).text();
  assert.match(found, /&lt;b&gt;Sam: <b>77<\/b>/);
  assert.doesNotMatch(found, /123:secret/);
  assert.equal((await bob.post("/operator/telegram/find")).status, 404, "only the operator can");

  config.telegram.chatId = "77";
  sent.length = 0;
  for (const words of ["Secret Tower one", "Secret Tower two", "Secret Tower three"]) assert.equal((await upload(words)).status, 200);
  assert.equal(sent.length, 0, "waits for the rest of the folder");
  await flushAlerts();
  assert.deepEqual(sent.map((s) => [s.body.chat_id, s.body.text]), [["77", `Bravo Fire uploaded 3 reports.\n${ORIGIN}/operator`]]);
  await flushAlerts();
  assert.equal(sent.length, 1);

  assert.equal(location(await founder.post("/operator/telegram/test")), "/operator?ok=telegram");
  answer = async () => Response.json({ ok: false, error_code: 401, description: "Unauthorized" });
  assert.match(await (await founder.post("/operator/telegram/test")).text(), /doesn&#39;t know this bot token/);

  const logged: string[] = [], error = console.error;
  console.error = (...parts) => logged.push(parts.join(" "));
  answer = async () => { throw new Error("connect failed https://api.telegram.org/bot123:secret/sendMessage"); };
  assert.match(await (await founder.post("/operator/telegram/test")).text(), /could not be reached/);
  answer = async () => Response.json({ ok: false, error_code: 403, description: "blocked" });
  assert.equal((await upload("while Telegram refuses")).status, 200);
  await flushAlerts();
  console.error = error;
  assert.deepEqual(logged, ["Telegram alert not sent: blocked"]);
});
