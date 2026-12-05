# Spike findings (2026-12-05)

Results from running `whoop-spike.mjs` against a real account (30 days), and what each one means for the plugin. No personal data is recorded here.

## Auth

| Finding | Design consequence |
|---|---|
| The localhost redirect works. All 7 scopes, including `offline`, were granted. | The localhost fallback is proven. |
| `obsidian://whoop-sync` works: the browser hands the code back to Obsidian (confirmed with plugin v0.1.0 in a test vault). | This is the default redirect. Localhost stays as an option in settings. |
| Access tokens last about 1 hour (`expires_in` 3599). | Refresh before each sync if the token is within 60 s of expiry. Retry once after a 401. |
| Every refresh issues a new refresh token, and the old access token stops working at once (401). | Save new tokens to secret storage **before** using them. Allow only one refresh at a time. |
| Two separate sign-ins (`pc`, `mac`) both refreshed and read data side by side. | Each machine signs in on its own and fetches on startup. No "primary device" setting is needed. |
| Reusing an old refresh token: *pending* (`reuse-test` output not captured yet). | Decides how sign-in errors are worded. It doesn't change the save-first rule above. |

## Data

| Finding | Design consequence |
|---|---|
| 30 days took 10 API calls, with about 89 of 100 per minute left. | Multi-year backfill fits within the rate limits. Keep the 429 back-off. |
| Every record is `SCORED`. The one open cycle (today) has no recovery yet. | Store a per-day state. Handle `PENDING_SCORE` and `UNSCORABLE` anyway, since this window didn't include them. |
| One main sleep per wake date, with no duplicates. | Key each day by **wake date**: the local date of the main sleep's `end`. |
| Each cycle starts at sleep onset, the evening before the wake date (cycle start date = wake date − 1 in 30 of 30). | A day record = the cycle that began the night before, plus that night's sleep, that morning's recovery, and the day's strain. |
| Every nap shares a cycle with a main sleep. | Store naps as a list inside that day. |
| Recovery, sleep and cycle IDs link 100%. Workouts have **no** `cycle_id`. | Assign each workout to the cycle whose start–end range contains the workout's start. |
| One timezone offset in this window, but it's carried on every record. | Work out local dates from each record's own `timezone_offset`. Never use the machine's timezone. |
| Cycles include `step_count`, which isn't in the API reference. | Store steps. Treat any missing field as optional. |
| Workout `distance_meter` and altitude fields are null when there's no GPS. | Every score field is nullable in the model. |
| The profile holds name and email. Body measurements hold height, weight and max HR. | Don't store the profile in the vault. Keep the latest body measurements in a small separate file. |
| Durations are in milliseconds (`*_milli`). | Store minutes in the vault files for readability, and keep start and end timestamps as ISO strings. |
