# WHOOP API spike

A throwaway script that checks the API behaviour the plugin design depends on, before any plugin code is written. It needs Node 18 or later and no packages.

| Question | Command |
|---|---|
| Does sign-in work with the localhost redirect? | `login` |
| Do refresh tokens rotate? Does refreshing invalidate the old access token? | `refresh` |
| Can two devices stay signed in side by side? | `two-device` |
| What does reusing an old refresh token do? | `reuse-test` |
| What does real data look like? | `fetch` |

The `obsidian://whoop-sync` redirect can only be tested inside Obsidian, so the plugin tests it, with this script's localhost redirect as the fallback.

## Setup

1. Check Node: `node -v` should print v18 or later. If not, install the LTS release from nodejs.org.
2. Clone this repo **outside your vault**, then copy `spike/.env.example` to `spike/.env` and paste in the client ID and secret from the WHOOP Developer Dashboard.
3. In the dashboard, make sure one redirect URL is exactly `http://localhost:8765/callback`.

## Run, in this order

Run every command from the repo folder.

```
node spike/whoop-spike.mjs login --profile pc
node spike/whoop-spike.mjs fetch --profile pc --days 30
node spike/whoop-spike.mjs refresh --profile pc
node spike/whoop-spike.mjs login --profile mac
node spike/whoop-spike.mjs two-device --a pc --b mac
node spike/whoop-spike.mjs reuse-test --profile mac
```

- The second `login` signs in again as if from another device. Running it on the same PC is fine: what matters is that WHOOP issues a second, separate sign-in.
- `reuse-test` comes last because it may sign that profile out. If it does, run `login --profile mac` again.

## What stays private

| Path | Holds | Share it? |
|---|---|---|
| `spike/.env` | client ID and secret | Never |
| `spike/.tokens/` | sign-in tokens | Never |
| `spike/output/<profile>/raw-*.json` | your raw WHOOP data | Never |
| `spike/output/<profile>/summary.md` | field names, counts and checks, with no values | Yes |

All four paths are gitignored. The console output of `login`, `refresh`, `two-device` and `reuse-test` is also safe to share, because the script never prints tokens.
