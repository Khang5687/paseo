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

<<<<<<< 36424ec9cf960bf7f45c38a066183e7613eb87e7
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
| [docs/floating-panels.md](docs/floating-panels.md)                   | Anchored popovers — Portal/Modal escape for Android, lifecycle gates, keyboard-shared-value, status-bar offset, the flash      |
| [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md)             | The binding table, per-platform key sources, badges vs routing, iOS `UIKeyCommand` limits                                      |
| [docs/menus.md](docs/menus.md)                                       | The menu engine — popover vs sheet, submenu pages, hover intent, when a decision earns a submenu                               |
| [docs/drag-reorder.md](docs/drag-reorder.md)                         | Drag to reorder — `DraggableList` and its handle, the scroll view that must host the drag, grip placement, testing on a phone  |
| [docs/expo-router.md](docs/expo-router.md)                           | Expo Router route ownership, startup restore, and native blank-screen gotchas                                                  |
| [docs/notifications.md](docs/notifications.md)                       | Notification tap ownership, native replay and acknowledgement, startup handoff, and payload QA                                 |
| [docs/file-icons.md](docs/file-icons.md)                             | Material icon theme integration for the file explorer                                                                          |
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
| [docs/event-loop-stops.md](docs/event-loop-stops.md)                 | What held the daemon's thread: the `event_loop_stopped` log line, how to read it, naming more work                             |
| [docs/terminal-rendering.md](docs/terminal-rendering.md)             | Native terminal view: xterm owns the grid, cluster placement, emoji widths, mixed-direction limits, render regression          |
| [docs/timeline-sync.md](docs/timeline-sync.md)                       | Owned agent history, rewind retirements, live stream vs authoritative fetch, paged catch-up, client replica                    |
| [docs/agent-stream-performance.md](docs/agent-stream-performance.md) | Assistant text pipeline — coalescing window, paced reveal, why arrival lumps are smoothed at render                            |
| [docs/agent-stream-disclosure.md](docs/agent-stream-disclosure.md)   | Expand/collapse in the chat timeline — hold contract, native anchor sequence, frame spacing, render-window cost                |
| [docs/running-indicators.md](docs/running-indicators.md)             | Loader, status ring, tool-call shimmer — motion policy, compositor loops on web, native-driver clock, why not CSS keyframes    |
| [docs/markdown-renderer.md](docs/markdown-renderer.md)               | Shared Markdown engine, the vendored library fork, native selection, links, images and library constraints                     |
| [docs/native-text-selection.md](docs/native-text-selection.md)       | Native diagram grouping, selection boundaries and leading inline image limitations                                             |
| [docs/file-observation.md](docs/file-observation.md)                 | Recursive watcher ownership, Linux constraints, teardown invariants, and Parcel comparison                                     |
| [docs/testing.md](docs/testing.md)                                   | TDD workflow, determinism, real dependencies over mocks, test organization                                                     |
| [docs/qa.md](docs/qa.md)                                             | QA evidence bar for pull requests — platform matrix, version drift, performance, UI proof                                      |
| [docs/mobile-testing.md](docs/mobile-testing.md)                     | Maestro and mobile test workflows                                                                                              |
| [docs/mobile-panels.md](docs/mobile-panels.md)                       | Compact left/center/right panel ownership, worklet motion, gesture revisions, and Fabric constraints                           |
| [docs/explorer-sidebar.md](docs/explorer-sidebar.md)                 | Explorer sidebar, side-pane, and compact workspace sheet host contracts, lifecycle, placement, routing preferences             |
| [docs/ad-hoc-daemon-testing.md](docs/ad-hoc-daemon-testing.md)       | Isolated in-process daemon test harness                                                                                        |
| [docs/browser-capture-harness.md](docs/browser-capture-harness.md)   | Real-Electron browser screenshot harness and compositor-surface gotcha                                                         |
| [docs/android.md](docs/android.md)                                   | App variants, local/cloud builds, EAS workflows, version codes, F-Droid source builds and store metadata                       |
| [docs/docker.md](docs/docker.md)                                     | Running the daemon and bundled web UI in Docker, volumes, agent images, security                                               |
| [docs/release.md](docs/release.md)                                   | Release playbook, draft releases, completion checklist                                                                         |
| [docs/terminal-worker.md](docs/terminal-worker.md)                   | Terminal worker process model, socket/record/secret, protocol-bump rule and draining, the worker's file copy, Windows desktop  |
| [docs/terminal-activity.md](docs/terminal-activity.md)               | Terminal activity indicators — source-agnostic tracker, agent hook reporting, adding a new hook provider                       |
| [SECURITY.md](SECURITY.md)                                           | Relay threat model, E2E encryption, DNS rebinding, agent auth                                                                  |
| [public-docs/hub/security.md](public-docs/hub/security.md)           | Public Hub guide — trust boundaries, untrusted triggers, provider controls, and output authority                               |
| [docs/fork-docs.md](docs/fork-docs.md)                               | Docs about what only the fork has, one line each                                                                               |
| [docs/fork-integrator.md](docs/fork-integrator.md)                   | "Build it", releases, upstream sync, how the fork is installed and rolled back                                                 |

