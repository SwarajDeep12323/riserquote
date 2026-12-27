import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import type { HttpBindings } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { raw } from "hono/html";
import { routePath } from "hono/route";
import type { Child } from "hono/jsx";
import * as accounts from "./accounts.ts";
import { audit, UserError, type Actor } from "./audit.ts";
import { config, MAX_PDF_BYTES } from "./config.ts";
import { CsvProblem, readPastQuotes, readPriceList, toCsv } from "./csv.ts";
import { daysBetween, floridaDeadline, nextFollowup, parseDate, todayIn } from "./dates.ts";
import { type Db, one, pool, rows, withOrg, withSystem } from "./db.ts";
import { addFinding, type FindingForm, findRepeats, finishReview, getFindings, getReport, outcome, saveFinding } from "./findings.ts";
import { formatMoney, parseMoney, parseTaxRate } from "./money.ts";
import { addPrice, importPastQuotes, importPrices, listPrices } from "./prices.ts";
import { checkLogo } from "./logo.ts";
import { quotePdf } from "./quote-pdf.ts";
import * as quotes from "./quotes.ts";
import { addReport, fileChunks, readAgain, REPORT_COLUMNS, type Report, stateCode } from "./reports.ts";
import { RateLimiter, Slots } from "./security.ts";
import * as telegram from "./telegram.ts";
import { DataPage, Landing } from "./views/landing.tsx";
import { type AppContext, ChangePasswordPage, LoginPage, MessagePage, PageOrg, PasswordPage } from "./views/layout.tsx";
import { BacklogPage, type Deadline, HistoryPage, OperatorPage, type OperatorOrg, PLAN_LABELS, PricesPage, QueuePage, QuotePage, ReportsPage, SettingsPage } from "./views/pages.tsx";
import { FindingCard, Workbench } from "./views/workbench.tsx";

type Env = { Bindings: Partial<HttpBindings>; Variables: { upload: FormData; session: accounts.Session; org: quotes.Org; actor: Actor } };
type Ctx = Context<Env>;

const VIDEO_HOST = "https://riserquote-sample.onrender.com";
const COOKIE = config.secureCookies ? "__Host-session" : "session";
const MB = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Shown after a redirect. The address carries only the key, so a crafted link cannot put words on the page. */
const NOTICES: Record<string, string> = {
  telegram: "Test message sent. Look in Telegram.", prices: "Price list saved.", headings: "Price list saved. Rows with only a name were taken as headings and left out.", removed: "Login removed. That person is logged out everywhere.", history: "Quote log saved.", settings: "Settings saved.", saved: "Saved.", quoted: "Draft ready. Check it, then ask for approval.",
  approved: "Approved. Nothing has been sent yet.", moved: "Status updated.", finished: "Review finished.", deleted: "Deleted.", added: "Added.", password: "Password changed. Every other device was logged out.", again: "The report will be read again.",
};

const html = (c: Ctx, page: Child, status: 200 | 400 | 401 | 404 | 409 | 413 | 429 | 500 | 503 = 200) => c.html(<>{raw("<!DOCTYPE html>")}{page}</>, status);

