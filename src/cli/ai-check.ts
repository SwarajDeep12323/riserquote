import { readFile } from "node:fs/promises";
import { classifyFailure, createReader, type Matching } from "../ai.ts";
import { config } from "../config.ts";
import { readPastQuotes, readPriceList } from "../csv.ts";
import { checkEvidence, samePlace, similarity } from "../text.ts";
import { readPdfPages } from "../pdf-text.ts";
import { samplePath, samplePdf, SAMPLES } from "./samples.ts";

// Reads the sample reports with the live AI and compares the result with the prepared answers. Costs nothing on a free Gemini key.
if (!config.ai.key) throw new Error("Set GEMINI_API_KEYS in .env first.");
// Paid prices of the default models, December 2026. gemini-3.8-flash doubles on January 1, 2027, so this is the later price.
const DOLLARS_PER_MILLION = config.ai.provider === "gemini" ? { input: 1.5, output: 7.5 } : { input: 4, output: 20 };
console.log(`Reading ${SAMPLES.length} made-up reports with ${config.ai.model}. This takes a few minutes.`);
const reader = createReader();
const prices = readPriceList(await readFile(samplePath("price-list.csv"), "utf8")).list.filter((p) => !p.every_quote);
const log = readPastQuotes(await readFile(samplePath("quote-log.csv"), "utf8"));
let expected = 0, found = 0, extra = 0, workType = 0, quantity = 0, priced = 0, quoted = 0, cost = 0, badEvidence = 0;

/** Free keys are often told to slow down, so wait and ask again a few times. */
async function patiently<T>(ask: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask();
    } catch (err) {
      const failure = classifyFailure(err, attempt);
      console.log(`  ${err instanceof Error ? err.message.split("\n")[0] : err}`);
      if (attempt === 4 || !failure.retry || failure.waitSeconds > 480) process.exit(1);
      console.log(`  Trying again in ${failure.waitSeconds} seconds.`);
      await new Promise((r) => setTimeout(r, failure.waitSeconds * 1000));
    }
  }
}

for (const sample of SAMPLES) {
  const pdf = await samplePdf(sample);
  const pages = await readPdfPages(pdf);
  const started = Date.now();
  const { data, usage } = await patiently(() => reader.extract(pdf));
  const past = log.filter((q) => samePlace(q, { building: data.building ?? "", address: data.address ?? "" }));
  const priceIds = prices.map((p, i) => ({ id: `P${i + 1}`, name: p.name, unit: p.unit }));
  const match = await patiently(() => reader.match({
    findings: data.findings.map((f, i) => ({ n: i + 1, title: f.title, scope: f.scope, location: f.location ?? "", quantity: f.quantity, evidence: f.evidence })),
    inspectionDate: data.inspection_date, pastQuotes: past.map((q, i) => ({ id: `Q${i + 1}`, date: q.quote_date, building: q.building, description: q.description })), priceItems: priceIds,
  }));
  const dollars = ((usage.input + match.usage.input) * DOLLARS_PER_MILLION.input + (usage.output + match.usage.output) * DOLLARS_PER_MILLION.output) / 1e6;
  cost += dollars;
  console.log(`\n${sample.file}: ${data.findings.length} findings, ${Math.round((Date.now() - started) / 1000)} s, $${dollars.toFixed(3)}`);
  const left = new Set(data.findings.keys());
  for (const want of sample.findings) {
    expected++;
    const best = [...left].map((i) => ({ i, score: data.findings[i]!.page === want.page ? similarity(data.findings[i]!.evidence, want.evidence) : 0 })).sort((a, b) => b.score - a.score)[0];
    if (!best || best.score < 0.5) { console.log(`  MISSED  ${want.title}`); continue; }
    left.delete(best.i);
    found++;
    const got = data.findings[best.i]!, m: Matching["findings"][number] | undefined = match.data.findings.find((x) => x.n === best.i + 1);
    const names = (m?.price_items ?? []).map((p) => priceIds.find((x) => x.id === p.id)?.name).sort().join(" + ");
    const checks = {
      "next step": got.work_type === want.work_type, quantity: got.quantity === want.quantity,
      "price entries": names === want.items.map(([n]) => n).sort().join(" + "), "quoted before": m?.quote_status === want.quote,
    };
    workType += +checks["next step"]; quantity += +checks.quantity; priced += +checks["price entries"]; quoted += +checks["quoted before"];
    if (checkEvidence(got.evidence, pages[got.page - 1]) !== "found") badEvidence++;
    const wrong = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    console.log(`  found   ${want.title}${wrong.length ? `  (differs: ${wrong.join(", ")}; got ${got.work_type}, qty ${got.quantity}, ${names || "no entry"}, ${m?.quote_status})` : ""}`);
  }
  extra += left.size;
  for (const i of left) console.log(`  EXTRA   page ${data.findings[i]!.page}: ${data.findings[i]!.title}`);
}
console.log(`\nFound ${found} of ${expected}, plus ${extra} extra. Of those found: next step ${workType}, quantity ${quantity}, price entries ${priced}, quoted before ${quoted}. Evidence not on its page: ${badEvidence}. At the default model's paid price: $${(cost / SAMPLES.length).toFixed(3)} a report.`);
if (found < expected) process.exitCode = 1;
