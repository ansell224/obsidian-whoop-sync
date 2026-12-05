# Privacy Policy: obsidian-whoop-sync

*Last updated: 2026-12-05*

obsidian-whoop-sync is a personal Obsidian plugin that reads the signed-in WHOOP member's own data through the official WHOOP Developer API and saves it into that member's Obsidian vault. It is not a hosted service and has no servers of its own.

## What data it reads

With the member's permission, given on WHOOP's own sign-in screen, the plugin reads:

- Recovery: recovery score, heart rate variability, resting heart rate, SpO2 and skin temperature
- Sleep: timing, duration, sleep stages and sleep performance
- Cycles: day strain and heart rate over each physiological cycle
- Workouts: activity type, duration and strain
- Profile and body measurements: name, email, height, weight and maximum heart rate

Access is read-only. The plugin never creates, changes or deletes anything in the member's WHOOP account.

## Where the data goes

- WHOOP data is written only to files inside the member's own Obsidian vault, on the member's own devices.
- The plugin sends data to no one but WHOOP's API, and only to request the member's own records. It has no analytics, tracking or advertising, and no other third parties.
- If the member backs up or syncs their vault (for example with git or a cloud drive), the data goes wherever that vault goes. That choice belongs to the member, not the plugin.

## Sign-in credentials

- The member signs in on WHOOP's own page. The plugin never sees the member's WHOOP password.
- Access and refresh tokens are kept in Obsidian's secure storage on each device. They are never written to the vault's files.
- The app's client ID and secret are entered by the member in the plugin's settings and kept the same way. They are not part of this repository.

## Keeping and deleting data

- Data stays in the vault until the member deletes the files.
- Signing out in the plugin deletes the stored tokens from that device.
- Access can be revoked at any time by disconnecting the app in the WHOOP app's settings.

## Changes

Any change to this policy will be committed to this repository, with the date above updated.

## Contact

Questions about this policy: open an issue at <https://github.com/ansell224/obsidian-whoop-sync/issues>.
