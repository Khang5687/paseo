# Fork updates

Fork-only. The owner's phone and Mac learn about new builds of fork `main` from the build host and update with one tap. The store and upstream builds never see any of it: every piece checks that the app knows which fork build it is.

## How it flows

1. `scripts/fork-build.mjs` ends every build by appending one record to `~/.paseo-fork-build/updates.json` (`scripts/fork-updates-feed.mjs`). A record holds the build id, the `main` sha, the PRs merged since the last record (`Merge #N: <title>` on the first-parent line, plus one line per upstream sync), and, per app, whether this build is an update for it.
2. A build is an update for an app only when files that app ships changed since that app's last published build. Tests, test helpers, docs and `scripts/` never count. The phone counts `packages/app`, `client`, `protocol`, `highlight`, `plugin`, the two vendored native packages, `patches/` and `package-lock.json`; the Mac adds `desktop`, `server`, `cli`, `relay` and `plugins/`, since its bundle carries its own daemon. A phone record keeps a copy of the APK in the build's log dir, since the APK build overwrites one path every time; the two newest copies stay.
3. The daemon on the build host reads the feed (`packages/server/src/server/fork-updates/`) and answers `fork.updates.status.request` with the newest build for the asking app, whether the app is behind, the changes since the app's build, and every build the feed keeps. It advertises `features.forkUpdates`; only the host with a feed file answers `feed: true`, so the app asks every connected host and uses that one.
4. A phone that asked once leaves its push token. When a new phone build lands, the daemon sends "Paseo update ready" once per build per phone (state: `$PASEO_HOME/fork-updates.json`; a phone silent for 60 days is forgotten).

`PASEO_FORK_UPDATES_FEED` points the daemon at another feed file; tests and the check route use it.

## Which build an app is

| App            | Where the identity comes from                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Android        | `scripts/fork-android-apk.mjs` sets `PASEO_FORK_BUILD_SHA`/`_ID`/`_TIME`; `app.config.js` puts them in `extra.forkBuild` |
| Mac            | `scripts/fork-mac-app.mjs` writes `Contents/Resources/fork-build.json`; the desktop command `get_fork_build` reads it    |
| Web dev server | `extra.forkBuild` when started with `PASEO_FORK_BUILD_SHA`; acts as the phone, for checking the UI in a browser          |

A build without an identity (every build before this feature, the store apps, `npm run build:apk`) shows nothing and asks nothing.

## Phone

The Update card sits at the bottom of the chat list until the phone runs the newest build; it has no close button. The phone sidebar (`MobileSidebar` in `components/left-sidebar.tsx`, and the native slot for tablets) shows only this card, through `fork-updates/sidebar-slot.tsx`; the other sidebar cards are about the desktop app.

- On Wi-Fi the app downloads the APK by itself into Saved (pinned, 500 MB cap) and the card says "downloaded" with Update. Update opens Android's installer; the owner taps Update there. Android never installs silently.
- On mobile data the card reads "Update ready, waiting for Wi-Fi" with Download now.
- The app cannot download while it is closed: Expo has no background download for a 190 MB file. The push arrives when the build is ready; tapping it opens the app, which downloads and opens the installer. Opening the app on Wi-Fi downloads it too.
- After the install, the first launch shows "Updated to build <date>" once.

## Mac

The sidebar card reads "Update ready · Build <date> · N changes. Agents keep running; only this window restarts." with What's new and Restart. Nothing installs before Restart.

Restart runs `$PASEO_HOME/fork-daemon/update` detached (`packages/desktop/src/features/fork-update.ts`). `scripts/fork-update.sh` writes that launcher on every Mac run; it runs `fork-update.sh --install` from the owner's checkout. That script does the real work: fetch, smoke launch, install, window restart, daemon switch when idle. A run that works quits the window and opens the new one. A run that stops early (checkout off `main` or dirty, something else running from the bundle, the first-install "bundle" case) leaves the window up, and the card shows the end of `$PASEO_HOME/fork-daemon/update.log`.

Only one fetch or install runs at a time (lock `$TMPDIR/paseo-fork-update.lock`): Restart and a terminal run share the fetch folder, and one run's cleanup used to delete it under the other. A second run says which pid holds the lock and exits; a lock left by a dead run is taken over.

## Settings › About

Fork builds add four rows under App version: This device, Newest build ("N changes since yours"), Update (the same button as the card), and Fork builds (every build the feed keeps, with its PRs, the update's builds marked New). The row is not called "What's new" because About already has Paseo's own release-notes row by that name; the card's button keeps "What's new".

## First rollout

Builds made before this feature carry no identity and no update launcher, so the first update is manual once: install the APK by hand and run `scripts/fork-update.sh --install` on the Mac. Every build after that updates itself.

## Check route

1. Feed and push, no devices: `node --test scripts/fork-updates-feed.test.mjs` and `npx vitest run packages/server/src/server/fork-updates/service.test.ts --bail=1` (test-only build sends nothing, app build sends one push per build).
2. Restart without a Mac: `npx vitest run packages/desktop/src/features/fork-update.test.ts --bail=1` runs a fake launcher and shows its failure.
3. The phone UI in a browser:
   - Write a feed in a scratch dir with two records: an old build whose sha you will claim, and a newer one with `phone: {path, bytes, sha256}` pointing at any file and some `changes`.
   - Start a dev daemon with `PASEO_FORK_UPDATES_FEED=<feed>`. Run the server alone (`npm run dev --workspace=@getpaseo/server` with `PASEO_HOME` and `PASEO_LISTEN` set) under `devrun`; `scripts/dev-daemon.sh` also starts the protocol and client watchers, which this check does not need.
   - Start Expo in `packages/app` under `devrun` with `EXPO_PUBLIC_LOCAL_DAEMON=localhost:<port>`, `PASEO_FORK_BUILD_SHA=<old sha>`, `PASEO_FORK_BUILD_TIME=<iso time>`, `--max-workers 1` and `DEVRUN_MEMORY_MAX=4G`; the default 3 GB cap ran Metro's web bundle out of memory. Open it at 390×844. A browser profile that used the same port before remembers its old host: clear the origin's localStorage and IndexedDB first.
   - You should see "Update ready · … · downloaded" at the bottom of the sidebar, "Saved on this device 1", and the four rows in Settings › About; the Fork builds row opens the build list with New and This device badges. To see "waiting for Wi-Fi", clear the saved copy and define `navigator.connection` as `{type: "cellular"}` before the app loads (Puppeteer `evaluateOnNewDocument`); Download now then fetches it.
4. A real phone and a real Mac need a fork build with this feature installed by hand first (see First rollout); then the next `fork-build.mjs` that changes the app sends the push.
