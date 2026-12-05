// Turns raw WHOOP v2 records into one record per wake date.
// Pure functions with no Obsidian imports, so they can be unit-tested.
//
// A WHOOP cycle starts when you fall asleep and runs until you next fall asleep. So the day you
// wake into is: the cycle that began the night before, that night's sleep, the recovery scored
// that morning, the strain and steps you build up during the day, and any naps and workouts in it.

export type Raw = Record<string, any>;

export interface RawData {
  cycles: Raw[];
  sleeps: Raw[];
  recoveries: Raw[];
  workouts: Raw[];
}

export interface CycleSummary {
  id: number | string | null;
  start: string | null;
  end: string | null;
  timezone_offset: string | null;
  state: string | null;
  strain: number | null;
  kilojoule: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  steps: number | null;
}

export interface RecoverySummary {
  state: string | null;
  score: number | null;
  hrv_ms: number | null;
  resting_hr: number | null;
  spo2_pct: number | null;
  skin_temp_c: number | null;
  calibrating: boolean | null;
}

export interface SleepNeed {
  baseline: number | null;
  sleep_debt: number | null;
  recent_strain: number | null;
  recent_nap: number | null;
}

export interface SleepSummary {
  id: number | string | null;
  start: string | null;
  end: string | null;
  state: string | null;
  in_bed_min: number | null;
  asleep_min: number | null;
  awake_min: number | null;
  light_min: number | null;
  deep_min: number | null; // WHOOP calls this slow-wave sleep
  rem_min: number | null;
  no_data_min: number | null;
  disturbances: number | null;
  sleep_cycles: number | null;
  performance_pct: number | null;
  efficiency_pct: number | null;
  consistency_pct: number | null;
  respiratory_rate: number | null;
  need_min: SleepNeed | null;
}

export interface NapSummary {
  id: number | string | null;
  start: string | null;
  end: string | null;
  state: string | null;
  in_bed_min: number | null;
  asleep_min: number | null;
}

export interface WorkoutSummary {
  id: number | string | null;
  sport: string | null;
  sport_id: number | null;
  start: string | null;
  end: string | null;
  state: string | null;
  strain: number | null;
  kilojoule: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  percent_recorded: number | null;
  distance_m: number | null;
  altitude_gain_m: number | null;
  zone_min: (number | null)[] | null; // zones 0 to 5
}

export interface DayRecord {
  date: string; // wake date, YYYY-MM-DD, in the record's own timezone
  cycle: CycleSummary;
  recovery: RecoverySummary | null;
  sleep: SleepSummary | null;
  naps: NapSummary[];
  workouts: WorkoutSummary[];
}

const DAY_MS = 86_400_000;

// ---------- dates ----------

export function offsetMinutes(offset: unknown): number {
  const m = typeof offset === "string" ? /^([+-])(\d{2}):?(\d{2})$/.exec(offset) : null;
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** A Date whose UTC fields read as the wall-clock time at that offset. */
function shifted(iso: unknown, offset: unknown): Date | null {
  if (typeof iso !== "string") return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t + offsetMinutes(offset) * 60_000);
}

export function localDate(iso: unknown, offset: unknown): string | null {
  const d = shifted(iso, offset);
  return d ? d.toISOString().slice(0, 10) : null;
}

export function isDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"))
    && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + "T00:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
}

/** Wake date for a cycle with no main sleep: cycles start in the evening, so an afternoon or later start belongs to the next day. */
export function cycleFallbackDate(cycle: Raw): string | null {
  const d = shifted(cycle?.start, cycle?.timezone_offset);
  if (!d) return null;
  const date = d.toISOString().slice(0, 10);
  return d.getUTCHours() >= 12 ? addDays(date, 1) : date;
}

// ---------- value helpers ----------

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: unknown, dp = 0): number | null => {
  const n = num(v);
  if (n === null) return null;
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};
const mins = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n / 60_000);
};
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const id = (v: unknown): number | string | null => (typeof v === "number" || (typeof v === "string" && v !== "") ? v : null);
const total = (...xs: (number | null)[]): number | null =>
  xs.some((x) => x === null) ? null : (xs as number[]).reduce((a, b) => a + b, 0);
const obj = (v: unknown): Raw => (v && typeof v === "object" ? (v as Raw) : {});

const startMs = (r: Raw): number => {
  const t = Date.parse(r?.start);
  return Number.isNaN(t) ? 0 : t;
};
const byStartThenId = (a: Raw, b: Raw): number => startMs(a) - startMs(b) || String(a?.id).localeCompare(String(b?.id));
const duration = (r: Raw): number => {
  const a = Date.parse(r?.start), b = Date.parse(r?.end);
  return Number.isNaN(a) || Number.isNaN(b) ? 0 : b - a;
};

// ---------- record converters (key order here is the key order in the files) ----------

function toCycle(c: Raw): CycleSummary {
  const s = obj(c.score);
  return {
    id: id(c.id),
    start: str(c.start),
    end: str(c.end),
    timezone_offset: str(c.timezone_offset),
    state: str(c.score_state),
    strain: round(s.strain, 2),
    kilojoule: round(s.kilojoule, 0),
    avg_hr: round(s.average_heart_rate, 0),
    max_hr: round(s.max_heart_rate, 0),
    steps: round(c.step_count ?? s.step_count, 0),
  };
}

function toRecovery(r: Raw): RecoverySummary {
  const s = obj(r.score);
  return {
    state: str(r.score_state),
    score: round(s.recovery_score, 0),
    hrv_ms: round(s.hrv_rmssd_milli, 1),
    resting_hr: round(s.resting_heart_rate, 0),
    spo2_pct: round(s.spo2_percentage, 1),
    skin_temp_c: round(s.skin_temp_celsius, 2),
    calibrating: typeof s.user_calibrating === "boolean" ? s.user_calibrating : null,
  };
}

