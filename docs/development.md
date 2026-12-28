# Development

## Dev ports and `PASEO_HOME`

| Surface                                    | Default endpoint        | State directory     |
| ------------------------------------------ | ----------------------- | ------------------- |
| Packaged app / production daemon           | `127.0.0.1:6767`        | `~/.paseo`          |
| Checkout dev daemon (`npm run dev:server`) | `127.0.0.1:6768`        | `.dev/paseo-home`   |
| Windows dev (`npm run dev:win`)            | `localhost:6768`        | derived / temp home |
| Expo web (`npm run dev:app`)               | `http://localhost:8081` | uses dev daemon     |
| Desktop dev Expo (`npm run dev:desktop`)   | first free `8082-8089`  | scoped to dev root  |

In Paseo-managed worktrees, use the injected service environment rather than hardcoded root ports.

- Blank or whitespace-only `PASEO_HOME` counts as unset.
- `PASEO_DEV_SEED_HOME` and worktree seeding disable `agents.resumeOnStartup`, but copied agents still reference original provider sessions and working directories. Prompting one reaches that real session.
- `EXPO_PUBLIC_*` variables are inlined by Metro at bundle time. Change them in the shell starting Metro and re-bundle with `npx expo start -c`.

## Desktop dev caveats

- `PASEO_PORT` alone does not redirect Electron (desktop main defaults to `http://localhost:8081`). Set `EXPO_DEV_URL` explicitly when targeting a non-default Expo port.
- The desktop workspace script must `exec` the dev runner directly so `SIGHUP` reaches it without leaving an orphan holding the single-instance lock.
- Leave `webContents.setBackgroundThrottling(false)` off. The macOS compositor watchdog (`packages/desktop/src/window/compositor-watchdog/index.ts`) restarts the GPU process on stalls without pinning ProMotion displays at 120 Hz.
- On Wayland/ChromeOS, `showWindowWhenReady` (`packages/desktop/src/window/show-when-ready.ts`) works around `ready-to-show` never firing on hidden windows.

## Worktree scripts and `paseo.json`

Lifecycle commands (`worktree.setup`, `worktree.teardown`) run in `bash` on macOS/Linux and PowerShell `-NoProfile` on Windows. Use `node ./scripts/<name>.mjs` instead of POSIX syntax or `.sh` scripts.

`portScript` executes directly without a shell, so point it at a binary or shebang script rather than an inline command or pipeline.

## Built packages and Metro

Workspace imports resolve to compiled `dist/` output. The fork's `npm run typecheck` reads the source and needs no build ([Typecheck](#typecheck)); for everything else, rebuild the producer first:

```bash
npm run build:client       # protocol -> client
npm run build:server-deps  # highlight -> relay -> protocol -> client -> plugin
npm run build:server       # server-deps -> server -> cli
npm run build:app-deps     # client, highlight, expo-two-way-audio, plugin
```

`packages/app/metro.config.cjs` disables Watchman intentionally; distro Watchman differences break production exports.

## Dependency patches and overrides

