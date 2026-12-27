import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvProblem, readPastQuotes, readPriceList, toCsv } from "../src/csv.ts";
import { floridaDeadline, nextFollowup, parseDate, todayIn } from "../src/dates.ts";
import { formatMoney, lineTotal, parseMoney, parseQty, parseTaxRate, quoteTotals } from "../src/money.ts";
import { RateLimiter, Slots } from "../src/security.ts";
import { checkEvidence, quantityOnPage, samePlace, statesQuantity } from "../src/text.ts";

test("money is parsed strictly and totalled in whole cents", () => {
  assert.equal(parseMoney("$1,234.5"), 123450);
  assert.equal(parseMoney("48.50"), 4850);
  for (const bad of ["", "-5", "1,23", "12.345", "abc", "1e5", "99999999"]) assert.equal(parseMoney(bad), null, bad);
  assert.equal(parseQty("1.5"), 150);
  for (const bad of ["0", "-1", "1.234", ""]) assert.equal(parseQty(bad), null, bad);
  assert.equal(parseTaxRate("8.875%"), 8875);
  assert.equal(parseTaxRate("31"), null);
  assert.equal(lineTotal(150, 333), 500); // 4.995 rounds up
  assert.deepEqual(quoteTotals([{ total_cents: 7600, taxable: true }, { total_cents: 11000, taxable: false }], 8875), { subtotal: 18600, tax: 675, total: 19275 });
  assert.equal(formatMoney(123456789), "$1,234,567.89");
});

test("dates", () => {
  assert.equal(parseDate("3/9/26"), "2026-03-09");
  for (const s of ["2026/03/09", "3-9-2026", "Mar 9, 2026", "9-Mar-26", "3/9/2026 0:00", "2026-03-09T00:00:00Z"]) assert.equal(parseDate(s), "2026-03-09", s);
  for (const s of ["2026-02-30", "0000-01-01", "13/9/2026", "Foo 9, 2026", "soon"]) assert.equal(parseDate(s), null, s);
  assert.equal(todayIn("America/New_York", new Date("2026-12-27T03:00:00Z")), "2026-12-26");
  assert.deepEqual(nextFollowup("2026-12-26", [3]), { day: 7, due: "2027-01-02" });
  assert.equal(nextFollowup("2026-12-26", [3, 7, 14]), null);
});

test("Florida deadlines apply only to water-based systems with a stated severity", () => {
  const base = { state: "FL", system: "sprinkler", severity: "noncritical", inspection_date: "2026-11-18" };
  assert.equal(floridaDeadline(base), "2027-02-16");
  assert.equal(floridaDeadline({ ...base, severity: "critical" }), "2026-12-18");
  assert.equal(floridaDeadline({ ...base, severity: "impairment" }), "2026-11-21");
  assert.equal(floridaDeadline({ ...base, state: "GA" }), null);
  assert.equal(floridaDeadline({ ...base, system: "alarm" }), null);
  assert.equal(floridaDeadline({ ...base, severity: "not_stated" }), null);
});

test("quoted evidence must really be on the page", () => {
  const page = "Batteries passed load test? No\n(2) 12V 7Ah batteries dated\n2019 failed load test. Replace.";
  assert.equal(checkEvidence("(2) 12V 7Ah batteries dated 2019 failed", page), "found");
  assert.equal(checkEvidence("(4) 12V 7Ah batteries dated 2019 failed", page), "not_found");
  assert.equal(checkEvidence("anything", ""), "no_text");
  assert.ok(statesQuantity("Three (3) extinguishers", 3));
  assert.ok(statesQuantity("two gauges", 2));
  assert.ok(!statesQuantity("12V 7Ah batteries", 2));
  assert.ok(!statesQuantity("several heads", 7));
});

test("a quantity counts only when the report states it, however briefly it is quoted", () => {
  const page = "Batteries passed load test? No (2) 12V 7Ah batteries dated 2019 failed load test. 1 emergency light out, stair B. One 2-1/2 in. FDC cap missing. Visited 3/2/2026.";
  const stated = (quantity: number, quantity_quote: string, evidence: string) => quantityOnPage({ quantity, quantity_quote, evidence }, page);
  const batteries = "(2) 12V 7Ah batteries dated 2019 failed load test.";
  assert.ok(stated(2, "(2)", batteries));
  assert.ok(stated(2, "2", batteries));
  assert.ok(stated(2, "(2) 12V 7Ah batteries", batteries));
  assert.ok(stated(1, "1", "1 emergency light out"));
  assert.ok(stated(1, "One", "One 2-1/2 in. FDC cap missing"));
  assert.ok(!stated(12, "12", batteries), "a voltage");
  assert.ok(!stated(2, "2", "One 2-1/2 in. FDC cap missing"), "a pipe size");
  assert.ok(!stated(2, "2", "Visited 3/2/2026."), "a date");
  assert.ok(!stated(3, "3", batteries), "not in the evidence");
  assert.ok(!stated(4, "(4)", "(4) batteries failed"), "evidence that isn't on the page");
  assert.ok(!stated(2, "two", batteries), "words the report doesn't use");
});

