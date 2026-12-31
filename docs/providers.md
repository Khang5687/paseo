# Providers

Write new providers as [plugins](../public-docs/plugins/providers.md). The adapters under `packages/server/src/server/agent/providers/` are existing integrations.

## Core and plugin

- A plugin owns the CLI transport, session state, catalog and capabilities. It needs no core manifest entry, factory or app icon map.
- The daemon owns executable resolution and applies the configured `command` and `env`.
- Keep vendor RPCs and SDK types inside the provider. Callers never learn which adapter they got.

## Turn lifecycle

- Close every loading timeline row before the turn's terminal event. A vendor can end a turn without completing its own items.
- A provider that accepts steering must discard unread steers on interrupt, or one of them resumes the stopped turn.
- A failed steer has an unknown outcome. Surface the error. Do not interrupt or retry. A steer the provider refuses was never taken, so the daemon itself offers it again ([details](agent-lifecycle.md#creating-and-messaging-agents)).
- `AgentManager` serializes option, model, thinking and mode changes. Providers add no queue of their own.
- Never dedupe the transcript by text, or invent an ID that the provider owns.

## Cancellation

Some providers cancel a whole session, not one turn. A cancel still in flight then kills the next run. Own the stop boundary inside the provider.

- Track the cancel on the session, and let it outlive the stop that issued it.
- Hold the daemon's new prompts until the cancel settles. Leave permission and question answers outside that gate, or an auto-approve deadlocks the stop.
- If the cancel fails, refuse new runs. Nothing proved that the old one stopped.

## Tool policy

Never refuse an agent because its provider cannot take the tool policy. `AgentManager` answers the permission requests. A native hint to the provider only adds approvals. Narrowing what the provider offers belongs to `providerOptions`.

## Catalog

- A draft metadata lookup must not create a provider session. It shows up as an empty session in import history.
- A catalog failure never erases or replaces the user's saved provider or model.

## Processes

Record every helper process that can outlive a session in the managed-process registry, as soon as you spawn it. Cleanup starts from those records. Never sweep by process name.

## Installation and updates

An update runs the vendor's own command. Paseo adds no release lookup, verification or rollback. An update does exactly what the same command does in a terminal.

Never run a real updater in development, because it replaces your CLI. Use fake executables.

## Fixtures

Capture Pi extension fixtures from the real extension. Record the package, version, source commit, Pi version and capture date.

## In the fork

### OMP

Listing commands for a running session calls OMP's `refresh_commands` RPC (at most once per 5 seconds, shared between concurrent callers) so skills installed after launch appear. OMP builds without that RPC rediscover through the `/reload-plugins` builtin, sent as a prompt, which runs locally and never reaches the model. Send it only when `get_available_commands` lists it as a `builtin`; otherwise the text becomes a user message.

OMP's rpc mode will not open a session whose recorded model OMP no longer has: it exits with `SessionModelRestoreError: Could not restore model <id>` where the TUI would fall back. An explicit `--model` skips that restore. A chat with a chosen model is always started with `--model`, so only a chat with none can hit this: `resumeSession` then starts OMP once more on its default model, stores it, and adds a warning after the replayed history. Only that error is retried, once.

**Stand-in models.** A chat keeps the model it is set to. When that model cannot be used, OMP walks its own `retry.fallbackChains`; Paseo never names a model outside that list and has no list of its own. `model_changed` carries `configuredModel`, so the stand-in is shown (`runtimeInfo.model`) and never saved (`config.model`). Paseo adds a line at the switch and at the return, and the integration extension adds a note to each request of a stand-in model that tells it to hold off on risky actions. OMP does not walk the list for a model missing from its catalog (`--model` exits with `Model "…" not found`), so Paseo reads the list with `omp config get retry.fallbackChains --json` and starts OMP with all of it in `--model`. Returning relies on OMP's default `retry.fallbackRevertPolicy` (`cooldown-expiry`); after a 401, 429 or 529 a running process stays on the stand-in until OMP's cooldown ends.

To check again with a real `omp` and no paid calls: give it an empty `HOME` holding a `config.yml` with a `retry.fallbackChains` list, point the providers' `baseUrl` in `models.yml` at a local fake server, give only the second provider a key, and prompt a chat set to the first. Add the first provider's login to see it return; set `disabled_cause` on its `auth_credentials` row in `agent.db` to see it leave again.

Serialize every OMP host definition with an explicit `loadMode`; omitting the field makes OMP mount non-built-in names under `xd://` instead. `OMP_ESSENTIAL_PASEO_TOOLS` in `omp/host-tools.ts` names the talk tools (`create_agent`, `send_agent_prompt`, ...) that stay `"essential"`, so their schemas ride in every request. Everything else is `"discoverable"`: OMP mounts it as a bash command (setting `tools.commands`, needs the `bash` tool active) and the schema leaves the request. Plugin tools opt out through `alwaysLoaded`.

### Native session copies

`ask_agent` needs optional `AgentClient.forkNativeSession(handle)`: a full copy of the durable session that a second session resumes while the source keeps running, possibly mid-turn. The fork must never write to the source; rewind's in-place branching does not qualify. Return the provider's read-only mode (reads run without approval, everything else asks, and the caller denies) and a `discard` that deletes the copy. Also implement `discardNativeFork(handle)`, the same deletion from the handle alone: a daemon that dies mid-thread loses the `discard` closure, and the next start deletes the leftover fork through this method. Claude forks through the SDK, Codex through `thread/fork` (persisted, because an ephemeral fork cannot be resumed from another app-server process), OpenCode through `session.fork`, and OMP through `omp --fork`. Pi and ACP providers do not fork yet, so `ask_agent` refuses their agents.

### Background jobs and turns

A turn ends when the provider's run ends, not when its background work does. An agent can start a job that outlives its reply, such as OMP's `bash` or `eval` with `async: true`. Complete the turn when the run ends, so the agent goes idle and queued messages are sent. When the job's result wakes the provider, report that run as a turn of its own; `AgentManager` tracks it as an autonomous run. A provider with `steerActiveTurn` names the run with a `turnId` of its own and accepts that id for a steer (`autonomousTurnId` in the OMP and Pi adapters). Without a `turnId` the manager makes one up, the provider refuses every steer for it, and messages wait until the run ends. Holding the turn open until the job ends keeps the chat on "working" for the job's whole life and holds every queued message back. OMP marks this end `isTerminal: false`, the same as a real continuation (todo or plan reminder, queued steer, IRC), and only `awaitingAsyncWork: true` tells the two apart (`endsOmpRun` in `packages/server/src/server/agent/providers/omp/agent.ts`). To check it with a real OMP, run a dev daemon with its own `PASEO_HOME` and port, ask an OMP agent to run `bash` with `async: true` (`sleep 90; echo done`) and end its reply: the agent goes idle within a few seconds, a message sent with `queue` starts a turn at once, and when the job ends the agent wakes and replies in a new turn.

### Compaction rows

A compaction row ends with what the provider said: `preTokens` and `postTokens` only as reported, never computed, and `outcome` with a `reason` when it failed or was stopped. The row is the only place that says so. Do not add an assistant message or fail the turn for it; `compactionEndEvents` (`providers/compact-command.ts`) adds the error row that clients without `outcome` need. Run `/compact` in a way that Stop can reach: OMP's `compact` RPC holds its command queue, so an `abort` waits behind it until the compaction is done, and the adapter sends `/compact` as a prompt instead.

### Usage after a resume

A resumed session reports its current context usage with `usage_updated` once something subscribes, without waiting for a turn. The daemon does not store usage, so after a restart the context window meter shows no data until the provider reports it. Read it from the provider's own session (OMP answers `get_session_stats` without a model call) so a session changed outside Paseo still shows the right numbers. Emit after subscription, and drop the reading if a turn has started since, so it cannot overwrite the turn's newer usage.

### Command lists

Command lists have no change event. The app asks for the list again whenever the `/` menu opens after a 10-second freshness window, and once more when the typed query matches nothing, so a skill installed on disk shows up without a restart. `listCommands` must therefore report what the provider can run now, not a list captured at session start. Identical concurrent draft listings share one call in `AgentManager.listDraftCommands`, which keeps the result for two seconds.

### Keys and question answers

A variable listed in `PASEO_PRIVATE_ENV` never reaches a provider unless its own `env` sets it; [voice-readback.md](voice-readback.md) owns that rule.

**Read question answers from `answerLists`, never by splitting `answers`.** The question card answers a `kind: "question"` permission with two maps in `updatedInput`, both keyed by question header: `answers` joins the checked option labels and the Other text with ", ", which is Claude Code's native format, and `answerLists` keeps them as separate strings, labels in option order and the Other text last. Labels and typed answers can contain commas, so a provider that needs the answers one by one reads `answerLists` through `readQuestionAnswerList` (`packages/server/src/server/agent/question-answers.ts`); plugin providers read `updatedInput.answerLists` directly. To tell a label from typed text, compare each entry against the option labels exactly.