- `patches/*.patch` runs only when the package is listed in `scripts/postinstall-patches.mjs` (`patchedPackages`). Patch both `src/` (Metro) and `lib/` (Node/Vitest) so app bundles and tests agree.
- Declare tooling that peer-depends on `expo` or `react-native` in root `devDependencies`. npm ignores root `overrides` inside workspace-local `node_modules` (#7730).

## Dependency signature audit

`npm audit signatures` fetches `/-/npm/v1/attestations/<name>@<version>`, which Cloudflare caches for a year. An edge that cached the response before npm attached the publish attestation fails with `EMISSINGSIGNATUREKEY` even though the registry signature is valid.

Confirm by comparing `content-length`, `cf-ray` colo, and attestation count across regions. Fix by replacing the version or pinning a clean one in root `overrides`, then inspect `resolved` lines in `package-lock.json` after `npm install --package-lock-only`.

Use range-qualified overrides (`{ "semver@^5": "5.7.2" }`) inside a parent override so grandchildren on another major are not downgraded.

## iOS simulator preview service

- Open `${PASEO_URL}/.sim`, not `serve-sim`'s raw port (`:3100`, view-only).
- Simulator.app is hidden every 250 ms by design.
- If `xcrun simctl` reports `unable to find utility "simctl"`, run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.

## Playwright MCP and web deploys

- Do not use browser back/forward in Playwright MCP; click UI elements or call `browser_navigate` with the full URL.
- Do not add casual service-worker caching to the web app. Paseo is a live control surface, and stale cached code strands users.

## Quick pointers

```bash
npm run cli -- ls -a -g   # runs packages/cli/src/index.js against .dev/paseo-home
npm run typecheck         # always run after changes
sqlite3 -readonly "$PASEO_HOME/paseo.db" "SELECT record_json FROM agents WHERE id = '{agent-id}'"
```

The globally installed `paseo` binary on macOS symlinks into the packaged desktop app, not this checkout. Session transcripts live at `~/.claude/projects/{cwd-with-dashes}/{session-id}.jsonl` and `~/.codex/sessions/{YYYY}/{MM}/{DD}/rollout-{timestamp}-{session-id}.jsonl`.

## In the fork

### Rows a debug reference points at

`npm run cli -- logs <id> --seq <n> --epoch <e> --context 2`

`logs --seq` takes the agent id, epoch, and seq from a Paseo debug reference and prints the projected timeline row whose `sourceSeqRanges` contain that seq, one JSON object per line, with `"target": true` on that row. One projected row can merge many seqs (a streamed assistant reply, a tool call and its completion), so any seq inside the row finds it. `--context <k>` adds the `k` rows displayed before and after it (default 0). A seq is only meaningful within its epoch: when `--epoch` differs from the agent's current epoch, the command fails and names both rather than matching a different row. `--subagent <subagentId>` searches that provider subagent's timeline, with `<id>` as the parent agent. `--seq` cannot be combined with `--follow`, `--tail`, `--filter`, or `--since`. There is no canonical-row view: the daemon keeps only projected rows (see [timeline-sync.md](timeline-sync.md)).

### The compositor watchdog

The watchdog asks the renderer for a frame. Each probe wakes three processes, so an idle window gets one every 30 seconds. For 30 seconds after anything that can follow a display wake, and for as long as frames are missing, there is one every 2 seconds: an unlock, a wake of the Mac, a display change, the window showing again, or the first input after half a minute without any. The last one stands in for display sleep without a lock, which macOS does not report. A stall after one of these is repaired in about 6 seconds. There is no probe while the screen is locked or the window is hidden or minimized; a covered window still gets its probe.

### Typecheck

`npm run typecheck` checks the files your change can reach and nothing else, so run it after every edit. The pre-commit hook runs the same command with `--bail`, which stops soon after the first error. You do not need to build packages first: a type change in `packages/protocol` reaches the server and the app directly.

- `npm run typecheck -- --force` forgets what it knows and checks everything.
- `npm run typecheck:full` is the plain compiler run of every package, about 6 GB and most of a minute on a quiet machine. GitHub Actions runs this one, so its answer never depends on the quick check.
- `npm run typecheck -- --light` fails instead of starting a big first check. Use it where memory is short.
- `npm run lint -- <files>` remembers the files that passed until something in the checkout changes. Run typecheck and lint before you commit, and the hook has nothing left to do.

In an Oh My Pi chat that works in this repo, both start by themselves after each edit, at the lowest priority (`.omp/extensions/after-edit.ts`), so your own run finds them done or goes on where they are. One checkout at a time on the whole machine, only when 6 GB are free, on the machine and under `agent.slice`, and not while the memory guard has paused the big jobs; otherwise your own run does the work. A Mac counts only empty memory as free, so there they mostly stay quiet. `touch ~/.paseo-fork-build/after-edit-off` turns them off.

The saved state is in `packages/*/.dev/typecheck`. The first check in a worktree starts from a copy of the closest worktree's state. If you think an answer is wrong, compare it with `typecheck:full` and report the edit that showed it; `--force` hides the evidence.

The quick check checks one file against the declarations of the others. It can miss an error only in three cases: a type is inferred in a circle through several files; a private member's type changes and another file reads it through a longer path such as `Parameters<typeof f>[0]["member"]`; an installed package lists all members of a global type, such as `keyof Window`, and the file that adds one is not loaded. GitHub's full check catches all three.

### Worktrees for fork work

`node scripts/fork-worktree.mjs add <slug> <branch>` takes a worktree made ahead of time, so it is ready at once. A new branch starts at the newest upstream commit fork `main` has, or at the base you name, as your checkout knows it, so fetch `origin` and `upstream` first. When nobody has built that base's packages yet, they are built in the background, and the worktree has an older build until then. Typecheck, lint and commit do not need the builds. A test of one package that uses another reads the older build until then, so only a test of what is new there has to wait; the command prints how to. When that build fails, the older one is removed, so such tests fail too; `.dev/package-build.log` says why. Only a new lockfile makes `add` wait for an install, and that install goes on from the last one: it fetches what differs, and packages whose patch changed come fresh. On the build host a systemd unit (`fork-worktree.mjs install`) does that install as soon as a fetch brings the lockfile; its log is `~/.paseo-fork-build/spares.log`. Stop the command and its install stops too. Making the spares also runs `git gc` once the repository holds more than 3,000 loose objects: above 6,700, git starts one itself on the first commit in every new worktree, and that commit waits seconds for it. `remove <slug>` refuses while work is left in it. A `git worktree add` by hand gives you a checkout without an install.

Every worktree hardlinks its `node_modules` from one read-only store. `npm ci` and `npm install` are safe, because npm replaces files. To try an edit inside a dependency, make that file your own first: `cp <file> <file>.own && mv -f <file>.own <file> && chmod u+w <file>`.
