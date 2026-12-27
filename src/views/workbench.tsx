import { SEVERITIES, SYSTEMS } from "../ai.ts";
import { showDate } from "../dates.ts";
import { type Finding, outcome } from "../findings.ts";
import { formatMoney, formatQty } from "../money.ts";
import type { PriceItem } from "../prices.ts";
import type { Report } from "../reports.ts";
import { App, type AppContext, Form, Pill } from "./layout.tsx";

const SYSTEM_LABELS: Record<(typeof SYSTEMS)[number], string> = {
  sprinkler: "Sprinkler", standpipe: "Standpipe", fire_pump: "Fire pump", hydrant: "Hydrant", backflow: "Backflow", alarm: "Fire alarm",
  extinguisher: "Extinguisher", kitchen_hood: "Kitchen hood", special_suppression: "Special suppression", emergency_light: "Emergency light", other: "Other",
};
const SEVERITY_LABELS: Record<(typeof SEVERITIES)[number], string> = { impairment: "Impairment", critical: "Critical", noncritical: "Noncritical", not_stated: "Not stated" };

export type Repeat = { report_id: string; title: string; date: string | null } | undefined;

const Options = ({ labels, value }: { labels: Record<string, string>; value: string }) => (
  <>{Object.entries(labels).map(([v, label]) => <option value={v} selected={v === value}>{label}</option>)}</>
);

const PriceOption = ({ p, selected }: { p: PriceItem; selected?: boolean }) => <option value={p.id} selected={selected}>{p.name}, {formatMoney(p.unit_price_cents)} {p.unit}</option>;

/** Holds only the chosen entry. The page keeps one copy of the full list, and workbench.js copies it in when a row is used. */
const LineRow = ({ prices, itemId = "", qty = "" }: { prices: PriceItem[]; itemId?: string; qty?: string }) => (
  <div class="line">
    <select name="item" aria-label="Price list entry">
      <option value="">No entry</option>
      {prices.filter((p) => p.id === itemId).map((p) => <PriceOption p={p} selected />)}
    </select>
    <input name="qty" aria-label="Quantity" inputmode="decimal" placeholder="Qty" value={qty} />
  </div>
);

const Status = ({ f }: { f: Finding }) => {
  if (f.review === "dismissed") return <Pill tone="grey">Dismissed</Pill>;
  if (f.match_status === "quoted") return <Pill tone="grey">Already quoted</Pill>;
  if (f.match_status === "unclear") return <Pill tone="yellow">Maybe quoted</Pill>;
  const o = outcome(f);
  if (o.kind === "priced") return <Pill tone="green">{formatMoney(o.cents)}</Pill>;
  if (f.work_type === "priceable") return <Pill tone="yellow">{f.lines.length ? "Needs a quantity" : "Needs a price"}</Pill>;
  return o.kind === "site_visit" ? <Pill tone="red">Site visit</Pill> : <Pill tone="yellow">Question</Pill>;
};

