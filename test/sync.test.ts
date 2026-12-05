import { test } from "node:test";
import assert from "node:assert/strict";
import type { Raw, RawData } from "../src/model";
import { parseMonth } from "../src/store";
import { PATHS, syncRange, type DataFiles, type Fetcher } from "../src/sync";
import { nights } from "./fixtures";

const FOLDER = "Health/WHOOP";
const NOW = new Date("2026-12-05T12:00:00Z");

function memoryFiles(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const writes: string[] = [];
  const files: DataFiles = {
    read: async (p) => store.get(p) ?? null,
    write: async (p, t) => { store.set(p, t); writes.push(p); },
  };
  return { files, store, writes };
}

function fakeWhoop(data: RawData, body: Raw | null = { height_meter: 1.78, weight_kilogram: 70, max_heart_rate: 195 }) {
  const calls: { path: string; start: Date; end: Date }[] = [];
  const byPath: Record<string, Raw[]> = {
    [PATHS.cycles]: data.cycles,
    [PATHS.recovery]: data.recoveries,
    [PATHS.sleep]: data.sleeps,
    [PATHS.workouts]: data.workouts,
  };
  const fetcher: Fetcher = {
    async collect(path, start, end) {
      calls.push({ path, start, end });
      // Recoveries have no start of their own; WHOOP filters them by their sleep's start.
      const startOf = (r: Raw) => Date.parse(r.start ?? data.sleeps.find((s) => s.id === r.sleep_id)?.start);
      return (byPath[path] ?? []).filter((r) => startOf(r) >= start.getTime() && startOf(r) < end.getTime());
    },
    async get(path) {
      return path === PATHS.body ? body : null;
    },
  };
  return { fetcher, calls };
}

test("first sync writes the month and body files", async () => {
  const { files, store } = memoryFiles();
  const { fetcher } = fakeWhoop(nights("2026-12-05", 10));
  const r = await syncRange(files, fetcher, FOLDER, "2026-11-29", "2026-12-06", { now: NOW, includeBody: true });
  assert.deepEqual(r.changed, ["Health/WHOOP/whoop-2026-11.json", "Health/WHOOP/whoop-2026-12.json", "Health/WHOOP/whoop-body.json"]);
  assert.deepEqual(parseMonth(store.get("Health/WHOOP/whoop-2026-11.json")!)!.map((d) => d.date), ["2026-11-29", "2026-11-30"]);
  assert.equal(parseMonth(store.get("Health/WHOOP/whoop-2026-12.json")!)!.length, 5);
});

test("syncing the same data again changes nothing", async () => {
  const { files, writes } = memoryFiles();
  const { fetcher } = fakeWhoop(nights("2026-12-05", 10));
  await syncRange(files, fetcher, FOLDER, "2026-11-29", "2026-12-06", { now: NOW, includeBody: true });
  const before = writes.length;
  const r = await syncRange(files, fetcher, FOLDER, "2026-11-29", "2026-12-06", { now: NOW, includeBody: true });
  assert.deepEqual(r.changed, []);
  assert.equal(writes.length, before);
});

test("two machines syncing the same data write byte-identical files", async () => {
  const pc = memoryFiles();
  const mac = memoryFiles();
  const data = nights("2026-12-05", 20, { nap: true, workout: true });
  await syncRange(pc.files, fakeWhoop(data).fetcher, FOLDER, "2026-11-20", "2026-12-06", { now: NOW });
  await syncRange(mac.files, fakeWhoop(data).fetcher, FOLDER, "2026-11-28", "2026-12-06", { now: NOW });
  assert.equal(pc.store.get("Health/WHOOP/whoop-2026-12.json"), mac.store.get("Health/WHOOP/whoop-2026-12.json"));
});

test("days outside the range are kept; a day deleted in WHOOP inside it disappears", async () => {
  const { files, store } = memoryFiles();
  const data = nights("2026-12-05", 10);
  await syncRange(files, fakeWhoop(data).fetcher, FOLDER, "2026-11-26", "2026-12-06", { now: NOW });
  const without = { ...data, cycles: data.cycles.filter((c) => c.id !== 1009) }; // wake date 12-04
  await syncRange(files, fakeWhoop(without).fetcher, FOLDER, "2026-12-03", "2026-12-06", { now: NOW });
  const dates = parseMonth(store.get("Health/WHOOP/whoop-2026-12.json")!)!.map((d) => d.date);
  assert.deepEqual(dates, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-05"]);
});

test("fetches padded days so a range edge doesn't cut a cycle in half", async () => {
  const { files } = memoryFiles();
  const { fetcher, calls } = fakeWhoop(nights("2026-12-05", 10));
  await syncRange(files, fetcher, FOLDER, "2026-12-01", "2026-12-02", { now: NOW });
  assert.ok(calls.every((c) => c.start.getTime() <= Date.parse("2026-11-28T00:00:00Z")));
  assert.ok(calls.every((c) => c.end.getTime() >= Date.parse("2026-12-03T00:00:00Z")));
  assert.ok(calls.every((c) => c.end.getTime() <= NOW.getTime()));
});

test("a month file with git conflict markers is rebuilt for the whole month", async () => {
  const conflicted = "<<<<<<< HEAD\n{\n=======\n{}\n>>>>>>> origin/main\n";
  const { files, store } = memoryFiles({ "Health/WHOOP/whoop-2026-12.json": conflicted });
  const { fetcher } = fakeWhoop(nights("2026-12-05", 10));
  const r = await syncRange(files, fetcher, FOLDER, "2026-12-04", "2026-12-06", { now: NOW });
  assert.deepEqual(r.rebuiltMonths, ["2026-12"]);
  assert.equal(r.from, "2026-12-01");
  assert.equal(parseMonth(store.get("Health/WHOOP/whoop-2026-12.json")!)!.length, 5);
});

test("doesn't create empty month files", async () => {
  const { files, store } = memoryFiles();
  const { fetcher } = fakeWhoop({ cycles: [], sleeps: [], recoveries: [], workouts: [] });
  const r = await syncRange(files, fetcher, FOLDER, "2026-10-01", "2026-10-31", { now: NOW });
  assert.deepEqual(r.changed, []);
  assert.equal(store.size, 0);
});

test("rejects a backwards or malformed range", async () => {
  const { files } = memoryFiles();
  const { fetcher } = fakeWhoop(nights("2026-12-05", 1));
  await assert.rejects(syncRange(files, fetcher, FOLDER, "2026-12-05", "2026-12-01", { now: NOW }));
  await assert.rejects(syncRange(files, fetcher, FOLDER, "2026-12-5", "2026-12-06", { now: NOW }));
});
