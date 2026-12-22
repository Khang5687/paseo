# CLAUDE.md

Paseo is a mobile app for monitoring and controlling your local AI coding agents from anywhere. Your dev environment, in your pocket. Connects directly to your actual development environment — your code stays on your machine.

**Supported agents:** Claude Code, Codex, GitHub Copilot, OpenCode, Pi, Antigravity, and Muse Code.

## Repository map

This is an npm workspace monorepo:

- `packages/server` — Daemon: agent lifecycle, WebSocket API, MCP server
- `packages/app` — Mobile + web client (Expo)
- `packages/cli` — Docker-style CLI (`paseo run/ls/logs/wait`)
- `packages/relay` — E2E encrypted relay for remote access
- `packages/desktop` — Electron desktop wrapper
- `packages/website` — Marketing site (paseo.sh)

## Docs

`docs/` is the source of truth for system-level and process-level knowledge. **"The docs", "check the docs", or "check the X docs" always mean this directory — not the web.** Look here before fetching anything online; the docs capture gotchas and conventions you cannot derive from the code or external sources.

At the start of non-trivial work, list `docs/` and skim anything relevant to the task.

| Doc                                                                  | What's in it                                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [docs/product.md](docs/product.md)                                   | What Paseo is, who it's for, where it's going                                                                                  |
| [docs/architecture.md](docs/architecture.md)                         | System design, package layering, WebSocket protocol, agent lifecycle, data flow                                                |
| [docs/agent-lifecycle.md](docs/agent-lifecycle.md)                   | Agent states, parent/child relationships, archive semantics, tabs vs archive, subagents track                                  |
| [docs/data-model.md](docs/data-model.md)                             | File-based JSON persistence, Zod schemas, atomic writes, no migrations                                                         |
| [docs/glossary.md](docs/glossary.md)                                 | Authoritative terminology — UI label wins, no synonyms                                                                         |
| [docs/coding-standards.md](docs/coding-standards.md)                 | Type hygiene, error handling, state design, React patterns, file organization                                                  |
| [docs/design.md](docs/design.md)                                     | Design system — tokens, buttons, hierarchy, density, alignment rails, states, what's forbidden                                 |
| [docs/forms.md](docs/forms.md)                                       | Form architecture — non-React form model, form kit, load-state gating; the schedule form is the golden example                 |
| [docs/hover.md](docs/hover.md)                                       | Hover — the canonical pattern (plain View + onPointerEnter/Leave, separate inner Pressable) and the three ways agents break it |
| [docs/unistyles.md](docs/unistyles.md)                               | Unistyles gotchas — `useUnistyles()` is forbidden, alternatives in order                                                       |
| [docs/comfort.md](docs/comfort.md)                                   | Comfort switch: its five parts, where each is read, what the warm tint does not cover, check route                             |
| [docs/skins.md](docs/skins.md)                                       | Background skins — canvas tokens vs opaque surfaces, contrast gate, device cache, accessibility fallbacks                      |
| [docs/floating-panels.md](docs/floating-panels.md)                   | Anchored popovers — Portal/Modal escape for Android, lifecycle gates, keyboard-shared-value, status-bar offset, the flash      |
| [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md)             | The binding table, per-platform key sources, badges vs routing, iOS `UIKeyCommand` limits                                      |
| [docs/menus.md](docs/menus.md)                                       | The menu engine — popover vs sheet, submenu pages, hover intent, when a decision earns a submenu                               |
| [docs/drag-reorder.md](docs/drag-reorder.md)                         | Drag to reorder — `DraggableList` and its handle, the scroll view that must host the drag, grip placement, testing on a phone  |
| [docs/expo-router.md](docs/expo-router.md)                           | Expo Router route ownership, startup restore, and native blank-screen gotchas                                                  |
| [docs/back-forward.md](docs/back-forward.md)                         | Back and Forward in wide headers: what counts as a place, archived places, why not the navigation stack, check route           |
| [docs/notifications.md](docs/notifications.md)                       | Notification tap ownership, native replay and acknowledgement, startup handoff, and payload QA                                 |
| [docs/notes.md](docs/notes.md)                                       | Notes on chat/terminal selections: host ownership, waiting-on events, shell integration coverage, the one-alert rule           |
| [docs/by-the-way.md](docs/by-the-way.md)                             | By the way: side questions to a forked copy of a working chat, topics, the 3-copy limit, Send to chat, Make it a chat          |
| [docs/questions.md](docs/questions.md)                               | ❓ questions in agent replies: how the daemon finds them, what answers one, the needs_input rule                               |
| [docs/needs-you.md](docs/needs-you.md)                               | Needs you: the page of every chat waiting on you, one Send for many chats, the purple count and its plugin items               |
| [docs/owner-todos.md](docs/owner-todos.md)                           | Your to-dos on Needs you: which `Left to do` items count, Run on their commands, Done that tells the chat                      |
| [docs/control-board.md](docs/control-board.md)                       | Control board: the full-screen `/board` page, what SEND hides, shared half answers, Start in board mode, check route           |
| [docs/project-page.md](docs/project-page.md)                         | Project page: one page per project, how it opens, where each part reads from, check route                                      |
| [docs/save-before-archive.md](docs/save-before-archive.md)           | Save before archive: the "save it first?" box, the host-side save and its 10-minute wait, "Not saved", check route             |
| [docs/script-jobs.md](docs/script-jobs.md)                           | Script jobs: a long script as a chat pill with time left and its log, the death rule, the end push, agent steps                |
| [docs/spend.md](docs/spend.md)                                       | Spend: what counts, counter resets, unknown cost, the spend warning and its one-per-window rule, Pause, check route            |
| [docs/hidden-chats.md](docs/hidden-chats.md)                         | Hidden chats: out of sight of every agent, who counts as an agent, cut links, owner drafts, check route                        |
| [docs/file-icons.md](docs/file-icons.md)                             | Material icon theme integration for the file explorer                                                                          |
| [docs/offline-files.md](docs/offline-files.md)                       | Saved on this device: where copies come from, pinning and limits, the workspace-less Saved file view                           |
| [docs/downloads.md](docs/downloads.md)                               | Where Download saves: the ask-where setting per platform, iOS Documents exposure, Android folder picker limit                  |
| [docs/photo-edit.md](docs/photo-edit.md)                             | Photo edit: the composer's crop and markup editor, native-only, shown-pixel marks, output cap, check route                     |
| [docs/code-notes.md](docs/code-notes.md)                             | Code notes: circling diff or file lines with the Pencil or a held line number, the note text the chat gets, check route        |
| [docs/fork-updates.md](docs/fork-updates.md)                         | Fork updates: the build host's feed, which builds reach the phone or Mac, the Update card, Restart, check route                |
| [docs/fork-releases.md](docs/fork-releases.md)                       | Fork releases: the GitHub page, tag, notes, the five attached apps, the Windows workflow, how to rerun                         |
| [docs/providers.md](docs/providers.md)                               | Adding a new agent provider end-to-end                                                                                         |
| [docs/forge-providers.md](docs/forge-providers.md)                   | Adding a git forge: registry/manifest, drop-in checklist, self-host/GHES, the two facts tiers                                  |
| [docs/custom-providers.md](docs/custom-providers.md)                 | Custom provider config: Z.AI, Alibaba/Qwen, ACP agents, profiles, custom binaries                                              |
| [docs/plugins.md](docs/plugins.md)                                   | Local plugin manifest, directory source config, RPCs, native surfaces, and attachment sources                                  |
| [docs/website-i18n.md](docs/website-i18n.md)                         | Website languages: locale URLs, translated Markdown pairs, `{#id}` anchors, Chinese style                                      |
| [docs/relay-endpoint-security.md](docs/relay-endpoint-security.md)   | Relay E2EE modes: Noise NK mapping, record framing, negotiation, the `requireProtectedSecurity` flag, close codes              |
| [docs/development.md](docs/development.md)                           | Dev server, build sync gotchas, CLI reference, agent state, Playwright MCP                                                     |
| [docs/rpc-namespacing.md](docs/rpc-namespacing.md)                   | WebSocket RPC naming convention — dotted namespaces and `.request`/`.response` pairs                                           |
| [docs/protocol-compatibility.md](docs/protocol-compatibility.md)     | Why app/daemon versions drift, protocol vs feature contract, capability gating, COMPAT tagging                                 |
| [docs/protocol-validation.md](docs/protocol-validation.md)           | zod-aot generated inbound WebSocket validation, patched compiler regressions, schema-purity rules                              |
| [docs/connected-hosts.md](docs/connected-hosts.md)                   | Daemon-owned host registrations, routed SDK scopes, identity and authority boundaries                                          |
| [docs/mcp-server.md](docs/mcp-server.md)                             | MCP Server for outside clients: `/mcp` on daemon port, ephemeral tunnel isolation, Bearer tokens in SQLite, access presets     |
| [docs/permissions.md](docs/permissions.md)                           | Semantic daemon permissions, principals, credentials, pairing invitations, and Hub authority                                   |
| [docs/terminal-performance.md](docs/terminal-performance.md)         | Terminal latency pipeline, coalescing/backpressure invariants, benchmark + perf spec usage                                     |
| [docs/terminal-rendering.md](docs/terminal-rendering.md)             | Native terminal view: xterm owns the grid, cluster placement, emoji widths, mixed-direction limits, render regression          |
| [docs/timeline-sync.md](docs/timeline-sync.md)                       | Owned agent history, rewind retirements, live stream vs authoritative fetch, paged catch-up, client replica                    |
| [docs/send-in-background.md](docs/send-in-background.md)             | Photo sends that survive Home and lost connections: the to-send list, no double send, the Android short service, check route   |
| [docs/agent-stream-performance.md](docs/agent-stream-performance.md) | Assistant text pipeline — coalescing window, paced reveal, why arrival lumps are smoothed at render                            |
| [docs/agent-stream-disclosure.md](docs/agent-stream-disclosure.md)   | Expand/collapse in the chat timeline — hold contract, native anchor sequence, frame spacing, render-window cost                |
| [docs/running-indicators.md](docs/running-indicators.md)             | Loader, status ring, tool-call shimmer — motion policy, compositor loops on web, native-driver clock, why not CSS keyframes    |
| [docs/markdown-renderer.md](docs/markdown-renderer.md)               | Shared Markdown engine, the vendored library fork, native selection, links, images and library constraints                     |
| [docs/markdown-editor.md](docs/markdown-editor.md)                   | Editable Markdown Preview: OpenMarkdown in the page and a WebView, byte-exact saves, table ticks, touch bar, check route       |
| [docs/native-text-selection.md](docs/native-text-selection.md)       | Native diagram grouping, selection boundaries and leading inline image limitations                                             |
| [docs/realtime-voice.md](docs/realtime-voice.md)                     | Realtime voice panel and the black screen: why it is a modal, double-tap wake rule, what back and Escape do                    |
| [docs/file-observation.md](docs/file-observation.md)                 | Recursive watcher ownership, Linux constraints, teardown invariants, and Parcel comparison                                     |
| [docs/testing.md](docs/testing.md)                                   | TDD workflow, determinism, real dependencies over mocks, test organization                                                     |
| [docs/qa.md](docs/qa.md)                                             | QA evidence bar for pull requests — platform matrix, version drift, performance, UI proof                                      |
| [docs/mobile-testing.md](docs/mobile-testing.md)                     | Maestro and mobile test workflows                                                                                              |
| [docs/voice-readback.md](docs/voice-readback.md)                     | Voice read-back: questions and permission prompts spoken, spoken answers, text cleaning, how to check it                       |
| [docs/voice-send.md](docs/voice-send.md)                             | Voice send: auto and "over" send modes, the beep and 2 s hold, spoken cancel, short words and the VAD, how to check it         |
| [docs/voice-navigate.md](docs/voice-navigate.md)                     | Voice navigate: "go to", "list chats", "go back" without a model, name matching, the per-socket memory, how to check it        |
| [docs/voice-side-helper.md](docs/voice-side-helper.md)               | Voice side helper: "Paseo, ..." questions answered by a separate read-only model, the pause rule, context cap, how to check it |
| [docs/voice-attach-media.md](docs/voice-attach-media.md)             | Voice attach media: "attach a photo" opens the picker, picks wait for the next spoken message, video path, mic while open      |
| [docs/mobile-panels.md](docs/mobile-panels.md)                       | Compact left/center/right panel ownership, worklet motion, gesture revisions, and Fabric constraints                           |
| [docs/explorer-sidebar.md](docs/explorer-sidebar.md)                 | Explorer sidebar, side-pane, and compact workspace sheet host contracts, lifecycle, placement, routing preferences             |
| [docs/sidebar-project-strip.md](docs/sidebar-project-strip.md)       | Project strip — desktop rail and compact chips, shared filter and order state, the waiting badge, where later features plug in |
| [docs/ad-hoc-daemon-testing.md](docs/ad-hoc-daemon-testing.md)       | Isolated in-process daemon test harness                                                                                        |
| [docs/browser-capture-harness.md](docs/browser-capture-harness.md)   | Real-Electron browser screenshot harness and compositor-surface gotcha                                                         |
| [docs/android.md](docs/android.md)                                   | App variants, local/cloud builds, EAS workflows, version codes, F-Droid source builds and store metadata                       |
| [docs/docker.md](docs/docker.md)                                     | Running the daemon and bundled web UI in Docker, volumes, agent images, security                                               |
| [docs/release.md](docs/release.md)                                   | Release playbook, draft releases, completion checklist                                                                         |
| [docs/terminal-worker.md](docs/terminal-worker.md)                   | Terminal worker process model, socket/record/secret, protocol-bump rule and draining, the worker's file copy, Windows desktop  |
| [docs/terminal-activity.md](docs/terminal-activity.md)               | Terminal activity indicators — source-agnostic tracker, agent hook reporting, adding a new hook provider                       |
| [docs/terminal-drawer.md](docs/terminal-drawer.md)                   | Chat terminal drawer — host-owned terminal ownership, focus rule, phone sheet snaps and swipes, check route                    |
| [SECURITY.md](SECURITY.md)                                           | Relay threat model, E2E encryption, DNS rebinding, agent auth                                                                  |
| [public-docs/hub/security.md](public-docs/hub/security.md)           | Public Hub guide — trust boundaries, untrusted triggers, provider controls, and output authority                               |

