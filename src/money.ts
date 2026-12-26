/** All prices are whole cents and quantities are whole hundredths, so no total depends on floating point. */

export function parseMoney(input: string): number | null {
  const s = input.trim().replace(/^\$\s*/, "");
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(s)) return null;
  const [whole = "", frac = ""] = s.replaceAll(",", "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return cents <= 100_000_000 ? cents : null;
}

export function parseQty(input: string): number | null {
  const s = input.trim();
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return null;
  const [whole = "", frac = ""] = s.split(".");
  const x100 = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return x100 > 0 && x100 <= 10_000_000 ? x100 : null;
}

export function parseTaxRate(input: string): number | null {
  const s = input.trim().replace(/%$/, "").trim();
  if (!/^\d{1,2}(\.\d{1,3})?$/.test(s)) return null;
  const [whole = "", frac = ""] = s.split(".");
  const rate = Number(whole) * 1000 + Number(frac.padEnd(3, "0"));
  return rate <= 30_000 ? rate : null;
}

export const formatMoney = (cents: number) =>
  (cents < 0 ? "-$" : "$") + Math.floor(Math.abs(cents) / 100).toLocaleString("en-US") + "." + String(Math.abs(cents) % 100).padStart(2, "0");

export const formatQty = (x100: number) => String(x100 / 100);
export const formatTaxRate = (rate: number) => String(rate / 1000);

const divideRounded = (n: bigint, d: bigint) => Number((n + d / 2n) / d);

export const lineTotal = (qtyX100: number, unitPriceCents: number) =>
  divideRounded(BigInt(qtyX100) * BigInt(unitPriceCents), 100n);

export function quoteTotals(lines: { total_cents: number; taxable: boolean }[], taxRate: number) {
  const subtotal = lines.reduce((sum, l) => sum + l.total_cents, 0);
  const taxable = lines.reduce((sum, l) => sum + (l.taxable ? l.total_cents : 0), 0);
  const tax = divideRounded(BigInt(taxable) * BigInt(taxRate), 100_000n);
  return { subtotal, tax, total: subtotal + tax };
}
