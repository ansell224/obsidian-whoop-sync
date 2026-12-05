import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDays } from "../src/model";
import { mergeDays, monthEnd, monthsBetween, parseMonth, serializeMonth } from "../src/store";
import { nights } from "./fixtures";

const days = buildDays(nights("2026-12-05", 5));

test("serialisation sorts days and is stable", () => {
  const a = serializeMonth("2026-12", [...days].reverse());
  const b = serializeMonth("2026-12", days);
  assert.equal(a, b);
  assert.ok(a.endsWith("\n"));
  assert.deepEqual(Object.keys(JSON.parse(a)), ["schema", "month", "days"]);
});

test("a serialised month parses back to the same days", () => {
  assert.deepEqual(parseMonth(serializeMonth("2026-12", days)), days);
});

test("unreadable files, including git conflict markers, parse as null", () => {
  const text = serializeMonth("2026-12", days);
  assert.equal(parseMonth(`<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> origin/main\n`), null);
  assert.equal(parseMonth("{}"), null);
  assert.equal(parseMonth(""), null);
});

test("merging replaces the range and keeps days outside it", () => {
  const existing = days; // 12-01 … 12-05
  const incoming = [{ ...days[2], cycle: { ...days[2].cycle, strain: 1 } }]; // only 12-03, changed
  const merged = mergeDays(existing, incoming, "2026-12-02", "2026-12-04");
  assert.deepEqual(merged.map((d) => d.date), ["2026-12-01", "2026-12-03", "2026-12-05"]);
  assert.equal(merged[1].cycle.strain, 1);
});

test("month helpers handle year ends and leap years", () => {
  assert.deepEqual(monthsBetween("2025-11-20", "2026-02-03"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.equal(monthEnd("2028-02"), "2028-02-29");
  assert.equal(monthEnd("2026-12"), "2026-12-31");
});