test("buildings match across different spellings of an address", () => {
  const a = { building: "Cedar Mill Self Storage", address: "88 Cedar Mill Road, Ocala, FL" };
  assert.ok(samePlace(a, { building: "CMSS", address: "88 Cedar Mill Rd Ocala FL" }));
  assert.ok(samePlace(a, { building: "Cedar Mill Storage", address: "" }));
  assert.ok(!samePlace(a, { building: "Cedar Mill Self Storage", address: "90 Cedar Mill Road" }));
  assert.ok(!samePlace({ building: "", address: "" }, { building: "", address: "" }));
  assert.ok(samePlace({ building: "", address: "100 North Main Street" }, { building: "", address: "100 N. Main St." }));
});

test("CSV imports accept common headings and report every bad line", () => {
  assert.deepEqual(readPriceList('\uFEFFItem Name,Unit Price,UOM\n"Battery, 12V","$1,048.50",ea\n').list[0],
    { code: "", name: "Battery, 12V", unit: "ea", unit_price_cents: 104850, taxable: false, every_quote: false });
  assert.throws(() => readPriceList("name,price\nA,free\nB,1\nGauge,\n"), (e) => e instanceof CsvProblem && e.problems.length === 2 && e.problems[0]!.startsWith("Line 2"));
  assert.equal(readPriceList("name,rate,price\nA,10,25\n").list[0]!.unit_price_cents, 2500, "the exact column name wins");
  assert.throws(() => readPriceList("name,cost\nA,10\n"), /Missing column: price/);
  assert.throws(() => readPriceList("foo,bar\n1,2"), /Missing column: name, price/);
  assert.equal(readPastQuotes("Quote #,Date,Customer,Scope,Total\nQ1,3/9/2026,Inn,Fix,310\n")[0]!.amount_cents, 31000);
  assert.match(toCsv([["=1+1", 'say "hi"']]), /"'=1\+1","say ""hi"""/);
});

test("price lists and quote logs saved straight from Excel are understood", () => {
  const messy = "ABC Fire Protection;;;\nPrices as of 1/1/2026;;;\nPart No;Description;List Price;UOM\n;SPRINKLER PARTS;;\nG1;Gauge;45,00;ea\n".replace("45,00", "45.00");
  const { list, headings } = readPriceList(messy);
  assert.deepEqual([list.length, headings, list[0]!.code, list[0]!.unit_price_cents], [1, 1, "G1", 4500]);
  assert.equal(readPriceList("Item\tRate\nGauge\t45\n").list.length, 1);
  assert.throws(() => readPriceList("ONLY\nHEADINGS\n"), CsvProblem);
  const log = readPastQuotes("Quote log\nDate,Customer,Scope,Total\n\"Mar 9, 2026\",Inn,Fix,$ -\n,,,310\n");
  assert.deepEqual(log.map((q) => [q.quote_date, q.amount_cents]), [["2026-03-09", null]]);
});

test("a rush of work is queued, then refused politely", async () => {
  const slots = new Slots(1, 2), order: number[] = [];
  const work = [1, 2, 3, 4].map((n) => slots.run(async () => { await new Promise((r) => setTimeout(r, 5)); order.push(n); if (n === 1) throw new Error("one failed"); }));
  const results = await Promise.allSettled(work);
  assert.deepEqual([order, results.map((r) => r.status)], [[1, 2, 3], ["rejected", "fulfilled", "fulfilled", "rejected"]]);
  assert.match(String((results[3] as PromiseRejectedResult).reason), /very busy/);
  assert.equal(await slots.run(async () => "free again"), "free again");
});

test("rate limiter blocks after the limit and recovers", () => {
  const limiter = new RateLimiter(2, 1000);
  assert.deepEqual([limiter.allow("a", 0), limiter.allow("a", 1), limiter.allow("a", 2), limiter.allow("b", 2), limiter.allow("a", 1001)], [true, true, false, true, true]);
});
