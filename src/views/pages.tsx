import type { Chat } from "../telegram.ts";
import type { Session } from "../accounts.ts";
import { FOLLOWUP_DAYS, showDate } from "../dates.ts";
import { formatMoney, formatQty, formatTaxRate } from "../money.ts";
import type { PriceItem } from "../prices.ts";
import type { backlog, Issuer, Org, Quote, QuoteLine } from "../quotes.ts";
import { emailDraft, fingerprint, type QuoteForm } from "../quotes.ts";
import type { Report } from "../reports.ts";
import { App, type AppContext, Form, Pill } from "./layout.tsx";

export const QUOTE_STATUS: Record<Quote["status"], [string, "red" | "yellow" | "green" | "blue" | "grey"]> = {
  draft: ["Draft", "grey"], ready: ["Needs approval", "yellow"], approved: ["Ready to send", "blue"], sent: ["Sent", "blue"], won: ["Won", "green"], lost: ["Lost", "grey"],
};
const REPORT_STATUS: Record<Report["status"], [string, "red" | "yellow" | "green" | "blue" | "grey"]> = {
  queued: ["Waiting", "grey"], processing: ["Reading", "blue"], ready: ["To review", "yellow"], failed: ["Not read", "red"], reviewed: ["Reviewed", "green"],
};

export interface QueueQuote extends Quote { followup: { day: number; due: string } | null }
export interface Deadline { report_id: string; building: string; title: string; severity: string; due: string; daysLeft: number }

export const QueuePage = (p: { ctx: AppContext; quotes: QueueQuote[]; deadlines: Deadline[]; today: string }) => {
  const by = (...s: Quote["status"][]) => p.quotes.filter((q) => s.includes(q.status));
  const sum = (list: Quote[]) => formatMoney(list.reduce((n, q) => n + q.total_cents, 0));
  const due = by("sent").filter((q) => q.followup && q.followup.due <= p.today);
  return (
    <App ctx={p.ctx} title="Quotes" tab="queue">
      <h1>Quotes</h1>
      <dl class="figures">
        <div><dt>Needs approval</dt><dd>{sum(by("draft", "ready"))}</dd></div>
        <div><dt>Ready to send</dt><dd>{sum(by("approved"))}</dd></div>
        <div><dt>Waiting on the customer</dt><dd>{sum(by("sent"))}</dd></div>
        <div><dt>Won</dt><dd>{sum(by("won"))}</dd></div>
      </dl>

      {due.length > 0 && <section>
        <h2>Follow up today</h2>
        <table><tbody>{due.map((q) => <tr>
          <td><a href={`/app/quotes/${q.id}`}>{q.number}</a></td><td>{q.building || q.address}</td><td class="num">{formatMoney(q.total_cents)}</td>
          <td>Day {q.followup!.day}, due {showDate(q.followup!.due)}</td>
        </tr>)}</tbody></table>
      </section>}

      {p.deadlines.length > 0 && <section>
        <h2>Florida notice deadlines</h2>
        <p class="muted">Rule 69A-46.041 may require notice to the local fire authority if repairs aren't contracted by these dates. The dates count from the inspection. Confirm them against the rule before you rely on them.</p>
        <table><thead><tr><th>Deadline</th><th>Building</th><th>Finding</th><th>Severity</th></tr></thead><tbody>{p.deadlines.map((d) => <tr>
          <td>{showDate(d.due)} <Pill tone={d.daysLeft < 0 ? "red" : d.daysLeft <= 14 ? "yellow" : "grey"}>{d.daysLeft < 0 ? `${-d.daysLeft} days ago` : d.daysLeft === 0 ? "today" : `${d.daysLeft} days left`}</Pill></td>
          <td><a href={`/app/reports/${d.report_id}`}>{d.building}</a></td><td>{d.title}</td><td>{d.severity}</td>
        </tr>)}</tbody></table>
      </section>}

      <section>
        <h2>All quotes</h2>
        {p.quotes.length ? <table>
          <thead><tr><th>Quote</th><th>Building</th><th class="num">Total</th><th>Status</th><th>Next</th></tr></thead>
          <tbody>{p.quotes.map((q) => <tr>
            <td><a href={`/app/quotes/${q.id}`}>{q.number}</a></td><td>{q.building || q.address || "Not named"}</td><td class="num">{formatMoney(q.total_cents)}</td>
            <td><Pill tone={QUOTE_STATUS[q.status][1]}>{QUOTE_STATUS[q.status][0]}</Pill></td>
            <td>{q.status === "sent" && q.followup ? `Follow up ${showDate(q.followup.due)}` : q.status === "approved" ? "Send it" : q.status === "ready" ? "Approve it" : ""}</td>
          </tr>)}</tbody>
        </table> : <p class="empty">No quotes yet. <a href="/app/reports">Upload inspection reports</a> to start.</p>}
      </section>
    </App>
  );
};

