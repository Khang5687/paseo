# CLAUDE.md

Paseo monitors and controls local AI coding agents from mobile, web, desktop, and CLI.

## Guardrails

- **Never restart the main daemon (`6767`)** without permission; it hosts running agents, including yours.
- Dev uses `.dev/paseo-home` (`6768`); desktop and prod use `~/.paseo` (`6767`). See [docs/development.md](docs/development.md).
- **Never run the full test suite locally.** Run single files: `npx vitest run <file> --bail=1`. Never add auth checks to tests.
- **Cross-package type errors:** rebuild `dist` declarations first: `npm run build:client` (protocol, client) or `npm run build:server` (highlight, relay, protocol, client, server, CLI).
- **Formatting/lint (`oxlint`, `oxfmt`):** use `npm run typecheck`, `npm run lint`, `npm run format`, `npm run format:check` (file paths after `--`). Never call `oxfmt`, `oxlint`, or `eslint` directly.
- **Shipped `packages/server` imports:** use relative `.js` imports (including type imports); `tsc` keeps `@server/*` and Node has no alias resolver.
- **Releases:** merge normal PRs into `main`; see [release base and source](docs/release.md#release-base-and-source).
- **Protocol:** keep wire compatibility both ways, gate features on `server_info.features.*`, tag shims `COMPAT(name)`. Read [docs/protocol-compatibility.md](docs/protocol-compatibility.md) before touching `packages/protocol`.
- **Routing:** read [docs/expo-router.md](docs/expo-router.md) before changing routes, startup restore, or workspace selection.
- **Daemon logs:** `$PASEO_HOME/daemon.log`.

## Platform gating and hover

Default is cross-platform. Import `isWeb`, `isNative`, and `getIsElectron` from [`packages/app/src/constants/platform.ts`](packages/app/src/constants/platform.ts) (`@/constants/platform`). Never compare `Platform.OS === "web"` or gate layout on `Platform.OS`.

| Need                    | Gate                                                              |
| ----------------------- | ----------------------------------------------------------------- |
| DOM (`window`, tags)    | `isWeb`                                                           |
| Native APIs             | `isNative`                                                        |
| Electron bridge         | `getIsElectron()`                                                 |
| Phone vs tablet/desktop | `useIsCompactFormFactor()` (`@/constants/layout`)                 |
| Hover-to-show UI        | `isHovered \|\| revealsWithoutHover` (`useRevealsWithoutHover()`) |
| iOS or Android only     | `Platform.OS === "ios"` / `"android"`                             |

Prefer `.web.*`, `.native.*`, and `.electron.*` (`PASEO_WEB_PLATFORM=electron`) over large `if` blocks. `onHoverIn`/`onHoverOut` fail on native iOS/iPad, and iPad Safari reports `isWeb`; use the `View` pattern in [docs/hover.md](docs/hover.md).

## Docs index

"The docs" means `docs/`. Read what applies before editing:

- **Core & protocol:** [product](docs/product.md), [glossary](docs/glossary.md), [architecture](docs/architecture.md), [data-model](docs/data-model.md), [agent-lifecycle](docs/agent-lifecycle.md), [timeline-sync](docs/timeline-sync.md), [protocol-compatibility](docs/protocol-compatibility.md) (RPC names, zod-aot), [connected-hosts](docs/connected-hosts.md), [permissions](docs/permissions.md), [hub](docs/hub.md), [mcp-server](docs/mcp-server.md), [relay-endpoint-security](docs/relay-endpoint-security.md).
- **Providers & plugins:** [providers](docs/providers.md), [custom-providers](docs/custom-providers.md), [forge-providers](docs/forge-providers.md), [plugins](docs/plugins.md).
- **App & UI:** [design](docs/design.md), [hover](docs/hover.md), [unistyles](docs/unistyles.md), [floating-panels](docs/floating-panels.md), [keyboard-shortcuts](docs/keyboard-shortcuts.md), [expo-router](docs/expo-router.md), [notifications](docs/notifications.md), [chat-timeline](docs/chat-timeline.md) (scroll, reveal), [running-indicators](docs/running-indicators.md), [markdown-renderer](docs/markdown-renderer.md), [mobile-panels](docs/mobile-panels.md), [explorer-sidebar](docs/explorer-sidebar.md), [terminal](docs/terminal.md) (worker, rendering, perf), [i18n](docs/i18n.md) (app and website).
- **Craft, QA & ops:** [coding-standards](docs/coding-standards.md), [testing](docs/testing.md) (policy, ad-hoc daemon), [qa](docs/qa.md), [mobile-testing](docs/mobile-testing.md), [browser-capture-harness](docs/browser-capture-harness.md), [development](docs/development.md), [android](docs/android.md), [release](docs/release.md).
- **Fork only:** [fork-docs](docs/fork-docs.md) (one line per fork doc), [fork-integrator](docs/fork-integrator.md) ("Build it", releases, upstream sync, how the fork is installed and rolled back), [event-loop-stops](docs/event-loop-stops.md) (what held the daemon's thread).

Fork features with their own doc, `docs/<name>.md`; open it before you touch the feature: comfort, skins, back-forward, notes, by-the-way, questions, needs-you, owner-todos, run-tells, control-board, project-page, save-before-archive, script-jobs, spend, pause, hidden-chats, offline-files, downloads, media-streaming, photo-edit, code-notes, fork-updates, fork-releases, send-in-background, markdown-editor, realtime-voice, voice-readback, voice-send, voice-navigate, voice-side-helper, voice-attach-media, sidebar-project-strip, terminal-drawer, chat-outline, ready-at-push. [docs/fork-docs.md](docs/fork-docs.md) says what each holds.

## Fork workflow (Khang5687/paseo)

`origin` is the fork, `upstream` is getpaseo/paseo. Several agents work on this fork at the same time, each on one change. This section is the contract between them.

### The two branches that matter

| Branch          | What it is                                                                                       | Who writes to it                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `upstream/main` | The maintainer's code. Read-only.                                                                | Nobody here.                                                                                 |
| fork `main`     | `upstream/main` + every accepted change, one `--no-ff` merge per PR. Releases are built from it. | Only the integrator's merges (see Build it) and upstream syncs. Never commit to it directly. |

Everything else is a short-lived work branch.

### Starting a change

1. One change per branch. A change is one fix or one feature a maintainer could review alone in one sitting. If you are about to touch two unrelated subsystems, that is two branches.
2. Cut the branch from the newest upstream commit fork `main` has, not from fork `main` itself. `fork-worktree.mjs` in step 5 does it; by hand:
   ```bash
   git fetch origin && git fetch upstream
   git checkout -b <type>/<area>-<what> $(git merge-base origin/main upstream/main)
   ```
   `type` is `fix` or `feat`; `area` is the package or provider (`omp`, `app`, `server`, `plugin`). Examples: `fix/omp-compact-command`, `feat/omp-goal-command`.
   A branch cut from fork `main` carries every other change with it, and its upstream PR becomes unreviewable. One cut from `upstream/main` brings every upstream commit since the last sync into fork `main` when it merges; `fork-ready.mjs` refuses it.
3. If the change needs another unmerged change, cut from that branch instead and write `Stacked on #N` as the first line of the PR body. Merge order follows the stack.
4. Open the draft PR right away, before writing code, with a one-line body, and add your entry to the handoff file (see below). The PR list and `~/git/paseo-HANDOFF.md` are the registry of who is working on what; every agent checks both before cutting a branch.
5. Work in a worktree, not in the main checkout, so parallel agents never share a working tree:
   ```bash
   node scripts/fork-worktree.mjs add <branch-slug> <branch> [<base>]
   ```
   It makes `../paseo-<branch-slug>` on that branch, creating the branch from `<base>` (default: the commit of step 2) when it is new, with `node_modules`, built packages and typecheck state in place. Run nothing else before the first commit. Its `node_modules` files are shared with other worktrees and read-only; `docs/development.md` says how to try an edit in one.
   Each worktree has its own `.dev/paseo-home`; two dev daemons on the default port collide, so set `PASEO_LISTEN` or use the `/tmp/paseo-*-home` pattern when you need a daemon.

### While working

- Stay inside your change. If you find an unrelated bug, note it in your PR body under "Seen but not fixed" and move on. Someone else may already have a branch for it; check `gh pr list` and `git branch -r` before opening one.
- Do not rebase or force-push a branch that another agent's branch is stacked on. Add commits instead.
- Never edit fork `main`, `CLAUDE.md`'s process sections, or another agent's branch to make your change work. The integrator's merges under Build it are the only writes to `main`. If the only way forward is a change to shared ground, stop and ask.
- Shared surfaces that break parallel work when touched casually: `packages/protocol` (see protocol compatibility rules above), `OMP_HANDLED_BUILTIN_SLASH_COMMANDS`, event-mapper switch statements, `docs/` tables. If you must add to one, add; do not reorder or rename.
- Design for the phone. Every app change ships to iOS and Android, where the compact layout and touch are the normal case. Hover, right-click, and keyboard shortcuts do not exist on a phone, so a feature reachable only through them needs a touch path (a menu item, long-press, or visible control) or a "desktop only, because …" line in the PR body. The code rules are in Platform gating below.

### Finishing a change

1. Typecheck, lint, format, and run the specific test files you touched. Say what you ran in the PR body. For any change under `packages/app`, also fill in the platform table from [docs/qa.md](docs/qa.md#every-platform-it-affects). The owner's Mac has no iOS simulator or Android emulator, so the mobile check is the web app at the owner's phone's size, 360×792 with text size 15, and once more at 18 ([docs/qa.md](docs/qa.md#every-platform-it-affects) says where to set it): `useIsCompactFormFactor()` is breakpoint-based, so that renders the compact layout phones get. Reach the change by tapping, not hovering or right-clicking, and attach the screenshot. The iOS and Android rows then read `Not run (no device); phone-width web checked`, plus anything native-only you could not check: `.native` files, the soft keyboard, safe areas.
2. Write the PR body to a file, upstream-ready from the first draft: what was broken, why, what changed, how it was verified. The same branch is later opened against upstream with the body unchanged, so do not mention fork-only details in it.
3. Commit, then run one command in the PR's worktree and end your turn:
   ```bash
   node ~/git/paseo/scripts/fork-ready.mjs --notify "$PASEO_AGENT_ID" --title "<PR title>" --body-file <file>
   ```
   It pushes, opens or updates the PR, adds the handoff entry, and names everything the PR still lacks in one list (a missing `scripts/fork-features/<N>.json` it writes from the tests you touched: check it, commit, rerun). Then GitHub checks fork `main` with your PR and every other `ready` PR merged in, so two PRs that only break together show up now and not in the build. One message comes when the check ends. Green: the PR is marked ready, gets a comment with the run, and your handoff entry says `ready`. Red: the message names the failed files; fix them on the branch, commit, and run it again.
   `--draft` stops after the push, for the draft at the start of the work. `--note` and `--stacked` set those handoff lines. `--dry-run` changes nothing. Do these steps by hand only when the command is broken, and then never with `gh pr edit`, which fails on this repo: use `gh api -X PATCH repos/Khang5687/paseo/pulls/<N> -F body=@<file>`.
   The agent's job ends here. It does not merge, does not touch fork `main`, and does not fold its work into any other branch.
4. The integrator merges on "build it" (see Build it), with a merge commit, never squash or rebase:
   ```bash
   git merge --no-ff <branch> -m "Merge #N: <PR title>"
   ```
   The merge commit is what lets one change be reverted or cherry-picked later without touching the others.
5. Keep the branch after merge. It is reused for the upstream PR. Its worktree is removed on merge (see Build it); recreate it with `node scripts/fork-worktree.mjs add <slug> <branch>` when upstream asks for changes.
6. If a branch conflicts with `main` because an earlier PR merged first, fix it on the branch (`git merge main`, resolve, push), never with a fix-up commit on `main`. Every line of a change stays inside its own PR.

### The handoff file

Every agent on the fork reads and writes one file: `~/git/paseo-HANDOFF.md`. It lives outside the repository because each agent works on its own branch in its own worktree; a tracked file would have a different copy on every branch and conflict on every merge. The PR stays the record of what changed; the handoff file records what is ready to build and in what order.

The file has three sections: `## Open`, `## Merged`, `## Builds`. `fork-ready.mjs` writes your entry under `## Open` (see "Finishing a change"); its shape, for the lines you add by hand:

```markdown
### #7 feat/settle-workspace

- status: wip
- worktree: ~/git/paseo-settle-workspace
- stacked on: none
- shared surfaces: packages/protocol (new RPC workspace.settle.set)
- ships in: daemon + desktop app; Android needs a fork Android build
- note: none
```

- Edit only your own entry, in place. Never rewrite the file, reorder it, or touch another agent's entry, even one that looks stale. Two agents rewriting the whole file at once lose each other's edits.
- Keep the entry to these lines. Detail goes in the PR body.
- `status` is `wip`, `ready`, or `blocked: <reason>`. `fork-ready.mjs` sets `ready` when the check passed, with a `check:` line naming the commit, the PRs merged beside it, and the run.
- `shared surfaces` names anything listed under "While working" as shared ground, so the integrator can expect conflicts.
- A session that opens with a bare `continue` reads its own entry before asking the owner anything.

### Build it

When the owner says "build it", one agent integrates, and only that agent merges. If that is you, read [docs/fork-integrator.md](docs/fork-integrator.md) in full first and follow its "Build it" steps. Read the same doc before a release ("release"), before syncing with upstream, before you act on a message from `fork-build`, `fork-sync` or the nightly sync, and before you explain or change how the fork is built, installed or switched.

### Upstream PRs

A change goes to upstream only when the owner says so and when every dependency it has outside this repo (an OMP release, for example) is public. Open it from the same branch, against `getpaseo/paseo:main`, with the same body. If upstream asks for changes, make them on the branch, then merge the branch into fork `main` again.

### Fork vs plugin vs upstream

Decide where a change lives before writing it:

- **Plugin** (`docs/plugins.md`) when it is new behavior that needs no change to daemon, protocol, or app internals. Plugins never need the fork or upstream.
- **Fork branch** when it needs a change inside Paseo. Everything in this section applies.
- **OMP side** when the missing piece is an RPC or command OMP does not expose. Paseo cannot fake it; see `~/git/oh-my-pi` and open the change there first, then the Paseo branch that consumes it.

### Spawning an agent

Give every agent the same shape of brief. One job, one branch, one PR:

```
Task: <one sentence: what is broken or missing, and what done looks like>.
Branch: <type>/<area>-<what>, cut from the newest upstream commit fork main has, the default of `fork-worktree.mjs` (or "stacked on <branch>").
Worktree: ../paseo-<slug>; if it does not exist yet, `node scripts/fork-worktree.mjs add <slug> <branch>` in the main checkout.
Scope: only this. Note anything else you find in the PR body under "Seen but not fixed".
Mobile: check the change in the web app at 360×792 with text size 15, and once more at 18, reached by tapping, and fill in the docs/qa.md platform table in the PR body.
Done: PR against Khang5687/paseo main, body upstream-ready, green check, marked ready for review. Do not merge.
Finish: `node ~/git/paseo/scripts/fork-ready.mjs --notify "$PASEO_AGENT_ID" --title "..." --body-file <file>` (CLAUDE.md "Finishing a change"). It does the feature file, the handoff entry, the GitHub check and the ready mark.
Read CLAUDE.md "Fork workflow" first.
```

Start each one as a subagent in your own workspace (or an existing workspace of this repo on the host that runs it), never in a new Paseo workspace: `create_workspace` and `detached` agents make a sidebar chat of their own, and only a main agent the owner asked for gets one. Create the branch and worktree before the agent starts, or let it run the `fork-worktree.mjs add` line itself; the brief names them. Five agents with five such briefs produce five independent PRs and five handoff entries. The integrator merges the ready ones on "build it", and the owner opens upstream PRs from the same branches later.

### Fork features and fork-check

`scripts/fork-features/<N>.json` lists one fork PR merged on `main` with the test files and Playwright specs that prove it works (`tests`, `e2e`); `<N>` is the PR number and must equal the file's `pr` field. One file per PR, so two PRs in one build never touch the same file. `node scripts/fork-check.mjs` runs typecheck, lint, and those tests, and reports pass or fail per PR. Add `--e2e` for the specs (it starts its own Metro and daemon), `--pr <N>` to check one feature, `--no-static` to skip typecheck and lint, `--job` for one part of the check (`static`, `list`, `unit i/n`, `e2e i/n`; the GitHub jobs use it), `--results <file>` for per-file results as JSON. Build the workspace packages first (`node scripts/fork-prepare.mjs` installs and builds only what changed).

- Name tests that fail when the feature breaks. A file you only touched in passing does not prove anything.
- A PR with nothing to test (docs, build scripts) gets an `"untested": "<reason>"` instead.
- When upstream ships its own version of a fork feature and you delete ours, keep the entry and add `"retired": "<reason>"`. The check skips it.
- fork-check fails when a merged fork PR has no entry, a listed test no longer exists, or a file's `tests` or `e2e` is not a list of paths (`tests` is required; `[]` is valid). A missing test usually means upstream moved or deleted it, so find where the coverage went before you edit the list.
- How the build runs the check on GitHub, the e2e workers and how to rerun it: [docs/fork-integrator.md](docs/fork-integrator.md#the-check).

### Syncing with upstream

Never merge upstream into `main` yourself. A nightly timer on the build host does it, and only the owner, that timer, or an agent the owner asked syncs. `../paseo-sync` belongs to it. How it works and how to resolve a conflict: [docs/fork-integrator.md](docs/fork-integrator.md#syncing-with-upstream).

### Running the fork

The owner's Paseo.app and the daemons are their only way to reach their agents. For every agent:

- **Agents never install.** Only the owner runs `scripts/fork-update.sh` with `--install`, `--restart-now` or no flag, and only the owner passes `--now` to `scripts/fork-remote-daemon.sh` or `scripts/fork-daemon.sh`.
- **Never build or install the desktop app by hand**: no `electron-builder`, `npm run build:desktop`, `codesign` or `ditto` against `/Applications/Paseo.app`. The scripts do it.
- Daemon-only changes work with the store mobile app. App changes (composer, timeline UI) show only in fork-built clients.

The installed app, the daemon copies, remote hosts, signing, push and rollback: [docs/fork-integrator.md](docs/fork-integrator.md#running-the-fork).

## Writing docs

Code, types, and tests are the source of truth; default to zero edits in `docs/`. Put only un-encodable gotchas, philosophy, and runbooks in `docs/` — no code mirrors, file catalogs, user tutorials (`public-docs/`), or QA artifacts (`.artifacts/`). Delete stale paragraphs instead of expanding them; integrate, never append; one fact, one doc. Load `writing` before editing any doc. A doc about something only the fork has gets a row in `docs/fork-docs.md` and its name in the fork list above.
