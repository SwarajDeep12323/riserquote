import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { finished } from "node:stream/promises";
import PDFDocument from "pdfkit";

// Draws the made-up inspection reports in samples/. Run: npx tsx src/cli/make-samples.ts

type Row = [question: string, answer: string, comment?: string];
interface Page { title: string; rows?: Row[]; notes?: string[] }
interface Sample { file: string; type: string; building: string; address: string; contact: string; date: string; pages: Page[] }

const SAMPLES: Sample[] = [
  {
    file: "harborview-sprinkler-annual.pdf", type: "Annual Wet Pipe Sprinkler Inspection (NFPA 25)", building: "Harborview Office Park",
    address: "4120 Harborview Drive, Tampa, FL 33607", contact: "Luis Ortega, Property Manager", date: "11/18/2026",
    pages: [
      { title: "Section A. General", rows: [
        ["Is the building occupied?", "Yes"], ["Are all systems in service on arrival?", "Yes"], ["Has the hazard of occupancy changed since the last inspection?", "No"],
        ["Any alarms since the last inspection?", "No"]] },
      { title: "Section B. Control valves and riser", rows: [
        ["Control valves in the open position?", "Yes"], ["Valves free of external leaks?", "Yes"], ["Hydraulic nameplate attached and legible?", "Yes"],
        ["Gauges tested or replaced within 5 years?", "No", "Both riser gauges dated 2020. Qty 2, 0-300 psi, 1/4 in. NPT."],
        ["Internal pipe inspection done within 5 years?", "No", "Last internal inspection tag reads March 2020. Overdue."]] },
      { title: "Section C. Sprinklers and piping", rows: [
        ["Sprinklers free of corrosion, paint and damage?", "No", "Painted sprinkler heads in the 2nd floor east corridor. See comment 1."],
        ["Spare sprinkler cabinet with wrench present?", "No", "No spare head cabinet found in riser room."],
        ["Visible piping free of leaks?", "No", "Active drip at grooved coupling above suite 210 ceiling."], ["Hangers and seismic braces secure?", "Yes"]],
        notes: ["1. Several pendent heads were overpainted during a recent remodel. Replace all painted heads. Quantity and model to be confirmed."] },
      { title: "Section D. Tests and summary", rows: [
        ["Main drain test: static 72 psi, residual 58 psi", "Pass"], ["Waterflow alarm received within 90 seconds?", "Yes"], ["Tamper switch signal received?", "Yes"]],
        notes: ["YELLOW TAG placed on riser 1. Yellow tag means noncritical deficiencies.", "All deficiencies on this report are noncritical."] },
    ],
  },
  {
    file: "cedar-mill-alarm-annual.pdf", type: "Annual Fire Alarm Inspection (NFPA 72)", building: "Cedar Mill Self Storage",
    address: "88 Cedar Mill Road, Ocala, FL 34470", contact: "Priya Nair", date: "12/02/2026",
    pages: [
      { title: "Control panel", rows: [
        ["Panel make and model: Fire-Lite MS-9200UDLS", "Info"], ["Panel normal on arrival?", "Yes"], ["Trouble signals clear?", "Yes"],
        ["Batteries passed load test?", "No", "(2) 12V 7Ah batteries dated 2019 failed load test. Replace."], ["Monitoring station received signals?", "Yes"]] },
      { title: "Devices", rows: [
        ["Pull stations, 4 of 4 tested", "Pass"], ["Smoke detectors, 18 of 18 tested", "Pass"],
        ["Notification appliances, 11 of 12 tested", "Fail", "Horn strobe by office restroom did not operate. Model not visible."],
        ["Remote annunciator", "Fail", "Annunciator at front entry has dead display, does not show zone text."]],
        notes: ["Repaired during visit: loose cover on pull station PS-3."] },
    ],
  },
  {
    file: "magnolia-inn-quarterly.pdf", type: "Quarterly Fire Protection Inspection", building: "Magnolia Inn",
    address: "15 Bayberry Street, Savannah, GA 31401", contact: "Front desk manager", date: "10/27/2026",
    pages: [
      { title: "Portable extinguishers and egress", rows: [
        ["Extinguisher annual service current?", "No", "Three (3) 5 lb ABC extinguishers past due for annual maintenance: lobby, laundry, pool room."],
        ["Kitchen class K extinguisher mounted and charged?", "Yes"], ["Emergency lights operate on test?", "No", "1 emergency light out, stair B, level 2."]] },
      { title: "Sprinkler riser and FDC", rows: [
        ["FDC caps in place?", "No", "One 2-1/2 in. FDC cap missing at street side."], ["FDC identification sign in place?", "No", "Sign missing."],
        ["Control valve sealed or locked open?", "Yes"]],
        notes: ["Suggest owner consider a service contract for monthly extinguisher checks.", "No systems were impaired."] },
    ],
  },
];

await mkdir("samples", { recursive: true });
for (const s of SAMPLES) {
  const doc = new PDFDocument({ size: "LETTER", margin: 48, info: { Title: `SAMPLE ${s.type}`, CreationDate: new Date("2026-12-26T00:00:00Z") } });
  const out = doc.pipe(createWriteStream(`samples/${s.file}`));
  s.pages.forEach((page, i) => {
    if (i) doc.addPage();
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#b3261e").text("SAMPLE. Made-up building and findings, for demonstration only.", 48, 30);
    doc.fillColor("#000").fontSize(15).text(s.type, 48, 48);
    doc.font("Helvetica").fontSize(9.5).text(`Building: ${s.building}\nAddress: ${s.address}\nContact: ${s.contact}\nInspection date: ${s.date}\nInspecting company: Sample Fire Protection Co.`, 48, 72, { lineGap: 2 });
    let y = 156;
    doc.rect(48, y, 516, 20).fill("#2b3a45");
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#fff").text(page.title, 54, y + 5);
    y += 26;
    doc.fillColor("#000");
    for (const [question, answer, comment] of page.rows ?? []) {
      doc.font("Helvetica").fontSize(9.5).text(question, 54, y, { width: 400 });
      doc.font("Helvetica-Bold").text(answer, 490, y, { width: 70 });
      y += 16;
      if (comment) {
        doc.font("Helvetica-Oblique").text(comment, 74, y, { width: 400 });
        y = doc.y + 5;
      }
      doc.moveTo(48, y).lineTo(564, y).lineWidth(0.4).strokeColor("#bbb").stroke();
      y += 7;
    }
    if (page.notes) {
      doc.font("Helvetica-Bold").fontSize(10).text("Comments", 54, y + 8);
      doc.font("Helvetica").fontSize(9.5);
      for (const note of page.notes) doc.text(note, 54, doc.y + 4, { width: 490 });
    }
    doc.font("Helvetica").fontSize(8).fillColor("#555").text(`Page ${i + 1} of ${s.pages.length}`, 48, 730, { lineBreak: false });
  });
  doc.end();
  await finished(out);
}