function toSleep(r: Raw): SleepSummary {
  const s = obj(r.score);
  const st = obj(s.stage_summary);
  const need = s.sleep_needed && typeof s.sleep_needed === "object" ? (s.sleep_needed as Raw) : null;
  const light = mins(st.total_light_sleep_time_milli);
  const deep = mins(st.total_slow_wave_sleep_time_milli);
  const rem = mins(st.total_rem_sleep_time_milli);
  return {
    id: id(r.id),
    start: str(r.start),
    end: str(r.end),
    state: str(r.score_state),
    in_bed_min: mins(st.total_in_bed_time_milli),
    asleep_min: total(light, deep, rem),
    awake_min: mins(st.total_awake_time_milli),
    light_min: light,
    deep_min: deep,
    rem_min: rem,
    no_data_min: mins(st.total_no_data_time_milli),
    disturbances: round(st.disturbance_count, 0),
    sleep_cycles: round(st.sleep_cycle_count, 0),
    performance_pct: round(s.sleep_performance_percentage, 1),
    efficiency_pct: round(s.sleep_efficiency_percentage, 1),
    consistency_pct: round(s.sleep_consistency_percentage, 1),
    respiratory_rate: round(s.respiratory_rate, 1),
    need_min: need
      ? {
          baseline: mins(need.baseline_milli),
          sleep_debt: mins(need.need_from_sleep_debt_milli),
          recent_strain: mins(need.need_from_recent_strain_milli),
          recent_nap: mins(need.need_from_recent_nap_milli),
        }
      : null,
  };
}

function toNap(r: Raw): NapSummary {
  const st = obj(obj(r.score).stage_summary);
  return {
    id: id(r.id),
    start: str(r.start),
    end: str(r.end),
    state: str(r.score_state),
    in_bed_min: mins(st.total_in_bed_time_milli),
    asleep_min: total(
      mins(st.total_light_sleep_time_milli),
      mins(st.total_slow_wave_sleep_time_milli),
      mins(st.total_rem_sleep_time_milli),
    ),
  };
}

const ZONES = ["zero", "one", "two", "three", "four", "five"];

function toWorkout(w: Raw): WorkoutSummary {
  const s = obj(w.score);
  const z = s.zone_durations && typeof s.zone_durations === "object" ? (s.zone_durations as Raw) : null;
  return {
    id: id(w.id),
    sport: str(w.sport_name),
    sport_id: round(w.sport_id, 0),
    start: str(w.start),
    end: str(w.end),
    state: str(w.score_state),
    strain: round(s.strain, 2),
    kilojoule: round(s.kilojoule, 0),
    avg_hr: round(s.average_heart_rate, 0),
    max_hr: round(s.max_heart_rate, 0),
    percent_recorded: round(s.percent_recorded, 1),
    distance_m: round(s.distance_meter, 0),
    altitude_gain_m: round(s.altitude_gain_meter, 0),
    zone_min: z ? ZONES.map((k) => mins(z[`zone_${k}_milli`])) : null,
  };
}

// ---------- assembly ----------

/** One record per wake date, sorted by date. The same input always gives the same output. */
export function buildDays(raw: RawData): DayRecord[] {
  const valid = (r: Raw) => r && typeof r === "object";
  const cycles = raw.cycles.filter((c) => valid(c) && typeof c.start === "string").sort(byStartThenId);
  const sleeps = raw.sleeps.filter(valid);
  const recoveries = raw.recoveries.filter(valid);
  const workouts = raw.workouts.filter((w) => valid(w) && typeof w.start === "string").sort(byStartThenId);

  const byDate = new Map<string, { record: DayRecord; hasSleep: boolean }>();
  for (const c of cycles) {
    const own = sleeps.filter((s) => s.cycle_id === c.id);
    const main = own.filter((s) => s.nap !== true).sort((a, b) => duration(b) - duration(a) || byStartThenId(a, b))[0] ?? null;
    const naps = own.filter((s) => s.nap === true).sort(byStartThenId);
    const recs = recoveries.filter((r) => r.cycle_id === c.id);
    const recovery = recs.find((r) => main && r.sleep_id === main.id) ?? recs[0] ?? null;

    const date = (main && localDate(main.end, main.timezone_offset ?? c.timezone_offset)) || cycleFallbackDate(c);
    if (!date) continue;

    const from = startMs(c);
    const to = typeof c.end === "string" && !Number.isNaN(Date.parse(c.end)) ? Date.parse(c.end) : Infinity;
    const inCycle = workouts.filter((w) => startMs(w) >= from && startMs(w) < to);

    const record: DayRecord = {
      date,
      cycle: toCycle(c),
      recovery: recovery ? toRecovery(recovery) : null,
      sleep: main ? toSleep(main) : null,
      naps: naps.map(toNap),
      workouts: inCycle.map(toWorkout),
    };

    // Two cycles on one wake date is rare (travel, a night without sleep). Keep the one with a
    // main sleep; if both or neither have one, the later cycle wins because cycles are sorted.
    const prev = byDate.get(date);
    if (!prev || Number(Boolean(main)) >= Number(prev.hasSleep)) byDate.set(date, { record, hasSleep: Boolean(main) });
  }
  return [...byDate.values()].map((v) => v.record).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export interface BodySummary {
  height_m: number | null;
  weight_kg: number | null;
  max_hr: number | null;
}

export function toBody(b: Raw): BodySummary {
  return {
    height_m: round(b?.height_meter, 3),
    weight_kg: round(b?.weight_kilogram, 1),
    max_hr: round(b?.max_heart_rate, 0),
  };
}
