# Testing

Tests prove user-visible or API-visible behavior. Work in vertical TDD slices (one test, one implementation, repeat), keep assertions deterministic (`toEqual`, no `toBeDefined` or conditional branches), and fix flaky tests instead of deleting them.

## Two test categories

1. **Unit tests with ports and adapters:** Inject external dependencies (DB, HTTP, process, clock, randomness, filesystem) and wire a typed in-memory fake. Do not use `vi.mock`, `vi.hoisted`, `vi.spyOn` on own exports, JSDOM, `@testing-library` component mounting, or the RN test renderer.
2. **Real end-to-end tests:** Real daemon, real network, and a real browser or isolated server.

## Fallible user actions

Every action that can fail must show pending, success, and actionable failure states in rendered UI. React Native Web's `Alert.alert()` is a no-op, so browser and Electron failures must use rendered UI. Failure tests assert what the user sees and can do next, not internal fields or logs.

## Packaged desktop smoke

The smoke harness is an external observer of the production launch path. Do not add a smoke-only branch to Electron main or start the daemon from the harness.

Linux CI runs on Ubuntu 24.04 twice: once with AppArmor user namespace restrictions enabled, once with user namespaces available. It tests `.deb`, AppImage (`--appimage-extract-and-run`), extracted tar, and RPM (`rpm --install --nodeps`, verifying payload and postinstall). Never `chmod 4755 chrome-sandbox` in the harness; run installers as root and launches as an ordinary user so restricted-host regressions stay visible.

```bash
PASEO_DESKTOP_SMOKE=1 PASEO_DESKTOP_SMOKE_ARTIFACT_DIR=/tmp/paseo-desktop-smoke \
  npm run build:desktop -- --publish never --linux --x64 --dir
```

### Undeclared peer dependencies break `app.asar`

`electron-builder` only walks declared production `dependencies`. A package importing a `peerDependency` passes hoisted workspace tests and then throws `ERR_MODULE_NOT_FOUND` inside `app.asar`. `packages/highlight/src/__tests__/dependency-closure.test.ts` catches this statically for `@getpaseo/highlight`. Keep web editor grammars under `packages/app/src/file-panels/source/editor/language/` (`.web` imports only), vendoring editor-extension parsers when needed.

## Desktop browser regression

On Linux, install `xvfb`, `xauth`, and `xdotool` (required for `Ctrl+W` delivery). Run:

```bash
npm run test:e2e:browser-tabs --workspace=@getpaseo/desktop
```

Set `PASEO_DESKTOP_BROWSER_PROFILES_ONLY=1` to run only the per-tab profile journey, and `PASEO_DESKTOP_BROWSER_E2E_ARTIFACT_DIR` to keep artifacts.

## File naming

| Suffix                | Purpose                                                                |
| --------------------- | ---------------------------------------------------------------------- |
| `*.test.ts(x)`        | Unit test (fast, no daemon)                                            |
| `*.posix.test.ts`     | POSIX-only unit test (skipped on Windows)                              |
| `*.browser.test.ts`   | Vitest browser mode test (Playwright, headless Chromium)               |
| `*.e2e.test.ts`       | Real-daemon E2E test                                                   |
| `*.real.e2e.test.ts`  | Real-provider E2E test (CI uses `OPENROUTER_API_KEY` only)             |
| `*.local.e2e.test.ts` | Local-only E2E test (local models, CLI logins, or non-OpenRouter APIs) |

## Real-provider tests and agent auth

Agent providers handle their own authentication. Never add auth checks, environment gates, or conditional skips to tests.

`packages/server/src/server/daemon-e2e/real-provider-test-config.ts` routes Claude, Codex, OpenCode, Pi, and OMP through `OPENROUTER_API_KEY` (the only provider secret CI permits, enforced by `scripts/ci-workflow.test.mjs`). Local-only exceptions:

- **Voice STT (`daemon-client.e2e.test.ts`):** OpenRouter expects a JSON body with base64 audio rather than the multipart upload the OpenAI SDK sends.
- **Codex MultiAgentV2:** OpenRouter rejects Codex collaboration-history items on parent follow-ups.
- **Pi and OMP:** When `~/.codex/auth.json` has tokens, those tests use that login instead of OpenRouter.

## Running tests locally

Never run full workspace test suites or the full Playwright suite locally. Run only the targeted file (`npx vitest run <path> --bail=1`) and leave broad sweeps to CI.

Playwright notes:

- Wait for Metro `/status` to return `packager-status:running` and fetch the document's scripts before running specs. Set `EXPO_UNSTABLE_HEADLESS=1` so Expo does not download the native DevTools shell into temporary homes.
- On Windows, spawn Node entrypoints through `process.execPath`, not `npx` or `.cmd` shims, and kill the process tree on teardown. The `asdf`-backed local Elixir relay stays POSIX-only.
- Tests that create projects or workspaces must delete those daemon records on close; deleting the temp directory alone leaks the record.