export const FindingCard = ({ f, prices, repeat, editable }: { f: Finding; prices: PriceItem[]; repeat: Repeat; editable: boolean }) => {
  const locked = !editable || f.review !== "pending";
  // Lines may point at entries dropped from the current price list. Keep them selectable so saving does not lose them.
  const known = new Set(prices.map((p) => p.id));
  const options = [...prices, ...f.lines.filter((l) => !known.has(l.price_item_id)).map((l) => ({ ...l, id: l.price_item_id }) as unknown as PriceItem)];
  return (
    <article class={`finding ${f.review}`} id={`f-${f.id}`} data-page={f.page} data-evidence={f.evidence} tabindex={-1}>
      <button type="button" class="finding-head" data-open>
        <span class="decided" aria-hidden="true">{f.review === "approved" ? "✓" : f.review === "dismissed" ? "–" : ""}</span>
        <span class="finding-title">{f.title}<small>{[SYSTEM_LABELS[f.system as keyof typeof SYSTEM_LABELS], f.location, f.severity !== "not_stated" && SEVERITY_LABELS[f.severity as keyof typeof SEVERITY_LABELS].toLowerCase(), `page ${f.page}`].filter(Boolean).join(", ")}</small></span>
        <Status f={f} />
      </button>
      <Form class="finding-body" action={`/app/findings/${f.id}`}>
        {!locked && <button name="action" value="save" class="trap" tabindex={-1} aria-hidden="true">Save</button>}
        {f.evidence && <blockquote>{f.evidence}</blockquote>}
        {f.evidence_check === "not_found" && <p class="flag">These words were not found on page {f.page}. Read the page before approving.</p>}
        {f.evidence_check === "no_text" && <p class="flag">Page {f.page} is a scan, so these words could not be checked automatically.</p>}
        {repeat && <p class="flag">Looks like a repeat of “{repeat.title}” in <a href={`/app/reports/${repeat.report_id}`}>{repeat.date ? `the ${showDate(repeat.date)} report` : "another report"}</a>. Dismiss one of them.</p>}
        {f.dismiss_reason && <p class="flag">Dismissed: {f.dismiss_reason}</p>}
        <fieldset disabled={locked}>
          <label>Work to quote<textarea name="scope" rows={2}>{f.scope}</textarea></label>
          <div class="cols">
            <label>Quoted before?
              <select name="match_status"><Options labels={{ unquoted: "No", quoted: "Yes, already quoted", unclear: "Not sure yet" }} value={f.match_status} /></select>
            </label>
            <label>Next step
              <select name="work_type"><Options labels={{ priceable: "Price it", needs_detail: "Ask a question", site_visit: "Site visit" }} value={f.work_type} /></select>
            </label>
          </div>
          {(f.matched_description || (f.match_reason && f.match_status !== "unquoted")) && (
            <p class="match"><b>{f.matched_ref || "Past quote"}{f.matched_date ? `, ${showDate(f.matched_date)}` : ""}:</b> {f.matched_description} {f.match_reason && <i>{f.match_reason}</i>}</p>
          )}
          <div class="lines">
            <span class="label">From the price list {f.quantity_note && <small>{f.quantity_note}</small>}</span>
            {f.lines.map((l) => <LineRow prices={options} itemId={l.price_item_id} qty={l.qty_x100 ? formatQty(l.qty_x100) : ""} />)}
            <LineRow prices={options} />
          </div>
          <label>Question for the technician<input name="question" value={f.question} /></label>
        </fieldset>
        {editable && (
          <div class="actions">
            {f.review === "pending" ? <>
              <button class="primary" name="action" value="approve">Approve <kbd>A</kbd></button>
              <button name="action" value="save">Save</button>
              <button name="action" value="dismiss" formnovalidate>Dismiss <kbd>X</kbd></button>
              <input name="dismiss_reason" placeholder="Reason to dismiss (optional)" aria-label="Reason to dismiss" />
            </> : <button name="action" value="reopen" formnovalidate>Reopen</button>}
          </div>
        )}
        <details class="more"><summary>Title, location, severity, system and page</summary>
          <fieldset disabled={locked}>
            <label>Finding<input name="title" value={f.title} required /></label>
            <div class="cols">
              <label>Location<input name="location" value={f.location} /></label>
              <label>Severity in report<select name="severity"><Options labels={SEVERITY_LABELS} value={f.severity} /></select></label>
              <label>System<select name="system"><Options labels={SYSTEM_LABELS} value={f.system} /></select></label>
              <label>Page<input name="page" inputmode="numeric" value={String(f.page)} /></label>
            </div>
          </fieldset>
        </details>
      </Form>
    </article>
  );
};

const BLANK: Finding = {
  id: "new", report_id: "", position: 0, source: "person", page: 1, evidence: "", evidence_check: "person", system: "sprinkler", title: "", location: "",
  severity: "not_stated", code_ref: "", scope: "", work_type: "priceable", question: "", quantity_note: "", match_status: "unquoted", match_reason: "",
  matched_quote_id: null, matched_ref: null, matched_date: null, matched_description: null, review: "pending", dismiss_reason: "", lines: [],
};

