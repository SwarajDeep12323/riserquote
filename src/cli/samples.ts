import { readFile } from "node:fs/promises";
import type { Extraction, Matching, Reader } from "../ai.ts";

type F = Extraction["findings"][number];
type Expected = Omit<F, "scope"> & { scope: string; quote: Matching["findings"][number]["quote_status"]; past?: string; reason?: string; items: [name: string, qty: "finding_quantity" | "one" | "unknown"][] };
export interface Sample { file: string; report: Omit<Extraction, "findings" | "is_inspection_report">; findings: Expected[] }

const f = (page: number, system: F["system"], title: string, evidence: string, rest: Partial<Expected>): Expected => ({
  page, system, title, evidence, location: null, severity: "not_stated", code_ref: null, quantity: null, quantity_quote: null, work_type: "priceable", question: null, scope: title, quote: "unquoted", items: [], ...rest,
});

/** What a careful person finds in each sample report. Used by the demo, the tests and the live AI check. */
export const SAMPLES: Sample[] = [
  {
    file: "harborview-sprinkler-annual.pdf",
    report: { building: "Harborview Office Park", address: "4120 Harborview Drive, Tampa, FL 33607", state: "FL", contact: "Luis Ortega", inspection_date: "2026-11-18", inspection_type: "Annual wet sprinkler inspection", notes: null },
    findings: [
      f(2, "sprinkler", "Riser gauges past five years", "Both riser gauges dated 2020. Qty 2, 0-300 psi, 1/4 in. NPT.", { severity: "noncritical", location: "Riser", quantity: 2, quantity_quote: "Qty 2", scope: "Replace two riser gauges, 0-300 psi, dated 2020.", items: [["Pressure gauge 0-300 psi", "finding_quantity"], ["Gauge replacement labor", "finding_quantity"]] }),
      f(2, "sprinkler", "Five-year internal pipe inspection overdue", "Last internal inspection tag reads March 2020. Overdue.", { severity: "noncritical", scope: "Perform the overdue five-year internal pipe inspection.", items: [["Five-year internal pipe inspection", "one"]] }),
      f(3, "sprinkler", "Painted sprinkler heads", "Painted sprinkler heads in the 2nd floor east corridor.", { severity: "noncritical", location: "2nd floor east corridor", work_type: "needs_detail", question: "How many painted heads are in the 2nd floor east corridor, and what model and temperature are they?", scope: "Replace the painted pendent sprinkler heads.", items: [["Pendent sprinkler head with labor", "unknown"]] }),
      f(3, "sprinkler", "Spare sprinkler cabinet missing", "No spare head cabinet found in riser room.", { severity: "noncritical", location: "Riser room", scope: "Install a spare sprinkler cabinet with heads and wrench in the riser room.", items: [["Spare sprinkler cabinet with six heads and wrench", "one"]] }),
      f(3, "sprinkler", "Leak at grooved coupling", "Active drip at grooved coupling above suite 210 ceiling.", { severity: "noncritical", location: "Above suite 210 ceiling", work_type: "site_visit", question: "What pipe size is the leaking coupling above suite 210, and does it need a gasket or a new coupling?", scope: "Repair the leaking grooved coupling above suite 210." }),
    ],
  },
  {
    file: "cedar-mill-alarm-annual.pdf",
    report: { building: "Cedar Mill Self Storage", address: "88 Cedar Mill Road, Ocala, FL 34470", state: "FL", contact: "Priya Nair", inspection_date: "2026-12-02", inspection_type: "Annual fire alarm inspection", notes: null },
    findings: [
      f(1, "alarm", "Panel batteries failed load test", "(2) 12V 7Ah batteries dated 2019 failed load test. Replace.", { location: "Fire alarm panel", quantity: 2, quantity_quote: "(2) 12V 7Ah batteries", scope: "Replace two failed 12V 7Ah batteries in the fire alarm panel.", items: [["12V 7Ah sealed battery", "finding_quantity"], ["Battery replacement labor", "one"]] }),
      f(2, "alarm", "Horn strobe did not operate", "Horn strobe by office restroom did not operate. Model not visible.", { location: "Office restroom", work_type: "needs_detail", question: "What make and model is the horn strobe by the office restroom?", scope: "Replace the horn strobe by the office restroom." }),
      f(2, "alarm", "Annunciator display dead", "Annunciator at front entry has dead display, does not show zone text.", { location: "Front entry", work_type: "site_visit", question: "Is the annunciator display failed, or is its wiring or power at fault?", scope: "Replace the front entry annunciator.", quote: "quoted", past: "Q-2288", reason: "Q-2288 quotes the front entry annunciator with the dead display." }),
    ],
  },
  {
    file: "magnolia-inn-quarterly.pdf",
    report: { building: "Magnolia Inn", address: "15 Bayberry Street, Savannah, GA 31401", state: "GA", contact: null, inspection_date: "2026-10-27", inspection_type: "Quarterly fire protection inspection", notes: null },
    findings: [
      f(1, "extinguisher", "Extinguishers past due for annual maintenance", "Three (3) 5 lb ABC extinguishers past due for annual maintenance: lobby, laundry, pool room.", { location: "Lobby, laundry, pool room", quantity: 3, quantity_quote: "Three (3) 5 lb ABC extinguishers", scope: "Perform annual maintenance on three 5 lb ABC extinguishers.", items: [["Extinguisher annual maintenance", "finding_quantity"]] }),
      f(1, "emergency_light", "Emergency light out", "1 emergency light out, stair B, level 2.", { location: "Stair B, level 2", quantity: 1, quantity_quote: "1 emergency light out", scope: "Replace the failed emergency light in stair B, level 2.", items: [["Emergency light replacement", "finding_quantity"]] }),
      f(2, "sprinkler", "FDC cap missing", "One 2-1/2 in. FDC cap missing at street side.", { location: "Street side", quantity: 1, quantity_quote: "One 2-1/2 in. FDC cap", scope: "Install the missing 2-1/2 in. FDC cap.", quote: "unclear", past: "Q-2261", reason: "Q-2261 covers exterior FDC repairs but doesn't say which.", items: [["FDC cap 2-1/2 in.", "finding_quantity"], ["Small parts installation labor", "one"]] }),
      f(2, "sprinkler", "FDC identification sign missing", "Sign missing.", { location: "FDC", scope: "Install the missing FDC identification sign.", quote: "unclear", past: "Q-2261", reason: "Q-2261 covers exterior FDC repairs but doesn't say which.", items: [["FDC identification sign", "one"]] }),
    ],
  },
];

export const samplePath = (file: string) => new URL(`../../samples/${file}`, import.meta.url);
export const samplePdf = (s: Sample) => readFile(samplePath(s.file));

/** Returns the hand-prepared answers in the same shape the AI returns them. */
export function preparedReader(sample: Sample): Reader {
  const usage = { input: 0, output: 0, model: "hand-prepared sample answers, not AI" };
  return {
    extract: async () => ({
      usage, data: { is_inspection_report: true, ...sample.report, findings: sample.findings.map(({ quote, past, reason, items, ...finding }) => finding) },
    }),
    match: async (input) => ({
      usage, data: { findings: sample.findings.map((x, i) => ({
        n: i + 1, quote_status: x.quote, reason: x.reason ?? null,
        // The log has one entry per sample building, so the only candidate is the right one.
        past_quote: x.past ? input.pastQuotes[0]?.id ?? null : null,
        price_items: x.items.flatMap(([name, quantity]) => { const item = input.priceItems.find((p) => p.name === name); return item ? [{ id: item.id, quantity }] : []; }),
      })) },
    }),
  };
}
