// WHOOP Sync: fetches your own WHOOP data into monthly JSON files when Obsidian starts.
//
// Startup order: pull with Obsidian Git, fetch the last few days, write only files that changed,
// then commit-and-sync. Any unfinished history backfill on this device continues afterwards.

import { Notice, Plugin, normalizePath } from "obsidian";
import { AuthError, PROTOCOL_ACTION, WhoopAuth } from "./auth";
import { WhoopClient } from "./client";
import { gitCommitAndSync, gitPull } from "./git";
import { addDays, isDate } from "./model";
import { monthOf, monthStart } from "./store";
import { syncRange, type DataFiles } from "./sync";
import { BackfillModal, DEFAULT_SETTINGS, WhoopSettingTab, type WhoopSettings } from "./settings";

const LOCAL_KEY = "whoop-sync-state";
const RECENT_DAYS = 7;
const STARTUP_COOLDOWN_MS = 2 * 60_000;

/** Per-device progress, kept in this device's local storage so it never conflicts through git. */
export interface LocalState {
  lastSync: number | null;
  backfill: { from: string; nextTo: string } | null;
}

export default class WhoopSyncPlugin extends Plugin {
  declare settings: WhoopSettings;
  auth!: WhoopAuth;
  client!: WhoopClient;
  readonly recentDays = RECENT_DAYS;
  private busy = false;
  private stopRequested = false;
  private statusEl!: HTMLElement;

  override async onload(): Promise<void> {
    await this.loadSettings();
    this.auth = new WhoopAuth(this);
    this.client = new WhoopClient(this.auth);
    this.statusEl = this.addStatusBarItem();
    this.setStatus(this.auth.isSignedIn() ? "ready" : "sign in");

    this.registerObsidianProtocolHandler(PROTOCOL_ACTION, (params) => void this.auth.handleRedirect(params));
    this.addSettingTab(new WhoopSettingTab(this.app, this));

    this.addCommand({ id: "sync-now", name: "Sync now", callback: () => void this.syncNow("manual") });
    this.addCommand({ id: "sign-in", name: "Sign in to WHOOP", callback: () => void this.signIn() });
    this.addCommand({
      id: "sign-out",
      name: "Sign out of WHOOP on this device",
      callback: () => {
        this.auth.signOut();
        this.setStatus("sign in");
        new Notice("Signed out of WHOOP on this device.");
      },
    });
    this.addCommand({ id: "backfill", name: "Backfill history…", callback: () => new BackfillModal(this.app, this).open() });
    this.addCommand({ id: "stop-backfill", name: "Stop history backfill", callback: () => this.stopBackfill() });

    this.app.workspace.onLayoutReady(() => {
      if (this.settings.autoSync) void this.syncNow("startup");
    });
  }

  override onunload(): void {
    this.stopRequested = true;
    this.auth?.cancelSignIn();
  }

  // ---------- settings and local state ----------

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  loadLocal(): LocalState {
    const v = this.app.loadLocalStorage(LOCAL_KEY);
    const job = v?.backfill;
    return {
      lastSync: typeof v?.lastSync === "number" ? v.lastSync : null,
      backfill: job && isDate(job.from) && isDate(job.nextTo) ? { from: job.from, nextTo: job.nextTo } : null,
    };
  }

  private saveLocal(patch: Partial<LocalState>): void {
    this.app.saveLocalStorage(LOCAL_KEY, { ...this.loadLocal(), ...patch });
  }

  /** This machine's calendar date. */
  today(): string {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  }

  setStatus(text: string): void {
    this.statusEl?.setText(`WHOOP: ${text}`);
  }

  private folder(): string {
    return normalizePath(this.settings.dataFolder.trim() || DEFAULT_SETTINGS.dataFolder);
  }

  private files(): DataFiles {
    const adapter = this.app.vault.adapter;
    return {
      read: async (path) => ((await adapter.exists(path)) ? adapter.read(path) : null),
      write: async (path, text) => {
        // Create each missing folder level in turn, e.g. STEM/Science/Health/Personal data.
        const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
        let current = "";
        for (const part of dir ? dir.split("/") : []) {
          current = current ? `${current}/${part}` : part;
          if (!(await adapter.exists(current))) await adapter.mkdir(current);
        }
        await adapter.write(path, text);
      },
    };
  }

  // ---------- sign-in ----------

