// Runs Obsidian Git's pull and commit-and-sync through its own task queue, and waits for them.
// Uses Obsidian Git's internals (tested against v2.39), so every call degrades to "skipped"
// if the plugin is missing, disabled or has changed shape.

import type { App } from "obsidian";

const PULL_TIMEOUT_MS = 2 * 60_000;
const COMMIT_TIMEOUT_MS = 3 * 60_000;

interface GitPlugin {
  promiseQueue?: { addTask(task: () => Promise<unknown>, onFinished?: (result: unknown) => void): void };
  pullChangesFromRemote?: () => Promise<unknown>;
  commitAndSync?: (opts: { fromAutoBackup: boolean }) => Promise<unknown>;
}

function gitPlugin(app: App): GitPlugin | null {
  const plugins = (app as unknown as { plugins?: { enabledPlugins?: Set<string>; plugins?: Record<string, unknown> } }).plugins;
  if (!plugins?.enabledPlugins?.has("obsidian-git")) return null;
  const p = plugins.plugins?.["obsidian-git"] as GitPlugin | undefined;
  return p?.promiseQueue?.addTask ? p : null;
}

export const gitAvailable = (app: App): boolean => gitPlugin(app) !== null;

/** Resolves true when the task finished, false if it was skipped, failed or timed out. */
function queue(app: App, run: (p: GitPlugin) => Promise<unknown> | undefined, timeoutMs: number): Promise<boolean> {
  const p = gitPlugin(app);
  if (!p) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(false), timeoutMs);
    const finish = (ok: boolean) => {
      window.clearTimeout(timer);
      resolve(ok);
    };
    p.promiseQueue!.addTask(
      async () => {
        try {
          return await run(p);
        } catch (e) {
          finish(false);
          throw e; // let Obsidian Git show its own error
        }
      },
      () => finish(true),
    );
  });
}

export const gitPull = (app: App): Promise<boolean> => queue(app, (p) => p.pullChangesFromRemote?.(), PULL_TIMEOUT_MS);

/** Commit-and-sync with Obsidian Git's own default message ("vault backup: …"). */
export const gitCommitAndSync = (app: App): Promise<boolean> =>
  queue(app, (p) => p.commitAndSync?.({ fromAutoBackup: false }), COMMIT_TIMEOUT_MS);