export const ReportsPage = (p: { ctx: AppContext; reports: (Report & { pending: number; total: number })[]; uploaded: number; hasPrices: boolean; hasLog: boolean; error?: string }) => (
  <App ctx={p.ctx} title="Reports" tab="reports">
    <h1>Reports</h1>
    {(!p.hasPrices || !p.hasLog) && <p class="notice">Before uploading reports, add {[!p.hasPrices && <a href="/app/prices">the price list</a>, !p.hasPrices && !p.hasLog && " and ", !p.hasLog && <a href="/app/history">the log of past quotes</a>]}. Reports are compared with both when they are read.</p>}
    {p.error && <p class="error" role="alert">{p.error}</p>}
    <Form class="drop" id="upload" action="/app/reports" enctype="multipart/form-data">
      <label for="files"><b>Choose inspection reports</b><span>PDF files, up to 20 MB and 100 pages each. You can also drop them here.</span></label>
      <input id="files" type="file" name="file" accept="application/pdf,.pdf" multiple required />
      <button class="primary">Upload</button>
      <ul id="upload-list" aria-live="polite" />
    </Form>
    <p class="muted">{p.uploaded} {p.uploaded === 1 ? "report" : "reports"} uploaded this month.</p>
    {p.reports.length > 0 && <table>
      <thead><tr><th>Building</th><th>Inspected</th><th>Status</th><th>Findings</th><th class="num">Checking time</th></tr></thead>
      <tbody>{p.reports.map((r) => <tr>
        <td><a href={`/app/reports/${r.id}`}>{r.building || r.filename}</a>{r.building && <small>{r.filename}</small>}{r.error && <small>{r.error}</small>}</td>
        <td>{showDate(r.inspection_date)}</td>
        <td><Pill tone={REPORT_STATUS[r.status][1]}>{REPORT_STATUS[r.status][0]}</Pill></td>
        <td>{r.total ? `${r.total}${r.pending ? `, ${r.pending} to decide` : ""}` : ""}</td>
        <td class="num">{r.review_seconds ? `${Math.round(r.review_seconds / 6) / 10} min` : ""}</td>
      </tr>)}</tbody>
    </table>}
    <script type="module" src="/static/upload.js" />
  </App>
);

