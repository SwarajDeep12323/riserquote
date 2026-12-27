import { readFile } from "node:fs/promises";
import { SYSTEM_ACTOR } from "./audit.ts";
import { preparedReader, samplePath, samplePdf, SAMPLES } from "./cli/samples.ts";
import { readPastQuotes, readPriceList } from "./csv.ts";
import { one, pool, withOrg } from "./db.ts";
import { importPastQuotes, importPrices } from "./prices.ts";
import { addReport, processNextReport } from "./reports.ts";

export const hasDemo = async () => !!(await one(pool, "SELECT 1 FROM orgs WHERE is_demo"));

/** Creates (or resets) the demo contractor with three made-up reports, either left in the queue for the AI or filled from prepared answers. */
export async function createDemo(findings: "live" | "prepared"): Promise<void> {
  await pool.query("DELETE FROM orgs WHERE is_demo");
  const org = await one<{ id: string }>(pool,
    `INSERT INTO orgs (name, address, phone, email, license_no, is_demo, plan, tax_rate, quote_terms) VALUES
     ('Sample Fire Protection Co.', E'200 Example Avenue\\nTampa, FL 33602', '(555) 010-0142', 'office@example.com', 'SAMPLE-0000', true, 'pilot', 7000,
      'Payment is due 30 days after the work is finished. Work outside this scope is quoted separately.') RETURNING id`);
  const orgId = org!.id;
  const { list: prices } = readPriceList(await readFile(samplePath("price-list.csv"), "utf8"));
  const quotes = readPastQuotes(await readFile(samplePath("quote-log.csv"), "utf8"));
  await withOrg(orgId, (db) => importPrices(db, orgId, SYSTEM_ACTOR, prices));
  await withOrg(orgId, (db) => importPastQuotes(db, orgId, SYSTEM_ACTOR, quotes));
  for (const sample of SAMPLES) {
    const id = await addReport(orgId, SYSTEM_ACTOR, sample.file, await samplePdf(sample));
    if (findings === "prepared") await processNextReport(preparedReader(sample), id);
  }
  console.log("Demo contractor ready: Sample Fire Protection Co.");
}
