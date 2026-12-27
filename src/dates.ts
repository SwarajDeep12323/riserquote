export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const todayIn = (timeZone: string, now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);

export const showDate = (date: string | null) =>
  date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const month = (name: string) => String(MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1);

/** Accepts 2026-03-09, US-style 3/9/2026 or 3-9-26, Mar 9, 2026 and 9-Mar-26, with or without a time. Returns null for anything that is not a real date. */
export function parseDate(input: string): string | null {
  const s = input.trim().replace(/[ T]\d{1,2}:\d{2}.*$/, "");
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  const us = /^(\d{1,2})([-/])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s);
  const named = /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})$/i.exec(s), short = /^(\d{1,2})[- ]([a-z]{3,9})[- ](\d{4}|\d{2})$/i.exec(s);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : us ? [us[4], us[1], us[3]] : named ? [named[3], month(named[1]!), named[2]] : short ? [short[3], month(short[2]!), short[1]] : [];
  if (!y || !m || !d || (y.length === 4 && (y < "1900" || y > "2199"))) return null;
  const date = `${y.length === 2 ? `20${y}` : y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date) ? date : null;
}

export const FOLLOWUP_DAYS = [3, 7, 14] as const;

export function nextFollowup(sentOn: string, done: number[]): { day: number; due: string } | null {
  const day = FOLLOWUP_DAYS.find((d) => !done.includes(d));
  return day ? { day, due: addDays(sentOn, day) } : null;
}

const WATER_BASED = ["sprinkler", "standpipe", "fire_pump"];

/**
 * Florida rule 69A-46.041: the inspecting contractor notifies the local authority when repairs are not
 * contracted or confirmed within 90 days of inspection (noncritical), 30 days (critical), or when an
 * impairment is not corrected within 72 hours. Returned as calendar dates for a reminder, not legal advice.
 */
export function floridaDeadline(f: { state: string; system: string; severity: string; inspection_date: string | null }): string | null {
  if (f.state !== "FL" || !f.inspection_date || !WATER_BASED.includes(f.system)) return null;
  const days = { impairment: 3, critical: 30, noncritical: 90 }[f.severity];
  return days ? addDays(f.inspection_date, days) : null;
}
