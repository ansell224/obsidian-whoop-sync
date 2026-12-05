# obsidian-whoop-sync

An Obsidian plugin, in progress, that syncs your own WHOOP data (recovery, sleep, strain and workouts) into your vault when Obsidian starts. It saves the data as monthly JSON files that dashboards and AI tools can read.

- Desktop only. Uses the official WHOOP Developer API v2, read-only.
- Sign-in tokens are kept in Obsidian's secure storage, never in the vault.
- Data files are written deterministically, so a vault synced through git doesn't get merge conflicts.

**Status:** testing the API before the plugin is built. See [`spike/`](spike/README.md).

[Privacy policy](PRIVACY.md)
