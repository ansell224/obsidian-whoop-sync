// End-to-end test of the built main.js against a mock Obsidian, a fake WHOOP server and a fake
// Obsidian Git. Run `npm run build` first (npm test does).

import { test } from "node:test";
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import type { Raw } from "../src/model";
import { nights } from "./fixtures";

// ---------- fake WHOOP ----------

const data = nights("2026-12-05", 70, { nap: true, workout: true }); // late Sept to 5 Dec
let validAccess = new Set<string>();
let validRefresh = new Set<string>();
let tokenCounter = 0;
const tokenCalls: string[] = [];
const apiCalls: string[] = [];

function issue() {
  tokenCounter++;
  const access = `access-${tokenCounter}`, refresh = `refresh-${tokenCounter}`;
  validAccess = new Set([access]); // WHOOP invalidates the previous access token on refresh
  validRefresh = new Set([refresh]);
  return { access_token: access, refresh_token: refresh, expires_in: 3599, scope: "offline read:recovery", token_type: "bearer" };
}

const collections: Record<string, Raw[]> = {
  "/developer/v2/cycle": data.cycles,
  "/developer/v2/recovery": data.recoveries,
  "/developer/v2/activity/sleep": data.sleeps,
  "/developer/v2/activity/workout": data.workouts,
};

function respond(status: number, json: unknown) {
  return { status, headers: { "Content-Type": "application/json" }, get json() { return json; }, text: JSON.stringify(json) };
}

async function fakeRequestUrl(req: { url: string; method?: string; body?: string; headers?: Record<string, string> }) {
  const url = new URL(req.url);
  if (url.pathname === "/oauth/oauth2/token") {
    const p = new URLSearchParams(req.body);
    tokenCalls.push(p.get("grant_type")!);
    if (p.get("client_secret") !== "s3cret") return respond(401, { error: "invalid_client" });
    if (p.get("grant_type") === "authorization_code") return p.get("code") === "good-code" ? respond(200, issue()) : respond(400, { error: "invalid_grant" });
    if (p.get("grant_type") === "refresh_token") return validRefresh.has(p.get("refresh_token")!) ? respond(200, issue()) : respond(400, { error: "invalid_grant" });
    return respond(400, { error: "unsupported_grant_type" });
  }
  apiCalls.push(url.pathname);
  const token = (req.headers?.Authorization ?? "").replace("Bearer ", "");
  if (!validAccess.has(token)) return respond(401, { message: "unauthorized" });
  if (url.pathname === "/developer/v2/user/measurement/body") return respond(200, { height_meter: 1.78, weight_kilogram: 70, max_heart_rate: 195 });
  const all = collections[url.pathname];
  if (!all) return respond(404, {});
  const start = Date.parse(url.searchParams.get("start")!), end = Date.parse(url.searchParams.get("end")!);
  const startOf = (r: Raw) => Date.parse(r.start ?? data.sleeps.find((s) => s.id === r.sleep_id)?.start);
  const inRange = all.filter((r) => startOf(r) >= start && startOf(r) < end).sort((a, b) => startOf(b) - startOf(a));
  const offset = Number(url.searchParams.get("nextToken") ?? 0);
  const limit = Number(url.searchParams.get("limit"));
  const page = inRange.slice(offset, offset + limit);
  return respond(200, { records: page, next_token: offset + limit < inRange.length ? String(offset + limit) : null });
}

// ---------- mock Obsidian ----------

const notices: string[] = [];
const opened: string[] = [];
const gitLog: string[] = [];

const chain = (): any =>
  new Proxy(function () {} as any, {
    get: (_t, prop) => (prop === "inputEl" ? {} : prop === "then" ? undefined : (...args: any[]) => {
      if (String(prop).startsWith("add") && typeof args[0] === "function") args[0](chain());
      return chain();
    }),
  });

class Plugin {
  settings: unknown;
  handlers: Record<string, (p: any) => void> = {};
  commands: any[] = [];
  stored: unknown = null;
  status = "";
  constructor(public app: any, public manifest: any) {}
  async loadData() { return this.stored; }
  async saveData(d: unknown) { this.stored = JSON.parse(JSON.stringify(d)); }
  addStatusBarItem() { const self = this; return { setText(t: string) { self.status = t; } }; }
  registerObsidianProtocolHandler(action: string, h: (p: any) => void) { this.handlers[action] = h; }
  addSettingTab() {}
  addCommand(c: any) { this.commands.push(c); }
}

