#!/usr/bin/env node
// WHOOP API spike for obsidian-whoop-sync.
// Answers the questions the plugin design depends on before any plugin code is written:
//   1. Does sign-in work with the localhost redirect (the plugin's fallback)?
//   2. Do refresh tokens rotate, and does a refresh invalidate the old access token?
//   3. Can two devices hold separate sign-ins at the same time?
//   4. What does real data look like (score states, naps, cycle/sleep/recovery linkage, dates)?
//
// Needs Node 18 or later and no packages. Secrets live in spike/.env, tokens in spike/.tokens/,
// and raw data in spike/output/ — all three are gitignored. Run with no arguments for usage.

import http from "node:http";
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
const TOKEN_URL = "https://api.prod.whoop.com/oauth/oauth2/token";
const API = "https://api.prod.whoop.com/developer";
const PORT = 8765;
const REDIRECT = `http://localhost:${PORT}/callback`; // must match the app's Redirect #2 exactly
const SCOPES = ["offline", "read:recovery", "read:cycles", "read:sleep", "read:workout", "read:profile", "read:body_measurement"];
const PROBE_PATH = "/v2/user/profile/basic";

const COLLECTIONS = [
  ["cycles", "/v2/cycle"],
  ["recovery", "/v2/recovery"],
  ["sleep", "/v2/activity/sleep"],
  ["workouts", "/v2/activity/workout"],
];

// ---------- small helpers ----------

class SpikeError extends Error {}
const fail = (msg) => { throw new SpikeError(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function loadEnv() {
  const file = path.join(HERE, ".env");
  if (!existsSync(file)) fail(`Missing spike/.env. Copy spike/.env.example to spike/.env and fill in your client ID and secret.`);
  const env = {};
  for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  for (const k of ["WHOOP_CLIENT_ID", "WHOOP_CLIENT_SECRET"]) if (!env[k]) fail(`${k} is empty in spike/.env.`);
  return { id: env.WHOOP_CLIENT_ID, secret: env.WHOOP_CLIENT_SECRET };
}

function tokenFile(profile) {
  if (!/^[a-z0-9-]+$/i.test(profile)) fail(`Profile names use letters, digits and dashes only: "${profile}".`);
  return path.join(HERE, ".tokens", `${profile}.json`);
}

async function loadTokens(profile) {
  const file = tokenFile(profile);
  if (!existsSync(file)) fail(`No sign-in for profile "${profile}". Run: node spike/whoop-spike.mjs login --profile ${profile}`);
  return JSON.parse(await readFile(file, "utf8"));
}

async function saveTokens(profile, body) {
  const tokens = {
    access_token: body.access_token,
    refresh_token: body.refresh_token ?? null,
    expires_in: body.expires_in ?? null,
    scope: body.scope ?? null,
    token_type: body.token_type ?? null,
    obtained_at: Date.now(),
  };
  await mkdir(path.dirname(tokenFile(profile)), { recursive: true });
  await writeFile(tokenFile(profile), JSON.stringify(tokens, null, 2));
  return tokens;
}

async function postToken(params) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 200) }; }
  return { ok: res.ok, status: res.status, body };
}

const refreshRaw = (creds, refreshToken) =>
  postToken({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: creds.id, client_secret: creds.secret, scope: "offline" });

// Never prints tokens: only the error code and description.
const describe = (body) => [body?.error, body?.error_description, body?.raw].filter(Boolean).join(": ") || "no details";