### Writing docs

- **Integrate, don't append.** Find the doc that owns the subject and rewrite the part that is now wrong. The standard failure is finishing a task and adding a paragraph to the bottom of the closest-looking doc; ten tasks later the doc is a pile of paragraphs in discovery order. `docs/custom-providers.md` is what that looks like.
- **Don't document logic.** Prose that restates code drifts from the code and loses. Write down what the code can't tell you: why something is shaped the way it is, the gotcha that cost an afternoon, conventions nothing enforces, constraints that span packages or versions. If a reader could get it in two minutes by opening the file, cut it.
- **One fact, one doc.** Every other mention is a link. If you are about to write the same paragraph in two docs, one of them is a link.
- **Respect the layers.** `CONTRIBUTING.md` and this file name things and link out. Activity docs like `docs/qa.md` and `docs/testing.md` set the bar for a kind of work. Subject docs like `docs/unistyles.md` own one thing completely. A layer never re-explains the one below it.
- **One subject per doc.** If the subject doesn't fit in a sentence, split the doc. A section per provider, vendor, or platform is a table plus one worked example.
- **Delete.** Obsolete sections go. Prefer a `packages/app/src/thing.ts:120` reference over a pasted block.
- **New doc?** Add a row to the table above and link it from the docs that should send readers there.
- Code-level facts belong in comments next to the code, not here.

