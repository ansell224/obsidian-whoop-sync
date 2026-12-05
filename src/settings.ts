// Settings tab and the backfill dialog.
//
// Settings in data.json travel to the other machine through git, so only shared preferences go
// there. The client secret and tokens are kept in this device's secret storage, and sync
// progress in this device's local storage.

import { App, Modal, Notice, PluginSettingTab, Setting, normalizePath } from "obsidian";
import { REDIRECTS, type RedirectMode } from "./auth";
import { gitAvailable } from "./git";
import { addDays, isDate } from "./model";
import type WhoopSyncPlugin from "./main";

export interface WhoopSettings {
  clientId: string;
  redirect: RedirectMode;
  dataFolder: string;
  autoSync: boolean;
  gitPull: boolean;
  gitCommit: boolean;
}

export const DEFAULT_SETTINGS: WhoopSettings = {
  clientId: "",
  redirect: "obsidian",
  dataFolder: "WHOOP",
  autoSync: true,
  gitPull: true,
  gitCommit: true,
};

export class WhoopSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: WhoopSyncPlugin) {
    super(app, plugin);
  }

  override display(): void {
    const { containerEl } = this;
    const { plugin } = this;
    const s = plugin.settings;
    containerEl.empty();

    // ---------- account ----------
    new Setting(containerEl).setName("Account").setHeading();

    new Setting(containerEl)
      .setName("Status")
      .setDesc(plugin.auth.isSignedIn() ? "Signed in to WHOOP on this device." : "Not signed in on this device.")
      .addButton((b) =>
        plugin.auth.isSignedIn()
          ? b.setButtonText("Sign out").onClick(() => {
              plugin.auth.signOut();
              plugin.setStatus("sign in");
              this.display();
            })
          : b.setCta().setButtonText("Sign in").onClick(() => void plugin.signIn()),
      );

    new Setting(containerEl)
      .setName("Client ID")
      .setDesc("From your app in the WHOOP Developer Dashboard. Shared with your other machines.")
      .addText((t) =>
        t.setPlaceholder("xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx").setValue(s.clientId).onChange(async (v) => {
          s.clientId = v.trim();
          await plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Client secret")
      .setDesc("Kept in this device's secure storage, not in the vault. Enter it once on each machine.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder(plugin.auth.hasClientSecret() ? "Saved on this device" : "Paste from the WHOOP Developer Dashboard");
        t.onChange((v) => {
          if (v.trim()) plugin.auth.setClientSecret(v);
        });
      });

    new Setting(containerEl)
      .setName("Sign-in redirect")
      .setDesc("Must match a redirect URL registered for your WHOOP app. Switch to localhost if the Obsidian link doesn't come back.")
      .addDropdown((d) =>
        d
          .addOption("obsidian", REDIRECTS.obsidian)
          .addOption("localhost", REDIRECTS.localhost)
          .setValue(s.redirect)
          .onChange(async (v) => {
            s.redirect = v as RedirectMode;
            await plugin.saveSettings();
          }),
      );

    // ---------- sync ----------
    new Setting(containerEl).setName("Sync").setHeading();

    new Setting(containerEl)
      .setName("Data folder")
      .setDesc("Where the monthly whoop-YYYY-MM.json files go.")
      .addText((t) =>
        t.setPlaceholder("WHOOP").setValue(s.dataFolder).onChange(async (v) => {
          s.dataFolder = normalizePath(v.trim() || DEFAULT_SETTINGS.dataFolder);
          await plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Sync when Obsidian starts")
      .setDesc(`Fetches the last ${plugin.recentDays} days each time Obsidian opens.`)
      .addToggle((t) =>
        t.setValue(s.autoSync).onChange(async (v) => {
          s.autoSync = v;
          await plugin.saveSettings();
        }),
      );

    const git = gitAvailable(this.app);
    new Setting(containerEl)
      .setName("Pull with Obsidian Git first")
      .setDesc(git ? "Gets the other machine's changes before writing, which avoids merge conflicts." : "Obsidian Git isn't enabled, so this is skipped.")
      .addToggle((t) =>
        t.setValue(s.gitPull).onChange(async (v) => {
          s.gitPull = v;
          await plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Commit-and-sync with Obsidian Git afterwards")
      .setDesc(git ? "Runs only when files changed. Commits the whole vault with Obsidian Git's usual message." : "Obsidian Git isn't enabled, so this is skipped.")
      .addToggle((t) =>
        t.setValue(s.gitCommit).onChange(async (v) => {
          s.gitCommit = v;
          await plugin.saveSettings();
        }),
      );

    const last = plugin.loadLocal().lastSync;
    new Setting(containerEl)
      .setName("Last synced on this device")
      .setDesc(last ? new Date(last).toLocaleString() : "Never")
      .addButton((b) => b.setButtonText("Sync now").onClick(() => void plugin.syncNow("manual").then(() => this.display())));

    // ---------- history ----------
    new Setting(containerEl).setName("History").setHeading();
    const job = plugin.loadLocal().backfill;
    new Setting(containerEl)
      .setName("Backfill")
      .setDesc(job ? `In progress on this device: ${job.from} to ${job.nextTo} still to fetch. Resumes when Obsidian starts.` : "Fetch older data, month by month, newest first.")
      .addButton((b) =>
        job
          ? b.setButtonText("Stop").onClick(() => {
              plugin.stopBackfill();
              this.display();
            })
          : b.setButtonText("Backfill…").onClick(() => new BackfillModal(this.app, plugin).open()),
      );
  }
}

export class BackfillModal extends Modal {
  constructor(app: App, private readonly plugin: WhoopSyncPlugin) {
    super(app);
  }

  override onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Backfill WHOOP history");
    let from = addDays(this.plugin.today(), -365);
    contentEl.createEl("p", { text: "Fetches every day from this date up to today, newest month first. You can close Obsidian partway; it resumes next time." });
    new Setting(contentEl).setName("From").addText((t) => {
      t.inputEl.type = "date";
      t.setValue(from).onChange((v) => (from = v));
    });
    new Setting(contentEl).addButton((b) =>
      b.setCta().setButtonText("Start").onClick(() => {
        if (!isDate(from) || from >= this.plugin.today()) {
          new Notice("Pick a date before today.");
          return;
        }
        this.close();
        void this.plugin.startBackfill(from);
      }),
    );
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
