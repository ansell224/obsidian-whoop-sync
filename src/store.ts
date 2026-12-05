// Monthly JSON files: naming, merging and deterministic serialisation. No Obsidian imports.
//
// Both machines write these files and git carries them between them, so the same data must
// always produce byte-identical text: days sorted by date, keys in a fixed order, no timestamps.

import { addDays, isDate, type BodySummary, type DayRecord } from "./model";

export const SCHEMA_VERSION = 1;
export const BODY_FILE = "whoop-body.json";

export const monthOf = (date: string): string => date.slice(0, 7);
export const monthFileName = (month: string): string => `whoop-${month}.json`;
export const monthStart = (month: string): string => `${month}-01`;

export function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export const monthEnd = (month: string): string => addDays(monthStart(nextMonth(month)), -1);

/** Every month touched by the inclusive date range, oldest first. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = monthOf(from); m <= monthOf(to); m = nextMonth(m)) out.push(m);
  return out;
}

const byDate = (a: DayRecord, b: DayRecord): number => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

export function serializeMonth(month: string, days: DayRecord[]): string {
  return JSON.stringify({ schema: SCHEMA_VERSION, month, days: [...days].sort(byDate) }, null, 2) + "\n";
}

/** The days in a month file, or null if the text can't be read (corrupt, or git conflict markers). */
export function parseMonth(text: string): DayRecord[] | null {
  try {
    const json = JSON.parse(text);
    if (!json || typeof json !== "object" || !Array.isArray(json.days)) return null;
    return json.days.filter((d: unknown) => d && typeof d === "object" && isDate((d as DayRecord).date));
  } catch {
    return null;
  }
}

/**
 * Inside [from, to] the fetched days replace what was there, so a record deleted in WHOOP
 * disappears here too. Days outside the range are kept as they are.
 */
export function mergeDays(existing: DayRecord[], incoming: DayRecord[], from: string, to: string): DayRecord[] {
  const kept = existing.filter((d) => d.date < from || d.date > to);
  const added = incoming.filter((d) => d.date >= from && d.date <= to);
  return [...kept, ...added].sort(byDate);
}

export function serializeBody(body: BodySummary): string {
  return JSON.stringify({ schema: SCHEMA_VERSION, ...body }, null, 2) + "\n";
}