## Ad-hoc daemon testing

Use `createTestPaseoDaemon` and `DaemonClient` from `packages/server/src/server/test-utils/` to drive an isolated in-process daemon in tests. Never restart the main daemon on port `6767` or the dev daemon on port `6768`.

- Pass `appVersion: "0.1.45"` or newer to `DaemonClient` when testing non-legacy providers; older or missing versions hide them.
- Call `client.fetchAgents({ subscribe: {} })` when a test needs agent subscriptions; `daemon-test-context.ts` runs it automatically.
- Pass `providerOverrides` on `createTestPaseoDaemon` to override provider configuration in isolation.
- `createTestPaseoDaemon` is test-only. Executable daemon processes boot through `scripts/supervisor-entrypoint.ts` (which launches `daemon-worker.ts` and calls `createPaseoDaemon`).

## Server integration tests on Windows

CI runs the files in `test:integration:files` (`packages/server/package.json`). Ubuntu runs all of them plus `test:integration:named`; Windows runs the same list minus the `--exclude` entries in `.github/workflows/ci.yml` plus `test:integration:named:windows`.

A new file runs on Windows by default. Exclude a file only when every assertion is OS-independent WebSocket, RPC, or JSON behavior. Keep it on Windows when it covers process spawning or shutdown, PTYs, Git or worktrees, paths, file watching, or shells, when it caught a Windows-only bug, or when you are unsure.

## In the fork

### Property tests

A property test states a rule that holds for every input and lets [fast-check](https://fast-check.dev) make up the inputs. Write one when you fix a bug that a certain input or a certain order of events set off: the example test holds the case you saw, the property holds the cases you did not. `packages/server/src/server/agent/providers/omp/agent.history-purpose.test.ts` has both side by side.

```typescript
import { assert as assertProperty, asyncProperty } from "fast-check";

test("rule: every row of an old chat keeps the time it happened", async () => {
  await assertProperty(
    asyncProperty(chat, async (messages) => {
      expect(await replayedTimes(messages)).toEqual(messages.map((message) => message.time));
    }),
  );
});
```

- Import by name, as above. Lint refuses `fc.assert`.
- Put the `expect` inside braces. `(list) => expect(list).toEqual([])` returns the assertion, and fast-check counts any returned value but `true` as a failure.
- Name the test `rule: <one sentence>`, about what the user sees or what the daemon promises.
- Take the expected value from the rule. A test that computes it the way the code does passes when both are wrong.
- Let the generator reach the bug by itself: mix the odd values in with `oneof` and leave `examples:` out. Put the bug back and check that the property fails; a green property that never could fail looks the same as a good one.
- For a bug about order (a double tap, a late reply, two devices), let `commands` or `scheduler` pick the order, on fake timers.

The inputs are the same on every run: `scripts/property-tests.mjs` fixes the seed and 100 runs, and Vitest sends every `fast-check` import there. Tests outside Vitest (`scripts/*.test.mjs`, Playwright specs) import that file by path. Give a slow property fewer runs with `{ numRuns: 25 }` as the second argument of `assertProperty`; `PROPERTY_RUNS` still wins over it.

A failure prints the smallest input it found as `Counterexample:`, and above it `{ seed, path }`. To run only that input again, pass both as that second argument, and take them out when it is fixed. To look further than the fixed inputs:

```bash
PROPERTY_SEED=7 PROPERTY_RUNS=1000 npx vitest run <file> -t "rule: "
```

### GitHub repos made by tests

Tests that create real GitHub repos run only with `PASEO_TEST_GITHUB_REPOS=1`, never because `gh` is logged in: the repos land on that account, and a token without the `delete_repo` scope cannot remove them. Create one only through `createTempGithubRepoName` (server) or `createTempGithubRepo` (app specs), which refuse without the variable, and skip on `mayCreateGithubRepos()`.

### Playwright and temp folders

The specs one Playwright worker runs share its host: a name another spec attached that day comes back as `name-2.ext` ([uploads](architecture.md#uploads)), so a test that reads the name of an attached file gives the file a name no other test uses.

A server vitest run and an app e2e run each point the temp folder at one folder of their own and remove it at the end, so a test that forgets a temp dir does not fill the disk. A spec that needs its daemon to have its own HOME uses `testWithDaemonUserHome` (`e2e/support/daemon-user-home.ts`), never a `mkdtemp` at module level: that runs on every load and nothing removes it.

The e2e daemon gets its own fork update feed and usage store paths inside its temporary home, so what the machine has in the real ones never shows in a test. Outside GitHub Actions, e2e Metro runs with `TMPDIR` set to `<tmp>/paseo-e2e-metro`, so it never reads transforms a dev server cached with other env values.