async function probe(accessToken) {
  const res = await fetch(API + PROBE_PATH, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  await res.arrayBuffer();
  return res.status;
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch { /* the URL is printed too */ }
}

// ---------- sign-in ----------

function waitForCode(state) {
  return new Promise((resolve, reject) => {
    const servers = [];
    let settled = false, failures = 0;
    const done = (err, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const s of servers) { s.closeAllConnections?.(); s.close(() => {}); }
      err ? reject(err) : resolve(code);
    };
    const handler = (req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const error = u.searchParams.get("error");
      const code = u.searchParams.get("code");
      const stateOk = u.searchParams.get("state") === state;
      const ok = !error && code && stateOk;
      res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
      res.end(`<p style="font-family:sans-serif">${ok ? "Signed in. You can close this tab and go back to the terminal." : "Sign-in failed. See the terminal for details."}</p>`);
      if (error) done(new SpikeError(`WHOOP returned an error: ${error}${u.searchParams.get("error_description") ? " — " + u.searchParams.get("error_description") : ""}`));
      else if (!code) done(new SpikeError("The redirect arrived without a code."));
      else if (!stateOk) done(new SpikeError("The redirect's state didn't match this sign-in, so it was ignored."));
      else done(null, code);
    };
    // Browsers may resolve "localhost" to IPv4 or IPv6, so listen on both.
    for (const host of ["127.0.0.1", "::1"]) {
      const s = http.createServer(handler);
      s.on("error", () => { if (++failures === 2) done(new SpikeError(`Couldn't listen on port ${PORT}. Is another program using it?`)); });
      s.listen(PORT, host);
      servers.push(s);
    }
    const timer = setTimeout(
      () => done(new SpikeError(`No redirect arrived within 5 minutes. If WHOOP showed an error page, check that Redirect #2 is exactly ${REDIRECT}.`)),
      5 * 60_000,
    );
  });
}

async function login(profile) {
  const creds = await loadEnv();
  tokenFile(profile);
  const state = randomBytes(6).toString("base64url"); // exactly 8 characters, as WHOOP requires
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({ response_type: "code", client_id: creds.id, redirect_uri: REDIRECT, scope: SCOPES.join(" "), state }).toString();

  const code = waitForCode(state);
  console.log(`Opening WHOOP sign-in for profile "${profile}". If no browser opens, visit:\n\n${url}\n`);
  openBrowser(url.toString());

  const r = await postToken({ grant_type: "authorization_code", code: await code, redirect_uri: REDIRECT, client_id: creds.id, client_secret: creds.secret });
  if (!r.ok) fail(`The code exchange failed (HTTP ${r.status}): ${describe(r.body)}`);
  const t = await saveTokens(profile, r.body);

  console.log(`Signed in as profile "${profile}".`);
  console.log(`- Access token lifetime: ${t.expires_in ?? "not given"} seconds`);
  console.log(`- Refresh token: ${t.refresh_token ? "yes" : "NO — the offline scope wasn't granted, so the plugin couldn't stay signed in"}`);
  console.log(`- Granted scopes: ${t.scope ?? "not listed"}`);
  const missing = SCOPES.filter((s) => t.scope && !t.scope.split(/\s+/).includes(s));
  if (missing.length) console.log(`- Missing scopes: ${missing.join(", ")} — tick them in the WHOOP Developer Dashboard`);
  console.log(`- API check (${PROBE_PATH}): HTTP ${await probe(t.access_token)}`);
}

// ---------- token behaviour ----------

async function refreshCmd(profile) {
  const creds = await loadEnv();
  const before = await loadTokens(profile);
  if (!before.refresh_token) fail(`Profile "${profile}" has no refresh token. Sign in again with the offline scope.`);

  const r = await refreshRaw(creds, before.refresh_token);
  if (!r.ok) fail(`Refresh failed (HTTP ${r.status}): ${describe(r.body)}`);
  const after = await saveTokens(profile, r.body);

  console.log(`Refresh for profile "${profile}":`);
  console.log(`- Refresh succeeded: yes`);
  console.log(`- New refresh token issued (rotation): ${after.refresh_token && after.refresh_token !== before.refresh_token ? "yes" : "no"}`);
  console.log(`- Old access token after refresh: HTTP ${await probe(before.access_token)} (401 means refreshing invalidated it)`);
  console.log(`- New access token: HTTP ${await probe(after.access_token)}`);
}

