# WHOOP Sync for Obsidian

An Obsidian plugin that fetches your own WHOOP data (recovery, sleep, strain, steps and workouts) into your vault each time Obsidian starts. It saves the data as monthly JSON files, which dashboards and AI tools can read.

- **Desktop only.** Uses the official WHOOP Developer API v2, read-only.
- **Secrets stay on the device.** The client secret and sign-in tokens are kept in Obsidian's secure storage, never in the vault.
- **Built for a vault synced through git.** It pulls with [Obsidian Git](https://github.com/Vinzent03/obsidian-git) before writing, writes files deterministically so two machines never conflict, and commits afterwards.

[Privacy policy](PRIVACY.md) · [API findings](spike/FINDINGS.md)

## Data files

In the data folder you choose:

| File | Contents |
|---|---|
| `whoop-YYYY-MM.json` | One record per wake date in that month |
| `whoop-body.json` | Latest height, weight and max heart rate |

Each day record covers the WHOOP cycle that began the night before (cycles start at sleep onset):

```jsonc
{
  "date": "2026-12-04",          // wake date, in the record's own timezone
  "cycle":    { "id", "start", "end", "timezone_offset", "state", "strain", "kilojoule", "avg_hr", "max_hr", "steps" },
  "recovery": { "state", "score", "hrv_ms", "resting_hr", "spo2_pct", "skin_temp_c", "calibrating" },   // or null
  "sleep":    { "id", "start", "end", "state", "in_bed_min", "asleep_min", "awake_min", "light_min", "deep_min",
                "rem_min", "no_data_min", "disturbances", "sleep_cycles", "performance_pct", "efficiency_pct",
                "consistency_pct", "respiratory_rate", "need_min": { "baseline", "sleep_debt", "recent_strain", "recent_nap" } },
  "naps":     [ { "id", "start", "end", "state", "in_bed_min", "asleep_min" } ],
  "workouts": [ { "id", "sport", "sport_id", "start", "end", "state", "strain", "kilojoule", "avg_hr", "max_hr",
                  "percent_recorded", "distance_m", "altitude_gain_m", "zone_min": [z0, z1, z2, z3, z4, z5] } ]
}
```

Durations are in minutes. Any score can be `null` while WHOOP is still scoring (`state` is then `PENDING_SCORE` or `UNSCORABLE`).

## Install (from source)

Needs Node 18 or later.

```
git clone https://github.com/ansell224/obsidian-whoop-sync.git
cd obsidian-whoop-sync
npm install
npm run build
npm run install-plugin -- "<path to your vault>"
```

Then in Obsidian go to **Settings → Community plugins**, reload the list, and enable **WHOOP Sync**.

## Set up

1. Create an app in the [WHOOP Developer Dashboard](https://developer.whoop.com) with these redirect URLs:
   - `obsidian://whoop-sync`
   - `http://localhost:8765/callback`

   Enable every read scope.
2. In the plugin's settings:
   - Enter the **client ID**. It's shared with your other machines.
   - Enter the **client secret**. It's kept on this device only, so enter it on each machine.
   - Choose a **data folder**.
3. Click **Sign in** and approve in your browser. If the browser doesn't hand you back to Obsidian, switch **Sign-in redirect** to the localhost option and sign in again.

Each machine signs in separately. WHOOP allows several sign-ins side by side.

## Commands

| Command | What it does |
|---|---|
| Sync now | Pull, fetch the last 7 days, write changed files, then commit-and-sync |
| Backfill history… | Fetch older days month by month, newest first. It resumes on the next start if interrupted. |
| Stop history backfill | Cancel a running or pending backfill |
| Sign in to WHOOP / Sign out of WHOOP on this device | Manage this device's sign-in |

## Development

```
npm test        # builds, then runs unit tests and an end-to-end test of main.js against a mock Obsidian
npm run dev     # rebuilds on change
```

`spike/` holds the script used to check the API's behaviour before the plugin was written.