const obsidianMock = {
  Plugin,
  PluginSettingTab: class { containerEl = { empty() {}, createEl() { return {}; } }; constructor(public app: any, public plugin: any) {} },
  Modal: class { contentEl = { empty() {}, createEl() { return {}; } }; constructor(public app: any) {} setTitle() {} open() {} close() {} },
  Setting: class { constructor() { return chain(); } },
  Notice: class { constructor(msg: string) { notices.push(msg); } },
  requestUrl: fakeRequestUrl,
  normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, ""),
};

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  return request === "obsidian" ? obsidianMock : origLoad.call(this, request, ...rest);
};
(globalThis as any).window = { setTimeout, clearTimeout, open: (u: string) => opened.push(u) };

function makeApp() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const secrets = new Map<string, string>();
  const local = new Map<string, unknown>();
  const queue = { tasks: Promise.resolve() as Promise<unknown>, addTask(task: () => Promise<unknown>, done?: (r: unknown) => void) {
    this.tasks = this.tasks.then(task).then((r) => done?.(r), () => {});
  } };
  const git = {
    promiseQueue: queue,
    async pullChangesFromRemote() { gitLog.push("pull"); },
    async commitAndSync() { gitLog.push("commit"); },
  };
  return {
    files,
    secrets,
    vault: { adapter: {
      exists: async (p: string) => files.has(p) || dirs.has(p),
      read: async (p: string) => files.get(p)!,
      write: async (p: string, t: string) => {
        const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
        if (parent && !dirs.has(parent)) throw new Error(`parent folder missing: ${parent}`);
        files.set(p, t);
      },
      mkdir: async (p: string) => {
        const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
        if (parent && !dirs.has(parent)) throw new Error(`mkdir isn't recursive here: ${p}`);
        dirs.add(p);
      },
    } },
    workspace: { onLayoutReady: (cb: () => void) => cb() },
    secretStorage: { getSecret: (k: string) => secrets.get(k) ?? null, setSecret: (k: string, v: string) => secrets.set(k, v), listSecrets: () => [...secrets.keys()] },
    loadLocalStorage: (k: string) => local.get(k) ?? null,
    saveLocalStorage: (k: string, v: unknown) => (v === null ? local.delete(k) : local.set(k, JSON.parse(JSON.stringify(v)))),
    plugins: { enabledPlugins: new Set(["obsidian-git"]), plugins: { "obsidian-git": git } },
  };
}

const require = createRequire(import.meta.url);
const PluginClass = require("../main.js").default;

