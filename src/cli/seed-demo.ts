import { readFile } from "node:fs/promises";
import { SYSTEM_ACTOR } from "../audit.ts";
import { readPastQuotes, readPriceList } from "../csv.ts";
import { assertIsolationEnforced, migrate, one, pool, withOrg } from "../db.ts";
import { importPastQuotes, importPrices } from "../prices.ts";
import { addReport, processNextReport } from "../reports.ts";
import { preparedReader, samplePath, samplePdf, SAMPLES } from "./samples.ts";

// Creates (or resets) the demo contractor with three made-up reports.
await assertIsolationEnforced();
await migrate();
await pool.query("DELETE FROM orgs WHERE is_demo");
const org = await one<{ id: string }>(pool,
  `INSERT INTO orgs (name, address, phone, email, license_no, is_demo, plan, tax_rate, quote_terms) VALUES
   ('Sample Fire Protection Co.', E'200 Example Avenue\\nTampa, FL 33602', '(555) 010-0142', 'office@example.com', 'SAMPLE-0000', true, 'pilot', 7000,
    'Payment is due 30 days after the work is finished. Work outside this scope is quoted separately.') RETURNING id`);
await withOrg(org!.id, async (db) => importPrices(db, org!.id, SYSTEM_ACTOR, readPriceList(await readFile(samplePath("price-list.csv"), "utf8"))));
await withOrg(org!.id, async (db) => importPastQuotes(db, org!.id, SYSTEM_ACTOR, readPastQuotes(await readFile(samplePath("quote-log.csv"), "utf8"))));
for (const sample of SAMPLES) {
  const id = await addReport(org!.id, SYSTEM_ACTOR, sample.file, await samplePdf(sample));
  await processNextReport(preparedReader(sample), id);
}
console.log("Demo contractor ready: Sample Fire Protection Co.");
await pool.end();