async function reuseTest(profile) {
  const creds = await loadEnv();
  const before = await loadTokens(profile);
  if (!before.refresh_token) fail(`Profile "${profile}" has no refresh token.`);
  console.log(`Reuse test for "${profile}". This may sign the profile out; run login again afterwards if it does.\n`);

  const first = await refreshRaw(creds, before.refresh_token);
  if (!first.ok) fail(`The first refresh failed (HTTP ${first.status}): ${describe(first.body)}`);
  let current = await saveTokens(profile, first.body);

  const reuse = await refreshRaw(creds, before.refresh_token);
  console.log(`- Reusing the old refresh token: ${reuse.ok ? "ACCEPTED (tokens aren't single-use)" : `rejected, HTTP ${reuse.status} (${describe(reuse.body)})`}`);
  if (reuse.ok) { current = await saveTokens(profile, reuse.body); return; }

  console.log(`- New access token afterwards: HTTP ${await probe(current.access_token)}`);
  const next = await refreshRaw(creds, current.refresh_token);
  if (next.ok) await saveTokens(profile, next.body);
  console.log(`- New refresh token afterwards: ${next.ok ? "still works" : `REVOKED, HTTP ${next.status} (${describe(next.body)})`}`);
  console.log(next.ok
    ? `\nResult: a reused token is rejected, but the newest tokens survive.`
    : `\nResult: reusing an old token revoked the whole sign-in. The plugin must save each new token before doing anything else. Run login again for "${profile}".`);
}

async function twoDevice(a, b) {
  const creds = await loadEnv();
  if (a === b) fail("Pass two different profiles, e.g. --a pc --b mac.");
  const results = [];
  for (const profile of [a, b]) {
    const t = await loadTokens(profile);
    const r = await refreshRaw(creds, t.refresh_token);
    if (r.ok) {
      const saved = await saveTokens(profile, r.body);
      results.push({ profile, ok: true, api: await probe(saved.access_token) });
    } else {
      results.push({ profile, ok: false, detail: `HTTP ${r.status} (${describe(r.body)})` });
    }
  }
  console.log(`Two-device test (sign in to "${a}" first, then "${b}", then run this):`);
  for (const x of results) console.log(`- ${x.profile}: ${x.ok ? `refresh OK, API HTTP ${x.api}` : `refresh FAILED, ${x.detail}`}`);
  const [ra, rb] = results;
  console.log(
    ra.ok && rb.ok ? `\nResult: both sign-ins work side by side, so the PC and the Mac can each fetch.`
    : !ra.ok && rb.ok ? `\nResult: signing in to "${b}" revoked "${a}". Only one device can fetch; the other gets data through git.`
    : `\nResult: inconclusive. Sign in to both profiles again and rerun.`,
  );
}

// ---------- data fetch ----------

async function session(profile, creds) {
  let tokens = await loadTokens(profile);
  const stats = { calls: 0, refreshes: 0, retries429: 0, rate: null };
  const refresh = async () => {
    const r = await refreshRaw(creds, tokens.refresh_token);
    if (!r.ok) fail(`Refresh failed (HTTP ${r.status}): ${describe(r.body)}. Run login again.`);
    tokens = await saveTokens(profile, r.body);
    stats.refreshes++;
  };
  const expired = () => !tokens.expires_in || tokens.obtained_at + tokens.expires_in * 1000 - 60_000 < Date.now();

  async function get(pathname, query = {}) {
    if (expired()) await refresh();
    const url = new URL(API + pathname);
    for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(30_000) });
      stats.calls++;
      const limit = res.headers.get("x-ratelimit-limit");
      if (limit) stats.rate = { limit, remaining: res.headers.get("x-ratelimit-remaining") };
      if (res.status === 401 && attempt === 0) { await res.arrayBuffer(); await refresh(); continue; }
      if (res.status === 429 && attempt < 3) {
        await res.arrayBuffer();
        stats.retries429++;
        await sleep(Number(res.headers.get("retry-after")) * 1000 || 60_000);
        continue;
      }
      const text = await res.text();
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      return { status: res.status, body };
    }
  }

  async function collect(pathname, start, end) {
    const records = [];
    let next = null, pages = 0;
    do {
      const r = await get(pathname, { limit: 25, start: start.toISOString(), end: end.toISOString(), nextToken: next });
      if (r.status !== 200) return { status: r.status, records, pages };
      records.push(...(r.body?.records ?? []));
      next = r.body?.next_token || null;
      pages++;
    } while (next && pages < 500);
    return { status: 200, records, pages };
  }

  return { get, collect, stats };
}

