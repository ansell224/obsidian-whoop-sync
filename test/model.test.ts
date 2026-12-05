import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDays, cycleFallbackDate, isDate, localDate, toBody } from "../src/model";
import { merge, night, nights, shuffle } from "./fixtures";

test("keys each day by the local wake date, not the cycle start date", () => {
  const [day] = buildDays(night("2026-12-04", 1));
  assert.equal(day.date, "2026-12-04");
  assert.equal(localDate(day.cycle.start, day.cycle.timezone_offset), "2026-12-03");
});

test("uses each record's own timezone offset", () => {
  const [day] = buildDays(night("2026-07-10", 1, { offset: "-05:00" }));
  assert.equal(day.date, "2026-07-10");
  assert.equal(day.cycle.timezone_offset, "-05:00");
});

test("converts milliseconds to minutes and rounds values", () => {
  const [day] = buildDays(night("2026-12-04", 1));
  assert.equal(day.sleep?.in_bed_min, 480);
  assert.equal(day.sleep?.light_min, 210);
  assert.equal(day.sleep?.deep_min, 90);
  assert.equal(day.sleep?.rem_min, 121);
  assert.equal(day.sleep?.asleep_min, 421);
  assert.equal(day.sleep?.need_min?.recent_nap, -15);
  assert.equal(day.sleep?.efficiency_pct, 93.5);
  assert.equal(day.recovery?.hrv_ms, 58.2);
  assert.equal(day.recovery?.skin_temp_c, 33.91);
  assert.equal(day.cycle.strain, 10.12);
  assert.equal(day.cycle.steps, 8001);
});

test("puts naps and workouts inside the day whose cycle contains them", () => {
  const days = buildDays(nights("2026-12-05", 3, { nap: true, workout: true }));
  assert.equal(days.length, 3);
  for (const d of days) {
    assert.equal(d.naps.length, 1);
    assert.equal(d.workouts.length, 1);
    assert.equal(localDate(d.workouts[0].start, "+08:00"), d.date);
  }
  assert.deepEqual(days[0].workouts[0].zone_min, [0, 5, 15, 25, 12, 3]);
  assert.equal(days[0].workouts[0].distance_m, null);
});

test("drops workouts that fall outside every fetched cycle", () => {
  const data = night("2026-12-04", 1);
  const stray = { ...night("2026-12-10", 9, { workout: true }).workouts[0] };
  data.workouts.push(stray);
  assert.equal(buildDays(data)[0].workouts.length, 0);
});

test("an open cycle with no recovery yet still becomes a day", () => {
  const [day] = buildDays(night("2026-12-05", 1, { open: true, workout: true }));
  assert.equal(day.date, "2026-12-05");
  assert.equal(day.cycle.end, null);
  assert.equal(day.recovery, null);
  assert.equal(day.workouts.length, 1);
});

test("keeps unscored records, with null scores and their state", () => {
  const data = night("2026-12-04", 1);
  data.sleeps[0].score_state = "PENDING_SCORE";
  delete data.sleeps[0].score;
  data.recoveries[0].score_state = "UNSCORABLE";
  delete data.recoveries[0].score;
  const [day] = buildDays(data);
  assert.equal(day.sleep?.state, "PENDING_SCORE");
  assert.equal(day.sleep?.asleep_min, null);
  assert.equal(day.sleep?.need_min, null);
  assert.equal(day.recovery?.state, "UNSCORABLE");
  assert.equal(day.recovery?.score, null);
});

test("a cycle without a main sleep falls back to the next local date", () => {
  const data = night("2026-12-04", 1);
  data.sleeps = [];
  assert.equal(cycleFallbackDate(data.cycles[0]), "2026-12-04");
  assert.equal(buildDays(data)[0].date, "2026-12-04");
  assert.equal(buildDays(data)[0].sleep, null);
});

test("two cycles on one wake date: the one with a main sleep wins", () => {
  const a = night("2026-12-04", 1);
  const b = night("2026-12-04", 2);
  b.sleeps = [];
  b.cycles[0].start = new Date(Date.parse(a.cycles[0].start) + 3_600_000).toISOString();
  const days = buildDays(merge(a, b));
  assert.equal(days.length, 1);
  assert.equal(days[0].cycle.id, 1001);
});

test("the same records in any order give identical output", () => {
  const data = nights("2026-12-05", 10, { nap: true, workout: true });
  const shuffled = {
    cycles: shuffle(data.cycles, 3),
    sleeps: shuffle(data.sleeps, 5),
    recoveries: shuffle(data.recoveries, 11),
    workouts: shuffle(data.workouts, 13),
  };
  assert.equal(JSON.stringify(buildDays(shuffled)), JSON.stringify(buildDays(data)));
});

test("ignores malformed records instead of throwing", () => {
  const data = night("2026-12-04", 1);
  data.cycles.push(null as never, { id: 5 } as never);
  data.workouts.push("x" as never);
  assert.equal(buildDays(data).length, 1);
});

test("body measurements are rounded and the profile isn't involved", () => {
  assert.deepEqual(toBody({ height_meter: 1.7812, weight_kilogram: 70.456, max_heart_rate: 195.2 }), { height_m: 1.781, weight_kg: 70.5, max_hr: 195 });
});

test("isDate rejects impossible dates", () => {
  assert.equal(isDate("2026-02-29"), false);
  assert.equal(isDate("2028-02-29"), true);
  assert.equal(isDate("2026-1-05"), false);
});
