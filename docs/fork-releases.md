# Fork releases

Fork-only. A fork release is a GitHub release page on `Khang5687/paseo` with grouped notes and our own apps attached, made from the newest green fork build. Scripts do all of it, so a release costs no model tokens: an agent starts the command and reads one message at the end. Upstream's release (`docs/release.md`) is a different thing and runs only when the owner says "upstream release".

## What a release is

- Tag `fork-YYYY.MM.DD.N` (local date, N counts from 1 per day). Never `v*`, `app-v*`, `desktop-v*` or `android-v*`: upstream's workflows in `.github/workflows/` start on those tags.
- Target: the newest record in `~/.paseo-fork-build/updates.json` (see [fork-updates.md](fork-updates.md)). It must be on `origin/main`. A release never starts a fork build and never runs fork-check; "build it" comes first. `--build <id>` picks an older record.
- Notes live only on the release page. `CHANGELOG.md` is upstream's and is not touched.
- Page title `Paseo <tag>`: `scripts/github-release.mjs` finds a draft by that name.
- The `mac-updates` release on the same repo is not a fork release: a fixed prerelease that holds the newest Mac builds for other Macs ([fork-updates.md](fork-updates.md#github-feed-for-other-macs)). `fork-release.mjs` counts only `fork-*` tags and never touches it.

### The notes

Every `Merge #N: <title>` on `main`'s first-parent line since the previous `fork-*` tag (that is an ancestor of the target), grouped by the title's conventional prefix: `feat` is Features, `fix` is Bug fixes, anything else, or no prefix, is Behind the scenes. A line is the PR title with the prefix cut off and a link to the PR. The only edit is a capital on an all-lowercase first word. Upstream sync merges are not lines.

The first release has no earlier tag, so it lists the 30 newest PRs and says so on the page. `--since <rev>` replaces the starting point.

One line names the upstream Paseo version. Upstream release tags are not ancestors of `main` (a release is a changelog commit plus a `chore(release): cut` commit that `main` never merges), so the line uses the newest stable `v*` tag with at most 3 commits `main` lacks. Without such a tag the page says it found none.

### The files

| File                                                 | Source                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| `Paseo-android-arm64.apk`                            | The APK the feed record published, in the build's log dir.                        |
| `Paseo-mac-arm64.tgz`                                | The Mac tarball the feed record published.                                        |
| `Paseo-x86_64.AppImage`, `Paseo-<version>-amd64.deb` | Built on the build host by `scripts/fork-release-linux.mjs`.                      |
| `Paseo-Setup-<version>-x64.exe`                      | Built by `.github/workflows/fork-release-windows.yml` on a GitHub Windows runner. |

A record publishes an app only when files that app ships changed, so the newest APK may come from an older record. The script allows that only when `shippedTo` finds no change for that app between the record and the target. It then checks the file's size and sha256 against the feed (APK) or the build's `Paseo-mac-arm64.json` (Mac: sha, not dirty, size, sha256). Anything that does not match stops the release before anything is created. The build host keeps only the newest copies, so a record whose file is gone needs a new build.

Linux and Windows are marked "Not tested" on the page: there is no Windows PC, and the Linux host has no desktop session to start the app in. Neither build carries a fork build identity (`fork-build.json`), so neither shows the Update card.

## Running it

An agent runs it from the main checkout and ends its turn:

```bash
npm run fork:release -- --notify "$PASEO_AGENT_ID"
```

It starts a systemd user service `paseo-fork-release-<time>` (one at a time), logs to `~/.paseo-fork-build/release-bg-<time>/`, and sends the agent one message when it ends: the release link, or what failed and what is left. While it runs, the agent's chat shows it as a "Fork release" job pill with the time left ([script-jobs.md](script-jobs.md)). `npm run fork:release -- --dry-run` runs in the foreground, prints the tag, the files and the notes, and creates nothing.

The steps:

1. Resolve the target, check the two files, write the notes. Stop here on any mismatch.
2. Check that `fork-release-windows.yml` is on the fork's default branch.
3. Create a draft release at the target sha (the tag appears only when it is published) and upload the APK and Mac tarball.
4. Dispatch the Windows workflow, and build Linux here while it runs.
5. When five files are on the draft, publish it and check that the tag points at the target sha.

### The Windows trigger

`workflow_dispatch` from `main`: GitHub runs the workflow file of the ref you dispatch, and the workflow checks out the `sha` input. So any commit gets a Windows build, including one older than the workflow file, once the file is on fork `main`. A tag push would run the file of the tagged commit, which is why tags are not the trigger. The workflow attaches the installer to the draft through the `release` input (the draft's lookup name, since `gh` cannot find a draft by tag).

Until the PR that adds the file is merged and pushed, the release refuses to start. The first release (target `24ea2ab2e`, which predates the file) gets its Windows asset the same way as every later one, after that merge.

### Linux

`scripts/fork-release-linux.mjs --sha <commit> --out <dir>` makes a detached worktree under `~/.cache/paseo-fork-release/`, runs `npm ci` and `npm run build:desktop -- --publish never --x64 --linux AppImage deb` under `heavy`, copies the two files out, and deletes the worktree (about 3 GB). It waits behind other `heavy` jobs; expect an hour.

## When a run fails

Nothing public exists until the last step. A failure leaves a draft named in the message. Either delete it (`gh release delete <tag> --repo Khang5687/paseo --yes`) and rerun the command, which takes the next free tag, or finish by hand: upload the missing file, then `gh release edit <lookup> --tag <tag> --draft=false`. A failed Windows run keeps its logs and a smoke-diagnostics artifact under the run's URL.

Publishing a release also triggers upstream's `deploy-website.yml` (`release: published`). The fork has no Cloudflare secret, so that run fails; it deploys nothing.

## Check route

1. `node --test scripts/fork-release-lib.test.mjs` covers the prefix grouping, tag numbering, upstream version pick, notes and the agent message.
2. `node scripts/fork-release.mjs --dry-run` needs the feed file and `gh` login. You should see the next tag, the target build, the two file sizes with their build ids, and notes grouped under Features, Bug fixes and Behind the scenes. The last line says nothing was created.
3. Linux: `node scripts/fork-release-linux.mjs --sha <commit> --out /tmp/agent-<id>/linux`. You should see the AppImage and deb sizes on the last line and no `linux-<sha>` directory left under `~/.cache/paseo-fork-release/`. Delete the output after.
4. The real thing, after the PR is merged: run the command, wait for the message, open the link, and check the five files and the notes.
