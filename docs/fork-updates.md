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

Settings › About › "Download updates automatically" decides whether the phone downloads by itself. It is off by default: the APK is 190 MB and comes over the same daemon connection the chats use (the relay, for a phone away from home), so a download that keeps starting slows every chat.

- Switch off: the card reads "Update available" with What's new and Download now. Nothing downloads on a refresh, on app resume or on Wi-Fi.
- Switch on: on Wi-Fi the app downloads the APK by itself into Saved (pinned, 500 MB cap). On mobile data the card reads "Update ready, waiting for Wi-Fi" with Download now.
- Download now, the push, and Update all download on any network, in both modes.
- Once downloaded, the card says "downloaded" with Update. Update opens Android's installer; the owner taps Update there. Android never installs silently.
- A failed download stays failed ("Update did not download", with Try again) until the owner taps Try again, Download now or Update, in both modes; before this rule every 10-minute refresh and every app resume started it again from 0%. The failure is remembered per build while the app runs; a new build, or an app that was closed, starts fresh.
- The card and the Update row say only "Download failed" and which button to tap, or "Larger than N MB" for an APK over the Saved cap. The raw error goes to the console (`[fork-updates] APK download failed`): on a phone it was a long `ENOENT … /path` line the owner could not act on.
- The app cannot download while it is closed: Expo has no background download for a 190 MB file. The push arrives when the build is ready; tapping it opens the app, which downloads and opens the installer.
- After the install, the first launch shows "Updated to build <date>" once.

## Mac

The Mac can download and test a new build in the background, so Restart only swaps the app and reopens the window (seconds, not the 5-6 minutes the fetch, `fork-prepare` and smoke launch take). It does that only with "Download updates automatically" on (off by default, same switch as the phone). With it off the card goes straight to "Update ready" with Restart, and Restart does the whole fetch itself; a ready copy from an earlier download still counts.

- With the switch on, when the feed has a newer Mac build, the window runs `$PASEO_HOME/fork-daemon/prefetch` detached, once per build (`packages/desktop/src/features/fork-update.ts`). The card reads "Downloading update…" with What's new. Settings › About keeps Restart on meanwhile; it waits for the download, then installs.
- When it is done, the card reads "Update ready · Build <date> · N changes. Agents keep running; only this window restarts." with What's new and Restart.
- When it fails, the card reads "Update did not download" with the end of `$PASEO_HOME/fork-daemon/prefetch.log`, Try again and Restart. It does not retry by itself for the same build. Restart still works: it does the whole fetch itself. Try again starts the download in both modes.

Both launchers are written by `scripts/fork-update.sh` on every Mac run and run it from the owner's checkout: `prefetch` runs `--prefetch`, `update` runs `--install`. They are two files because an `update` launcher written by an older script ignores flags and would install. A Mac whose checkout has not run the new script yet has no `prefetch` launcher; its card goes straight to Restart, which does the whole fetch as before.