### Doc voice

Plain and short. Second person. State the rule, then the reason when the reason isn't obvious. Match the doc you're editing.

Do not:

- Write a sentence to land a point. "It's not X, it's Y", "That's not a Z, that's a W", and every other setup-and-punchline shape.
- Add a clause that only asserts importance: "and that matters", "which is what keeps it working", "this is critical".
- Use "honest", "robust", "seamless", "powerful", "simply", "just", "delightful".
- Restate something you already said, in different words, for emphasis.
- Hedge with "generally", "typically", or "you may want to" when the answer is "do this".
- Clear your throat: "It's worth noting that", "In order to", "This section covers".

## Quick start

```bash
npm run dev                          # Start the dev daemon
npm run dev:app                      # Start Expo against the dev daemon
npm run dev:desktop                  # Start Electron desktop dev
npm run cli -- ls -a -g              # List all agents
npm run cli -- daemon status         # Check daemon status
npm run typecheck                    # Always run after changes
npm run lint                         # Always run after changes
npm run format                       # Auto-format with Biome
npm run format:check                 # Check formatting without writing
```

Repo dev commands use checkout-local state by default. In this checkout, `PASEO_HOME` resolves to `.dev/paseo-home`, and `npm run cli -- ...` targets that same dev home automatically. The packaged desktop app and production-style daemon keep using `~/.paseo` on port `6767`.

When Mo requests an APK, use `npm run build:apk:arm64` for an ARM64 build: writes `artifacts/paseo-dogfood-arm64.apk` with diagnostics without starting a device; `npm run build:apk` builds all four Android architectures.

See [docs/development.md](docs/development.md) for full setup, build sync requirements, and debugging.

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
2. Cut the branch from `upstream/main`, not from fork `main`:
   ```bash
   git fetch upstream
   git checkout -b <type>/<area>-<what> upstream/main
   ```
   `type` is `fix` or `feat`; `area` is the package or provider (`omp`, `app`, `server`, `plugin`). Examples: `fix/omp-compact-command`, `feat/omp-goal-command`.
   A branch cut from fork `main` carries every other change with it, and its upstream PR becomes unreviewable.
3. If the change needs another unmerged change, cut from that branch instead and write `Stacked on #N` as the first line of the PR body. Merge order follows the stack.
4. Open the draft PR right away, before writing code, with a one-line body, and add your entry to the handoff file (see below). The PR list and `~/git/paseo-HANDOFF.md` are the registry of who is working on what; every agent checks both before cutting a branch.
5. Work in a worktree, not in the main checkout, so parallel agents never share a working tree:
   ```bash
   git worktree add ../paseo-<branch-slug> <branch>
   ```
   A fresh worktree has no `node_modules` or built `dist` declarations, and the pre-commit hook runs format + full typecheck. Bootstrap before the first commit:
   ```bash
   npm ci
   NODE_OPTIONS=--max-old-space-size=6144 npm run build:server
   npm run build:plugin && npm run build --workspace=@getpaseo/expo-two-way-audio
   ```
   Without it the hook fails on missing `oxfmt`/`tsgo`/`zod-aot` and then on `@getpaseo/*` module declarations. `build:server` runs out of memory at Node's default heap, and the app's typecheck needs the two-way-audio declarations.
   Each worktree has its own `.dev/paseo-home`; two dev daemons on the default port collide, so set `PASEO_LISTEN` or use the `/tmp/paseo-*-home` pattern when you need a daemon.

### While working

- Stay inside your change. If you find an unrelated bug, note it in your PR body under "Seen but not fixed" and move on. Someone else may already have a branch for it; check `gh pr list` and `git branch -r` before opening one.
- Do not rebase or force-push a branch that another agent's branch is stacked on. Add commits instead.
- Never edit fork `main`, `CLAUDE.md`'s process sections, or another agent's branch to make your change work. The integrator's merges under Build it are the only writes to `main`. If the only way forward is a change to shared ground, stop and ask.
- Shared surfaces that break parallel work when touched casually: `packages/protocol` (see protocol compatibility rules above), `OMP_HANDLED_BUILTIN_SLASH_COMMANDS`, event-mapper switch statements, `docs/` tables. If you must add to one, add; do not reorder or rename.
- Design for the phone. Every app change ships to iOS and Android, where the compact layout and touch are the normal case. Hover, right-click, and keyboard shortcuts do not exist on a phone, so a feature reachable only through them needs a touch path (a menu item, long-press, or visible control) or a "desktop only, because …" line in the PR body. The code rules are in Platform gating below.

### Finishing a change