async function until(fn: () => boolean, ms = 10_000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const FOLDER = "STEM/Science/Health/Personal data";

async function loadPlugin(app = makeApp(), stored: unknown = { clientId: "client-1", dataFolder: FOLDER }) {
  const plugin = new PluginClass(app, { id: "whoop-sync" });
  plugin.stored = stored;
  await plugin.onload();
  return { plugin, app };
}

// ---------- tests ----------

test("not signed in: startup does nothing and asks to sign in", async () => {
  apiCalls.length = 0;
  const { plugin } = await loadPlugin();
  assert.equal(plugin.status, "WHOOP: sign in");
  assert.equal(apiCalls.length, 0);
  plugin.onunload();
});

test("sign-in via obsidian:// link, then the first sync writes files and commits", async () => {
  const { plugin, app } = await loadPlugin();
  app.secrets.set("whoop-sync-client-secret", "s3cret");
  gitLog.length = 0;

  await plugin.signIn();
  const url = new URL(opened.at(-1)!);
  assert.equal(url.searchParams.get("redirect_uri"), "obsidian://whoop-sync");
  assert.equal(url.searchParams.get("state")!.length, 8);
  assert.ok(url.searchParams.get("scope")!.includes("offline"));

  // A link with the wrong state is ignored.
  plugin.handlers["whoop-sync"]({ action: "whoop-sync", code: "good-code", state: "WRONG123" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(app.secrets.get("whoop-sync-tokens") ?? "", "");

  plugin.handlers["whoop-sync"]({ action: "whoop-sync", code: "good-code", state: url.searchParams.get("state") });
  await until(() => plugin.status.startsWith("WHOOP: synced"));

  assert.ok(JSON.parse(app.secrets.get("whoop-sync-tokens")!).refresh_token);
  assert.deepEqual(gitLog, ["pull", "commit"]);
  const names = [...app.files.keys()].sort();
  assert.deepEqual(names, [`${FOLDER}/whoop-2026-11.json`, `${FOLDER}/whoop-2026-12.json`, `${FOLDER}/whoop-body.json`]);
  const dec = JSON.parse(app.files.get(`${FOLDER}/whoop-2026-12.json`)!);
  assert.deepEqual(dec.days.map((d: any) => d.date), ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  for (const t of app.files.values()) assert.equal(/access-|refresh-|s3cret/.test(t), false); // no secrets in vault files
  assert.equal(/access-|refresh-|s3cret/.test(JSON.stringify(plugin.stored)), false); // nor in data.json
  plugin.onunload();
});

test("an expired token is refreshed once and saved before use; unchanged data makes no commit", async () => {
  const { plugin, app } = await loadPlugin();
  app.secrets.set("whoop-sync-client-secret", "s3cret");
  await plugin.signIn();
  const state = new URL(opened.at(-1)!).searchParams.get("state");
  plugin.handlers["whoop-sync"]({ code: "good-code", state });
  await until(() => plugin.status.startsWith("WHOOP: synced"));

  const t = JSON.parse(app.secrets.get("whoop-sync-tokens")!);
  app.secrets.set("whoop-sync-tokens", JSON.stringify({ ...t, expires_at: Date.now() - 1 }));
  tokenCalls.length = 0;
  gitLog.length = 0;
  await plugin.syncNow("manual");
  assert.deepEqual(tokenCalls, ["refresh_token"]);
  const after = JSON.parse(app.secrets.get("whoop-sync-tokens")!);
  assert.notEqual(after.refresh_token, t.refresh_token);
  assert.deepEqual(gitLog, ["pull"]); // nothing changed, so no commit
  assert.ok(notices.at(-1)!.includes("already up to date"));

  // Two simultaneous refreshes share one request (a second would spend a dead token).
  tokenCalls.length = 0;
  const [a, b] = await Promise.all([plugin.auth.refresh(), plugin.auth.refresh()]);
  assert.equal(a.refresh_token, b.refresh_token);
  assert.deepEqual(tokenCalls, ["refresh_token"]);
  plugin.onunload();
});

test("a rejected refresh token signs the device out with a clear message", async () => {
  const { plugin, app } = await loadPlugin();
  app.secrets.set("whoop-sync-client-secret", "s3cret");
  app.secrets.set("whoop-sync-tokens", JSON.stringify({ access_token: "dead", refresh_token: "dead", expires_at: 0, scope: null }));
  await plugin.syncNow("manual");
  assert.equal(app.secrets.get("whoop-sync-tokens"), "");
  assert.equal(plugin.status, "WHOOP: sign in");
  assert.ok(notices.at(-1)!.includes("signed this device out"));
  plugin.onunload();
});

test("a wrong client secret doesn't sign the device out", async () => {
  const { plugin, app } = await loadPlugin();
  app.secrets.set("whoop-sync-client-secret", "wrong");
  const tokens = JSON.stringify({ access_token: "x", refresh_token: "y", expires_at: 0, scope: null });
  app.secrets.set("whoop-sync-tokens", tokens);
  await plugin.syncNow("manual");
  assert.equal(app.secrets.get("whoop-sync-tokens"), tokens);
  assert.ok(notices.at(-1)!.includes("client ID or secret"));
  plugin.onunload();
});

test("localhost sign-in works end to end", async () => {
  const { plugin, app } = await loadPlugin(makeApp(), { clientId: "client-1", dataFolder: FOLDER, redirect: "localhost", autoSync: false });
  app.secrets.set("whoop-sync-client-secret", "s3cret");
  await plugin.signIn();
  const url = new URL(opened.at(-1)!);
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:8765/callback");
  const res = await fetch(`http://127.0.0.1:8765/callback?code=good-code&state=${url.searchParams.get("state")}`);
  assert.equal(res.status, 200);
  await until(() => plugin.status.startsWith("WHOOP: synced"));
  assert.ok(app.files.size > 0);
  plugin.onunload();
});

test("backfill fetches older months and finishes; a quick reopen doesn't refetch", async () => {
  const { plugin, app } = await loadPlugin();
  app.secrets.set("whoop-sync-client-secret", "s3cret");
  await plugin.signIn();
  plugin.handlers["whoop-sync"]({ code: "good-code", state: new URL(opened.at(-1)!).searchParams.get("state") });
  await until(() => plugin.status.startsWith("WHOOP: synced"));

  gitLog.length = 0;
  await plugin.startBackfill("2026-10-01");
  assert.equal(plugin.loadLocal().backfill, null);
  for (const m of ["2026-10", "2026-11", "2026-12"]) assert.ok(app.files.has(`${FOLDER}/whoop-${m}.json`), m);
  assert.equal(JSON.parse(app.files.get(`${FOLDER}/whoop-2026-10.json`)!).days.length, 31);
  assert.equal(JSON.parse(app.files.get(`${FOLDER}/whoop-2026-11.json`)!).days.length, 30);
  assert.deepEqual(gitLog, ["pull", "commit"]);

  apiCalls.length = 0;
  await plugin.syncNow("startup"); // reopened within the cooldown
  assert.equal(apiCalls.length, 0);
  plugin.onunload();
});
