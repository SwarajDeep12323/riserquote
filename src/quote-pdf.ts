import PDFDocument from "pdfkit";
import { showDate } from "./dates.ts";
import { formatMoney, formatQty, formatTaxRate } from "./money.ts";
import type { Issuer, Quote, QuoteLine } from "./quotes.ts";

const INK = "#18242e", MUTED = "#5a6872", RULE = "#c9d1d6", RED = "#b3261e";
const LEFT = 54, RIGHT = 558, WIDTH = RIGHT - LEFT, BOTTOM = 720;

/** The built-in PDF fonts cover Western European text only. */
const clean = (s: string) =>
  s.replaceAll("\r", "").replace(/[″“”]/g, '"').replace(/[′‘’]/g, "'").replace(/[‐‑‒]/g, "-").replaceAll("≤", "<=").replaceAll("≥", ">=")
    .replace(/[^\n\x20-\x7e\u00a0-\u00ff\u2013\u2014\u2022\u2026]/g, "?");

export function quotePdf(quote: Quote, lines: QuoteLine[], issuer: Issuer, logo: Buffer | null, sample = false): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "LETTER", margins: { top: 54, bottom: 40, left: LEFT, right: 612 - RIGHT }, bufferPages: true,
    info: { Title: `Repair quote ${quote.number}`, Author: clean(issuer.name) },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
  });
  const draft = quote.status === "draft" || quote.status === "ready";

  const text = (s: string, x: number, y: number, o: PDFKit.Mixins.TextOptions & { bold?: boolean; size?: number; color?: string } = {}) => {
    const { bold, size = 9.5, color = INK, ...rest } = o;
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color).text(clean(s), x, y, rest);
    return doc.y;
  };
  const height = (s: string, width: number, bold = false, size = 9.5) =>
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).heightOfString(clean(s), { width });
  const rule = (y: number, color = RULE) => doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.7).strokeColor(color).stroke();
  let y = 54;
  const room = (needed: number, onNewPage?: () => void) => {
    if (y + needed <= BOTTOM) return;
    doc.addPage();
    y = 54;
    onNewPage?.();
  };

  if (sample) text("SAMPLE. Made-up building, findings and prices, for demonstration only.", LEFT, 34, { bold: true, size: 8.5, color: RED });
  let companyTop = y;
  if (logo) {
    try {
      doc.image(logo, LEFT, y, { fit: [150, 50] });
      companyTop = y + 58;
    } catch { /* an unreadable logo should not block a quote */ }
  }
  let leftEnd = text(issuer.name, LEFT, companyTop, { bold: true, size: 13, width: 270 });
  leftEnd = text([issuer.address, issuer.phone, issuer.email, issuer.license_no && `License ${issuer.license_no}`].filter(Boolean).join("\n"),
    LEFT, leftEnd + 3, { width: 270, color: MUTED, lineGap: 1.5 });
  let rightEnd = text("Repair quote", 330, 54, { bold: true, size: 20, width: RIGHT - 330, align: "right" });
  rightEnd = text([`Number ${quote.number}`, quote.approved_on && `Date ${showDate(quote.approved_on)}`, quote.valid_until && `Good until ${showDate(quote.valid_until)}`]
    .filter(Boolean).join("\n"), 330, rightEnd + 3, { width: RIGHT - 330, align: "right", color: MUTED, lineGap: 1.5 });
  if (draft) rightEnd = text("DRAFT, not yet approved", 330, rightEnd + 4, { bold: true, color: RED, width: RIGHT - 330, align: "right" });
  y = Math.max(leftEnd, rightEnd) + 14;
  rule(y, INK);
  y += 12;

  const party = text([quote.recipient, quote.building, quote.address].filter(Boolean).join("\n") || "Building not named in the report", LEFT, y, { width: 245, lineGap: 1.5 });
  const source = text(`Repairs found during:\n${quote.inspection_type || "Inspection"}${quote.inspection_date ? `\n${showDate(quote.inspection_date)}` : ""}`,
    320, y, { width: RIGHT - 320, lineGap: 1.5, color: MUTED });
  y = Math.max(party, source) + 18;

  const COL = { qty: 330, unit: 384, price: 434, total: 496 };
  const tableHead = () => {
    text("Work", LEFT, y, { bold: true, size: 8.5, color: MUTED });
    text("Qty", COL.qty, y, { bold: true, size: 8.5, color: MUTED, width: 48, align: "right" });
    text("Unit", COL.unit + 4, y, { bold: true, size: 8.5, color: MUTED, width: 46 });
    text("Price", COL.price, y, { bold: true, size: 8.5, color: MUTED, width: 58, align: "right" });
    text("Total", COL.total, y, { bold: true, size: 8.5, color: MUTED, width: RIGHT - COL.total, align: "right" });
    y += 14;
    rule(y);
    y += 7;
  };
  tableHead();
  for (const [i, line] of lines.entries()) {
    const descWidth = COL.qty - LEFT - 10;
    const headingHeight = line.heading ? height(line.heading, WIDTH, true) + 5 : 0;
    const rowHeight = Math.max(height(line.description, descWidth - 10), height(line.unit, 44));
    room(headingHeight + rowHeight + 8, tableHead);
    if (line.heading) {
      if (i) y += 5;
      y = text(line.heading, LEFT, y, { bold: true, width: WIDTH }) + 4;
    }
    text(line.description, LEFT + 10, y, { width: descWidth - 10 });
    text(formatQty(line.qty_x100), COL.qty, y, { width: 48, align: "right" });
    text(line.unit, COL.unit + 4, y, { width: 44 });
    text(formatMoney(line.unit_price_cents), COL.price - 6, y, { width: 64, align: "right" });
    text(formatMoney(line.total_cents), COL.total, y, { width: RIGHT - COL.total, align: "right" });
    y += rowHeight + 6;
  }
  room(62);
  rule(y);
  y += 9;
  const totals: [string, number, boolean][] = [["Subtotal", quote.subtotal_cents, false]];
  if (quote.tax_rate) totals.push([`Sales tax ${formatTaxRate(quote.tax_rate)}%, taxable items only`, quote.tax_cents, false]);
  totals.push(["Total", quote.total_cents, true]);
  for (const [label, cents, bold] of totals) {
    const size = bold ? 12 : 9.5;
    text(label, 250, y, { bold, size, width: 222, align: "right" });
    text(formatMoney(cents), 476, y, { bold, size, width: RIGHT - 476, align: "right" });
    y += bold ? 20 : 15;
  }

  const section = (title: string, paragraphs: string[]) => {
    if (!paragraphs.length) return;
    room(20 + height(paragraphs[0]!, WIDTH));
    y = text(title, LEFT, y + 8, { bold: true, size: 11 }) + 4;
    for (const p of paragraphs) {
      room(Math.min(height(p, WIDTH), BOTTOM - 60) + 4);
      y = text(p, LEFT, y, { width: WIDTH, lineGap: 1.5 }) + 5;
    }
  };
  section("Not included in this price", quote.open_items.map((o) =>
    `${o.title}${o.location ? ` (${o.location})` : ""}, report page ${o.page}. ${o.site_visit ? "Needs a site visit before we can price it." : "We need one more detail before we can price it."}`));
  section("Notes", quote.notes ? [quote.notes] : []);
  section("Terms", issuer.quote_terms ? [issuer.quote_terms] : []);

  room(82);
  y = text("Approval", LEFT, y + 10, { bold: true, size: 11 }) + 3;
  y = text(`I approve the work and total above and authorize ${issuer.name} to proceed.`, LEFT, y, { width: WIDTH }) + 30;
  for (const [label, x, w] of [["Signature", LEFT, 200], ["Printed name", 272, 170], ["Date", 460, 98]] as const) {
    doc.moveTo(x, y).lineTo(x + w, y).lineWidth(0.7).strokeColor(INK).stroke();
    text(label, x, y + 4, { size: 8, color: MUTED });
  }

  const { count } = doc.bufferedPageRange();
  for (let p = 0; p < count; p++) {
    doc.switchToPage(p);
    text(`${quote.number}${draft ? " (draft)" : ""}   Page ${p + 1} of ${count}`, LEFT, 738, { size: 8, color: MUTED, width: WIDTH, align: "right", lineBreak: false });
  }
  doc.end();
  return done;
}