Fork features with their own doc, `docs/<name>.md`; open it before you touch the feature: comfort, skins, back-forward, notes, by-the-way, questions, needs-you, owner-todos, control-board, project-page, save-before-archive, script-jobs, spend, pause, hidden-chats, offline-files, downloads, photo-edit, code-notes, fork-updates, fork-releases, send-in-background, markdown-editor, realtime-voice, voice-readback, voice-send, voice-navigate, voice-side-helper, voice-attach-media, sidebar-project-strip, terminal-drawer, chat-outline, ready-at-push. [docs/fork-docs.md](docs/fork-docs.md) says what each holds.
=======
| Doc                                                                  | What's in it                                                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [docs/product.md](docs/product.md)                                   | What Paseo is, who it's for, where it's going                                                                                   |
| [docs/architecture.md](docs/architecture.md)                         | System design, package layering, WebSocket protocol, agent lifecycle, data flow                                                 |
| [docs/agent-lifecycle.md](docs/agent-lifecycle.md)                   | Agent states, parent/child relationships, archive semantics, tabs vs archive, subagents track                                   |
| [docs/data-model.md](docs/data-model.md)                             | File-based JSON persistence, Zod schemas, atomic writes, no migrations                                                          |
| [docs/glossary.md](docs/glossary.md)                                 | Authoritative terminology — UI label wins, no synonyms                                                                          |
| [docs/coding-standards.md](docs/coding-standards.md)                 | Type hygiene, error handling, state design, React patterns, file organization                                                   |
| [docs/design.md](docs/design.md)                                     | Design system — tokens, buttons, hierarchy, density, alignment rails, states, what's forbidden                                  |
| [docs/forms.md](docs/forms.md)                                       | Form architecture — non-React form model, form kit, load-state gating; the schedule form is the golden example                  |
| [docs/hover.md](docs/hover.md)                                       | Hover — the canonical pattern (plain View + onPointerEnter/Leave, separate inner Pressable) and the three ways agents break it  |
| [docs/unistyles.md](docs/unistyles.md)                               | Unistyles gotchas — `useUnistyles()` is forbidden, alternatives in order                                                        |
| [docs/floating-panels.md](docs/floating-panels.md)                   | Anchored popovers — Portal/Modal escape for Android, lifecycle gates, keyboard-shared-value, status-bar offset, the flash       |
| [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md)             | Action and keybinding registries, action scopes, overlay covers, plugin actions, key sources, badges, iOS `UIKeyCommand` limits |
| [docs/menus.md](docs/menus.md)                                       | The menu engine — popover vs sheet, submenu pages, hover intent, when a decision earns a submenu                                |
| [docs/drag-reorder.md](docs/drag-reorder.md)                         | Drag to reorder — `DraggableList` and its handle, the scroll view that must host the drag, grip placement, testing on a phone   |
| [docs/expo-router.md](docs/expo-router.md)                           | Expo Router route ownership, startup restore, and native blank-screen gotchas                                                   |
| [docs/notifications.md](docs/notifications.md)                       | Notification tap ownership, native replay and acknowledgement, startup handoff, and payload QA                                  |
| [docs/file-icons.md](docs/file-icons.md)                             | Material icon theme integration for the file explorer                                                                           |
| [docs/providers.md](docs/providers.md)                               | Adding a new agent provider end-to-end                                                                                          |
| [docs/forge-providers.md](docs/forge-providers.md)                   | Adding a git forge: registry/manifest, drop-in checklist, self-host/GHES, the two facts tiers                                   |
| [docs/custom-providers.md](docs/custom-providers.md)                 | Custom provider config: Z.AI, Alibaba/Qwen, ACP agents, profiles, custom binaries                                               |
| [docs/plugins.md](docs/plugins.md)                                   | Local plugin manifest, directory source config, RPCs, native surfaces, and attachment sources                                   |
| [docs/website-i18n.md](docs/website-i18n.md)                         | Website languages: locale URLs, translated Markdown pairs, `{#id}` anchors, Chinese style                                       |
| [docs/relay-endpoint-security.md](docs/relay-endpoint-security.md)   | Relay E2EE modes: Noise NK mapping, record framing, negotiation, the `requireProtectedSecurity` flag, close codes               |
| [docs/development.md](docs/development.md)                           | Dev server, build sync gotchas, CLI reference, agent state, Playwright MCP                                                      |
| [docs/rpc-namespacing.md](docs/rpc-namespacing.md)                   | WebSocket RPC naming convention — dotted namespaces and `.request`/`.response` pairs                                            |
| [docs/protocol-compatibility.md](docs/protocol-compatibility.md)     | Why app/daemon versions drift, protocol vs feature contract, capability gating, COMPAT tagging                                  |
| [docs/protocol-validation.md](docs/protocol-validation.md)           | zod-aot generated inbound WebSocket validation, patched compiler regressions, schema-purity rules                               |
| [docs/connected-hosts.md](docs/connected-hosts.md)                   | Daemon-owned host registrations, routed SDK scopes, identity and authority boundaries                                           |
| [docs/mcp-server.md](docs/mcp-server.md)                             | MCP Server for outside clients: `/mcp` on daemon port, ephemeral tunnel isolation, Bearer tokens in SQLite, access presets      |
| [docs/permissions.md](docs/permissions.md)                           | Semantic daemon permissions, principals, credentials, pairing invitations, and Hub authority                                    |
| [docs/terminal-performance.md](docs/terminal-performance.md)         | Terminal latency pipeline, coalescing/backpressure invariants, benchmark + perf spec usage                                      |
| [docs/terminal-rendering.md](docs/terminal-rendering.md)             | Native terminal view: xterm owns the grid, cluster placement, emoji widths, mixed-direction limits, render regression           |
| [docs/timeline-sync.md](docs/timeline-sync.md)                       | Owned agent history, rewind retirements, live stream vs authoritative fetch, paged catch-up, client replica                     |
| [docs/agent-stream-performance.md](docs/agent-stream-performance.md) | Assistant text pipeline — coalescing window, paced reveal, why arrival lumps are smoothed at render                             |
| [docs/agent-stream-disclosure.md](docs/agent-stream-disclosure.md)   | Expand/collapse in the chat timeline — hold contract, native anchor sequence, frame spacing, render-window cost                 |
| [docs/running-indicators.md](docs/running-indicators.md)             | Loader, status ring, tool-call shimmer — motion policy, compositor loops on web, native-driver clock, why not CSS keyframes     |
| [docs/markdown-renderer.md](docs/markdown-renderer.md)               | Shared Markdown engine, the vendored library fork, native selection, links, images and library constraints                      |
| [docs/native-text-selection.md](docs/native-text-selection.md)       | Native diagram grouping, selection boundaries and leading inline image limitations                                              |
| [docs/file-observation.md](docs/file-observation.md)                 | Recursive watcher ownership, Linux constraints, teardown invariants, and Parcel comparison                                      |
| [docs/testing.md](docs/testing.md)                                   | TDD workflow, determinism, real dependencies over mocks, test organization                                                      |
| [docs/qa.md](docs/qa.md)                                             | QA evidence bar for pull requests — platform matrix, version drift, performance, UI proof                                       |
| [docs/mobile-testing.md](docs/mobile-testing.md)                     | Maestro and mobile test workflows                                                                                               |
| [docs/mobile-panels.md](docs/mobile-panels.md)                       | Compact left/center/right panel ownership, worklet motion, gesture revisions, and Fabric constraints                            |
| [docs/explorer-sidebar.md](docs/explorer-sidebar.md)                 | Explorer sidebar, side-pane, and compact workspace sheet host contracts, lifecycle, placement, routing preferences              |
| [docs/ad-hoc-daemon-testing.md](docs/ad-hoc-daemon-testing.md)       | Isolated in-process daemon test harness                                                                                         |
| [docs/browser-capture-harness.md](docs/browser-capture-harness.md)   | Real-Electron browser screenshot harness and compositor-surface gotcha                                                          |
| [docs/battery-meter.md](docs/battery-meter.md)                       | Processor time of the desktop app, case by case, before and after a change; runs on GitHub                                      |
| [docs/android.md](docs/android.md)                                   | App variants, local/cloud builds, EAS workflows, version codes, F-Droid source builds and store metadata                        |
| [docs/docker.md](docs/docker.md)                                     | Running the daemon and bundled web UI in Docker, volumes, agent images, security                                                |
| [docs/release.md](docs/release.md)                                   | Release playbook, draft releases, completion checklist                                                                          |
| [docs/terminal-worker.md](docs/terminal-worker.md)                   | Terminal worker process model, socket/record/secret, protocol-bump rule and draining, the worker's file copy, Windows desktop   |
| [docs/terminal-activity.md](docs/terminal-activity.md)               | Terminal activity indicators — source-agnostic tracker, agent hook reporting, adding a new hook provider                        |
| [SECURITY.md](SECURITY.md)                                           | Relay threat model, E2E encryption, DNS rebinding, agent auth                                                                   |
| [public-docs/hub/security.md](public-docs/hub/security.md)           | Public Hub guide — trust boundaries, untrusted triggers, provider controls, and output authority                                |
>>>>>>> test/desktop-battery-meter