1. Typecheck, lint, format, and run the specific test files you touched. Say what you ran in the PR body. Then run `node scripts/fork-check.mjs` (the full fast check: typecheck, lint, and every fork feature's unit tests, no `--e2e`): a PR is ready only after it passes, not just its own tests. If a failure is not yours, say so in the PR body with the failing file. For any change under `packages/app`, also fill in the platform table from [docs/qa.md](docs/qa.md#every-platform-it-affects). The owner's Mac has no iOS simulator or Android emulator, so the mobile check is the web app at phone width (390×844): `useIsCompactFormFactor()` is breakpoint-based, so that renders the compact layout phones get. Reach the change by tapping, not hovering or right-clicking, and attach the screenshot. The iOS and Android rows then read `Not run (no device); phone-width web checked`, plus anything native-only you could not check: `.native` files, the soft keyboard, safe areas.
   Then add `scripts/fork-features/<N>.json` for your PR number (see "Fork features and fork-check") and run `node scripts/fork-check.mjs --pr <N>`.
2. Open the PR against fork `main`. Write it upstream-ready from the first draft: what was broken, why, what changed, how it was verified. The same branch is later opened against upstream with the body unchanged, so do not mention fork-only details in it.
3. Mark the PR ready for review, set your handoff entry to `ready`, and stop. The agent's job ends here. It does not merge, does not touch fork `main`, and does not fold its work into any other branch.
4. The integrator merges on "build it" (see Build it), with a merge commit, never squash or rebase:
   ```bash
   git merge --no-ff <branch> -m "Merge #N: <PR title>"
   ```
   The merge commit is what lets one change be reverted or cherry-picked later without touching the others.
5. Keep the branch after merge. It is reused for the upstream PR. Its worktree is removed on merge (see Build it); recreate it with `git worktree add ../paseo-<slug> <branch>` when upstream asks for changes.
6. If a branch conflicts with `main` because an earlier PR merged first, fix it on the branch (`git merge main`, resolve, push), never with a fix-up commit on `main`. Every line of a change stays inside its own PR.

### The handoff file

Every agent on the fork reads and writes one file: `~/git/paseo-HANDOFF.md`. It lives outside the repository because each agent works on its own branch in its own worktree; a tracked file would have a different copy on every branch and conflict on every merge. The PR stays the record of what changed; the handoff file records what is ready to build and in what order.

The file has three sections: `## Open`, `## Merged`, `## Builds`. When you open your draft PR, add one entry under `## Open`:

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
- `status` is `wip`, `ready`, or `blocked: <reason>`. Set `ready` only after the PR is marked ready for review and the checks in "Finishing a change" passed.
- `shared surfaces` names anything listed under "While working" as shared ground, so the integrator can expect conflicts.
- A session that opens with a bare `continue` reads its own entry before asking the owner anything.

### Build it

When the owner says "build it", one agent integrates. That agent is the only one that merges, and only then. "Build it except #N" leaves #N out.

1. Check disk first: `df -h /` needs at least 8 GB free. Below that, stop and ask the owner to free space; agents do not delete the owner's files to make room. Then read `~/git/paseo-HANDOFF.md`. Take every `## Open` entry with `status: ready`. Read each entry's `note:` line: it carries integration instructions (merge order, checks to run after the build).
2. On the build host (the Omen, main checkout `~/git/paseo`), on `main` with a clean tree, start the build in the background with the PRs in stack order, otherwise by PR number. The command refuses to start, and says why, when the checkout is off `main` or has uncommitted changes (an edit in the main checkout mid-build crashes the check, so nobody edits there while a build runs). Add `--dry-run` first to see what it would do; it changes nothing and still sends its message. When you leave nothing out, give `--checked` in place of the `--pr` list: the build host has probably built the ready PRs already, and then the build only pushes and publishes ([Built before you ask](docs/fork-updates.md#built-before-you-ask)). Name in your report any PR it says waits for the next build.
   Build host setup, once per host: run `mise trust` in the checkout and run every fork script as `mise exec -- <cmd>`, because a non-interactive SSH shell gets mise's global Node 26, whose npm skips install scripts (the APK then fails on missing tree-sitter grammars, and Playwright hangs installing its browser); and add `.scratch/` and `packages/app/.vitest-attachments/` to `.git/info/exclude`, because the e2e specs write there mid-run and the Mac app built after them is marked dirty, which `--install` skips.
   ```bash
   git checkout main
   node scripts/fork-build-bg.mjs --notify "$PASEO_AGENT_ID" --pr <N> --pr <M>
   ```
   `fork-build-bg.mjs` runs `scripts/fork-build.mjs` as a systemd user service (`paseo-fork-build-<time>`), so it outlives your turn; it refuses to start while another build runs. It pulls `origin/main`; merges upstream through `fork-sync --no-check` unless `main` already contains `upstream/main` (the nightly timer usually applied it) or a test merge conflicts; merges each PR as `Merge #N: <PR title>`; starts the check of the merged result on GitHub Actions, unless these exact files already passed there or are being checked (`fork-check-ahead.mjs` does that as PRs turn ready; see "Fork features and fork-check"), and runs `scripts/fork-prepare.mjs` (`npm ci` and the workspace builds, each only when its inputs changed) here. While GitHub checks, it runs the desktop build, this host's own daemon build, the APK (`scripts/fork-android-apk.mjs`) and the iPhone app (`scripts/fork-ios-ipa.mjs`) at the same time. It pushes `main` and publishes those builds only when the check passes; a red check throws them away. Remote hosts reached over SSH build after the push. When only JavaScript changed, the phone apps get new JavaScript in their last native build instead of a compile ([docs/fork-updates.md](docs/fork-updates.md#javascript-only-builds)). On Linux the desktop build is the Mac app, cross-built by `fork-update.sh --build-only` through `scripts/fork-mac-app.mjs` into `~/.paseo-fork-build/<time>/Paseo-mac-arm64.tgz`; its smoke launch runs on the Mac before install. On a Mac it is `fork-update.sh --build-only` with the smoke launch. It never installs or restarts anything. The summary, with per-step times and log paths, stays in `~/.paseo-fork-build/<time>/summary.md`.
   The command returns at once. End your turn: never poll, and never repeat `wait` calls, because each one resends the whole chat. When the build ends, one message arrives in your chat. On green it is the summary; on a conflict or a failed check it names the PRs and the next step. Logs are in `~/.paseo-fork-build/bg-<time>/` (`tail -f .../stderr.log` for progress; `systemctl --user stop paseo-fork-build-<time>` stops it). Run `node scripts/fork-build.mjs` directly only to debug the build itself.
3. Act on the summary:
   - **Skipped PRs.** Drafts, closed PRs and PRs that conflict are skipped and listed (a conflict names its files); set a conflicting entry to `blocked: conflicts with main after #M` (the summary names M). Conflicts are fixed on the branch, never on `main`: merge `origin/main` into it, resolve, push, then rerun the skipped PRs with the same background command. An older PR branch that still adds its entry to the deleted `scripts/fork-features.json` conflicts there; move the entry into `scripts/fork-features/<PR>.json` and drop the old-file edit.
   - **Upstream sync conflicts.** The build goes on without the sync; report it. The Paseo manager owns it (the weekly sync messages it, see "Syncing with upstream"): it resolves it with `fork-sync --apply`, itself or through a subagent in its own workspace, and asks the owner when a conflict needs a product call.
   - **Check failed.** Nothing was pushed, and local `main` still has the merges. Find the PR that broke it in the report (the GitHub report names failing fork PRs the same way the local one does, plus the run URL and the failed job), run `git reset --hard origin/main`, set that entry to `blocked: <reason>`, and rerun without it. A summary line "GitHub Actions not used (<reason>)" means the check ran on the build host instead: slower, not a failure. Fix the reason when it is a setting (Actions turned off for the repo; `fork-check.yml` not yet on `main`).
   - **Remote daemons.** For each host, `scripts/fork-remote-daemon.sh <host> restart`; the build host's own daemon is the host `local`. It returns at once and the host switches to the new build by itself once nothing there is working; never pass `--now`. Report each host as switched or pending (`scripts/fork-remote-daemon.sh <host> status`).
   - **Android APK.** The script builds the fork app ("Paseo Debug", `sh.paseo.debug`, arm64) to `~/Downloads/paseo-fork-main.apk` on the build host, refuses without `packages/app/.secrets/google-services.debug.json` and `packages/app/.secrets/eas.json` (without them the APK installs but never receives a push; see Running the fork), and checks package and version with `aapt2`. On Linux it uses the JDK and Android SDK that `.tool-versions` pins, from mise's install directory; Gradle downloads the SDK parts it needs once the licenses are accepted, and the script prints the `sdkmanager --licenses` command when they are not. `npm run build:apk` builds the production variant (`sh.paseo`), which is the wrong app here. It needs 6 GB free (its JS bundle step once took the disk from 9.7 GB to 122 MB) and runs beside the desktop build only with 14 GB free (8 GB desktop floor plus 6 GB); otherwise it waits for the desktop build or is skipped. If it was skipped, report it; once the owner frees space, run `node scripts/fork-android-apk.mjs` alone. The log's `full build: <reason>` line says why Gradle ran; `--full` forces it. It reruns `expo prebuild --clean` only when the native config changed and keeps `packages/app/android` between builds; agents may not delete it, so put the build dir size it prints in the report.
4. Move each merged entry to `## Merged` as one line (`#N branch: merge <sha>, <date>`) and keep the last 10. Add one line under `## Builds`: date, `main` sha, PRs included, smoke result, each remote host's result, APK path.
5. Remove the worktree of each merged entry: `git worktree remove ../paseo-<slug>`. Each worktree holds its own ~2.4 GB `node_modules`, so worktrees live only as long as their PR is open. Skip one that has uncommitted changes, unpushed commits, or an agent still working in it (`list_agents` cwd), and say so in the report. The branch stays. `../paseo-sync` is not a PR worktree; it stays.
6. Report to the owner what merged, what was skipped and why, the upstream sync result, which remote hosts switched or why not, the timing table, and the install steps: the Mac app (`scripts/fork-update.sh --install` on the Mac, any time; it fetches the build, smoke-launches it, the window restarts on the new build and the daemon switches once nothing is working) and the phone (copy `~/Downloads/paseo-fork-main.apk` from the build host to the phone and tap it; it updates Paseo Debug in place).

### Fork releases

When the owner says "release", start `npm run fork:release -- --notify "$PASEO_AGENT_ID"` in the main checkout and end your turn: it makes a GitHub release page with grouped notes and the phone, Mac, Linux and Windows apps, from the newest green fork build, with no model work. "Upstream release" is `docs/release.md`, a different thing. Details, reruns and failures: [docs/fork-releases.md](docs/fork-releases.md).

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
Branch: <type>/<area>-<what>, cut from upstream/main (or "stacked on <branch>").
Worktree: ../paseo-<slug>; if it does not exist yet, `git worktree add ../paseo-<slug> -b <branch> upstream/main`.
Scope: only this. Note anything else you find in the PR body under "Seen but not fixed".
Mobile: check the change in the web app at phone width (390×844), reached by tapping, and fill in the docs/qa.md platform table in the PR body.
Done: draft PR against Khang5687/paseo main, body upstream-ready, marked ready for review. Do not merge.
Handoff: add your entry to ~/git/paseo-HANDOFF.md when the draft PR opens; set it to ready when done.
Fork check: add scripts/fork-features/<PR number>.json (a single object: pr, title, tests, optional e2e) with the tests that prove the change.
Read CLAUDE.md "Fork workflow" first.
```

Start each one as a subagent in your own workspace (or an existing workspace of this repo on the host that runs it), never in a new Paseo workspace: `create_workspace` and `detached` agents make a sidebar chat of their own, and only a main agent the owner asked for gets one. Create the branch and worktree before the agent starts, or let it run the `git worktree add` line itself; the brief names them. Five agents with five such briefs produce five independent PRs and five handoff entries. The integrator merges the ready ones on "build it", and the owner opens upstream PRs from the same branches later.

### Fork features and fork-check

`scripts/fork-features/<N>.json` lists one fork PR merged on `main` with the test files and Playwright specs that prove it works (`tests`, `e2e`); `<N>` is the PR number and must equal the file's `pr` field. One file per PR, so two PRs in one build never touch the same file. `node scripts/fork-check.mjs` runs typecheck, lint, and those tests, and reports pass or fail per PR. Add `--e2e` for the specs (it starts its own Metro and daemon), `--pr <N>` to check one feature, `--no-static` to skip typecheck and lint, `--job` for one part of the check (`static`, `list`, `unit i/n`, `e2e i/n`; the GitHub jobs use it), `--results <file>` for per-file results as JSON. Build the workspace packages first (`node scripts/fork-prepare.mjs` installs and builds only what changed).

- Name tests that fail when the feature breaks. A file you only touched in passing does not prove anything.
- A PR with nothing to test (docs, build scripts) gets an `"untested": "<reason>"` instead.
- When upstream ships its own version of a fork feature and you delete ours, keep the entry and add `"retired": "<reason>"`. The check skips it.
- fork-check fails when a merged fork PR has no entry, a listed test no longer exists, or a file's `tests` or `e2e` is not a list of paths (`tests` is required; `[]` is valid). A missing test usually means upstream moved or deleted it, so find where the coverage went before you edit the list.
- `--e2e` starts the specs once typecheck and lint are done, beside the unit tests; `--bail` keeps the old order, specs only after everything else passes. Playwright workers come from `MemAvailable` when the specs start, less 5 GB kept for the unit tests and other agents: 1 worker below 6 GB, 2 from 6, 3 from 9 (so 3 workers need 14 GB available). Override with `--e2e-workers <n>` or `E2E_WORKERS=<n>`; without /proc/meminfo (macOS) it is 1. Each worker costs about 1.5 GB on top of Metro's 1.7 GB.
- **Where the build's check runs.** On GitHub Actions, not on the build host: `scripts/fork-check-github.mjs` pushes the merged commit to a throwaway branch `fork-check/<build id>`, dispatches `.github/workflows/fork-check.yml` from `main`, waits for the run (named `Fork check <build id> tree <tree id>`), and maps failed files back to fork PRs through the feature files; the summary has the run URL and the per-job result. When GitHub cannot run the check (Actions turned off, HTTP 422 or 404 on the dispatch, GitHub unreachable, the run never appearing, no answer for 5 minutes, or longer than 60 minutes) the build runs the local `fork-check --e2e --bail` and the summary says why. A check that ran and failed is a failure, never a fallback. `--no-github` and `--no-e2e` check locally. The nightly upstream sync (`fork-sync-nightly.mjs`) still checks locally.
- **Check PRs before a build** with `node scripts/fork-check-github.mjs --pr <N> [--pr <M>]`, from any checkout of the fork: it merges the PRs into fork `main` the way the build does, without touching a checkout, checks that merge on GitHub and prints the report. It exits 0 on a pass, 1 on a failure, 2 on a conflict, 3 when GitHub could not run it, and takes minutes, so run it in the background. One run at a time: a check fills the account's 20 job slots. A raw `gh workflow run` still works for a commit that contains fork `main`, but a run started that way never spares a later check.
- **A tree that passed is not checked again.** The record is GitHub's own list of passed runs of `fork-check.yml` on `main`: each names the git tree it checked, and its `static` job fails unless that is the tree it has. A build whose merged tree is on that list, at most 7 days old, skips the run and only checks that every merged PR has its feature file, which the history says and the tree does not. So a build of exactly the PRs you checked together, with `main` and upstream where they were, waits for no check. Any other tree is checked in full. `--force` on `fork-check-github.mjs` checks anyway.
- **The next build is checked before anyone asks.** `scripts/fork-check-ahead.mjs` makes the merge "build it" would make now (fork `main`, upstream when it merges cleanly, every PR whose handoff entry is `ready`, by number) and checks it on GitHub, so the build finds its tree passed. A user systemd path unit runs it when `~/git/paseo-HANDOFF.md` changes, and a timer every 2 minutes for what that file does not show (`main` moved, the check ended). When the list or `main` changes, it stops the check of the old merge; until a running fork build has pushed, it does nothing. GitHub's 20 machines are one check's worth, so a fork build's own check goes first: it stops the check ahead and the `--pr` checks (these start again by themselves), and never a run dispatched by hand. A build that comes before the check ends joins it; `fork-build-bg.mjs --checked` in place of the `--pr` list takes the newest merge that already passed, and what turned ready since waits for the next build. A PR that conflicts is left out, as the build leaves it out. A merge that failed is not checked again: the Paseo manager gets one message with the report, and fixing the branch or setting the entry to `blocked` starts a new check. "Build it except #N" is a different merge, so it is checked in full. `--dry-run` says which merge is next and what is known about it; the log is `~/.paseo-fork-build/ahead/ahead.log`. Install once per build host, from the main checkout: `node scripts/fork-check-ahead.mjs install` (`uninstall` removes it).
- **How the check is split.** 20 jobs that start together and need nothing from each other: `static` (typecheck, lint, the feature list), `unit i/n` and `e2e i/n`. Every job computes the same split from the feature files and from what each file took in earlier checks (`~/.paseo-fork-build/check-times.json` on the build host, sent along with the dispatch), and a listed file that no job reports fails the check. The specs run against an exported web app, as upstream's CI does it, with every test free to go to any worker of its job: a spec whose tests need their order says `test.describe.configure({ mode: "serial" })`. `node_modules` (keyed by the lockfile and patches), the built packages (keyed by their sources) and Metro's transforms come from caches, so the first check after a lockfile change takes a few minutes longer. When PRs touch a package's sources every job builds the packages for itself; only `static` checks their types while it does. When jobs drift apart, change the two counts in the workflow's matrix; together with `static` they stay at 20.
- The workflow file is read from `main`, so a change to it takes effect on the check after the one that merges it. To try it before, push your branch and run `fork-check-github.mjs --pr <N> --workflow-ref <your branch>`; such a run never counts as a pass for a build.

### Syncing with upstream

Never merge upstream straight into `main`. `node scripts/fork-sync.mjs` practice-merges `upstream/main` into fork `main` in a separate worktree, `../paseo-sync`, and writes a report to `~/.paseo-fork-sync/last-report.md`:

- upstream commits that change lines within 3 lines of code a fork PR wrote, grouped by PR. `git blame` on fork `main` names the PR, so this needs no upkeep. This is where upstream replaces or breaks fork work, so read it first. It cannot see a change in a file the fork never edited; the tests catch those.
- merge conflicts, each with the fork PR that wrote our side.
- the fork-check result on the merged tree, e2e included.

Without `--apply` it only rehearses. A user systemd timer on the build host (`paseo-fork-sync.timer`, 03:00 Asia/Bangkok) runs `scripts/fork-sync-nightly.mjs`, which runs `--apply-if-green`: when upstream merges cleanly and every check passes it pushes the merge, so `main` is usually level with upstream before "build it"; on conflicts it aborts the merge, on failures it leaves `main` alone. Exit 0 needs nobody. Exit 3 skips the night. Exit 1 (checks failed) or 2 (conflicts) waits for the weekly sync: upstream is pulled in once a week, on Sunday night (the 03:00 Monday run), because resolving it is paid model work. Only that run, or any run while upstream has a stable release (`vX.Y.Z`, no `-nightly`/`-beta`/`-rc`) newer than fork `main`'s `package.json` version, sends one message to the Paseo manager (the live agent labelled `topic=paseo-manager`) with the report path and why it came, once until the outcome changes (`~/.paseo-fork-sync/last-notified`). Other nights only log "clashes; waiting for the weekly sync on Sunday night". The manager starts a resolver only on that message or when the owner asks for an upstream fix sooner. The timer never starts an agent: one top-level agent per night became a new sidebar chat the owner never asked for, and two nights' resolvers made opposite calls on which message queue to keep, a choice only the owner makes. Install the timer once, from the main checkout, with `node scripts/fork-sync-nightly.mjs install` (`uninstall` removes it; its log is `~/.paseo-fork-sync/nightly.log`). `node scripts/fork-sync-nightly.mjs --dry-run` rehearses without pushing. `--apply` pushes the merge to `main` when every check passes; on conflicts it leaves the merge in `../paseo-sync`. Resolve conflicts and fix anything upstream broke there, as commits on top of the merge, then run `node scripts/fork-sync.mjs --apply --resume`. `--no-check` only merges and reports; `fork-build.mjs` uses it so one check covers the sync and the PRs together. With nothing to merge, no mode installs or checks anything. Exit codes: 0 up to date or green, 1 checks failed, 2 conflicts, 3 another fork-sync is already running (they share `../paseo-sync`; wait for it) or `../paseo-sync` holds hand-made work (below).

fork-sync never resets hand-made work in `../paseo-sync`: commits beyond the merge it left there itself (`~/.paseo-fork-sync/own-head.json`), or uncommitted changes, make it stop with exit 3; `fork-build` then builds without the sync. Finish the work with `--apply --resume`, or rerun with `--discard-local` to throw it away.

Only the owner, the nightly timer, or an agent the owner asked syncs. `../paseo-sync` is long-lived: it keeps its `node_modules` between runs, and `fork-prepare` reinstalls and rebuilds there only what changed. Open work branches do not need rebasing; they are still based on an older `upstream/main`, which is fine until their PR conflicts.

### Running the fork

`fork-update.sh` and `fork-remote-daemon.sh` act on the checkout they sit in, so they run from any folder by full path.

The owner runs a desktop app built from fork `main` in place of the published Paseo.app. The Mac does not build it: the build host does (see Build it), and the Mac names that host's SSH alias in `~/.paseo-fork-build-host`. On the Mac, `scripts/fork-update.sh --install` (or no flag) takes the newest Mac app the build host built from pushed fork `main`, checks its sha256 and signature, runs the packaged smoke launch on it from the download, and installs it to `/Applications/Paseo.app`. It runs from its own checkout, `~/git/paseo-install` (a worktree forced to `origin/main` on every run), so the owner's checkout can be dirty or on any branch ([docs/fork-updates.md](docs/fork-updates.md#the-install-checkout)). `--fetch-only` does the same up to the smoke launch, takes the newest build even when it is not of `main`, never touches the owner's checkout, and installs nothing. `--build-only` and `--no-sync` still build on the Mac when the build host is down. Without `~/.paseo-fork-build-host` the script builds on the Mac as before: no flag syncs upstream through `fork-sync --apply`, builds the macOS app and installs it; `--install` installs the last local build.

The Mac app builds on Linux because electron-builder packages a darwin bundle on any host. `scripts/fork-mac-app.mjs` does the parts it cannot: it puts the darwin-arm64 copies of the app's native packages into `node_modules`, signs with rcodesign using the fork's fixed self-signed certificate (ad-hoc when the certificate files are missing; see [Mac signing](docs/fork-updates.md#mac-signing)), and packs with `tar`, since zip on Linux breaks the frameworks' `Versions/Current` symlinks. A new native dependency fails the build with the Linux binary it left in the bundle; add its darwin-arm64 lockfile key to the script's list.

Install anytime, even while agents work. The daemon runs from its own copy of a build in `~/.paseo/fork-daemon/` (`scripts/fork-daemon.sh`), not from the app bundle, so installing restarts only the window. The daemon keeps running and switches to the new build by itself once nothing is working: no agent running or initializing, no running provider subagent, no pending permission, no queued message about to send, no schedule run in progress. It checks every 30 s and stops with `--keep-terminals`, so terminals survive. `scripts/fork-update.sh --restart-now` switches at once; restart recovery resumes the agents it interrupts. The wait logs to `~/.paseo/fork-daemon/swap.log`; `scripts/fork-daemon.sh status` shows the releases and a waiting switch, and `scripts/fork-daemon.sh rollback [--now]` goes back one release. A release whose daemon does not come up healthy is marked failed and the previous release starts again.

The app starts its daemon through `~/.paseo/fork-daemon/launch` when that file exists (`packages/desktop/src/daemon/external-daemon-launcher.ts`). It never captures a daemon started that way, so quitting the window leaves the daemon running whatever "Keep daemon running after quit" says, and an older daemon is attached to, not restarted. A daemon the app started from its own bundle, as every fork build before this flow did, cannot have the bundle replaced under it: the first `--install` stages the build, moves that daemon into its own copy once nothing is working, and leaves the window alone. Run `--install` again after that to update the window.

Fork builds have no update feed (`--dir` builds write no `app-update.yml`), so the app never auto-updates back to stock Paseo. The `[auto-updater] … app-update.yml` ENOENT lines in its log are expected. Builds are signed with the fork's self-signed certificate and not notarized. Fork builds update from the fork's own feed instead: the phone gets "Paseo update ready" and an Update card, the Mac window a Restart card that runs `fork-update.sh --install`; see [docs/fork-updates.md](docs/fork-updates.md).

The fork Android app ("Paseo Debug") gets push notifications through the owner's own Firebase project (`paseo-fork-98618`) and Expo project (`khangworks-team/voice-mobile`), since upstream's credentials cannot deliver to a fork build. Two gitignored files in the build host's main checkout turn it on: `packages/app/.secrets/google-services.debug.json` and `packages/app/.secrets/eas.json` (`projectId`, `owner`, read by `app.config.js`). Without them an APK builds fine but never receives a push. The FCM private key is uploaded to the Expo project's credentials; a private copy lives in `~/.paseo-fork-secrets/`.

The owner's Paseo.app is their only way to reach their agents. These rules come from a fork build that was installed under a running daemon and then could not open:

- **Build and install the desktop app only through `scripts/fork-update.sh`** (on the build host, through `fork-build.mjs`, which calls it). Do not run `electron-builder`, `npm run build:desktop`, `codesign`, or `ditto` against `/Applications/Paseo.app` by hand. Change the script instead, in its own PR.
- **Fork signing needs `hardenedRuntime=false`.** The fork's certificate, like an ad-hoc signature, has no Team ID; with hardened runtime on, library validation refuses to load `Electron Framework` and the app dies at launch with a `dyld … different Team IDs` error. The upstream `electron-builder.yml` turns hardened runtime on for notarized releases; the script overrides it.
- **Every install runs the packaged smoke launch**, which starts the app in an isolated home and port: a Mac build runs it as part of the build (`PASEO_DESKTOP_SMOKE=1`), and a build host's tarball runs it on the Mac before installing. An app that fails it is never installed. Do not skip it to save time.
- **Never replace the bundle under a process running from it.** Replacing the bundle under a running daemon leaves it running deleted code, which is why the daemon runs from `~/.paseo/fork-daemon/`. `--install` quits the window first and refuses while anything else but a terminal worker still runs from `/Applications/Paseo.app`. A daemon runs as `Paseo Helper`, so check its executable path, not its name.
- **Agents never install.** An agent may build (`--build-only`, which `fork-build.mjs` runs), fetch and smoke-test (`--fetch-only`), and report; only the owner runs `--install`, `--restart-now`, or the full script.
- **Keep the rollback.** Install moves the old app to `/Applications/Paseo.previous.app`. If the new app does not open: quit it, then `rm -rf /Applications/Paseo.app && mv /Applications/Paseo.previous.app /Applications/Paseo.app`; the daemon is not involved. `scripts/fork-daemon.sh rollback --now` rolls back the daemon. To diagnose, run `/Applications/Paseo.app/Contents/MacOS/Paseo` from a terminal; launch errors print there, not in a dialog.

Remote daemons the owner reaches over SSH (Omen) run fork `main` too, or their agents lose fork daemon features such as the daemon-owned queue: against a stock daemon the app falls back to a queue held in the app, which stops when that device sleeps. `scripts/fork-remote-daemon.sh <ssh-host> build|restart|rollback|npm` builds fork `main` in its own directory on the host and points the host's `paseo.service` at it through a systemd drop-in, leaving the owner's unit file alone; `npm` removes the drop-in and returns to the npm-installed daemon. `fork-build.mjs` builds every host listed in `~/.paseo-fork-remotes` (one SSH alias per line), and `fork-update.sh` on the Mac switches the hosts in the Mac's list on install. The build host lists itself as `local`: it never SSHes to itself, and runs the host side in a clean login environment as a transient systemd user service (`paseo-fork-<action>-*`, `KillMode=process` so the waiter outlives the call), so a waiter started by an agent inside `paseo.service` is not in that unit's control group when the switch stops it and does not inherit the agent shell's process limits (a scope did, and its syscall filter broke every switch). `restart`, `rollback` and `npm` return at once and leave a waiter on the host that switches once nothing there is working, by the same rule as the Mac (log: `~/paseo-fork/swap.log` on the host). The switch stops the daemon with `--keep-terminals`; the drop-in sets `KillMode=process`, since systemd otherwise kills the terminal worker with the rest of the unit. `--now` switches at once and is the owner's call; agents never pass it. Pair the phone with each remote host directly (`paseo daemon pair --relay` on the host), not through the Mac: a route through the Mac goes away when the Mac sleeps.

Daemon-only changes work with the store mobile app. App changes (composer, timeline UI) show only in fork-built clients.

## Release branches

Merge normal PRs into `main`, including while a beta soaks or a release is being finalized. Each
release builds in a short-lived release workspace from `origin/main` or a release tag; see
[release base and source](docs/release.md#release-base-and-source).

## Critical rules

- **NEVER restart the main Paseo daemon on port 6767 without permission** — it manages all running agents. If you're an agent, restarting it kills your own process.
- **NEVER assume a timeout means the service needs restarting** — timeouts can be transient.
- **NEVER add auth checks to tests** — agent providers handle their own auth.
- **Before changing app routes, startup routing, remembered workspace restore, or active workspace selection, read [docs/expo-router.md](docs/expo-router.md).**
- **NEVER run the full test suite locally.** The test suites are heavy and will freeze the machine, especially if multiple agents run them in parallel. Rules:
  - Run only the specific test file you changed: `npx vitest run <file> --bail=1`
  - Never run `npm run test` for an entire workspace unless explicitly asked.
  - If you must run a broad suite, pipe output to a file and read it afterward: `npx vitest run <file> --bail=1 > /tmp/test-output.txt 2>&1` then read the file.
  - Never re-run a test suite that another agent already ran and reported green — trust the result.
  - For full suite verification, push to CI and check GitHub Actions instead.
- Add tests to existing suites and reuse their npm scripts and CI jobs instead of creating feature-specific ones.
- **Always run typecheck and lint after every change.**
- **Build workspace packages before diagnosing cross-package type errors.** This repo consumes generated declarations across workspaces. If typecheck fails in a package that depends on another workspace, rebuild the owning stack first so `dist` declarations are current:
  - `npm run build:client` — rebuild protocol and client declarations.
  - `npm run build:server` — rebuild highlight, relay, protocol, client, server, and CLI when server/CLI types may be stale.
  - Do not patch inferred callback parameters or add local duplicate types just to silence stale declaration errors.
- **Run `npm run format` before committing.** This repo uses Biome for formatting. Do not manually fix formatting — let the formatter handle it.
- **Always use npm scripts for linting and formatting.** Do not run tools directly with `npx eslint`, `npx oxfmt`, `npx oxlint`, or package-local binaries. For targeted checks, pass file paths through the npm script:
  - `npm run lint -- packages/app/src/components/message.tsx`
  - `npm run format:files -- CLAUDE.md packages/app/src/components/message.tsx`
- **The protocol stays backward-compatible. Features don't have to.** Read [docs/protocol-compatibility.md](docs/protocol-compatibility.md) before touching `packages/protocol`. The short version:
  - **Protocol contract (always):** an old client parses messages from a new daemon, and a new daemon parses messages from an old client. New fields are optional; never narrow, never remove, never require. Wire schemas stay pure — no `.transform()`, `.catch()`, or `.preprocess()`.
  - **Feature contract (per-feature):** gate the capability once on `server_info.features.*`, then run the feature or tell the user to update the host. No fallback paths, no defensive branches.
  - **Every shim is tagged.** `// COMPAT(name): added in vX, remove after <date>` at the site that has to be deleted. `rg "COMPAT\("` is the cleanup backlog; untagged back-compat is permanent by accident.
  - **New RPCs use dotted namespaces with direction suffixes.** Follow [docs/rpc-namespacing.md](docs/rpc-namespacing.md): `domain.provider.operation.request` pairs with `domain.provider.operation.response`. Existing flat RPC names will migrate over time; don't add new ones.

## Platform gating

The app runs on iOS, Android, web (browser), and web (Electron desktop). Code is cross-platform by default. Gate only when you must. Import gates from `@/constants/platform`.

### The four gates

| Gate                       | Type      | When to use                                                                                                                 |
| -------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------- |
| `isWeb`                    | constant  | DOM APIs — `document`, `window`, `<div>`, `addEventListener`, `ResizeObserver`. This is the **exception**, not the default. |
| `isNative`                 | constant  | Native-only APIs — Haptics, `StatusBar.currentHeight`, push tokens, camera/scanner, `expo-av`.                              |
| `getIsElectron()`          | cached fn | Desktop wrapper features — file dialogs, titlebar drag region, daemon management, app updates, dock badges.                 |
| `useIsCompactFormFactor()` | hook      | Layout decisions — sidebar overlay vs pinned, modal vs full screen, single-panel vs split. From `@/constants/layout`.       |

### Decision matrix

| I need to...                                                   | Use                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Access DOM (`document`, `window`, `<div>`, `addEventListener`) | `if (isWeb)`                                                              |
| Use a native-only API (Haptics, push tokens, camera)           | `if (isNative)`                                                           |
| Use an Electron bridge (file dialog, titlebar, updates)        | `if (getIsElectron())`                                                    |
| Switch layout between phone and tablet/desktop                 | `useIsCompactFormFactor()`                                                |
| Show something on hover, always-visible on touch screens       | `isHovered \|\| revealsWithoutHover` (see [docs/hover.md](docs/hover.md)) |
| Gate to iOS or Android specifically                            | `Platform.OS === "ios"` / `Platform.OS === "android"` (rare, keep inline) |

### Rules

- **Default is cross-platform.** Don't gate unless you have a specific reason.
- **Prefer Metro file extensions over `if` statements.** When a module has fundamentally different implementations per platform, use `.web.ts` / `.native.ts` file extensions instead of runtime `if (isWeb)` branches. Metro resolves the correct file at build time — the unused platform code is never bundled. Reserve `if (isWeb)` for small, inline checks (a single line or a few props). If you find yourself writing a large `if (isWeb) { ... } else { ... }` block, split into separate files instead.
  ```
  hooks/
    use-audio-recorder.web.ts    ← uses Web Audio API
    use-audio-recorder.native.ts ← uses expo-audio
  ```
  Import as `@/hooks/use-audio-recorder` — Metro picks the right file automatically.
- **Use `.electron.ts` / `.electron.tsx` for Electron-only web modules.** Electron is still the Metro `web` platform, but desktop dev/build sets `PASEO_WEB_PLATFORM=electron`, so Metro first looks for `.electron.*` files and falls back to normal `.web.*` files. Use this when the implementation depends on Electron-only behavior such as `webviewTag`, desktop preload APIs, or the Electron bridge. Keep plain browser web in `.web.*`, and keep native fallbacks in the base file or `.native.*`.
  ```
  desktop/browser/pane/
    index.electron.tsx ← Electron <webview> implementation
    index.web.tsx      ← plain web fallback
    index.tsx          ← native fallback
  ```
  Import as `@/desktop/browser/pane` — Electron desktop gets the `.electron.tsx` file, browser web gets `.web.tsx`, and native gets the native/base implementation.
- **NEVER use raw DOM APIs without `isWeb` guard.** DOM APIs crash native. Casting a RN ref to `HTMLElement` is a red flag — ensure the block is web-only.
- For hover tracking, use the plain `View` pattern in [the hover guide](docs/hover.md).
- **Hover needs a mouse-like pointer.** React Native's `onHoverIn`/`onHoverOut` on `Pressable` does NOT fire on native iOS/iPad — the underlying W3C pointer events are behind disabled experimental flags. For hover-to-show UI (kebab menus, action buttons), call `useRevealsWithoutHover()` unconditionally, then use `isHovered || revealsWithoutHover` so the controls are always visible on touch screens and hover-to-show elsewhere. Don't use `isNative` for this: a native build is not the only touch-first surface, since a touch-first browser such as iPad Safari is `isWeb` but cannot hover.
- **Don't use Platform.OS as a proxy for layout capabilities.** Use breakpoints for layout decisions, not platform checks.
- **Import `isWeb`/`isNative` from `@/constants/platform`.** Never write `const isWeb = Platform.OS === "web"` locally.

## Debugging

Find the complete daemon logs and traces in the $PASEO_HOME/daemon.log