async function fetchCmd(profile, days) {
  if (!Number.isInteger(days) || days < 1 || days > 3650) fail("--days must be a whole number from 1 to 3650.");
  const creds = await loadEnv();
  const s = await session(profile, creds);
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  console.log(`Fetching ${days} days for profile "${profile}"…`);

  const data = { profile: await s.get("/v2/user/profile/basic"), body: await s.get("/v2/user/measurement/body") };
  for (const [name, p] of COLLECTIONS) data[name] = await s.collect(p, start, end);

  const out = path.join(HERE, "output", profile);
  await mkdir(out, { recursive: true });
  for (const [k, v] of Object.entries(data)) await writeFile(path.join(out, `raw-${k}.json`), JSON.stringify(v, null, 2));
  const summary = summarize(data, days, s.stats);
  await writeFile(path.join(out, "summary.md"), summary);
  console.log("\n" + summary);
  console.log(`Raw data: spike/output/${profile}/raw-*.json (private; don't share). Summary: spike/output/${profile}/summary.md (safe to share).`);
}

// ---------- summary: structure only, no values ----------

function offsetMinutes(offset) {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offset || "");
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
function localDate(iso, offset) {
  if (!iso) return null;
  return new Date(Date.parse(iso) + offsetMinutes(offset) * 60_000).toISOString().slice(0, 10);
}
const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);

function keyPaths(value, prefix, out) {
  if (Array.isArray(value)) {
    if (!value.length) addPath(out, prefix + "[]", "empty");
    for (const v of value) keyPaths(v, prefix + "[]", out);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) keyPaths(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    addPath(out, prefix, value === null ? "null" : typeof value);
  }
}
function addPath(out, p, type) {
  if (!out.has(p)) out.set(p, new Set());
  out.get(p).add(type);
}
function countBy(items, fn) {
  const m = new Map();
  for (const x of items) { const k = String(fn(x)); m.set(k, (m.get(k) || 0) + 1); }
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, n]) => `${k}: ${n}`).join(", ") || "none";
}