### Writing docs

- **Integrate, don't append.** Find the doc that owns the subject and rewrite the part that is now wrong. The standard failure is finishing a task and adding a paragraph to the bottom of the closest-looking doc; ten tasks later the doc is a pile of paragraphs in discovery order. `docs/custom-providers.md` is what that looks like.
- **Don't document logic.** Prose that restates code drifts from the code and loses. Write down what the code can't tell you: why something is shaped the way it is, the gotcha that cost an afternoon, conventions nothing enforces, constraints that span packages or versions. If a reader could get it in two minutes by opening the file, cut it.
- **One fact, one doc.** Every other mention is a link. If you are about to write the same paragraph in two docs, one of them is a link.
- **Respect the layers.** `CONTRIBUTING.md` and this file name things and link out. Activity docs like `docs/qa.md` and `docs/testing.md` set the bar for a kind of work. Subject docs like `docs/unistyles.md` own one thing completely. A layer never re-explains the one below it.
- **One subject per doc.** If the subject doesn't fit in a sentence, split the doc. A section per provider, vendor, or platform is a table plus one worked example.
- **Delete.** Obsolete sections go. Prefer a `packages/app/src/thing.ts:120` reference over a pasted block.
- **New doc?** Add a row to the table above (a doc about something only the fork has: a row in `docs/fork-docs.md`, and its name in the list under the table) and link it from the docs that should send readers there.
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