  async signIn(): Promise<void> {
    try {
      await this.auth.signIn();
    } catch (e) {
      this.report(e);
    }
  }

  onSignedIn(): void {
    this.setStatus("ready");
    void this.syncNow("sign-in");
  }

  // ---------- sync ----------

  async syncNow(reason: "startup" | "manual" | "sign-in"): Promise<void> {
    const loud = reason !== "startup";
    if (this.busy) {
      if (loud) new Notice("WHOOP sync is already running.");
      return;
    }
    if (!this.auth.isSignedIn()) {
      this.setStatus("sign in");
      if (loud) new Notice("Sign in to WHOOP first, from the plugin settings.");
      return;
    }
    const { lastSync } = this.loadLocal();
    const recentlySynced = lastSync !== null && Date.now() - lastSync < STARTUP_COOLDOWN_MS;
    if (reason === "startup" && recentlySynced) {
      void this.runBackfill(false);
      return;
    }

    this.busy = true;
    let pulled = false;
    try {
      this.setStatus("syncing…");
      if (this.settings.gitPull) pulled = await gitPull(this.app);
      const today = this.today();
      const result = await syncRange(this.files(), this.client, this.folder(), addDays(today, -(RECENT_DAYS - 1)), addDays(today, 1), {
        now: new Date(),
        includeBody: true,
      });
      this.saveLocal({ lastSync: Date.now() });
      if (result.rebuiltMonths.length) {
        new Notice(`WHOOP: rebuilt ${result.rebuiltMonths.join(", ")} because the file couldn't be read (often a git merge conflict).`);
      }
      if (result.changed.length && this.settings.gitCommit) await gitCommitAndSync(this.app);
      if (loud) new Notice(result.changed.length ? `WHOOP: synced, ${result.changed.length} file(s) updated.` : "WHOOP: already up to date.");
      this.setStatus(`synced ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
    } catch (e) {
      this.report(e);
    } finally {
      this.busy = false;
    }
    if (this.loadLocal().backfill) void this.runBackfill(!pulled && this.settings.gitPull);
  }

  async startBackfill(from: string): Promise<void> {
    if (!this.auth.isSignedIn()) {
      new Notice("Sign in to WHOOP first, from the plugin settings.");
      return;
    }
    this.saveLocal({ backfill: { from, nextTo: this.today() } });
    new Notice(`WHOOP: backfilling from ${from}. This runs in the background.`);
    await this.runBackfill(this.settings.gitPull);
  }

  stopBackfill(): void {
    const running = this.busy;
    this.stopRequested = true;
    this.saveLocal({ backfill: null });
    new Notice(running ? "WHOOP: stopping the backfill after the current month." : "WHOOP: backfill cancelled.");
  }

  private async runBackfill(pullFirst: boolean): Promise<void> {
    if (this.busy || !this.auth.isSignedIn() || !this.loadLocal().backfill) return;
    this.busy = true;
    this.stopRequested = false;
    let changed = 0;
    try {
      if (pullFirst) await gitPull(this.app);
      for (let job = this.loadLocal().backfill; job && job.nextTo >= job.from && !this.stopRequested; job = this.loadLocal().backfill) {
        const monthFirst = monthStart(monthOf(job.nextTo));
        const chunkFrom = job.from > monthFirst ? job.from : monthFirst;
        this.setStatus(`backfilling ${monthOf(job.nextTo)}…`);
        const result = await syncRange(this.files(), this.client, this.folder(), chunkFrom, job.nextTo, { now: new Date() });
        changed += result.changed.length;
        if (this.stopRequested) break;
        const nextTo = addDays(chunkFrom, -1);
        this.saveLocal({ backfill: nextTo >= job.from ? { from: job.from, nextTo } : null });
        if (nextTo < job.from) new Notice(`WHOOP: history backfilled from ${job.from}.`);
      }
      if (changed && this.settings.gitCommit) await gitCommitAndSync(this.app);
      this.setStatus("ready");
    } catch (e) {
      this.report(e); // the job stays saved and resumes next time
    } finally {
      this.busy = false;
    }
  }

  private report(e: unknown): void {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof AuthError) this.setStatus(this.auth.isSignedIn() ? "error" : "sign in");
    else this.setStatus("error");
    console.error("WHOOP Sync:", e);
    new Notice(`WHOOP Sync: ${message}`, 10_000);
  }
}