export const Workbench = (p: {
  ctx: AppContext; report: Report; findings: Finding[]; prices: PriceItem[]; repeats: Map<string, Repeat>; quoteId: string | null; notice?: string; error?: string;
}) => {
  const { report } = p;
  const pending = p.findings.filter((f) => f.review === "pending").length;
  const editable = !p.quoteId && report.status !== "processing";
  return (
    <App ctx={p.ctx} title={report.building || report.filename} tab="reports" wide notice={p.notice}>
      <div class="bench" data-time={`/app/reports/${report.id}/time?org=${p.ctx.orgId}`} data-pdf={`/app/reports/${report.id}/file`} data-timing={report.status === "ready" ? "on" : "off"}>
        <section class="page-pane" aria-label="Report">
          <div class="page-tools">
            <button type="button" id="prev" aria-label="Previous page">‹</button>
            <span>Page <b id="page-no">1</b> of {report.page_count}</span>
            <button type="button" id="next" aria-label="Next page">›</button>
            <button type="button" id="zoom-out" aria-label="Zoom out">−</button>
            <button type="button" id="zoom-in" aria-label="Zoom in">+</button>
            <button type="button" id="turn" aria-label="Turn the page">Turn</button>
            <a href={`/app/reports/${report.id}/file`} target="_blank">Open PDF</a>
          </div>
          <div id="page-view"><div id="page-sheet"><canvas id="page-canvas" /><div id="page-marks" /></div></div>
        </section>
        <section class="finding-pane" aria-label="Findings">
          <div class="report-head">
            <h1>{report.building || report.filename}</h1>
            <p class="muted">{[report.address, report.inspection_type, showDate(report.inspection_date)].filter(Boolean).join(" · ")}</p>
            <details class="report-details">
              <summary>Edit report details</summary>
              <Form action={`/app/reports/${report.id}/details`} class="cols">
                <label>Building<input name="building" value={report.building} /></label>
                <label>Address<input name="address" value={report.address} /></label>
                <label class="tiny">State<input name="state" value={report.state} maxlength={2} /></label>
                <label>Contact<input name="contact" value={report.contact} /></label>
                <label>Inspected on<input type="date" name="inspection_date" value={report.inspection_date ?? ""} /></label>
                <label>Inspection type<input name="inspection_type" value={report.inspection_type} /></label>
                <button disabled={!editable}>Save details</button>
              </Form>
            </details>
            {p.error && <p class="error" role="alert">{p.error}</p>}
            {report.error && <p class="error">{report.error}</p>}
            {report.reader_notes && <p class="flag"><b>Reader's note:</b> {report.reader_notes}</p>}
            {(report.status === "queued" || report.status === "processing") && <p class="notice" data-refresh>{report.status === "queued" ? "Waiting to be read." : "Being read now. This usually takes a minute or two."}</p>}
          </div>

          {p.findings.map((f) => <FindingCard f={f} prices={p.prices} repeat={p.repeats.get(f.id)} editable={editable} />)}
          {report.status === "ready" && !p.findings.length && <p class="muted">No problems were found in this report. Check the pages before you finish.</p>}

          {editable && (
            <details class="add">
              <summary>Add a finding by hand</summary>
              <Form action={`/app/reports/${report.id}/findings`} class="finding-body shown">
                <label>Finding<input name="title" required /></label>
                <label>Work to quote<textarea name="scope" rows={2} /></label>
                <div class="cols">
                  <label>Location<input name="location" /></label>
                  <label>Severity in report<select name="severity"><Options labels={SEVERITY_LABELS} value={BLANK.severity} /></select></label>
                  <label>System<select name="system"><Options labels={SYSTEM_LABELS} value={BLANK.system} /></select></label>
                  <label class="tiny">Page<input name="page" inputmode="numeric" value="1" id="add-page" /></label>
                </div>
                <input type="hidden" name="match_status" value="unquoted" /><input type="hidden" name="work_type" value="priceable" /><input type="hidden" name="question" value="" />
                <div class="lines"><span class="label">From the price list</span><LineRow prices={p.prices} /><LineRow prices={p.prices} /></div>
                <div class="actions"><button class="primary">Add finding</button></div>
              </Form>
            </details>
          )}

          <div class="bench-foot">
            {p.quoteId ? <a class="button primary" href={`/app/quotes/${p.quoteId}`}>Open quote</a>
              : report.status === "reviewed" ? <Form action={`/app/reports/${report.id}/quote`}><button class="primary">Draft the quote</button></Form>
              : report.status === "ready" ? <Form action={`/app/reports/${report.id}/finish`}><button class="primary" id="finish" data-pending={pending}>{pending ? `${pending} left to decide` : "Finish review"}</button></Form> : null}
            {(report.status === "ready" || report.status === "failed") && !p.quoteId && p.ctx.aiReady && <Form action={`/app/reports/${report.id}/read-again`}><button>Read again</button></Form>}
            <Form action={`/app/reports/${report.id}/delete`} data-confirm="Delete this report, its findings and any quote made from it?"><button class="link danger">Delete report</button></Form>
          </div>
          <p class="muted keys"><kbd>J</kbd> next, <kbd>K</kbd> previous, <kbd>A</kbd> approve, <kbd>X</kbd> dismiss. Checking time so far: {Math.round(report.review_seconds / 6) / 10} min.{report.ai_model && ` Read by ${report.ai_model}.`}</p>
        </section>
      </div>
      <template id="price-options">{p.prices.map((i) => <PriceOption p={i} />)}</template>
      <script type="module" src="/static/workbench.js" />
    </App>
  );
};