export const QuotePage = (p: { ctx: AppContext; quote: Quote; lines: QuoteLine[]; org: Org; followupsDone: number[]; notice?: string; error?: string; typed?: QuoteForm }) => {
  const { quote: q, lines } = p;
  // After a refused save, show what was typed rather than what is stored.
  const typed = (id: string) => p.typed?.lines.find((l) => l.id === id);
  const seen = fingerprint(q, lines, p.org);
  const editing = q.status === "draft" || q.status === "ready";
  const contractor = p.ctx.session.role === "contractor";
  const issuer: Issuer = q.issuer ?? p.org;
  const nextDay = FOLLOWUP_DAYS.find((d) => !p.followupsDone.includes(d));
  const mail = emailDraft(q, issuer, q.status === "sent" ? nextDay : undefined);
  return (
    <App ctx={p.ctx} title={q.number} tab="queue" notice={p.notice}>
      <div class="title-row"><h1>{q.number}</h1><Pill tone={QUOTE_STATUS[q.status][1]}>{QUOTE_STATUS[q.status][0]}</Pill><a class="button" href={`/app/quotes/${q.id}/pdf`}>Download PDF</a></div>
      <p>{[q.building, q.address].filter(Boolean).join(", ")}. <a href={`/app/reports/${q.report_id}`}>See the inspection report</a></p>
      {p.error && <p class="error" role="alert">{p.error}</p>}

      <Form action={`/app/quotes/${q.id}/edit`} class="stack" data-unsaved={p.typed ? "yes" : undefined}>
        <fieldset disabled={!editing}>
          <label>Addressed to<input name="recipient" value={p.typed?.recipient ?? q.recipient} /></label>
          <table class="quote-lines">
            <thead><tr><th>Work</th><th class="num">Qty</th><th>Unit</th><th class="num">Price</th><th class="num">Total</th>{editing && <th>Remove</th>}</tr></thead>
            <tbody>{lines.map((l, i) => editing ? <tr>
              <td><input type="hidden" name={`id_${i}`} value={l.id} />
                {l.heading ? <textarea name={`heading_${i}`} rows={3} aria-label="Work description">{typed(l.id)?.heading ?? l.heading}</textarea> : <input type="hidden" name={`heading_${i}`} value="" />}
                <input name={`description_${i}`} value={typed(l.id)?.description ?? l.description} aria-label="Line item" /></td>
              <td class="num" data-label="Qty"><input class="short" name={`qty_${i}`} value={typed(l.id)?.qty ?? formatQty(l.qty_x100)} inputmode="decimal" aria-label="Quantity" /></td>
              <td data-label="Unit">{l.unit}</td>
              <td class="num" data-label="Price">{contractor ? <input class="short" name={`price_${i}`} value={typed(l.id)?.price ?? formatMoney(l.unit_price_cents).slice(1)} inputmode="decimal" aria-label="Price" /> : formatMoney(l.unit_price_cents)}</td>
              <td class="num" data-label="Total">{formatMoney(l.total_cents)}</td>
              <td data-label="Remove"><input type="checkbox" name={`remove_${i}`} checked={typed(l.id)?.remove} aria-label={`Remove ${l.description}`} /></td>
            </tr> : <tr><td>{l.heading && <b class="block">{l.heading}</b>}{l.description}</td><td class="num">{formatQty(l.qty_x100)}</td><td>{l.unit}</td><td class="num">{formatMoney(l.unit_price_cents)}</td><td class="num">{formatMoney(l.total_cents)}</td></tr>)}</tbody>
            <tfoot>
              <tr><td colspan={4}>Subtotal</td><td class="num">{formatMoney(q.subtotal_cents)}</td></tr>
              {q.tax_rate > 0 && <tr><td colspan={4}>Sales tax {formatTaxRate(q.tax_rate)}% on taxable items</td><td class="num">{formatMoney(q.tax_cents)}</td></tr>}
              <tr class="total"><td colspan={4}>Total</td><td class="num">{formatMoney(q.total_cents)}</td></tr>
            </tfoot>
          </table>
          {q.open_items.length > 0 && <div class="open-items"><h2>Not priced yet</h2><p class="muted">The quote says these are not included.</p>
            <ul>{q.open_items.map((o) => <li><b>{o.title}</b>{o.location ? `, ${o.location}` : ""} (page {o.page}). {o.site_visit ? "Site visit. " : ""}{o.question}</li>)}</ul></div>}
          <label>Notes on the quote<textarea name="notes" rows={3}>{p.typed?.notes ?? q.notes}</textarea></label>
          {!contractor && editing && <p class="muted">Prices come from the contractor's price list. Only the contractor can type a different price here.</p>}
          {editing && <button>Save changes</button>}
        </fieldset>
      </Form>

      <section class="next">
        {q.status === "draft" && !contractor && <Form action={`/app/quotes/${q.id}/submit`}><h2>Ask the contractor to approve</h2><p>This marks the quote as waiting for their approval. It doesn't send anything, so let them know.</p><button class="primary">Mark as needs approval</button></Form>}
        {editing && (contractor
          ? <Form action={`/app/quotes/${q.id}/approve`}><input type="hidden" name="seen" value={seen} /><h2>Approve this quote</h2><p>You confirm the scope, prices and terms. Save any changes first. Nothing is sent to the building owner.</p><button class="primary">Approve {formatMoney(q.total_cents)}</button></Form>
          : <Form action={`/app/quotes/${q.id}/approve`} class="stack"><input type="hidden" name="seen" value={seen} /><h2>Record the contractor's approval</h2><p>Use this only if they approved this exact total by email or phone.</p><label>Who approved it, how, and when<input name="note" minlength={10} required placeholder="Dana Ruiz, by email, Jan 6" /></label><button>Record approval of {formatMoney(q.total_cents)}</button></Form>)}
        {(q.status === "approved" || (q.status === "sent" && nextDay)) && <div class="mail">
          <h2>{q.status === "approved" ? "Email to send with the PDF" : `Follow-up for day ${nextDay}`}</h2>
          <p class="muted">{p.org.name} sends this from its own email. RiserQuote never contacts the building owner.</p>
          <label>Subject<input readonly value={mail.subject} id="mail-subject" /></label>
          <label>Message<textarea readonly rows={13} id="mail-body">{mail.body}</textarea></label>
          <div class="actions"><button type="button" data-copy="#mail-body">Copy message</button><a class="button" href={`mailto:?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(mail.body)}`}>Open in email app</a></div>
        </div>}
        <div class="actions">
          {q.status === "approved" && <Form action={`/app/quotes/${q.id}/move`}><button class="primary" name="to" value="sent">We sent it</button></Form>}
          {q.status === "sent" && nextDay && <Form action={`/app/quotes/${q.id}/followup`}><button class="primary" name="day" value={String(nextDay)}>Day {nextDay} follow-up done</button></Form>}
          {(q.status === "approved" || q.status === "sent") && <Form action={`/app/quotes/${q.id}/move`}><button name="to" value="won">Customer accepted</button> <button name="to" value="lost">Customer declined</button></Form>}
          {editing && <Form action={`/app/quotes/${q.id}/delete`} data-confirm="Delete this draft? The report's findings stay."><button class="link danger">Delete draft</button></Form>}
        </div>
        {q.approval_note && <p class="muted">Approval recorded: {q.approval_note}</p>}
      </section>
    </App>
  );
};

export const BacklogPage = (p: { ctx: AppContext; data: Awaited<ReturnType<typeof backlog>> }) => {
  const { items, counts, valueCents } = p.data;
  const n = (kind: string) => items.filter((i) => i.outcome.kind === kind).length;
  return (
    <App ctx={p.ctx} title="Missed repairs" tab="backlog">
      <div class="title-row"><h1>Repairs never quoted</h1><a class="button" href="/app/backlog.csv">Download CSV</a></div>
      <p>Repairs in {counts.reviewed} checked {counts.reviewed === 1 ? "report" : "reports"} that had no matching entry in {p.ctx.orgName}'s quote log. Prices come from {p.ctx.orgName}'s price list, before tax and per-quote charges.</p>
      <dl class="figures">
        <div><dt>Priced repairs</dt><dd>{formatMoney(valueCents)}</dd></div>
        <div><dt>Repairs priced</dt><dd>{n("priced")}</dd></div>
        <div><dt>Waiting on an answer</dt><dd>{n("question")}</dd></div>
        <div><dt>Need a site visit</dt><dd>{n("site_visit")}</dd></div>
      </dl>
      {counts.pending > 0 && <p class="notice">{counts.pending} more {counts.pending === 1 ? "finding is" : "findings are"} still being checked and not counted here.</p>}
      {items.length ? <table>
        <thead><tr><th>Building</th><th>Repair</th><th>Inspected</th><th class="num">Price</th><th>Quote</th></tr></thead>
        <tbody>{items.map((i) => <tr>
          <td><a href={`/app/reports/${i.report_id}`}>{i.building || i.filename}</a></td>
          <td>{i.finding.title}{i.finding.location && <small>{i.finding.location}</small>}</td>
          <td class="nowrap">{showDate(i.inspection_date)}</td>
          <td class="num">{i.outcome.kind === "priced" ? formatMoney(i.outcome.cents) : <Pill tone={i.outcome.kind === "site_visit" ? "red" : "yellow"}>{i.outcome.kind === "site_visit" ? "Site visit" : "Question"}</Pill>}
            {i.outcome.kind !== "priced" && <small>{i.finding.question}</small>}</td>
          <td class="nowrap">{i.quote_number}{i.quote_status && <small>{QUOTE_STATUS[i.quote_status][0]}</small>}</td>
        </tr>)}</tbody>
      </table> : <p class="empty">Nothing here yet. Repairs appear once you approve them in a report.</p>}
    </App>
  );
};

const Problems = ({ list }: { list?: string[] }) => list?.length ? (
  <div class="error" role="alert"><p>Nothing was saved. Fix these and upload again:</p><ul>{list.slice(0, 20).map((s) => <li>{s}</li>)}</ul>{list.length > 20 && <p>And {list.length - 20} more.</p>}</div>
) : null;

export const PricesPage = (p: { ctx: AppContext; prices: PriceItem[]; problems?: string[]; notice?: string }) => (
  <App ctx={p.ctx} title="Price list" tab="prices" notice={p.notice}>
    <h1>Price list</h1>
    <p>Every price on a quote comes from here. The AI may suggest which entry fits a repair, but it never sees or sets a price.</p>
    <Problems list={p.problems} />
    <Form action="/app/prices/import" enctype="multipart/form-data" class="upload-row">
      <label>Upload a CSV<input type="file" name="file" accept=".csv,text/csv" required /></label><button class="primary">Upload</button>
    </Form>
    <p class="muted">Needs the columns name and price. Optional: code, unit, taxable, every quote. Entries with the same code or name are updated, and entries missing from the file are removed from the list. <a href="/static/price-list-template.csv" download>Download a template</a></p>
    <details><summary>Add one entry</summary>
      <Form action="/app/prices" class="cols">
        <label>Name<input name="name" required /></label><label>Code<input name="code" /></label><label>Unit<input name="unit" value="each" /></label><label>Price<input name="price" inputmode="decimal" required /></label>
        <label class="check"><input type="checkbox" name="taxable" /> Taxable</label><label class="check"><input type="checkbox" name="every_quote" /> Add to every quote</label><button>Add</button>
      </Form></details>
    {p.prices.length > 0 && <table>
      <thead><tr><th>Name</th><th>Code</th><th>Unit</th><th class="num">Price</th><th></th></tr></thead>
      <tbody>{p.prices.map((i) => <tr><td>{i.name}</td><td>{i.code}</td><td>{i.unit}</td><td class="num">{formatMoney(i.unit_price_cents)}</td><td>{i.every_quote && <Pill tone="blue">Every quote</Pill>} {i.taxable && <Pill tone="grey">Taxable</Pill>}</td></tr>)}</tbody>
    </table>}
  </App>
);

export const HistoryPage = (p: { ctx: AppContext; quotes: { quote_ref: string; quote_date: string | null; building: string; address: string; description: string; amount_cents: number | null; quote_id: string | null }[]; problems?: string[]; notice?: string }) => (
  <App ctx={p.ctx} title="Quote log" tab="history" notice={p.notice}>
    <h1>Quote log</h1>
    <p>Quotes already sent. Each finding is compared with this log so nobody quotes the same repair twice.</p>
    <Problems list={p.problems} />
    <Form action="/app/history/import" enctype="multipart/form-data" class="upload-row">
      <label>Upload a CSV<input type="file" name="file" accept=".csv,text/csv" required /></label><button class="primary">Upload</button>
    </Form>
    <p class="muted">Needs a description and a building or address. Optional: quote number, date, amount. A new upload replaces the last one. Quotes approved in RiserQuote stay. Reports already read keep their old comparison until you press Read again. <a href="/static/quote-log-template.csv" download>Download a template</a></p>
    {p.quotes.length > 0 && <table>
      <thead><tr><th>Quote</th><th>Date</th><th>Building</th><th>Work</th><th class="num">Amount</th></tr></thead>
      <tbody>{p.quotes.map((q) => <tr><td>{q.quote_id ? <a href={`/app/quotes/${q.quote_id}`}>{q.quote_ref}</a> : q.quote_ref}</td><td>{showDate(q.quote_date)}</td><td>{q.building}<small>{q.address}</small></td><td>{q.description}</td><td class="num">{q.amount_cents === null ? "" : formatMoney(q.amount_cents)}</td></tr>)}</tbody>
    </table>}
  </App>
);

export const SettingsPage = (p: { ctx: AppContext; org: Org; typed: Record<string, string>; users: { name: string; email: string; active: boolean }[]; log: { who: string; action: string; detail: string; at: Date }[]; notice?: string; error?: string }) => (
  <App ctx={p.ctx} title="Settings" tab="settings" notice={p.notice}>
    <h1>Settings</h1>
    {p.error && <p class="error" role="alert">{p.error}</p>}
    <Form action="/app/settings" enctype="multipart/form-data" class="stack">
      <h2>What appears on quotes</h2>
      <label>Company name<input name="name" value={p.typed.name ?? p.org.name} required /></label>
      <label>Address<textarea name="address" rows={2}>{p.typed.address ?? p.org.address}</textarea></label>
      <div class="cols"><label>Phone<input name="phone" value={p.typed.phone ?? p.org.phone} /></label><label>Email<input name="email" value={p.typed.email ?? p.org.email} /></label><label>License number<input name="license_no" value={p.typed.license_no ?? p.org.license_no} /></label></div>
      <label>Logo, PNG or JPEG up to 1 MB<input type="file" name="logo" accept="image/png,image/jpeg" /></label>
      {p.org.logo_mime && <p class="muted">A logo is saved. Upload another to replace it.</p>}
      <label>Terms<textarea name="quote_terms" rows={4}>{p.typed.quote_terms ?? p.org.quote_terms}</textarea></label>
      <div class="cols">
        <label>Quote number starts with<input name="quote_prefix" value={p.typed.quote_prefix ?? p.org.quote_prefix} maxlength={10} /></label>
        <label>Quote good for, days<input name="quote_valid_days" value={p.typed.quote_valid_days ?? String(p.org.quote_valid_days)} inputmode="numeric" /></label>
        <label>Sales tax on taxable items, %<input name="tax_rate" value={p.typed.tax_rate ?? formatTaxRate(p.org.tax_rate)} inputmode="decimal" /></label>
        <label>Time zone<select name="timezone">{["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"].map((z) => <option selected={z === (p.typed.timezone ?? p.org.timezone)}>{z}</option>)}</select></label>
      </div>
      <button class="primary">Save settings</button>
    </Form>
    <h2>People with access</h2>
    {p.users.length ? <ul>{p.users.map((u) => <li>{u.name}, {u.email}{!u.active && " (hasn't set a password yet)"}</li>)}</ul> : <p class="muted">Nobody at this company has a login yet.</p>}
    <h2>Recent activity</h2>
    <table><tbody>{p.log.map((l) => <tr><td>{l.at.toLocaleString("en-US", { timeZone: p.org.timezone, dateStyle: "medium", timeStyle: "short" })}</td><td>{l.who}</td><td>{l.action}</td><td>{l.detail}</td></tr>)}</tbody></table>
  </App>
);

export interface OperatorOrg { id: string; name: string; plan: string; is_demo: boolean; to_review: number; not_read: number; needs_approval: number; month_reports: number; minutes: number | null }
export const PLAN_LABELS: Record<string, string> = { proof: "Free trial", pilot: "Pilot", starter: "Starter", growth: "Growth", pro: "Pro" };

export const OperatorPage = (p: {
  ctx: AppContext; orgs: OperatorOrg[]; users: { id: string; org_id: string; name: string; email: string; active: boolean }[];
  leads: { id: string; name: string; company: string; email: string; phone: string; state: string; reports_per_month: string; message: string; created_at: Date }[];
  link?: { email: string; url: string }; telegram: { token: boolean; chat: boolean }; chats?: Chat[]; notice?: string; error?: string; session: Session;
}) => (
  <App ctx={p.ctx} title="Contractors" tab="operator" notice={p.notice}>
    <h1>Contractors</h1>
    {p.error && <p class="error" role="alert">{p.error}</p>}
    {p.link && <div class="notice"><p>Send this link to {p.link.email}. It works once, for three days, and is only shown here.</p><input readonly value={p.link.url} id="invite" aria-label="Password link" /> <button type="button" data-copy="#invite">Copy</button></div>}
    {p.orgs.map((o) => <section class="org">
      <div class="title-row"><h2>{o.name}</h2><Pill tone="grey">{o.is_demo ? "Demo" : PLAN_LABELS[o.plan]}</Pill><form method="post" action={`/operator/orgs/${o.id}/open`}><button class="primary">Open</button></form></div>
      <p>{o.to_review} to review, {o.not_read} not read, {o.needs_approval} waiting for approval. {o.month_reports} uploaded this month.{o.minutes !== null && ` Average checking time ${o.minutes} min a report.`}</p>
      <details><summary>Manage</summary>
        <form method="post" action={`/operator/orgs/${o.id}/plan`} class="upload-row"><label>Plan<select name="plan">{Object.entries(PLAN_LABELS).map(([v, l]) => <option value={v} selected={v === o.plan}>{l}</option>)}</select></label><button>Save plan</button></form>
        <form method="post" action={`/operator/orgs/${o.id}/users`} class="upload-row"><label>Name<input name="name" required /></label><label>Email<input type="email" name="email" required /></label><button>Create login</button></form>
        {p.users.filter((u) => u.org_id === o.id).map((u) => <div class="upload-row"><span>{u.name}, {u.email}{!u.active && " (no password yet)"}</span>
          <form method="post" action={`/operator/users/${u.id}/link`}><button>New password link</button></form>
          <form method="post" action={`/operator/users/${u.id}/remove`} data-confirm={`Remove ${u.name}'s login?`}><button class="link danger">Remove login</button></form></div>)}
        <form method="post" action={`/operator/orgs/${o.id}/delete`} class="upload-row"><label>To delete all of this contractor's data, type its name<input name="confirm" autocomplete="off" required /></label><button class="link danger">Delete forever</button></form>
      </details>
    </section>)}
    <details class="org" open={!p.orgs.length}><summary>Add a contractor</summary><form method="post" action="/operator/orgs" class="upload-row"><label>Company name<input name="name" required /></label><button class="primary">Add</button></form></details>
    <h2>Requests from the website</h2>
    {p.leads.length ? <table><thead><tr><th>Received</th><th>Company</th><th>Contact</th><th>Details</th><th></th></tr></thead><tbody>{p.leads.map((l) => <tr>
      <td>{l.created_at.toLocaleString("en-US", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}<small>India time</small></td><td>{l.company}<small>{l.state}</small></td><td>{l.name}<small>{l.email} {l.phone}</small></td>
      <td>{l.reports_per_month && `${l.reports_per_month} reports a month. `}{l.message}</td><td><form method="post" action={`/operator/leads/${l.id}/done`}><button>Done</button></form></td>
    </tr>)}</tbody></table> : <p class="muted">No open requests.</p>}
    <h2>Telegram alerts</h2>
    {p.chats && <div class="notice"><p>These people wrote to your bot. Find your own name and copy its number into <b>TELEGRAM_CHAT_ID</b> in Render.</p>{p.chats.map((chat) => <p>{chat.name}: <b>{chat.id}</b></p>)}</div>}
    {!p.telegram.token ? <p class="muted">Off. To turn them on, add TELEGRAM_BOT_TOKEN on the Environment page in Render.</p>
      : !p.telegram.chat ? <><p>The bot token is set. Open your bot in Telegram and press Start, then press this button.</p><form method="post" action="/operator/telegram/find"><button>Find my chat id</button></form></>
      : <><p>You get a message when a contractor uploads reports or approves a quote, and when someone fills in the website form.</p><form method="post" action="/operator/telegram/test"><button>Send a test message</button></form></>}
  </App>
);