`--prefetch` takes the newest build of pushed fork `main`, moves the checkout to fork `main` and runs `fork-prepare` (the smoke launch drives the app with the checkout's client, and `--install` does the same move a few seconds later anyway, so the owner sees no new change to the checkout), downloads, checks sha256 and signature, runs the smoke launch, and keeps the app in `$PASEO_HOME/fork-daemon/prefetched/` with `ready.json` (build record, sha, app path) written last. A checkout off `main` or with uncommitted changes fails the prefetch with that reason, as it fails Restart. Running it again for the same build does nothing.

`--install` installs the ready copy when it is the build it would fetch, skipping fetch, prepare and smoke, and deletes it afterwards. Otherwise it does the whole path and deletes any older ready copy, so the Mac keeps at most one. The ready copy lives under `$PASEO_HOME`, not `$TMPDIR`, because macOS clears old files from `$TMPDIR` after a few days.

A run that works quits the window and opens the new one. A run that stops early (checkout off `main` or dirty, something else running from the bundle, the first-install "bundle" case) leaves the window up, and the card shows the end of `$PASEO_HOME/fork-daemon/update.log`.

Only one fetch or install runs at a time (lock `$TMPDIR/paseo-fork-update.lock`): Restart and a terminal run share the fetch folder, and one run's cleanup used to delete it under the other. An `--install` that finds `--prefetch` holding the lock waits for it, then installs what it fetched; any other second run says which pid holds the lock and exits. A lock left by a dead run is taken over.

## Settings › About

Fork builds add five rows under App version: This device, Newest build ("N changes since yours"), Update (the same button as the card), Fork builds (every build the feed keeps, with its PRs, the update's builds marked New), and the "Download updates automatically" switch (the app setting `forkUpdatesAutoDownload`, kept per device). The Fork builds row is not called "What's new" because About already has Paseo's own release-notes row by that name; the card's button keeps "What's new". Turning the switch on starts a waiting download at once; it does not wait for the next refresh.

## First rollout

Builds made before this feature carry no identity and no update launcher, so the first update is manual once: install the APK by hand and run `scripts/fork-update.sh --install` on the Mac. Every build after that updates itself.

## GitHub feed for other Macs

A Mac that cannot reach the build host reads the Mac builds from GitHub instead. After every build whose feed record offers the Mac app, `scripts/fork-build.mjs` runs `scripts/fork-mac-publish.mjs --build <id>`.

- One fixed release, tag `mac-updates` on `Khang5687/paseo`, made once as a prerelease that is never Latest. It is not a fork release ([fork-releases.md](fork-releases.md)): the tag is outside `fork-*`, `v*`, `app-v*`, `desktop-v*` and `android-v*`, so no workflow starts on it and `fork:release` does not count it.
- Two kinds of file. `Paseo-mac-arm64-<build id>.tgz` is the app, a new name each build. `mac-updates.json` is the feed (`publicFeed()` in `scripts/fork-updates-feed.mjs`): the newest 20 builds with `id, sha, builtAt, changes`, and for the build just published `mac: {path: <asset name>, bytes, sha256}`. Older builds have `mac: null`, `phone` is always `null` (the key stays so `parseForkFeed` reads it), and no local path or `/home/...` text is in it.
- Order: create the release if missing, upload the tarball, upload the feed with `--clobber`, then delete Mac tarballs except the newest two. The feed goes up last, so it never names a file that is not there; the previous tarball stays for a Mac that read the old feed a moment ago. The feed is replaced by delete and upload, so it can 404 for a few seconds.
- A failed publish never fails the build. The summary has one line, `Mac app on GitHub: NOT published (<reason>)`, and the log is `mac-publish.log` in the build's log dir. The next build that offers the Mac app publishes again, and its feed holds every change since. `fork-build.mjs --no-mac-publish` skips the step. Uploads use the build host's `gh` login.

`node scripts/fork-mac-publish.mjs --build <id> --dry-run` prints the `gh` commands and the feed it would upload; it only reads from GitHub.

## Mac signing

Every Mac build is signed with one self-signed certificate, "Paseo Fork Signing", so macOS keeps the app's permissions (microphone, folders, keychain) across updates. macOS keys a permission on the app's designated requirement. An ad-hoc signature's requirement is its cdhash, which changes every build, so every update asked again. With the certificate the requirement is `identifier "sh.paseo.desktop" and certificate leaf = H"<sha1 of the certificate>"`, the same for every build. Each helper app gets the same form with its own identifier.

- The certificate and its key live in `~/.paseo-fork-secrets/mac-signing/` (`cert.pem`, `key.pem`, folder 700, files 600) on the build host. They are made once by `node scripts/fork-mac-signing.mjs init` (20 years, RSA 3072, `openssl`), which refuses to replace them. `node scripts/fork-mac-signing.mjs show` prints the hashes and the requirement. The key never goes into git, the tarball or a log.
- `scripts/fork-mac-app.mjs` signs with rcodesign and `--timestamp-url none` (Apple's timestamp server adds nothing to a self-signed certificate). It writes the app's and helpers' requirements itself in the `certificate leaf` form Apple's `codesign` uses for a self-signed identity (rcodesign alone writes `certificate root`, which frameworks keep), and fails the build when an app or helper executable does not carry it. Without the files it signs ad-hoc and prints one `WARNING` line, so a fresh build host still builds. With only one of the two files it fails.
- Losing or replacing the certificate costs every Mac one more prompt per permission, as does the first build signed with it. A Mac that builds the app itself (`fork-update.sh` with no build host) still signs ad-hoc.
- Hardened runtime stays off: the certificate has no Team ID, so library validation would refuse Electron Framework just as with ad-hoc.
- Gatekeeper does not trust the certificate. A downloaded build still needs Open Anyway or `xattr -dr com.apple.quarantine` the first time. `codesign --verify` checks the signature and the designated requirement, not whether the certificate is trusted, so `fork-update.sh` accepts the build (not yet checked on a real Mac).

To check it: `node --test scripts/fork-mac-signing.test.mjs`, then after a build `rcodesign print-signature-info <app>/Contents/MacOS/Paseo` (rcodesign is in `~/.cache/paseo-fork-mac-app/`) shows `designated(3): 0: (identifier "sh.paseo.desktop") and (certificate leaf = H"<sha1>")` with the sha1 `fork-mac-signing.mjs show` prints, the same in every build. On a Mac, `codesign --verify --deep --strict /Applications/Paseo.app` passes and `codesign -d -r- /Applications/Paseo.app` prints `designated => identifier "sh.paseo.desktop" and certificate leaf = H"<sha1>"`. Grant the microphone once, install the next build, and it is still on in System Settings › Privacy & Security › Microphone, with no new prompt.

## Check route

1. Feed and push, no devices: `node --test scripts/fork-updates-feed.test.mjs scripts/fork-mac-publish.test.mjs` and `npx vitest run packages/server/src/server/fork-updates/service.test.ts --bail=1` (test-only build sends nothing, app build sends one push per build; the GitHub publish runs against a fake `gh`). For the real commands: `node scripts/fork-mac-publish.mjs --build <id of a record with a Mac app> --dry-run`.
2. Restart and the background download without a Mac: `npx vitest run packages/desktop/src/features/fork-update.test.ts --bail=1` runs fake `update` and `prefetch` launchers and shows their failures and the ready copy.
3. `fork-update.sh --prefetch` and `--install` on Linux: clone the branch into a scratch dir with a bare clone as `origin`, and put fakes first on `PATH`: `uname` (prints `Darwin`, `arm64` for `-m`), `ssh` (runs the command with `HOME` set to a fake build host holding `.paseo-fork-build/<id>/Paseo-mac-arm64.{json,tgz}`), `scp` (copies), `shasum` (calls `sha256sum`), `ditto` (`cp -R`), `codesign`, `defaults`, `open`, and a `node` wrapper that logs `scripts/fork-prepare.mjs` and `e2e/packaged-app-smoke.js` instead of running them. Replace `scripts/fork-daemon.sh` in the scratch clone with one that logs, and commit it. Run the script with `/usr/bin/bash` (an agent shell's own `uname` builtin ignores `PATH`) and `PASEO_HOME`, `TMPDIR`, `PASEO_FORK_INSTALL_PATH`, `PASEO_FORK_BUILD_HOST_FILE` and `PASEO_FORK_REMOTES_FILE` pointing into the scratch dir. You should see: `--prefetch` downloads, prepares, smokes and writes `prefetched/ready.json`; a second `--prefetch` does nothing; `--install` then logs no download, prepare or smoke, stages `prefetched/Paseo.app` and removes it; with a newer build on the host, `--install` does the whole path and removes the old copy; an `--install` started while `--prefetch` runs prints "Waiting for the background download" and installs its copy; a failed smoke leaves no `prefetched/`.
4. The Mac card in a browser: start the dev daemon as in the next step, then Expo with `PASEO_WEB_PLATFORM=electron` so Metro picks the `.electron` files. Before the app loads, define `window.paseoDesktop` as `{platform: "darwin", events: {on: () => () => {}}, invoke}`, where `invoke` answers `get_fork_build` with the old build, `get_fork_prefetch_state` and `prefetch_fork_update` with a `{run, ready}` object you change from the console, and `null` to everything else (the "Failed to load" toasts that causes are expected). Add the daemon through Direct connection. With "Download updates automatically" off (the default), at desktop width the card shows "Update ready" with Restart and `prefetch_fork_update` is never called. Turn the switch on: you should see "Downloading update…" with What's new; set `run` to `{status: "failed", buildId, exitCode, message, logPath}` and within 5 s the card shows "Update did not download" with Try again and Restart; Try again calls `prefetch_fork_update` again; set `run` to done and `ready` to the newest build and the card shows "Update ready" with Restart. Settings › About shows "Downloading update…" under Update with Restart still on.
5. The phone UI in a browser:
   - Write a feed in a scratch dir with two records: an old build whose sha you will claim, and a newer one with `phone: {path, bytes, sha256}` pointing at any file and some `changes`.
   - Start a dev daemon with `PASEO_FORK_UPDATES_FEED=<feed>` and `PASEO_CORS_ORIGINS=http://localhost:<expo port>`; without the second the daemon refuses the app's socket with 403. Run the server alone (`npm run dev --workspace=@getpaseo/server` with `PASEO_HOME` and `PASEO_LISTEN` set) under `devrun`; `scripts/dev-daemon.sh` also starts the protocol and client watchers, which this check does not need.
   - Start Expo in `packages/app` under `devrun` with `EXPO_PUBLIC_LOCAL_DAEMON=localhost:<port>`, `PASEO_FORK_BUILD_ID=<old build id>`, `PASEO_FORK_BUILD_SHA=<old sha>`, `PASEO_FORK_BUILD_TIME=<iso time>`, `--max-workers 1`, `--clear`, `NODE_OPTIONS=--max-old-space-size=3584` and `DEVRUN_MEMORY_MAX=5G`; Metro's web bundle ran out of the default 2 GB heap and the 3 GB devrun cap. Without `PASEO_FORK_BUILD_ID` the web manifest carries the id as `{}` instead of `null`, the app rejects it, and it has no fork build. Without `--clear`, Metro's shared cache can keep another run's app config inlined, with the same result: no card or About rows. Open it at 390×844. A browser profile that used the same port before remembers its old host: clear the origin's localStorage and IndexedDB first.
   - You should see "Update available · …" with Download now at the bottom of the sidebar, and the five rows in Settings › About with the switch off. Tap Download now: the card goes to "downloaded" with Update and Saved shows 1. Reload: the card stays "downloaded" and nothing downloads again. The Fork builds row opens the build list with New and This device badges.
   - Turn the switch on, clear the saved copy and reload: the app downloads by itself. To see "waiting for Wi-Fi", also define `navigator.connection` as `{type: "cellular"}` before the app loads (Puppeteer `evaluateOnNewDocument`); Download now then fetches it.
   - To see a failed download stay failed, point the newest record's `phone.path` at a file that does not exist: the download fails, the Update row reads "Download failed. Tap Download now." and the console has the `ENOENT` line. Resume the app (in a browser, set `document.visibilityState` to hidden, then visible, and dispatch `visibilitychange` each time): it stays failed. Put the file in place and resume again: it still stays failed, so it did not retry by itself. Download now then downloads it.
6. A real phone and a real Mac need a fork build with this feature installed by hand first (see First rollout); then the next `fork-build.mjs` that changes the app sends the push.
