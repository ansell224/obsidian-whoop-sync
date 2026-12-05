// Synthetic WHOOP v2 records shaped like a real account (see spike/FINDINGS.md). No real data.

import { addDays, type Raw, type RawData } from "../src/model";

const H = 3_600_000;
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** One night and day for a wake date, in a fixed offset: sleep 22:30–06:30 local, nap 14:00, workout 18:00. */
export function night(wake: string, n: number, opts: { offset?: string; nap?: boolean; workout?: boolean; open?: boolean } = {}): RawData {
  const offset = opts.offset ?? "+08:00";
  const sign = offset.startsWith("-") ? -1 : 1;
  const offMs = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) * MIN;
  const localMidnightUtc = Date.parse(wake + "T00:00:00Z") - offMs;

  const sleepStart = localMidnightUtc - 1.5 * H; // 22:30 the evening before
  const sleepEnd = localMidnightUtc + 6.5 * H; // 06:30 on the wake date
  const cycleEnd = localMidnightUtc + 22.5 * H; // next night's sleep onset

  const cycle: Raw = {
    id: 1000 + n,
    user_id: 1,
    created_at: iso(sleepStart),
    updated_at: iso(sleepEnd),
    start: iso(sleepStart),
    end: opts.open ? null : iso(cycleEnd),
    timezone_offset: offset,
    score_state: "SCORED",
    score: { strain: 10.123456, kilojoule: 9000.4, average_heart_rate: 64.2, max_heart_rate: 170.6 },
    step_count: 8000 + n,
  };
  const sleep: Raw = {
    id: `sleep-${n}`,
    cycle_id: cycle.id,
    v1_id: null,
    user_id: 1,
    start: iso(sleepStart),
    end: iso(sleepEnd),
    timezone_offset: offset,
    nap: false,
    score_state: "SCORED",
    score: {
      stage_summary: {
        total_in_bed_time_milli: 8 * H,
        total_awake_time_milli: 30 * MIN,
        total_no_data_time_milli: 0,
        total_light_sleep_time_milli: 3.5 * H,
        total_slow_wave_sleep_time_milli: 1.5 * H + 29_000,
        total_rem_sleep_time_milli: 2 * H + 31_000,
        sleep_cycle_count: 5,
        disturbance_count: 9,
      },
      sleep_needed: {
        baseline_milli: 7.5 * H,
        need_from_sleep_debt_milli: 20 * MIN,
        need_from_recent_strain_milli: 10 * MIN,
        need_from_recent_nap_milli: -15 * MIN,
      },
      respiratory_rate: 15.23,
      sleep_performance_percentage: 88,
      sleep_consistency_percentage: 74,
      sleep_efficiency_percentage: 93.456,
    },
  };
  const recovery: Raw = {
    cycle_id: cycle.id,
    sleep_id: sleep.id,
    user_id: 1,
    score_state: "SCORED",
    score: { user_calibrating: false, recovery_score: 71, resting_heart_rate: 52, hrv_rmssd_milli: 58.234, spo2_percentage: 96.44, skin_temp_celsius: 33.912 },
  };
  const out: RawData = { cycles: [cycle], sleeps: [sleep], recoveries: opts.open ? [] : [recovery], workouts: [] };
  if (opts.nap) {
    out.sleeps.push({
      id: `nap-${n}`,
      cycle_id: cycle.id,
      start: iso(localMidnightUtc + 14 * H),
      end: iso(localMidnightUtc + 14.5 * H),
      timezone_offset: offset,
      nap: true,
      score_state: "SCORED",
      score: { stage_summary: { total_in_bed_time_milli: 30 * MIN, total_light_sleep_time_milli: 15 * MIN, total_slow_wave_sleep_time_milli: 5 * MIN, total_rem_sleep_time_milli: 5 * MIN } },
    });
  }
  if (opts.workout) {
    out.workouts.push({
      id: `workout-${n}`,
      v1_id: null,
      start: iso(localMidnightUtc + 18 * H),
      end: iso(localMidnightUtc + 19 * H),
      timezone_offset: offset,
      sport_name: "running",
      sport_id: 0,
      score_state: "SCORED",
      score: {
        strain: 11.98765,
        average_heart_rate: 150,
        max_heart_rate: 178,
        kilojoule: 2100.2,
        percent_recorded: 100,
        distance_meter: null,
        altitude_gain_meter: null,
        altitude_change_meter: null,
        zone_durations: { zone_zero_milli: 0, zone_one_milli: 5 * MIN, zone_two_milli: 15 * MIN, zone_three_milli: 25 * MIN, zone_four_milli: 12 * MIN, zone_five_milli: 3 * MIN },
      },
    });
  }
  return out;
}

export function merge(...parts: RawData[]): RawData {
  return {
    cycles: parts.flatMap((p) => p.cycles),
    sleeps: parts.flatMap((p) => p.sleeps),
    recoveries: parts.flatMap((p) => p.recoveries),
    workouts: parts.flatMap((p) => p.workouts),
  };
}

/** Consecutive nights ending on `lastWake`, oldest first. */
export function nights(lastWake: string, count: number, opts: Parameters<typeof night>[2] = {}): RawData {
  const parts: RawData[] = [];
  for (let i = count - 1; i >= 0; i--) parts.push(night(addDays(lastWake, -i), count - i, opts));
  return merge(...parts);
}

export function shuffle<T>(xs: T[], seed = 7): T[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