export function createApp() {
  const app = new Hono<Env>();
  const loginByPair = new RateLimiter(10, 15 * 60_000);
  const loginByIp = new RateLimiter(40, 15 * 60_000);
  const passwordChanges = new RateLimiter(10, 15 * 60_000);
  const passwordLinks = new RateLimiter(20, 15 * 60_000);
  const leadsByIp = new RateLimiter(5, 60 * 60_000);
  const leadsTotal = new RateLimiter(1000, 24 * 60 * 60_000);

  app.use(async (c, next) => {
    await next();
    c.header("Content-Security-Policy", `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' ${VIDEO_HOST}; font-src 'self'; connect-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "same-origin"); // with no-referrer, older Safari sends no origin and its forms are blocked
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    if (config.secureCookies) c.header("Strict-Transport-Security", "max-age=31536000");
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });

  // Every state change is a POST, and browsers always label a cross-site POST with its origin.
  app.use(async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== config.origin && c.req.header("sec-fetch-site") !== "same-origin") {
      return html(c, <MessagePage title="Request blocked" message="This form was sent from another site. Open RiserQuote directly and try again." />, 400);
    }
    await next();
  });

  const tooBig = (c: Context) => html(c as Ctx, <MessagePage title="File too large" message="Use a file under 20 MB." />, 413) as Response;
  const tiny = bodyLimit({ maxSize: 64 * 1024, onError: tooBig }), small = bodyLimit({ maxSize: 6 * MB, onError: tooBig });
  // Anything bigger than a short form is read only after the login check below.
  app.use((c, next) => (c.req.path === "/app" || c.req.path.startsWith("/app/") ? next() : tiny(c, next)));

  app.onError((err, c) => {
    if (err instanceof UserError) {
      if (c.req.header("accept") === "application/json") return c.json({ error: err.message }, err.status);
      return html(c, <MessagePage title={err.status === 404 ? "Not found" : "That didn't work"} message={err.message} back={c.req.path.startsWith("/app") || c.req.path.startsWith("/operator") ? "/app" : undefined} />, err.status);
    }
    if (err instanceof TypeError && /parse body/i.test(err.message)) return html(c, <MessagePage title="That didn't work" message="The form didn't arrive complete. Go back and try again." />, 400);
    console.error(`${c.req.method} ${routePath(c, -1)}:`, err); // the pattern, because a path can hold a password link
    return html(c, <MessagePage title="Something went wrong" message="The error has been logged. Try again in a minute." />, 500);
  });
  app.notFound((c) => html(c, <MessagePage title="Not found" message="This page doesn't exist." />, 404));

  // ---- Public ----

  app.get("/healthz", async (c) => {
    await pool.query("SELECT 1");
    return c.text("ok");
  });
  app.get("/static/*", serveAsset);
  // Also published as a static site that never sleeps. See render.yaml.
  app.get("/sample", (c) => c.redirect("/sample/", 301));
  app.get("/sample/", async (c) => c.html(await readFile(new URL("../sample-site/index.html", import.meta.url), "utf8")));
  app.get("/sample/video.mp4", (c) => c.redirect(`${VIDEO_HOST}/video.mp4`, 302)); // too heavy for this small server
  app.get("/sample/*", serveAsset);
  app.get("/", (c) => html(c, <Landing sent={c.req.query("sent") === "1"} />));
  app.get("/data", (c) => html(c, <DataPage />));

  app.post("/free-proof", async (c) => {
    const f = await form(c);
    if (f("website")) return c.redirect("/?sent=1#start", 303); // filled only by bots
    if (!leadsByIp.allow(clientIp(c)) || !leadsTotal.allow("all")) {
      return html(c, <MessagePage title="Too many requests" message={`Please try again later${config.contactEmail ? ` or email ${config.contactEmail}` : ""}.`} />, 429);
    }
    const lead = { name: f("name", 200), company: f("company", 200), email: accounts.cleanEmail(f("email", 300)) };
    if (!lead.name || !lead.company) throw new UserError("Please fill in your name and company.");
    await pool.query("INSERT INTO leads (name, company, email, phone, state, reports_per_month, message) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [lead.name, lead.company, lead.email, f("phone", 50), f("state", 50), f("reports_per_month", 50), f("message", 2000)]);
    telegram.requestReceived(lead.company);
    return c.redirect("/?sent=1#start", 303);
  });

  const signIn = (c: Ctx, token: string, to = "/app") => {
    setCookie(c, COOKIE, token, { httpOnly: true, secure: config.secureCookies, sameSite: "Lax", path: "/", maxAge: accounts.SESSION_SECONDS });
    return c.redirect(to, 303);
  };
  app.get("/login", (c) => html(c, <LoginPage />));
  app.post("/login", async (c) => {
    const f = await form(c);
    const email = f("email", 300).toLowerCase(), pair = `${email}|${clientIp(c)}`;
    if (!loginByPair.allow(pair) || !loginByIp.allow(clientIp(c))) return html(c, <LoginPage email={email} error="Too many attempts. Wait 15 minutes and try again." />, 429);
    let token: string | null;
    try {
      token = await accounts.logIn(email, f("password", 1000, false));
    } catch (err) {
      if (err instanceof UserError) return html(c, <LoginPage email={email} error={err.message} />, err.status);
      throw err;
    }
    if (!token) return html(c, <LoginPage email={email} error="That email and password don't match." />, 401);
    loginByPair.clear(pair);
    return signIn(c, token);
  });
  app.post("/logout", async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await accounts.endSession(token);
    deleteCookie(c, COOKIE, { path: "/", secure: config.secureCookies });
    return c.redirect("/login", 303);
  });
  app.get("/set-password/:token", async (c) => {
    const owner = await accounts.linkOwner(c.req.param("token"));
    if (!owner) return html(c, <MessagePage title="This link has expired" message="Password links work once and last three days. Ask your RiserQuote contact for a new one." />, 404);
    return html(c, <PasswordPage email={owner.email} />);
  });
  app.post("/set-password/:token", async (c) => {
    if (!passwordLinks.allow(clientIp(c))) throw new UserError("Too many attempts. Wait 15 minutes.");
    const f = await form(c);
    try {
      return signIn(c, await accounts.setPassword(c.req.param("token"), f("password", 1000, false)));
    } catch (err) {
      const owner = err instanceof UserError ? await accounts.linkOwner(c.req.param("token")) : undefined;
      if (!owner) throw err;
      return html(c, <PasswordPage email={owner.email} error={(err as UserError).message} />, 400);
    }
  });

  // ---- Signed in ----

  const requireSession = async (c: Ctx, next: () => Promise<void>) => {
    const token = getCookie(c, COOKIE);
    const session = token ? await accounts.findSession(token) : undefined;
    if (!session) return c.req.header("accept") === "application/json" ? c.json({ error: "You were logged out. Log in again." }, 401) : c.redirect("/login", 303);
    c.set("session", session);
    c.set("actor", { id: session.userId, name: session.name, role: session.role });
    await next();
  };
  app.use("/app", requireSession);
  app.use("/app/*", requireSession);
  app.use("/password", requireSession);
  app.use("/operator", requireSession);
  app.use("/operator/*", requireSession);

  const requireOrg = async (c: Ctx, next: () => Promise<void>) => {
    const { orgId } = c.get("session");
    const org = orgId ? await quotes.getOrg(pool as unknown as Db, orgId) : undefined;
    if (!org) return c.redirect("/operator", 303);
    c.set("org", org);
    await next();
  };
  app.use("/app", requireOrg);
  app.use("/app/*", requireOrg);

  // The operator may have two contractors open in two tabs. Each form names the one it was drawn for.
  app.use("/app/*", async (c, next) => {
    if (c.req.method === "POST" && c.req.query("org") !== c.get("org").id) {
      throw new UserError(`You switched to ${c.get("org").name} in another tab, so nothing was saved. Open the right contractor again and retry.`, 409);
    }
    await next();
  });
  // A phone on a slow connection can take minutes to send a scan, so each upload goes to disk first and only then waits for its turn in memory.
  const uploads = new Slots(1);
  app.use("/app/*", async (c, next) => {
    if (c.req.path !== "/app/reports" || c.req.method !== "POST") return small(c, next);
    const saved = await saveBody(c, MAX_PDF_BYTES + MB);
    if (!saved) {
      if (c.req.header("accept") === "application/json") return c.json({ error: "Use a file under 20 MB." }, 413);
      return tooBig(c);
    }
    try {
      await uploads.run(async () => {
        c.set("upload", await new Response(await readFile(saved.path), { headers: { "Content-Type": c.req.header("content-type") ?? "" } }).formData());
        await next();
      });
    } finally {
      await saved.remove();
    }
  });

  const requireOperator = async (c: Ctx, next: () => Promise<void>) => {
    if (c.get("session").role !== "operator") throw new UserError("This page doesn't exist.", 404);
    await next();
  };
  app.use("/operator", requireOperator);
  app.use("/operator/*", requireOperator);

  /** All contractor data goes through here, so every query runs inside that contractor's isolation scope. */
  const inOrg = <T,>(c: Ctx, fn: (db: Db, orgId: string, actor: Actor) => Promise<T>) => {
    const org = c.get("org");
    return withOrg(org.id, (db) => fn(db, org.id, c.get("actor")));
  };
  const view = (c: Ctx): AppContext => ({ session: c.get("session"), orgId: c.get("org")?.id ?? "", orgName: c.get("org")?.name ?? null, isDemo: c.get("org")?.is_demo, aiReady: !!config.ai.key });
  const notice = (c: Ctx) => NOTICES[c.req.query("ok") ?? ""];

  app.get("/app", async (c) => {
    const today = todayIn(c.get("org").timezone);
    const data = await inOrg(c, async (db) => ({
      quotes: await quotes.listQuotes(db),
      followups: await rows<{ quote_id: string; day: number }>(db, "SELECT quote_id, day FROM followups"),
      florida: await rows<{ report_id: string; building: string; filename: string; title: string; system: string; severity: string; state: string; inspection_date: string }>(db,
        `SELECT r.id AS report_id, r.building, r.filename, f.title, f.system, f.severity, r.state, r.inspection_date
         FROM findings f JOIN reports r ON r.id = f.report_id LEFT JOIN quotes q ON q.report_id = r.id
         WHERE r.state = 'FL' AND r.inspection_date IS NOT NULL AND f.review <> 'dismissed' AND q.status IS DISTINCT FROM 'won'`),
    }));
    const deadlines: Deadline[] = data.florida.flatMap((f) => {
      const due = floridaDeadline(f);
      return due ? [{ report_id: f.report_id, building: f.building || f.filename, title: f.title, severity: f.severity, due, daysLeft: daysBetween(today, due) }] : [];
    }).sort((a, b) => a.due.localeCompare(b.due));
    return html(c, <QueuePage ctx={view(c)} today={today} deadlines={deadlines} quotes={data.quotes.map((q) => ({
      ...q, followup: q.status === "sent" && q.sent_on ? nextFollowup(q.sent_on, data.followups.filter((x) => x.quote_id === q.id).map((x) => x.day)) : null,
    }))} />);
  });

  // Outside /app, because an operator who hasn't opened a contractor needs it too.
  const passwordPage = (c: Ctx, error?: string, status: 200 | 400 | 429 = 200) => html(c, <ChangePasswordPage ctx={view(c)} notice={notice(c)} error={error} />, status);
  app.get("/password", (c) => passwordPage(c));
  app.post("/password", async (c) => {
    const { userId } = c.get("session");
    if (!passwordChanges.allow(userId)) return passwordPage(c, "Too many attempts. Wait 15 minutes and try again.", 429);
    const f = await form(c);
    const password = f("password", 1000, false);
    try {
      if (password !== f("repeat", 1000, false)) throw new UserError("The two new passwords don't match.");
      const token = await accounts.changePassword(userId, f("current", 1000, false), password);
      passwordChanges.clear(userId);
      return signIn(c, token, "/password?ok=password");
    } catch (err) {
      if (err instanceof UserError) return passwordPage(c, err.message, 400);
      throw err;
    }
  });

  // Reports

  const reportsPage = async (c: Ctx, error?: string) => {
    const org = c.get("org");
    const data = await inOrg(c, async (db) => ({
      reports: await rows<Report & { pending: number; total: number }>(db,
        `SELECT ${REPORT_COLUMNS}, (SELECT count(*)::int FROM findings WHERE report_id = r.id) AS total,
           (SELECT count(*)::int FROM findings WHERE report_id = r.id AND review = 'pending') AS pending
         FROM reports r ORDER BY status = 'reviewed', created_at DESC`),
      used: await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM reports WHERE created_at >= date_trunc('month', now() AT TIME ZONE $1) AT TIME ZONE $1", [org.timezone]),
      has: await one<{ prices: boolean; log: boolean }>(db, "SELECT EXISTS (SELECT 1 FROM price_items WHERE active) AS prices, EXISTS (SELECT 1 FROM past_quotes) AS log"),
    }));
    return html(c, <ReportsPage ctx={view(c)} reports={data.reports} error={error} hasPrices={data.has!.prices} hasLog={data.has!.log}
      uploaded={data.used!.n} />, error ? 400 : 200);
  };
  app.get("/app/reports", (c) => reportsPage(c));

  app.post("/app/reports", async (c) => {
    const list = c.get("upload").getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
    const wantsJson = c.req.header("accept") === "application/json";
    try {
      if (!list.length) throw new UserError("Choose at least one PDF.");
      for (const file of list) {
        if (file.size > MAX_PDF_BYTES) throw new UserError(`${file.name} is over 20 MB.`, 413);
        await addReport(c.get("org").id, c.get("actor"), file.name, Buffer.from(await file.arrayBuffer()));
        if (c.get("actor").role === "contractor") telegram.reportUploaded(c.get("org").id, c.get("org").name);
      }
    } catch (err) {
      if (wantsJson || !(err instanceof UserError)) throw err;
      return reportsPage(c, err.message);
    }
    return wantsJson ? c.json({ ok: true }) : c.redirect("/app/reports", 303);
  });

  const workbench = async (c: Ctx, id: string, error?: string) => {
    const data = await inOrg(c, async (db) => {
      const report = await getReport(db, id);
      const findings = await getFindings(db, { reportId: id });
      return {
        report, findings, prices: await listPrices(db), repeats: await findRepeats(db, report, findings),
        quoteId: (await one<{ id: string }>(db, "SELECT id FROM quotes WHERE report_id = $1", [id]))?.id ?? null,
      };
    });
    return html(c, <Workbench ctx={view(c)} {...data} notice={notice(c)} error={error} />, error ? 400 : 200);
  };
  app.get("/app/reports/:id", (c) => workbench(c, uuid(c)));

  /** Runs a change and returns to the workbench, showing the reason on the same page if it is refused. */
  const onReport = async (c: Ctx, ok: string, fn: (db: Db, orgId: string, actor: Actor, id: string) => Promise<string | void>) => {
    const id = uuid(c);
    try {
      const goto = await inOrg(c, (db, orgId, actor) => fn(db, orgId, actor, id));
      return c.redirect(goto ?? `/app/reports/${id}?ok=${ok}`, 303);
    } catch (err) {
      if (!(err instanceof UserError) || err.status === 404) throw err;
      return workbench(c, id, err.message);
    }
  };

  app.get("/app/reports/:id/file", async (c) => {
    const id = uuid(c);
    const file = await inOrg(c, (db) => one<{ size: number }>(db, "SELECT octet_length(bytes) AS size FROM report_files WHERE report_id = $1", [id]));
    if (!file) throw new UserError("That report was not found.", 404);
    const stream = Readable.toWeb(Readable.from(fileChunks(c.get("org").id, id), { objectMode: false, highWaterMark: 1 })) as ReadableStream<Uint8Array>;
    return c.body(stream, 200, { "Content-Type": "application/pdf", "Content-Length": String(file.size), "Content-Disposition": "inline; filename=report.pdf", "Cache-Control": "private, no-store" });
  });

  app.post("/app/reports/:id/details", async (c) => {
    const f = await form(c);
    return onReport(c, "saved", async (db, _org, _actor, id) => {
      const date = f("inspection_date", 20) ? parseDate(f("inspection_date", 20)) : null;
      if (f("inspection_date", 20) && !date) throw new UserError("That inspection date isn't a real date.");
      if (f("state", 10) && !stateCode(f("state", 10))) throw new UserError("Use a two-letter state code, such as FL.");
      await getReport(db, id, true);
      if (await one(db, "SELECT 1 FROM quotes WHERE report_id = $1", [id])) throw new UserError("This report has a quote, so its details can't change.", 409);
      await db.query("UPDATE reports SET building=$2, address=$3, state=$4, contact=$5, inspection_date=$6, inspection_type=$7 WHERE id=$1",
        [id, f("building", 300), f("address", 300), stateCode(f("state", 10)), f("contact", 300), date, f("inspection_type", 200)]);
    });
  });
  app.post("/app/reports/:id/findings", async (c) => {
    const values = await findingForm(c);
    return onReport(c, "added", async (db, orgId, actor, id) => `/app/reports/${id}#f-${await addFinding(db, orgId, actor, id, values)}`);
  });
  app.post("/app/reports/:id/finish", (c) => onReport(c, "finished", finishReview));
  app.post("/app/reports/:id/read-again", (c) => onReport(c, "again", (db, _org, _actor, id) => readAgain(db, id)));
  app.post("/app/reports/:id/quote", (c) => onReport(c, "quoted", async (db, orgId, actor, id) => `/app/quotes/${await quotes.buildQuote(db, orgId, actor, id)}?ok=quoted`));
  app.post("/app/reports/:id/delete", (c) => onReport(c, "deleted", async (db, orgId, actor, id) => {
    const report = await getReport(db, id, true);
    const quote = await one<{ number: string; status: string }>(db, "SELECT number, status FROM quotes WHERE report_id = $1", [id]);
    if (quote && !["draft", "ready"].includes(quote.status)) throw new UserError(`Quote ${quote.number} was approved from this report, so both are kept as a record.`, 409);
    await db.query("DELETE FROM reports WHERE id = $1", [id]);
    await audit(db, orgId, actor, "deleted report", report.building || report.filename);
    return "/app/reports";
  }));
  app.post("/app/reports/:id/time", async (c) => {
    const id = uuid(c);
    await inOrg(c, (db) => db.query("UPDATE reports SET review_seconds = least(review_seconds + 15, 86400) WHERE id = $1 AND status = 'ready'", [id]));
    return c.body(null, 204);
  });

  app.post("/app/findings/:id", async (c) => {
    const id = uuid(c);
    const body = await c.req.formData();
    const action = String(body.get("action") ?? "save");
    if (!["save", "approve", "dismiss", "reopen"].includes(action)) throw new UserError("Unknown action.");
    const values = findingValues(body);
    let error: string | undefined;
    try {
      await inOrg(c, (db, orgId, actor) => saveFinding(db, orgId, actor, id, values, action as "save", String(body.get("dismiss_reason") ?? "")));
    } catch (err) {
      if (!(err instanceof UserError) || err.status === 404) throw err;
      if (c.req.header("accept") === "application/json") return c.json({ error: err.message }, err.status);
      error = err.message;
    }
    const data = await inOrg(c, async (db) => {
      const [f] = await getFindings(db, { id });
      if (!f) throw new UserError("That finding was not found.", 404);
      const report = await getReport(db, f.report_id);
      return { f, prices: await listPrices(db), repeats: await findRepeats(db, report, [f]), pending: (await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM findings WHERE report_id = $1 AND review = 'pending'", [f.report_id]))!.n };
    });
    if (c.req.header("accept") === "application/json") {
      const card = <FindingCard f={data.f} prices={data.prices} repeat={data.repeats.get(id)} editable />;
      return c.json({ html: String(await (<PageOrg.Provider value={c.get("org").id}>{card}</PageOrg.Provider>)), pending: data.pending });
    }
    return error ? workbench(c, data.f.report_id, error) : c.redirect(`/app/reports/${data.f.report_id}#f-${id}`, 303);
  });

  // Quotes

  const quotePage = async (c: Ctx, id: string, error?: string, typed?: quotes.QuoteForm) => {
    const data = await inOrg(c, async (db) => ({
      ...(await quotes.getQuote(db, id)),
      followupsDone: (await rows<{ day: number }>(db, "SELECT day FROM followups WHERE quote_id = $1", [id])).map((r) => r.day),
    }));
    return html(c, <QuotePage ctx={view(c)} {...data} org={c.get("org")} notice={notice(c)} error={error} typed={typed} />, error ? 400 : 200);
  };
  const onQuote = async (c: Ctx, ok: string, fn: (db: Db, orgId: string, actor: Actor, id: string) => Promise<string | void>, typed?: quotes.QuoteForm) => {
    const id = uuid(c);
    try {
      const goto = await inOrg(c, (db, orgId, actor) => fn(db, orgId, actor, id));
      return c.redirect(goto ?? `/app/quotes/${id}?ok=${ok}`, 303);
    } catch (err) {
      if (!(err instanceof UserError) || err.status === 404) throw err;
      return quotePage(c, id, err.message, typed);
    }
  };
  app.get("/app/quotes/:id", (c) => quotePage(c, uuid(c)));
  app.get("/app/quotes/:id/pdf", async (c) => {
    const id = uuid(c), org = c.get("org");
    const { quote, lines, logo } = await inOrg(c, async (db) => ({
      ...(await quotes.getQuote(db, id)), logo: (await one<{ logo: Buffer | null }>(db, "SELECT logo FROM orgs WHERE id = $1", [org.id]))!.logo,
    }));
    const pdf = await quotePdf(quote, lines, quote.issuer ?? org, logo, org.is_demo);
    const name = `${quote.number}${quote.status === "draft" || quote.status === "ready" ? "-draft" : ""}`.replace(/[^\w-]/g, "_");
    return c.body(new Uint8Array(pdf), 200, { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` });
  });
  app.post("/app/quotes/:id/edit", async (c) => {
    const body = await c.req.formData();
    const text = (k: string) => plain(body.get(k));
    const lines: quotes.QuoteForm["lines"] = [];
    for (let i = 0; body.has(`id_${i}`); i++) {
      lines.push({ id: text(`id_${i}`), heading: text(`heading_${i}`), description: text(`description_${i}`), qty: text(`qty_${i}`), price: text(`price_${i}`), remove: body.has(`remove_${i}`) });
    }
    const typed = { recipient: text("recipient"), notes: text("notes"), lines };
    return onQuote(c, "saved", (db, orgId, actor, id) => quotes.editQuote(db, orgId, actor, id, structuredClone(typed)), typed);
  });
  app.post("/app/quotes/:id/submit", (c) => onQuote(c, "moved", quotes.submitQuote));
  app.post("/app/quotes/:id/approve", async (c) => {
    const f = await form(c);
    const res = await onQuote(c, "approved", (db, orgId, actor, id) => quotes.approveQuote(db, orgId, actor, id, f("note", 500), f("seen", 100)));
    if (res.status === 303 && c.get("actor").role === "contractor") telegram.quoteApproved(c.get("org").name);
    return res;
  });
  app.post("/app/quotes/:id/move", async (c) => {
    const to = (await form(c))("to", 10);
    if (to !== "sent" && to !== "won" && to !== "lost") throw new UserError("Unknown step.");
    return onQuote(c, "moved", (db, orgId, actor, id) => quotes.moveQuote(db, orgId, actor, id, to));
  });
  app.post("/app/quotes/:id/followup", async (c) => {
    const day = Number((await form(c))("day", 3));
    return onQuote(c, "saved", (db, orgId, actor, id) => quotes.recordFollowup(db, orgId, actor, id, day));
  });
  app.post("/app/quotes/:id/delete", (c) => onQuote(c, "deleted", async (db, orgId, actor, id) => `/app/reports/${await quotes.deleteDraft(db, orgId, actor, id)}?ok=deleted`));

  app.get("/app/backlog", async (c) => html(c, <BacklogPage ctx={view(c)} data={await inOrg(c, (db) => quotes.backlog(db))} />));
  app.get("/app/backlog.csv", async (c) => {
    const { items } = await inOrg(c, (db) => quotes.backlog(db));
    return c.body(toCsv([
      ["Building", "Address", "Inspected", "Repair", "Location", "Severity in report", "Report page", "Result", "Price", "Question", "Quote"],
      ...items.map(({ finding: f, outcome: o, ...r }) => [r.building || r.filename, r.address, r.inspection_date ?? "", f.title, f.location, f.severity.replace("_", " "), f.page,
        { priced: "Priced", question: "Question", site_visit: "Site visit" }[o.kind], o.kind === "priced" ? formatMoney(o.cents).slice(1).replaceAll(",", "") : "", o.kind === "priced" ? "" : f.question, r.quote_number ?? ""]),
    ]), 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="missed-repairs.csv"' });
  });

  // Price list and quote log

  const pricesPage = async (c: Ctx, problems?: string[]) => html(c, <PricesPage ctx={view(c)} prices={await inOrg(c, listPrices)} problems={problems} notice={notice(c)} />, problems ? 400 : 200);
  const historyPage = async (c: Ctx, problems?: string[]) => html(c, <HistoryPage ctx={view(c)} problems={problems} notice={notice(c)}
    quotes={await inOrg(c, (db) => rows(db, "SELECT quote_ref, quote_date, building, address, description, amount_cents, quote_id FROM past_quotes ORDER BY quote_date DESC NULLS LAST, quote_ref LIMIT 2000"))} />, problems ? 400 : 200);
  const importing = async (c: Ctx, page: typeof pricesPage, save: (text: string) => Promise<string>) => {
    const { file } = await c.req.parseBody();
    try {
      if (!(file instanceof File) || !file.size) throw new UserError("Choose a CSV file.");
      return c.redirect(await save(decodeCsv(await file.arrayBuffer())), 303);
    } catch (err) {
      if (err instanceof CsvProblem) return page(c, err.problems);
      if (err instanceof UserError) return page(c, [err.message]);
      throw err;
    }
  };
  app.get("/app/prices", (c) => pricesPage(c));
  app.get("/app/history", (c) => historyPage(c));
  app.post("/app/prices/import", (c) => importing(c, pricesPage, async (text) => {
    const { list, headings } = readPriceList(text);
    await inOrg(c, (db, orgId, actor) => importPrices(db, orgId, actor, list));
    return `/app/prices?ok=${headings ? "headings" : "prices"}`;
  }));
  app.post("/app/history/import", (c) => importing(c, historyPage, async (text) => {
    const list = readPastQuotes(text);
    await inOrg(c, (db, orgId, actor) => importPastQuotes(db, orgId, actor, list));
    return "/app/history?ok=history";
  }));
  app.post("/app/prices", async (c) => {
    const f = await form(c);
    const price = parseMoney(f("price", 30));
    if (!f("name", 300) || price === null) return pricesPage(c, ["Give a name and a price such as 48.50."]);
    await inOrg(c, (db, orgId, actor) => addPrice(db, orgId, actor, { name: f("name", 300), code: f("code", 100), unit: f("unit", 50) || "each", unit_price_cents: price, taxable: !!f("taxable"), every_quote: !!f("every_quote") }));
    return c.redirect("/app/prices?ok=added", 303);
  });

  // Settings

  const settingsPage = async (c: Ctx, error?: string, typed: Record<string, string> = {}) => {
    const org = c.get("org");
    const users = await rows<{ name: string; email: string; active: boolean }>(pool, "SELECT name, email, password_hash IS NOT NULL AS active FROM users WHERE org_id = $1 ORDER BY name", [org.id]);
    const log = await inOrg(c, (db) => rows<{ who: string; action: string; detail: string; at: Date }>(db, "SELECT who, action, detail, at FROM audit_log ORDER BY id DESC LIMIT 40"));
    return html(c, <SettingsPage ctx={view(c)} org={org} typed={typed} users={users} log={log} notice={notice(c)} error={error} />, error ? 400 : 200);
  };
  app.get("/app/settings", (c) => settingsPage(c));
  app.post("/app/settings", async (c) => {
    const f = await form(c);
    const body = await c.req.parseBody();
    const tax = parseTaxRate(f("tax_rate", 10)), days = Number(f("quote_valid_days", 5));
    const logo = body.logo instanceof File && body.logo.size ? Buffer.from(await body.logo.arrayBuffer()) : null;
    const refuse = (message: string) => settingsPage(c, message, Object.fromEntries(Object.keys(body).map((k) => [k, f(k, 6000)])));
    const timezone = f("timezone", 50);
    if (!f("name", 200)) return refuse("Give the company name.");
    if (tax === null) return refuse("Sales tax must be a percentage from 0 to 30, such as 7.25.");
    if (!Number.isInteger(days) || days < 1 || days > 365) return refuse("Quotes must be good for 1 to 365 days.");
    if (!Intl.supportedValuesOf("timeZone").includes(timezone)) return refuse("Choose a time zone from the list.");
    let mime: string | null = null;
    try {
      if (logo) mime = await checkLogo(logo);
    } catch (err) {
      if (err instanceof UserError) return refuse(err.message);
      throw err;
    }
    await inOrg(c, async (db, orgId, actor) => {
      await db.query("UPDATE orgs SET name=$2, address=$3, phone=$4, email=$5, license_no=$6, quote_terms=$7, quote_prefix=$8, quote_valid_days=$9, tax_rate=$10, timezone=$11 WHERE id=$1",
        [orgId, f("name", 200), f("address", 500), f("phone", 50), f("email", 200), f("license_no", 100), f("quote_terms", 6000), f("quote_prefix", 10), days, tax, timezone]);
      if (logo) await db.query("UPDATE orgs SET logo=$2, logo_mime=$3 WHERE id=$1", [orgId, logo, mime]);
      await audit(db, orgId, actor, "changed settings");
    });
    return c.redirect("/app/settings?ok=settings", 303);
  });

  // ---- Operator ----

  const operatorPage = async (c: Ctx, extra: { link?: { email: string; url: string }; chats?: telegram.Chat[]; error?: string } = {}) => {
    const orgs = await withSystem((db) => rows<OperatorOrg>(db,
      `SELECT o.id, o.name, o.plan, o.is_demo, count(r.*) FILTER (WHERE r.status = 'ready')::int AS to_review, count(r.*) FILTER (WHERE r.status = 'failed')::int AS not_read,
         count(r.*) FILTER (WHERE r.created_at >= date_trunc('month', now()))::int AS month_reports,
         (SELECT count(*)::int FROM quotes q WHERE q.org_id = o.id AND q.status = 'ready') AS needs_approval,
         round(avg(r.review_seconds) FILTER (WHERE r.status = 'reviewed' AND r.review_seconds > 0) / 60.0, 1)::float AS minutes
       FROM orgs o LEFT JOIN reports r ON r.org_id = o.id GROUP BY o.id ORDER BY o.is_demo, o.name`));
    const users = await rows<{ id: string; org_id: string; name: string; email: string; active: boolean }>(pool, "SELECT id, org_id, name, email, password_hash IS NOT NULL AS active FROM users WHERE org_id IS NOT NULL ORDER BY name");
    const leads = await rows<never>(pool, "SELECT * FROM leads WHERE handled_at IS NULL ORDER BY created_at DESC LIMIT 200");
    return html(c, <OperatorPage ctx={{ session: c.get("session"), orgId: "", orgName: null, aiReady: !!config.ai.key }} session={c.get("session")} orgs={orgs} users={users} leads={leads} telegram={{ token: !!config.telegram.token, chat: !!config.telegram.chatId }} notice={notice(c)} {...extra} />, extra.error ? 400 : 200);
  };
  const operatorTry = async (c: Ctx, fn: () => Promise<Response>) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof UserError) return operatorPage(c, { error: err.message });
      throw err;
    }
  };
  app.get("/operator", async (c) => {
    await accounts.openOrg(getCookie(c, COOKIE)!, null);
    return operatorPage(c);
  });
  app.post("/operator/orgs", (c) => operatorTry(c, async () => {
    const name = (await form(c))("name", 200);
    if (!name) throw new UserError("Give the company name.");
    await pool.query("INSERT INTO orgs (name) VALUES ($1)", [name]);
    return c.redirect("/operator?ok=added", 303);
  }));
  app.post("/operator/orgs/:id/open", async (c) => {
    await accounts.openOrg(getCookie(c, COOKIE)!, uuid(c));
    return c.redirect("/app", 303);
  });
  app.post("/operator/orgs/:id/plan", (c) => operatorTry(c, async () => {
    const plan = (await form(c))("plan", 20);
    if (!Object.hasOwn(PLAN_LABELS, plan)) throw new UserError("Choose a plan.");
    await pool.query("UPDATE orgs SET plan = $2 WHERE id = $1", [uuid(c), plan]);
    return c.redirect("/operator?ok=saved", 303);
  }));
  app.post("/operator/orgs/:id/users", (c) => operatorTry(c, async () => {
    const f = await form(c);
    const token = await accounts.addContractorUser(uuid(c), c.get("actor"), f("name", 200), f("email", 300));
    return operatorPage(c, { link: { email: f("email", 300), url: `${config.origin}/set-password/${token}` } });
  }));
  app.post("/operator/users/:id/link", async (c) => {
    const user = await one<{ id: string; email: string }>(pool, "SELECT id, email FROM users WHERE id = $1 AND role = 'contractor'", [uuid(c)]);
    if (!user) throw new UserError("That user was not found.", 404);
    return operatorPage(c, { link: { email: user.email, url: `${config.origin}/set-password/${await accounts.passwordLink(user.id)}` } });
  });
  app.post("/operator/users/:id/remove", async (c) => {
    await accounts.removeContractorUser(uuid(c), c.get("actor"));
    return c.redirect("/operator?ok=removed", 303);
  });
  app.post("/operator/orgs/:id/delete", (c) => operatorTry(c, async () => {
    const confirm = (await form(c))("confirm", 200);
    const deleted = await withSystem((db) => db.query("DELETE FROM orgs WHERE id = $1 AND name = $2", [uuid(c), confirm]));
    if (!deleted.rowCount) throw new UserError("The name didn't match, so nothing was deleted.");
    return c.redirect("/operator?ok=deleted", 303);
  }));
  app.post("/operator/telegram/find", (c) => operatorTry(c, async () => operatorPage(c, { chats: await telegram.findChats() })));
  app.post("/operator/telegram/test", (c) => operatorTry(c, async () => {
    await telegram.sendTest();
    return c.redirect("/operator?ok=telegram", 303);
  }));
  app.post("/operator/leads/:id/done", async (c) => {
    await pool.query("UPDATE leads SET handled_at = now() WHERE id = $1", [uuid(c)]);
    return c.redirect("/operator?ok=saved", 303);
  });

  return app;
}

// ---- Helpers ----

function uuid(c: Ctx): string {
  const id = c.req.param("id") ?? "";
  if (!UUID.test(id)) throw new UserError("This page doesn't exist.", 404);
  return id;
}

/** Browsers send line breaks as CRLF, and Postgres cannot store NUL. */
const plain = (value: unknown) => (typeof value === "string" ? value.replaceAll("\0", "").replaceAll("\r\n", "\n") : "");

/** Writes a request's body to a temporary file, or returns null once it passes the limit. */
async function saveBody(c: Ctx, limit: number) {
  if (Number(c.req.header("content-length") ?? 0) > limit) return null;
  const dir = await mkdtemp(join(tmpdir(), "upload-")), path = join(dir, "body");
  const remove = () => rm(dir, { recursive: true, force: true });
  let size = 0;
  const count = new Transform({ transform(chunk: Buffer, _encoding, done) { size += chunk.length; done(size > limit ? new Error("too large") : null, chunk); } });
  try {
    if (c.req.raw.body) await pipeline(Readable.fromWeb(c.req.raw.body as never), count, createWriteStream(path));
    else await writeFile(path, "");
    return { path, remove };
  } catch (err) {
    await remove();
    if (size > limit) return null;
    throw err;
  }
}

async function form(c: Ctx) {
  const body = await c.req.parseBody();
  return (name: string, max = 1000, trim = true) => {
    const value = body[name];
    const text = plain(value);
    return (trim ? text.trim() : text).slice(0, max);
  };
}

const findingForm = async (c: Ctx) => findingValues(await c.req.formData());
function findingValues(body: FormData): FindingForm {
  const text = (k: string) => plain(body.get(k));
  const all = (k: string) => body.getAll(k).map(String);
  const items = all("item");
  if (items.some((i) => i && !UUID.test(i))) throw new UserError("Choose an entry from the price list.");
  return { title: text("title"), location: text("location"), scope: text("scope"), question: text("question"), severity: text("severity"), system: text("system"),
    work_type: text("work_type"), match_status: text("match_status"), page: text("page"), items, qtys: all("qty") };
}

/** Only used for rate limiting. */
const clientIp = (c: Ctx) => (config.trustedIpHeader && c.req.header(config.trustedIpHeader)) || c.env?.incoming?.socket.remoteAddress || "unknown";

/** Excel on Windows often saves CSV as Windows-1252 rather than UTF-8. */
function decodeCsv(bytes: ArrayBuffer): string {
  const start = Buffer.from(bytes).subarray(0, 4).toString("latin1");
  if (start === "PK\x03\x04" || start === "\xd0\xcf\x11\xe0") throw new UserError("This is an Excel workbook. Open it in Excel, choose File, Save As, pick CSV, and upload the new file.");
  if (start.startsWith("\xff\xfe")) return new TextDecoder("utf-16le").decode(bytes).replaceAll("\0", "");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\0", "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes).replaceAll("\0", "");
  }
}

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const ASSET_ROOTS: [prefix: string, dir: string][] = [
  ["/static/pdfjs/wasm/", root("../node_modules/pdfjs-dist/wasm/")], ["/static/pdfjs/cmaps/", root("../node_modules/pdfjs-dist/cmaps/")],
  ["/static/pdfjs/standard_fonts/", root("../node_modules/pdfjs-dist/standard_fonts/")], ["/static/pdfjs/", root("../node_modules/pdfjs-dist/build/")],
  ["/static/fonts/barlow-condensed/", root("../node_modules/@fontsource/barlow-condensed/files/")], ["/static/fonts/barlow/", root("../node_modules/@fontsource/barlow/files/")],
  ["/static/", root("../public/")], ["/sample/", root("../sample-site/")],
];
const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".html": "text/html; charset=utf-8", ".vtt": "text/vtt; charset=utf-8",
  ".woff2": "font/woff2", ".wasm": "application/wasm", ".csv": "text/csv; charset=utf-8", ".pdf": "application/pdf",
};

async function serveAsset(c: Ctx): Promise<Response> {
  const [prefix, dir] = ASSET_ROOTS.find(([p]) => c.req.path.startsWith(p))!;
  try {
    const path = normalize(join(dir, decodeURIComponent(c.req.path.slice(prefix.length))));
    if (!path.startsWith(dir)) return c.notFound() as Response;
    const bytes = await readFile(path);
    return c.body(new Uint8Array(bytes), 200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Cache-Control": "public, max-age=3600" });
  } catch {
    return c.notFound() as Response;
  }
}
