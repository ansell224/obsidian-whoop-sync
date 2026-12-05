// Fetch a date range from WHOOP and merge it into the monthly files. No Obsidian imports:
// the plugin passes in file access and an API client, and the tests pass in fakes.

import { buildDays, isDate, toBody, type DayRecord, type Raw } from "./model";
import {
  BODY_FILE,
  mergeDays,
  monthEnd,
  monthFileName,
  monthOf,
  monthStart,
  monthsBetween,
  parseMonth,
  serializeBody,
  serializeMonth,
} from "./store";

export interface DataFiles {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
}

export interface Fetcher {
  collect(path: string, start: Date, end: Date): Promise<Raw[]>;
  get(path: string): Promise<Raw | null>;
}

export const PATHS = {
  cycles: "/v2/cycle",
  recovery: "/v2/recovery",
  sleep: "/v2/activity/sleep",
  workouts: "/v2/activity/workout",
  body: "/v2/user/measurement/body",
} as const;

// Fetch this many extra days on each side, so cycles that straddle the range come back whole
// (a wake date's cycle starts the evening before, and timezones shift dates by up to a day).
const PAD_DAYS = 3;
const DAY_MS = 86_400_000;

export interface SyncResult {
  from: string;
  to: string;
  days: number;
  changed: string[];
  rebuiltMonths: string[];
}

export async function syncRange(
  files: DataFiles,
  fetcher: Fetcher,
  folder: string,
  from: string,
  to: string,
  opts: { now: Date; includeBody?: boolean },
): Promise<SyncResult> {
  if (!isDate(from) || !isDate(to) || from > to) throw new Error(`Invalid date range ${from} to ${to}.`);
  const pathOf = (name: string) => (folder ? `${folder}/${name}` : name);

  // 1. Read the month files the range touches. A file that won't parse (often a git conflict)
  //    is rebuilt for the whole month rather than losing the days outside the range.
  const months = monthsBetween(from, to);
  const existing = new Map<string, { text: string | null; days: DayRecord[] }>();
  const rebuiltMonths: string[] = [];
  for (const month of months) {
    const text = await files.read(pathOf(monthFileName(month)));
    const days = text === null ? [] : parseMonth(text);
    if (days === null) rebuiltMonths.push(month);
    existing.set(month, { text, days: days ?? [] });
  }
  for (const month of rebuiltMonths) {
    if (monthStart(month) < from) from = monthStart(month);
    if (monthEnd(month) > to) to = monthEnd(month);
  }

  // 2. Fetch every collection for the padded window.
  const start = new Date(Date.parse(from + "T00:00:00Z") - PAD_DAYS * DAY_MS);
  const end = new Date(Math.min(opts.now.getTime(), Date.parse(to + "T00:00:00Z") + (PAD_DAYS + 1) * DAY_MS));
  let days: DayRecord[] = [];
  if (start < end) {
    const cycles = await fetcher.collect(PATHS.cycles, start, end);
    const recoveries = await fetcher.collect(PATHS.recovery, start, end);
    const sleeps = await fetcher.collect(PATHS.sleep, start, end);
    const workouts = await fetcher.collect(PATHS.workouts, start, end);
    days = buildDays({ cycles, recoveries, sleeps, workouts }).filter((d) => d.date >= from && d.date <= to);
  }

  // 3. Merge into each month and write only the files whose text changed.
  const changed: string[] = [];
  for (const month of months) {
    const prev = existing.get(month)!;
    const lo = from > monthStart(month) ? from : monthStart(month);
    const hi = to < monthEnd(month) ? to : monthEnd(month);
    const merged = mergeDays(prev.days, days.filter((d) => monthOf(d.date) === month), lo, hi);
    if (merged.length === 0 && prev.text === null) continue; // don't create empty files
    const text = serializeMonth(month, merged);
    if (text !== prev.text) {
      await files.write(pathOf(monthFileName(month)), text);
      changed.push(pathOf(monthFileName(month)));
    }
  }

  if (opts.includeBody) {
    const body = await fetcher.get(PATHS.body);
    if (body) {
      const path = pathOf(BODY_FILE);
      const text = serializeBody(toBody(body));
      if (text !== (await files.read(path))) {
        await files.write(path, text);
        changed.push(path);
      }
    }
  }

  return { from, to, days: days.length, changed, rebuiltMonths };
}