export function summarize(d, days, stats) {
  const recs = (k) => d[k]?.records ?? [];
  const cycles = recs("cycles"), recovery = recs("recovery"), sleeps = recs("sleep"), workouts = recs("workouts");
  const main = sleeps.filter((s) => !s.nap), naps = sleeps.filter((s) => s.nap);
  const sleepIds = new Set(sleeps.map((s) => s.id));
  const cycleIds = new Set(cycles.map((c) => c.id));
  const recByCycle = new Set(recovery.map((r) => r.cycle_id));
  const cycleById = new Map(cycles.map((c) => [c.id, c]));

  const L = [];
  L.push("# WHOOP spike summary", "", "Structure only: field names, counts and checks. No health values, names or IDs.", "");
  L.push(`- Window: last ${days} days`);
  L.push(`- API calls: ${stats.calls} (token refreshes: ${stats.refreshes}, rate-limit retries: ${stats.retries429})`);
  L.push(`- Rate-limit headers: ${stats.rate ? `limit ${stats.rate.limit}, remaining ${stats.rate.remaining}` : "none seen"}`, "");

  L.push("## Endpoints", "", "| Data | HTTP | Records | Pages |", "|---|---|---|---|");
  for (const k of ["profile", "body"]) L.push(`| ${k} | ${d[k]?.status ?? "-"} | - | - |`);
  for (const [k] of COLLECTIONS) L.push(`| ${k} | ${d[k]?.status ?? "-"} | ${recs(k).length} | ${d[k]?.pages ?? "-"} |`);
  L.push("");

  L.push("## score_state", "");
  for (const [k] of COLLECTIONS) L.push(`- ${k}: ${countBy(recs(k), (x) => x.score_state)}`);
  L.push(`- recoveries with user_calibrating = true: ${recovery.filter((r) => r.score?.user_calibrating).length}`, "");

  L.push("## Sleep", "");
  L.push(`- main sleeps: ${main.length}, naps: ${naps.length}`);
  L.push(`- timezone offsets seen: ${countBy(sleeps, (s) => s.timezone_offset)}`);
  const perDate = new Map();
  for (const s of main) { const w = localDate(s.end, s.timezone_offset); perDate.set(w, (perDate.get(w) || 0) + 1); }
  L.push(`- distinct wake dates: ${perDate.size}`);
  L.push(`- wake dates with more than one main sleep: ${[...perDate.values()].filter((n) => n > 1).length}`, "");

  L.push("## Linkage", "");
  L.push(`- recoveries whose sleep_id matches a fetched sleep: ${recovery.filter((r) => sleepIds.has(r.sleep_id)).length} of ${recovery.length}`);
  L.push(`- recoveries whose cycle_id matches a fetched cycle: ${recovery.filter((r) => cycleIds.has(r.cycle_id)).length} of ${recovery.length}`);
  L.push(`- sleeps whose cycle_id matches a fetched cycle: ${sleeps.filter((s) => cycleIds.has(s.cycle_id)).length} of ${sleeps.length}`);
  L.push(`- cycles with no recovery: ${cycles.filter((c) => !recByCycle.has(c.id)).length} of ${cycles.length}`);
  L.push(`- open cycles (no end yet): ${cycles.filter((c) => !c.end).length}`);
  L.push(`- naps that share a cycle with a main sleep: ${naps.filter((n) => main.some((m) => m.cycle_id === n.cycle_id)).length} of ${naps.length}`, "");

  L.push("## Dating", "");
  const diffs = main
    .filter((s) => cycleById.has(s.cycle_id))
    .map((s) => { const c = cycleById.get(s.cycle_id); return dayDiff(localDate(c.start, c.timezone_offset), localDate(s.end, s.timezone_offset)); });
  L.push(`- cycle start date minus its main sleep's wake date (days): ${countBy(diffs, (x) => x)}`);
  const startHours = cycles.map((c) => new Date(Date.parse(c.start) + offsetMinutes(c.timezone_offset) * 60_000).getUTCHours());
  L.push(`- local hour cycles start at: ${countBy(startHours, (h) => String(h).padStart(2, "0"))}`, "");

  L.push("## Fields", "");
  const sources = { profile: d.profile?.body ? [d.profile.body] : [], body: d.body?.body ? [d.body.body] : [], cycles, recovery, sleep: sleeps, workouts };
  for (const [name, items] of Object.entries(sources)) {
    const paths = new Map();
    for (const x of items) keyPaths(x, "", paths);
    L.push(`### ${name}`, "");
    if (!paths.size) { L.push("- (no records)", ""); continue; }
    for (const [p, types] of [...paths].sort((a, b) => (a[0] < b[0] ? -1 : 1))) L.push(`- \`${p}\`: ${[...types].sort().join(" | ")}`);
    L.push("");
  }
  return L.join("\n");
}

// ---------- entry point ----------

const USAGE = `WHOOP spike — run from the repo folder:

  node spike/whoop-spike.mjs login       --profile pc        sign in (opens the browser)
  node spike/whoop-spike.mjs fetch       --profile pc [--days 30]
  node spike/whoop-spike.mjs refresh     --profile pc        check token rotation
  node spike/whoop-spike.mjs two-device  --a pc --b mac      check two sign-ins side by side
  node spike/whoop-spike.mjs reuse-test  --profile pc        check what reusing an old token does (may sign out)
  node spike/whoop-spike.mjs forget      --profile pc        delete this profile's saved tokens
`;

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : dflt;
  };
  if (!globalThis.fetch) fail("This script needs Node 18 or later. Check with: node -v");
  const profile = flag("profile", "pc");
  switch (args[0]) {
    case "login": return login(profile);
    case "fetch": return fetchCmd(profile, Number(flag("days", "30")));
    case "refresh": return refreshCmd(profile);
    case "two-device": return twoDevice(flag("a", "pc"), flag("b", "mac"));
    case "reuse-test": return reuseTest(profile);
    case "forget": await rm(tokenFile(profile), { force: true }); console.log(`Deleted saved tokens for "${profile}".`); return;
    default: console.log(USAGE);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(
    () => process.exit(0),
    (err) => {
      console.error(err instanceof SpikeError ? `\n${err.message}` : err);
      process.exit(1);
    },
  );
}
