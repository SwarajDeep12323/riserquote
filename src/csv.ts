import { parse } from "csv-parse/sync";
import { parseDate } from "./dates.ts";
import { parseMoney } from "./money.ts";

export class CsvProblem extends Error {
  constructor(public problems: string[]) {
    super(problems.join(" "));
  }
}

/** Excel saves "Text (Tab delimited)" and, on some computers, semicolons. */
function delimiterOf(text: string): string {
  const top = text.split(/\r?\n/, 15).join("\n");
  const [best] = [",", "\t", ";"].map((d) => [d, top.split(d).length] as const).sort((a, b) => b[1] - a[1]);
  return best![0];
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function readTable(text: string, columns: Record<string, string[]>, required: string[], maxRows: number): { line: number; cells: Record<string, string> }[] {
  let records: { record: string[]; info: { lines: number } }[];
  try {
    records = parse(text, { bom: true, info: true, relax_column_count: true, skip_empty_lines: true, skip_records_with_empty_values: true, trim: true, delimiter: delimiterOf(text) }) as never;
  } catch {
    throw new CsvProblem(["This file could not be read as CSV. In Excel, use File, Save As, and choose CSV."]);
  }
  const locate = (row: string[]) => {
    const header = row.map(key);
    return Object.fromEntries(Object.entries(columns).map(([name, aliases]) => {
      // The exact name wins over a look-alike, wherever it sits in the file.
      const exact = header.indexOf(key(name));
      return [name, exact >= 0 ? exact : header.findIndex((h) => aliases.map(key).includes(h))];
    }));
  };
  const lacks = (at: Record<string, number>) => required.filter((name) => at[name] === -1);
  // Spreadsheets often start with a company name or a date above the column names.
  const found = records.slice(0, 15).findIndex(({ record }) => !lacks(locate(record)).length);
  const header = records[Math.max(found, 0)]?.record ?? [];
  const index = locate(header), missing = lacks(index);
  if (missing.length) {
    const seen = header.filter(Boolean).slice(0, 8).join(", ").slice(0, 200);
    throw new CsvProblem([`Missing column: ${missing.join(", ")}. One row near the top must hold the column names.${seen && ` The first row has: ${seen}.`}`]);
  }
  records.splice(0, found + 1);
  if (!records.length) throw new CsvProblem(["The file has column names but no rows."]);
  if (records.length > maxRows) throw new CsvProblem([`The file has more than ${maxRows.toLocaleString("en-US")} rows. Keep only the rows you need.`]);
  return records.map(({ record, info }) => ({
    line: info.lines,
    cells: Object.fromEntries(Object.keys(columns).map((name) => [name, record[index[name]!] ?? ""])),
  }));
}

const yes = (s: string) => ["y", "yes", "true", "1", "x"].includes(s.toLowerCase());

export interface PriceRow { code: string; name: string; unit: string; unit_price_cents: number; taxable: boolean; every_quote: boolean }

export function readPriceList(text: string): { list: PriceRow[]; headings: number } {
  const problems: string[] = [];
  const list: PriceRow[] = [];
  let headings = 0;
  const table = readTable(text, {
    name: ["item", "description", "service", "item name", "product"],
    price: ["unit price", "sell price", "sales price", "selling price", "list price", "price each", "rate", "amount"],
    code: ["sku", "item code", "part number", "part no", "id"],
    unit: ["uom", "unit of measure", "per"],
    taxable: ["tax"],
    every_quote: ["every quote", "add to every quote"],
  }, ["name", "price"], 3000);
  const hasDetail = table.some(({ cells }) => cells.code || cells.unit);
  for (const { line, cells } of table) {
    const price = parseMoney(cells.price!);
    // "SPRINKLER PARTS" above a group of items is a heading. "Gauge" with nothing beside it may be an item whose price was forgotten.
    if (cells.name && !cells.price && !cells.code && !cells.unit && (hasDetail || cells.name === cells.name.toUpperCase())) headings++;
    else if (!cells.name) problems.push(`Line ${line}: the name is empty.`);
    else if (price === null) problems.push(`Line ${line}: "${cells.price}" is not a price (${cells.name}).`);
    else list.push({
      code: cells.code!, name: cells.name, unit: cells.unit || "each", unit_price_cents: price,
      taxable: yes(cells.taxable!), every_quote: yes(cells.every_quote!),
    });
  }
  if (problems.length) throw new CsvProblem(problems);
  if (!list.length) throw new CsvProblem(["None of the rows has a price."]);
  return { list, headings };
}

export interface PastQuoteRow { quote_ref: string; quote_date: string | null; building: string; address: string; description: string; amount_cents: number | null }

export function readPastQuotes(text: string): PastQuoteRow[] {
  const problems: string[] = [];
  const out: PastQuoteRow[] = [];
  const table = readTable(text, {
    description: ["scope", "work", "details", "job description", "summary"],
    quote: ["quote number", "quote no", "quote #", "proposal", "proposal number", "estimate", "estimate number", "number"],
    date: ["quote date", "created", "sent"],
    building: ["customer", "site", "location", "building name", "property", "job name"],
    address: ["site address", "street", "job address"],
    amount: ["total", "price", "value", "quote total"],
  }, ["description"], 20_000);
  for (const { line, cells } of table) {
    const date = cells.date ? parseDate(cells.date) : null;
    const noAmount = !cells.amount || /^\$?\s*-$/.test(cells.amount); // Excel shows zero as a dash
    const amount = noAmount ? null : parseMoney(cells.amount!);
    if (!cells.description && !cells.building && !cells.address) continue; // a total at the foot of the list
    if (!cells.description) problems.push(`Line ${line}: the description is empty.`);
    else if (!cells.building && !cells.address) problems.push(`Line ${line}: give a building or an address.`);
    else if (cells.date && !date) problems.push(`Line ${line}: "${cells.date}" is not a date. Use a date such as 3/9/2026.`);
    else if (!noAmount && amount === null) problems.push(`Line ${line}: "${cells.amount}" is not an amount.`);
    else out.push({
      quote_ref: cells.quote!, quote_date: date, building: cells.building!, address: cells.address!,
      description: cells.description, amount_cents: amount,
    });
  }
  if (problems.length) throw new CsvProblem(problems);
  return out;
}

/** Quotes every cell and defuses values a spreadsheet would run as a formula. */
export const toCsv = (table: (string | number)[][]) =>
  "\uFEFF" + table.map((row) => row.map((cell) => {
    const s = String(cell);
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
