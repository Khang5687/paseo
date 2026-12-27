# Agent lifecycle

How an agent is created, runs, becomes a subagent, gets archived, and disappears from the UI. The model spans the daemon (lifecycle, archive) and the client (tabs, the subagents track).

## States

```
initializing → idle → running → idle (or error → closed)
                 ↑        │
                 └────────┘  (agent completes a turn, awaits next prompt)
```

Each live agent in `AgentManager` carries a `lastStatus` of `initializing`, `idle`, `running`, or `error`. `closed` is the persisted, resumable state for an agent record that has no live provider runtime. State transitions persist to disk and stream to subscribed clients via WebSocket.

## Daemon restart recovery

Restart recovery is on by default: interrupted agents resume after a graceful shutdown or a crash.
The daemon reopens the saved provider conversation and settings, then sends `Resume working.`.
Turn it off with `agents.resumeOnStartup: false` in host config or in Settings → Host → Daemon;
a host that already has `false` there stays off. Customize the prompt with `agents.resumePrompt` or
the same settings page.
Disabling recovery consumes pending intent; enabling it later does not revive old work.

A planned restart always resumes: an update, Settings, `daemon stop`, a systemd stop. After a crash
the next start resumes once. If that run crashes too, within 10 minutes of its start, the start
after it resumes nothing, because the resumed work may be what brings the daemon down; `daemon.log`
then says "Daemon crashed twice in a row". A run that lives 10 minutes clears this. The daemon saves
how its run stands as `daemon_run` in the `agent_storage_meta` table of `paseo.db`; a missing or
broken value resumes. A daemon that reports a failed start, such as a taken port, has not crashed.
The chats it leaves stopped, one a queued message was on its way to included, start on nothing the
daemon sends by itself: their saved queue is held, and finish notices and change-request updates
join it, until someone writes to the chat or presses Resume or Send now. A heartbeat still runs and
leaves the queue held.

A turn the restart cut off and nothing resumed never reads as finished. The chat gets the error
"Stopped by a restart before it was done. Send a message to go on." and the same line in its
timeline, for a disabled recovery, a second crash, an ineligible agent and a failed reopen alike. A
background agent gets the error without the attention mark, since it reports to its creator. The
Restart and Update questions in Settings say how many agents stop and whether this host resumes them
(`packages/app/src/screens/settings/daemon-restart-confirm.ts`).

Only agents recorded as running qualify. Idle and initializing agents stay inactive. Archived
agents or workspaces, private helpers and Hub-owned executions retain their own lifecycle.
Explicit creation environment overrides are saved with the agent and reapplied when reopening.

Startup chooses candidates before anything else reads or repairs persisted running state, then
opens connections and resumes the candidates in the background, four at a time. A provider that is
slow to reopen gives up its place after 30 seconds and carries on; a failed reopen is logged.
Graceful shutdown records intent before closing runtimes, including for agents still in line.

An agent in line counts as working. A prompt replaces its resume once the provider accepts it, or
once it is queued; Stop, archive and kill cancel it. A refused prompt or a slash command leaves the
resume in place.

This is best-effort continuation. A crash between saving intent and dispatching a prompt can lose
or repeat a continuation. Provider resume owns conversation restoration; there is no recovery retry
loop or exactly-once turn guarantee.

## Runtime residency

An unarchived agent may be `closed` without being deleted or archived. Closing releases its provider
processes and subscriptions while retaining its Paseo identity, persistence handle, timeline,
workspace, labels, title, usage, attention, timestamps, and parent relationship. Opening or prompting
the agent runs through `ensureAgentLoaded()`, which resumes the durable provider session under the
same Paseo agent ID. Resume does not read provider history when the agent already has a timeline;
see [owned history](timeline-sync.md#owned-history).

Every start and wake-up of a provider shares one availability check. The check gets two tries with a
deadline each, and then every caller gets an error; the error is not cached, so the next message
checks again. The rest of a wake-up has no deadline, because a long chat can take minutes to open.
A start or wake-up over 30 seconds logs one warning with the agent id and the step it is in. The
deadline counts time the event loop was free to work (`utils/stall-tolerant-timer.ts`): after a stall,
overdue timers run before waiting input is read, so a plain timer gives up on an answer that has
already arrived.

Reload releases the old runtime before resuming its durable session: an idle provider process can
still own an exclusive writer. A close failure retains that runtime for cleanup and blocks the
replacement. Once closure succeeds, a failed resume leaves the durable agent closed and retryable.

Settled resumable runtimes (`idle` or `error`) without pending work are collected after one hour
without activity, checked once a minute. Collection releases the process and preserves the agent's
persisted record, error attention and details, timeline, relationships, and resumable provider
session. The next prompt resumes that session. Set `agents.idleRuntimeCleanup: false` in host
config to disable automatic collection. The host setting applies immediately; config-file edits apply
on reload. Disabling invalidates pending safety checks and close admission. A close already started
finishes. Re-enabling keeps the existing idle timestamps.

Foreground runs, permissions and responses, queued deliveries, lifecycle operations, and working
managed or native descendants prevent collection. Outstanding local or remote finish subscriptions
also protect their caller, including registration, recovery and notification dispatch acknowledgment.
A pending subscription to an unreachable host keeps the parent's runtime from idle cleanup until the
host answers, the host is removed, or the parent is archived.
A settled managed child can still own background work.

The daemon baseline always applies. An optional provider `canStopRuntime()` adds a veto: false,
errors and timeouts retain ownership, while true cannot override daemon blockers. Without a provider
check, the baseline decides collection after the same one-hour idle period. Once protected work
finishes, a fresh idle hour starts. There is no deadline that overrides a veto.

The `idle-runtime-cleanup/` module owns the clocks, eligibility policy and sweep lifetime.
AgentManager supplies captured runtime capabilities and owns atomic revalidation and shutdown.
Finish subscriptions expose caller protection through their public capability; the collector never
reads their watches or durable records.

The collector rechecks daemon state after asynchronous probes and event draining, in the existing
close/load lifecycle lane. A prompt admitted before closure prevents collection. A prompt arriving
after closure starts waits for release and resumes the saved session.

Provider checks follow the signals their runtimes expose:

- Claude uses its process-local background roster and pending completion notifications. A fresh
  process starts empty. CLI 2.1.292 or newer is known to support the roster; older binaries must
  demonstrate support by emitting one. Unknown versions stay resident until then.
- Codex queries background terminals for loaded threads, including native children, and protects
  pending provider requests. App servers without the terminal-list RPC stay resident.
- OpenCode checks active executions and descendants. V1 checks PTYs; v2 also checks shell and
  inbox inventories. The shared server remains leased while a session vetoes collection. V2 lets
  another session's execution veto only when releasing the lease would stop the server; the shared
  server stays up after its last lease goes.
- Pi checks streaming, compaction, pending replies, and adapter-owned operations. Known native
  subagent signals also protect their parent through the daemon's subagent store.
- OMP additionally requires `get_state.isSettled: true` and `hasPendingAsyncWork: false`.
  These protect jobs with unsuppressed completion delivery, pending deliveries, queued result
  injection, and admitted or scheduled continuations that can re-wake the session. Older OMP
  runtimes without either field stay resident. These signals are not an inventory of arbitrary
  processes.
- ACP checks adapter-owned foreground turns, permissions, buffered user messages, and running
  ACP terminals, including quiet terminals. Exited or failed-to-spawn terminal records do not
  prevent collection. This does not inspect processes launched internally by the provider.

These checks do not discover arbitrary detached processes or work hidden by third-party
extensions. A provider plugin adds its own veto through the [runtime safety contract](../public-docs/plugins/providers.md#permit-idle-runtime-cleanup).

A provider runtime can still die on its own — crash, OOM kill, host suspend. Work the agent parked
inside that process dies with it: Claude Code's background Bash shells, `Monitor` watches, and
workflows all live in the CLI process, and the completion notification that would have woken the
agent never arrives. A runtime that dies mid-turn is reported by whatever is draining its stream, but
between turns nothing is watching, so the agent sits at `idle` looking healthy while its background
work is gone. Report that exit as a turn failure so the agent lands in `error` with a timeline entry.
Claude and OMP report exits between turns. OMP relaunches from its session file on the next prompt.

### OMP process recovery

When an OMP process dies mid-turn, the OMP provider (`OmpAgentSession.handleProcessExit` in
`packages/server/src/server/agent/providers/omp/agent.ts`) restarts it on the same session file and
sends OMP's `resume` RPC, which continues the conversation without a visible user message. The turn
keeps its id; the chat shows one warning line, such as "The agent's process exited (code 1). Paseo
restarted it and continued." The raw exit code, signal and stderr go to the daemon log as
`OMP process exited`.

It does not restart when:

- Stop retired the process, or the session closed (archive, daemon shutdown). Closing unsubscribes
  before the process exits, so the exit never reaches the provider.
- OMP had not taken the prompt yet. The chat asks you to send the message again.
- The terminal `agent_end` had already arrived. The reply was complete, so the turn completes.
- The agent is internal (`--no-session`): a restart has no conversation to continue.
- The turn already restarted twice. The third exit fails the turn in plain words.

`resume` needs OMP 19.1.0 or newer. On an older OMP the restart succeeds, `resume` fails, and the
turn fails with "Paseo could not continue the turn".

OMP spools output Paseo has not read and exits once 128 MiB waits (`RPC output spool limit of
134217728 undelivered bytes exceeded` in `~/.omp/logs/`). One tool result goes out in every frame
that carries it: `tool_execution_end`, `message_start`, `message_end`, `turn_end`, `agent_end`, each
a third larger as protocol v2 base64 chunks. A bash call that ran `git worktree add` three times
returned 22 MB of file-change cards, which came to 142 MiB. Paseo asks OMP only for the event types
it parses (`set_event_filter` in `providers/omp/protocol-session.ts`), which drops `turn_end`. That
keeps a result of that size under the limit, but a larger one can still crash OMP; recovery covers
that case.

A running shell command can flood the same pipe. With `display.shellVisualization` on (OMP's
default), every `tool_execution_update` carries the whole trace of the command, up to 1 MB each. A
1,500-round loop sent 68.7 MB with it on and 0.3 MB with it off. Paseo turns it off for every OMP it
starts (`providers/omp/config-overlay.ts`).

Check route: start a daemon from your worktree (`npm run dev`), open an OMP chat, and send a prompt
that runs `sleep 60`. While it runs, kill the chat's `omp` process (`pgrep -af "omp.*--mode rpc"`,
then `kill -9 <pid>`; never one another agent owns). The chat shows "The agent's process was stopped
(SIGKILL). Paseo restarted it and continued.", the turn keeps running, and the daemon log has an
`OMP process exited` warning. Kill it between turns instead and the chat shows "The agent's process
was stopped (SIGKILL). Send a message to restart it."

### Cancellation

Provider interruption is idempotent at the `AgentSession` boundary. It resolves when the prior
foreground turn can no longer run, including when the provider reports that it is already idle. It
rejects only when the provider may still own the turn. Provider adapters translate native errors
into that contract; lifecycle callers do not interpret provider-specific errors.

After an acknowledged interrupt, the manager settles the captured run even when no terminal event
arrives or the run was still waiting for its provider turn id. The captured run token prevents an
older cancellation from settling a newer turn. If interruption is rejected or times out, the agent
keeps its active foreground turn and replacement, reload, rewind, and Stop report the failure.
Accepting new work after an ambiguous interruption would create a split-brain session.

### Compaction

An agent that compacts is `running`, and its snapshot carries `compactingSince`. A `/compact` on an
idle chat is a turn of its own (Codex runs it beside the turn). A provider can also compact in the
middle of an answer, which then goes on.

Nothing cuts a compaction silently. Queued, steered, interrupting and direct prompts all go to the
queue with the reason `compacting`, and keep their behavior: when a compaction in the middle of an
answer ends, a `steer` still enters that answer. Only Stop and Send now end a compaction early. Both
abort it before the provider writes anything, so the conversation stays as it was; if the summary
was already written, the row says so.

A chat that is [paused or put on hold](pause.md) while it compacts finishes the compaction, and its
waiting messages stay until Resume. `compactingSince` is never stored, so no restart leaves a chat
compacting. The record notes `compactTurn` for the running turn: restart recovery sends no resume
prompt after a cut `/compact`.

The timeline holds two entries, `loading` and `completed`, that a client shows as one line. The
manager closes a row its provider left open when the turn ends, and drops the provider's own late
end. A daemon that dies takes `compactingSince` with it, and that is how a client knows that an open
row from before is dead: it says "Compacting didn't finish" instead of spinning. A host that sends no
`compactingSince` at all is older, and there an open row counts as running.

To check it again:

- `npm run test:e2e --workspace=@getpaseo/app -- agent-compaction` covers done, failed, stopped,
  Send now and a compaction inside an answer at phone and desktop width, on the mock provider. Set
  `COMPACT_SHOTS_DIR` to keep a picture of each state, dark and light.
- `omp.real.e2e.test.ts` runs the same against a real OMP. Point it at a cheap model:
  `OMP_REAL_TEST_MODEL=anthropic/claude-haiku-5-5 npx vitest run src/server/daemon-e2e/omp.real.e2e.test.ts -t compact`
  in `packages/server`.

### Paused chats

`pausedAt` on the agent record pauses the whole chat. The chat finishes its turn and then starts
nothing (no queue delivery, no agent messages, no schedules, no restart resume) until the owner sends
a message or taps Resume. A paused main agent is on hold: its subagents pause with it, marked by
`pausedBy`. See [pause.md](pause.md). The message queue is described under [Relationships](#relationships)
and [The queue track](#the-queue-track).

## Relationships

Agents launch other agents through the agent-scoped `create_agent` MCP tool. Agent-scoped creation is always asynchronous. By default (`detached: false`), Paseo stamps `paseo.parent-agent-id` (and `paseo.parent-server-id` on remote hosts) pointing back at the caller. Pass `detached: true` to create an independent agent with no parent link, UI nesting, or archive cascade; caller-supplied parent labels are dropped too. Without `workspaceId` a detached agent also gets a new local workspace in the caller's directory, because the sidebar shows one row per workspace and a root agent left in the caller's workspace would only be a tab there. Use it when the user asks for a separate or main agent; `fork_agent` is the tool for a new agent that needs the caller's conversation. Otherwise omit `workspaceId` to use the caller's workspace, or pass an existing workspace ID returned by `create_workspace`. Placement never changes parentage.

- **Subagents** — created attached (`detached: false`), appear in the creating agent's subagent track, and are archived with it.
- **Detached agents** — created with `detached: true` or detached later in the UI/CLI; they stand on their own, do not appear in a parent's subagent track, and are not archived with a parent.

Parent archive detaches a subagent instead of archiving it when either condition holds:

- The child belongs to another workspace.
- The child is currently open in an agent tab.

All other children archive with the parent. After the workspace layout hydrates, the client marks
every managed subagent present in its tabs with `paseo.open-agent-tab.<client-id>=true` through the
generic agent metadata update. This includes background and restored tabs; navigation does not own
the marker. Closing a tab sets that client's label to `false`. Any `true` client label keeps the child
open. Detach clears the parent and every open-tab label. The surviving child therefore becomes a
normal root agent immediately, and closing its still-open tab archives it.

Agent-scoped workspace creation records the caller's workspace as `parentWorkspaceId`.
This is informational ancestry for future workspace grouping. It does not change placement,
visibility, status, or archive behavior. Archiving a parent workspace preserves its children's
records and parentage. Unscoped creation and existing workspaces have no parent; ancestry is
never inferred from directories, projects, or Git branches.

Runtime ownership is resolved from explicit workspace ID and caller context, never from `cwd`. Workspace creation is a separate operation with `local | worktree` isolation; agent creation reuses that workspace unless a new workspace is explicitly requested.

Setup belongs to the workspace, including combined workspace-plus-agent creation and the supported agent `worktree` request. Run setup through the workspace workflow before launching configured terminals or scripts. Setup output is read in the Setup panel from per-command snapshots; never produce setup chat timeline rows or concatenate command logs. Legacy agent `git`/`worktreeName` inputs and hidden MCP worktree placement are rejected with workspace-creation guidance. Existing wire schemas retain an empty combined-log string for parsing compatibility.

Users can also detach an existing subagent from the subagents track. Detach is a manual lifecycle gesture, not an agent-facing MCP tool. It clears `paseo.parent-agent-id`, `paseo.parent-server-id`, and every `paseo.open-agent-tab.*` label, and eagerly deletes parent-bound subscriptions (`boundToParent: true`) while preserving explicit peer subscriptions (`subscribe_agent` or `create_agent({ detached: true, subscribe: true })`). Detach does not stop, archive, move, or restart the agent. The agent keeps its current `cwd` and `workspaceId`, leaves the former parent's track, and behaves like a root agent for tab close, workspace activity, and future parent archive.

Agent-scoped `create_agent` defaults `subscribe` to `true` when attached (`detached: false`) and `false` when `detached: true`; pass `subscribe` explicitly to override either default. `send_agent_prompt` never adds or removes subscriptions; it returns `subscribed: true | false` with guidance. Manage subscriptions explicitly with `subscribe_agent`, `unsubscribe_agent`, and `list_agent_subscriptions`. A subscription fires on every settle of its target, not once: an agent that wanted a single notice unsubscribes after it.

The fork still accepts the old `notifyOnFinish` flag (`packages/server/src/server/agent/tools/paseo-tools.ts`, `COMPAT(notifyOnFinish)`) until agent-home moves to `subscribe`. On `create_agent` it stands in for `subscribe` when `subscribe` is absent. On `send_agent_prompt`, `notifyOnFinish: true` subscribes the caller to the recipient before the prompt goes out, unless the caller is already subscribed; `false` or no flag changes nothing.

Agent-originated messages and automatic notifications share a recipient-daemon delivery module. The daemon saves a queued message, then acknowledges it with a receipt, before provider dispatch. The module keeps one ordered queue per recipient, and the recipient reads its prompts in the order the daemon admitted them. Nothing overtakes an older queued message. A prompt takes its place when the daemon admits it, even while the provider is still starting an earlier turn, and a message stays in the queue until the turn that carries it starts. The turn has started when the agent manager acknowledges the run start; a turn that fails after that point is not delivered again.

Any sender picks `queue`, `steer`, or `interrupt` with `activeTurnBehavior`. Agent senders and finish notifications default to `steer` (falling back to `queue` on providers without `steerActiveTurn`); non-agent senders (app, CLI, plugins, Hub, top-level MCP) default to `interrupt` (or `steer` in composer settings). Each kind of prompt is released this way:

- **`queue`** waits for any running or starting turn (including compaction) to end on its own or fail, then delivers the queued prompts together. The daemon releases it when it observes the recipient settle; a two-second timer also retries. On an idle recipient, agent messages wait two quiet seconds (steady arrivals cannot hold that window open past ten seconds); a non-agent queued message skips that quiet window and starts a turn at once. A non-agent queued message is sent unwrapped when dispatched alone, and in a `kind="user-message"` envelope when it shares a prompt with other messages.
- **`steer`** from an agent sender enters the running turn without cutting it, carrying earlier agent-queued messages ahead of it while leaving human-queued items untouched in the queue. Finish notifications batch across the two-second quiet window before steering so parallel completions arrive together. A run the provider starts by itself, such as OMP answering a background job result, takes steers like a prompted turn; for that, the provider session must name the run in its `turn_started` event and accept that id in `steerActiveTurn`. If the provider cannot steer (`canSteer` is false, e.g., ACP agents), the daemon keeps the message queued until the turn ends rather than interrupting it. If the provider can steer and refuses this one, the message also waits in the queue, and the daemon offers it again while the turn runs: after 5 seconds, then at doubling intervals up to a minute. A Stop ends these offers. The daemon log says `Steer waits in the queue` with the reason the first time a steer has to wait, and `Steer from the queue delivered late` with the wait when it arrives.
- **`interrupt`** is dispatched at admission the same way, replacing the running turn and carrying earlier non-human-queued messages ahead of it.
- **A person's direct prompt** (`steer` or `interrupt` from app, CLI, plugins, Hub, or top-level MCP) runs immediately by itself and does **not** sweep queued messages. Queued messages stay intact in the queue track and dispatch once the turn settles, unless the queue is behind a staged provider switch (where the switch queues behind items meant for the current provider). When a non-command, non-resume direct human prompt succeeds on a held queue (after Stop or a refused start), it reopens the held queue so remaining queued items resume after the turn ends. A start that fails, and a turn that fails because the account's usage limit or balance is used up (`isUsageUsedUp`), holds the queue with its error in `heldReason`. At a used-up limit daemon notices wait too, and another agent's message tries alone. Clients show the reason; it is not saved, so after a daemon restart the queue only says that it waits. The chat gets an error `notification` and not the message, which is recorded only when a turn takes it: a refused message in the chat would get a "Try again" that sends a copy beside the queued one. A direct prompt has no queue to stay in, so a refused one is recorded, with `rejected`. When its sender still has the text (`keptBy: "sender"`, a client's own send) the message also carries `returned`, and clients offer no "Try again" for it. The first message of a new chat does not carry it: no box holds that one. When a start passes its timeout and the provider takes the turn later, the message leaves the queue then, and the queue goes on; Send now on it waits until that is known, and an interrupting one gives that start up first.
- **Stop** (the stop button, Escape, `cancel_agent`, a Hub interrupt) starts nothing. Messages admitted before the Stop are held, not dropped, including an interrupt whose turn had not started yet. Held items wait until reopened by a direct non-command prompt, a newly admitted message, or explicit Send now (`promote`). A queue step or dispatch decided before the Stop is void, and the queue is held again when the message that reopened it is withdrawn. A replacing prompt, a reload, and a rewind are not a Stop. Neither is `cancel_agent` on a recipient with no running or starting turn: it stops nothing, reports that it canceled no run, and a queued message keeps its quiet window.
- **A compaction** makes every prompt above wait, a person's direct prompt included; see [Compaction](#compaction).

The queued receipt carries the applied behavior and guidance text for the sender. The text comes from two facts known at admission: whether the recipient has a running turn, and whether its provider can steer (`AgentManager.canSteer`, which is true when the session offers `steerActiveTurn`). It does not wait for the outcome. Guidance for a message queued behind a running turn tells the sender to send a short `steer` or `interrupt` follow-up instead of resending, because an agent follow-up carries earlier agent-queued messages ahead of it. On non-steering providers, queued `steer` reports as `queue` and notes that `steer` waits until the turn ends. The MCP tool, the WebSocket `send_agent_message_response`, the CLI, and the connected-host path all relay this one text.

Older CLIs and connected hosts send an explicit `steer` for every default agent send. The daemon reads an agent sender's `steer` as `queue` unless the client advertises the `agent_active_turn_behaviors` capability. A new client talking to a daemon without `server_info.features.agentActiveTurnBehaviors` sends no behavior for `queue` and refuses a `steer`. A new client talking to a daemon without `server_info.features.nonAgentMessageQueue` refuses a non-agent `queue` before sending.

A command the provider accepts out of band is the one exception to admission order: it runs alone without ending the turn. A queued command runs ahead of older messages, and a `steer` or `interrupt` that runs this way takes no queued message along. A person's command leaves the queue where it is. A prompt is a command when it starts with a slash and a name that has no second slash, so `/compact` is one and `/tmp/build.log is stale` is plain text.

One provider prompt has one session mode. A batch released by a steer, an interrupt, or a person's prompt uses the latest explicit choice in it, the person's own first. Queued messages with conflicting choices keep separate ordered dispatches.

A provider switch can wait in the queue too (`agent.provider.switch.request` with
`activeTurnBehavior: "queue"`). The message carries the target provider and settings, shares a prompt
with nothing, and divides the queue: what is ahead of it goes to the current provider, and it and
what follows go to the target. A direct provider switch queues right behind any items queued for
the current provider so those items dispatch first. Promoting the switch cuts the running turn once the target is known to be usable. A chat
already on the target takes the message and its settings as a plain prompt. A switch that fails keeps
the message and holds the queue; the reason is in the daemon log.

The queue is saved in `$PASEO_HOME/paseo.db` ([data model](data-model.md#agent-message-queues)),
and a message is saved before its receipt is sent. Inline images are first saved as uploads, so the
queue holds references. The labels that tie them to the text (`[Image #1]: <path>`) live in daemon
memory only: a message still queued across a restart is sent with its images but without those
labels. An empty message is refused, and a recipient holds at most 100 messages.

A message is marked `dispatching` before the provider can receive it and removed when the provider
admits it. A dispatch that fails transiently (busy/non-steering turn, run-start timeout, mode/RPC
error, or rejected start) returns the batch to the queue rather than deleting it; non-busy failures
also hold the queue until the next prompt reopens it. A recipient that cannot wake up is such a
failure: the chat gets an error notification, and the agents whose steers and interrupts wait get
one notice per message. They get the same notice when a steer or interrupt has started no turn on an
idle recipient after a minute, and the daemon log then names the step the wake-up is in. Only
pre-dispatch unresolvable payloads (such
as missing local attachments) or out-of-band commands that a running turn's provider rejected are
discarded so they do not block later messages.

Shutdown does not send the queue. It waits only for dispatches already in flight, and everything
else stays saved, held messages included. Closing an idle runtime keeps the queue. Archiving or
deleting the agent clears it.

Bootstrap restores queues before restart recovery resumes agents, and before agent subscriptions,
change-request watches, and ingress start. A held queue stays held, and so does that of a chat
[a second crash](#daemon-restart-recovery) left stopped. Other queues are sent, after the
resume prompt for an agent that restart recovery resumes. A crash can leave a message marked
`dispatching`, so the daemon looks for it in the recipient's history: a message found there is
removed, and one not found, or whose history cannot be read, is sent again.

On its first start the fork's daemon moves each agent's old `queuedMessages` (from the agent's JSON
record, written by the fork's retired queue) into this queue, in order. A paused old queue arrives
held. Imported messages keep their images but not their inline labels
(`packages/server/src/server/agent/fork-queue-import.ts`).

A client that retries a queued message with the same `messageId` is acknowledged again at once. The
completed send receipt is written after dispatch, and a different request under that `messageId`
conflicts. Completion waits cover queued admission within their original timeout and cancellation
scope, and return at permission checkpoints and when the queue is held.

Agent lifecycle subscriptions have their own daemon-owned lifetime in `$PASEO_HOME/paseo.db`
(`agent_subscriptions`, [data model](data-model.md#agent-subscriptions)). Subscriptions are durable
across turns and daemon restarts until explicitly removed via `unsubscribe_agent`, deleted on
detachment (when `boundToParent: true`), or cleared when the subscriber or target is archived or
deleted (or a remote host registration is removed). Unloading an idle runtime (`closeAgent`) keeps
subscriptions intact. On first start after upgrade, any legacy `$PASEO_HOME/finish-subscriptions.json`
is migrated into SQLite and renamed to `.migrated`.

Bootstrap restores subscriptions after repairing stale running records to `closed` and before opening
ingress. Restart reconciliation checks `lastNotifiedTurnId` so an already-reported settled turn does
not replay after a restart. A target chosen for restart recovery is observed after its resume is sent
so subscribers do not hear a transient `closed` state in between. Remote host loss follows the
[connected-host observation policy](connected-hosts.md#delegating-agents).

Settled `finished` notifications unify with `waitingOn`. A turn end emits `finished` only when the
target settles to `idle` with `waitingOn === 0` — meaning no active turn, no pending permissions, no
provider background work or pending wake-up, no active `change-request-watch` (or other
`countsAsRunning` daemon background work), no queued prompts, and no awaited targets with reachable
work. Heartbeats (`countsAsRunning: false`) do not hold settlement. A child watching a PR via
`subscribe_change_request` stays `waiting`, keeps its parent's `waitingOn` elevated, and notifies
subscribers once the watch clears and the child settles (or on error/permission/close).

Subscriptions count toward a subscriber's `waitingOn` only when the target can reach real root work
without cycling back through the subscriber, preventing idle subscriptions or mutual watches from
inflating `waitingOn`.

Loop and noise controls:

- A turn triggered solely by an `agent-notification` from subscriber `S` (with no other prompt
  batched or steered in) does not emit `finished` back to `S`.
- If a target already reported directly to a subscriber via `send_agent_prompt` during a turn and ran
  no further non-reporting tool calls afterward, the redundant `finished` notice is skipped while the
  durable subscription stays active. Errors, permission requests, and active closures are never
  suppressed.
- Error notifications include the failure detail from `turn_failed`.
- Archiving or deleting a target removes its subscriptions: self-initiated archive/delete by the
  subscriber is silent; archiving/deleting an already-idle target (no active turn, no `waitingOn`, no
  queued prompts) is silent; archiving/deleting an active, waiting, or queued target sends a `closed`
  notice to other subscribers. Independently of subscriptions, an unsubscribed sender whose queued
  `send_agent_prompt` is dropped by archive/delete still receives an undelivered-message receipt.

Permission requests are notification checkpoints, not the end of that subscription. The caller is notified again after a permission response when the child finishes, errors, or requests another permission.

Any agent can answer another agent's request, but never its own: `respond_to_permission` refuses it, and so does `paseo permit` in that agent's shell. The CLI only knows its agent from `PASEO_AGENT_ID`, so there the check is a guard rail, not a boundary.
The permission notification includes the normalized request plus the child and request IDs, so the caller can inspect it and respond without fetching agent status.
A watched child that closes before its finish event also notifies the caller so delegated work cannot disappear silently during archive or workspace teardown.

## Background visibility

An agent is effectively background when it or its workspace is background:
`agent.background || workspace.background`. Background controls discovery only. Background agents
and the agents in background workspaces are ordinary durable agents: provider history, plugin
hooks, parentage, finish notifications to a caller, archive, and restart recovery keep their
normal behavior. Both flags are fixed at creation.

- **Agent.** `create_agent_request.background` marks the agent. Use it for helpers the user does
  not watch, such as a plugin's classifier in the user's open workspace. A background agent never
  raises attention, adds nothing to its workspace's status bucket or Last prompt time, and stays
  out of tabs, the parent's subagent track and agent lists in the app. A tab opened by id still
  works.
- **Workspace.** `workspace.background` hides the workspace from the sidebar unless **Show
  background** is on.
- **Inheritance.** When `background` is omitted, an agent created by a caller agent takes the
  caller's own `background`. A new workspace takes the caller's effective background. A request
  that creates its workspace applies `background` to both the agent and the workspace. Explicit
  true or false always wins.

Background is the opposite of a chat hidden from agents: background hides work from the owner's
app, `hiddenFromAgents` hides a chat from agents while the owner keeps it. See
[hidden-chats.md](hidden-chats.md).

`AgentDirectory` (`packages/server/src/server/agent/directory.ts`) owns visibility for lists.
Default workspace and agent lists, including History requests, exclude background work;
`includeBackground` includes it. Exact-ID operations bypass discovery filtering. The app
replicates inclusively and filters at each surface.

Sources without the `background_agents` hello capability get workspace-only visibility on
inclusive reads and subscriptions: agents in background workspaces, but no agent-level background
agents. Older apps replicate inclusively and auto-open a tab for every root agent, so a classifier
run would otherwise open a tab each turn. That visibility has its own directory sync generation.

Sequenced directories keep complete canonical collections. A filtered read must never replace
those collections with its subset. Inclusive and default observations have distinct cursor
scopes, so changing scope requires a fresh snapshot rather than reusing an incomplete cache.
Clients gate background workspaces and inclusive discovery on `features.backgroundWorkspaces`.
They gate a background agent placed in an existing workspace or under a caller on
`features.backgroundAgents`.

### Private daemon helpers

Branch-name and commit-message generators still use private disposable internal runtimes.
`AgentManager` does not persist them or their provider sessions, excludes them from public
discovery and plugin hooks, and drops their timelines on archive. An archived helper retains
its exact-ID result briefly to cover completion before a waiter attaches. This internal
lifecycle is separate from public workspace visibility and is not a public creation option.

### ask_agent copies

`ask_agent` keeps an internal copy of the asked agent alive between rounds, one open thread per
(asker, target). The copy is a normal internal agent: its agent record is never persisted and the
idle-runtime reaper skips it, so `AskAgentThreads` (`agent/ask-agent.ts`) owns its lifetime
instead. Only an identified asker (an agent id) gets a thread; a caller with no identity, such as
an old client, gets a one-shot ask that deletes the copy after one round.
A thread closes at the round cap, on idle, when the asker or target is archived, when the asker
closes it, or when the daemon stops. Close deletes the copy and its provider fork. The thread
answers "closed" from the moment a close starts but keeps its slot and its fork record until the
fork is gone; a close that arrives while the copy is still being made waits for that and undoes it.

A daemon that dies mid-thread cannot run that cleanup. The provider's fork is durable, so open
fork handles are written to `$PASEO_HOME/ask-agent-open-forks.json` and deleted from their handles
in the background at the next startup, bounded per record and given up on after five failed
starts. That is why `AgentClient.discardNativeFork(handle)` exists beside
`ForkedNativeSession.discard`; it validates the handle because the file is on disk. A fork whose
`discard` fails at close keeps its record for the same retry.

A copy keeps the same Paseo tool list as its source, because the tool list is part of the prompt
cache prefix. Calls are refused at execution time instead: only the reads in
`COPY_READ_ONLY_TOOLS` (`agent/tools/paseo-tools.ts`) work for a copy. Add a new read-only tool
there if copies should have it; a new mutating tool is blocked with no change. The guard covers
Paseo tools only: a copy still has the source's third-party MCP servers, and for those it relies on
the provider's read-only mode and auto-denied approvals. A user's own allow rules can approve some
of those calls.

The limits (`maxRounds`, `maxOpenThreads`, `idleTimeoutMs`, `replyCharLimit`, `replyStoreChars`)
come from `agents.askAgent` in `config.json` and apply at daemon start.

A reply longer than `replyCharLimit` code points is saved whole in memory (`agent/ask-reply-store.ts`)
and served in pages by an opaque cursor, with no model call and no round. Page boundaries are
frozen when the reply is stored. Saved replies live 30 minutes from when the answer completes,
independent of the thread: closing, compaction and idle close free the copy but not its replies,
and reads never extend the 30 minutes. They are not persisted, so a daemon restart drops them.
`replyStoreChars` bounds the stored text; the oldest replies go first. A cursor works only for the
asker that got the reply (an anonymous one-shot caller is identified by its connection) and the
same agent. Clients opt in with `replyPaging` on the request and gate cursor reads on
`features.agentAskReplyPaging`; a client without it gets page 1 and a fixed note.

"By the way" side topics run their own `AskAgentThreads` pool with the same copies, a per-chat
limit of 3 live copies instead of `maxOpenThreads`, and `ask_agent` allowed in the copy; see
[by-the-way.md](by-the-way.md).

A thread an agent here opens on another host is closed there (best effort) when that agent is
archived. If the daemon stops, or the host is unreachable, the remote thread lives until the remote
host's idle timeout closes it.

## Archive

Archive is a **soft delete**: the agent record stays on disk with `archivedAt` set, the runtime is closed, and the agent disappears from active lists. Archive is **global** — it lives on the server and propagates to every connected client.

Archive sets `archivedAt`, invokes the provider's native archive hook, and cascades to managed
children. The timeline and the provider children stay, so an archived chat reads them without its
provider; deleting the agent removes them.

Archiving a workspace from the app first asks to save a chat whose last reply still lists open
work; the host then archives it after the chat's `RETIRE` reply. See
[Save before archive](save-before-archive.md).

`create_agent_request` can opt an agent into `autoArchive`. In that mode the daemon archives the agent after the first terminal turn event (`turn_completed`, `turn_failed`, or `turn_canceled`). When the agent owns an isolated workspace, auto-archive archives that workspace too; the managed worktree is removed when its final workspace reference is gone.

Archiving runs through `AgentManager.archiveAgent` (`packages/server/src/server/agent/agent-manager.ts`):

1. Snapshot the current session into the registry
2. Set `archivedAt` and normalize `lastStatus` away from `running`/`initializing`
3. Notify subscribers
4. Close the runtime (kills the process if still running)
5. **Resolve children** — detach cross-workspace and open-tab children; cascade-archive the rest recursively

Cascade is what keeps subagent fleets from outliving their orchestrator.

Workspace archive is a separate lifecycle. Archiving or removing a worktree can close a surviving
agent record without setting the agent's `archivedAt`, while its `workspaceId` still points at the
archived workspace. Agent navigation must not infer workspace lifecycle from `agent.archivedAt`
or mutate either lifecycle. The workspace route asks the daemon for authoritative recovery state;
the route exposes explicit Unarchive and Restore actions under the archived chat, see
[Reading an archived chat](#reading-an-archived-chat).

Workspace archive is undoable from the archived toast, or with Cmd/Ctrl+Z, while the toast is up.
The daemon runs one archive lane per workspace, shared by every connection
(`packages/server/src/server/workspace-archive-operations.ts`):

| A request arrives while  | Result                                                    |
| ------------------------ | --------------------------------------------------------- |
| an archive runs: archive | joins the running archive                                 |
| an archive runs: undo    | aborts the archive, waits for it to settle, then restores |
| an undo runs: archive    | waits for the undo, then archives                         |
| an undo runs: undo       | joins the running undo                                    |

A request takes its place in the lane before its first `await`. Arrival order decides, so an undo
sent right behind its archive still cancels it.

An aborted archive stops at its next checkpoint and reports `canceled`; the undo unarchives only
the agents that archive itself archived. Deleting the worktree directory is the point of no
return: an undo after it recreates the worktree through workspace recovery. The client shows or
hides the row by the latest local intent, so a late remove or upsert from a superseded request
does not flip it back. Tabs and layout are purged only once the undo window closes with the
archive committed.

A workspace with no project owns its folder, `$PASEO_HOME/workspaces/<workspaceId>`, and archiving
it deletes that folder. An empty folder goes silently and Restore or Undo recreates it, always
before the record is unarchived: the reconciler archives an active managed workspace whose folder
is missing, so the other order would archive it again. A folder with any entry, including `.git`,
blocks a non-forced archive with `directory.not_empty`, and a forced archive deletes it
permanently. Restore brings back an empty folder, so a workspace that had become a git checkout
returns as a plain directory. Clients without `workspace_archive_warnings` skip the check and the
daemon removes the folder with `rmdir`, which refuses a non-empty one and leaves it on disk.

Opening an archived agent shows it without changing either archive state. Workspace
**Unarchive**, **Restore**, Undo, and reopening the directory recover the agents closed by that
workspace archive, including
after a daemon restart or after the toast expires. Agents archived individually beforehand stay
archived. A failed worktree recreation leaves the workspace and its agents archived for retry.
Each recovered agent runs the provider's native unarchive hook before interactive resume and
history hydration.

Agents unarchive another agent with the `unarchive_agent` tool; `paseo agent unarchive` and the
`agent.unarchive.request` RPC do the same. The subagents that archive took along come back too:
the cascade gives them the parent's exact `archivedAt`, so one archived on its own keeps another
time and stays archived. Unlike the app's Unarchive it starts no turn and loads
no runtime: it runs the native unarchive hook, clears `archivedAt`, and publishes the stored record
so the agent reappears in every client's lists. It restores the agent's archived workspace first
when the workspace directory exists. When the directory is gone it leaves the workspace archived,
since workspace **Restore** can recreate a removed worktree, and returns a warning: the agent cannot
run until its directory exists again.

`search_agents` finds archived and active agents by their title, labels, first user message, and
latest assistant message. The daemon keeps timelines only in memory, so the agent record carries
truncated copies of those two messages (`firstUserMessage`, `lastAssistantMessage`), refreshed on
every snapshot write. Agents last written before those fields existed match on title and labels
only. Search reads records and loaded timelines; it never resumes a provider session.

### Reading an archived chat

An archived workspace has no tabs, so its route shows one chat instead of the workspace:
`packages/app/src/archived-chat/`, drawn by the workspace gate while the route state is `archived`,
or `recoveryUnavailable` for a workspace the host still lists as archived. It is the chat view every
other screen uses, with the archived line where the message box is. Every door already names its chat
as the workspace's pending open target, so the gate shows that one, and the chat used last when the
workspace itself was opened.

- Looking sends the host nothing but reads. The workspace's keyboard actions are off, and rewind,
  permission answers and the chat menu's acting rows are not drawn.
- An agent inside an archived workspace can have no `archivedAt` of its own. The chat is read-only
  because of where it is shown, not because of that field.
- Unarchive names the chat being read as the target of the live workspace, so it comes back on the
  same chat. The screen keeps its chat until then, although the host lists it as archived no more.
- A folder that cannot come back leaves the chat readable, with no Unarchive. The host reads history
  it already holds without the provider; when it cannot, the chat says so and offers Retry. The
  archived line stands under that too, so a workspace whose chat is gone can still come back.
- Files the chat links to open over it, since there is no tab to open them in.
- Back shows the search or Archived list the chat was picked from, on its tab and with its words
  (`list-behind.ts`). It works once: the list then lies over the chat, and closing it closes the list.

To check it, on a phone or at 390 px wide: archive a workspace, open Archived and tap it. The chat
opens at its end with "This agent is archived" and no message box. Tap Back: Archived is there again.
Search for a word from the middle of that chat and tap the hit: it lands on the word. Reload, look at
Archived: the row is still there. Tap Unarchive: the same chat has its message box.
`e2e/browser/read-archived-chat.spec.ts` does the same.

### Archive heads

The host keeps the latest archives in memory as two synced collections
(`packages/server/src/server/archive/`), so the app lists and searches them without a request:

| Collection          | Holds                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `workspace.archive` | The host's latest 100 archived workspaces and its latest 100 archived in the background, each with up to 50 titled agents |
| `agent.archive`     | The latest 100 archived agents of one workspace                                                                           |

Each head says whether it is `complete`. A search over a complete head is the whole answer. Past a
cut head, a typed search asks the host (`workspace.archive.list`, `fetch_agent_history`), and the end
of the list pages on from the head's last row. A workspace row carries the agent titles the host
matches on, so a local match and a host match agree. A typed search matches the heads on the
keystroke. With nothing typed, the heads answer like a host that replied at once, so Archived lands
its agents above its workspaces whichever head arrived first.

The heads rebuild only on changes that touch a row: a workspace or project mutation, an archived
agent that changed, or a changed title on an agent of an archived workspace. A streaming agent
writes its record on every turn; those writes must not read the heads, and `archive-heads.test.ts`
holds that.

The app holds every host's workspace head and the open workspace's agent head while it is in the
foreground. A reconnect resumes from the cursor and keeps the last head readable meanwhile. Hosts
without `server_info.features.archiveHeads` are asked on every search.

Opening an agent is a navigation choice, independent of whether its details are cached. The
layout retains that choice across reload while the panel fetches the agent from the daemon.
Once the daemon reports the agent active, its tab follows normal archive propagation again.
An empty active list cannot cancel an explicit agent selection. Agent-detail loading does
not own selection or release the explicit open.

Persisted resume, native restore, and both live and stored-only archive enter the same per-agent
lifecycle queue. Resume chooses its history or interactive purpose from the durable record after
entering that queue. Shutdown must finish before the manager releases runtime ownership; a failed
close retains the runtime for cleanup and blocks replacement through that close operation.

Authoritative timeline catch-up can use a runtime-only `history` resume purpose. The retained
history session contains only the read results and must release its provider process once replay
finishes. Codex reads the persisted thread and child histories on a temporary app-server and never
loads, resumes, or unarchives a native thread, including legacy records whose native archive failed.
ACP providers spawn the CLI, replay the session through `session/load`, and terminate the process
before returning. Interactive resume remains responsible for repairing a provider session archived
outside Paseo while its Paseo agent is active.

Provider session connection owns every process it spawns until the session is registered with
`AgentManager`. If initialization, persisted-session resume, or initial history hydration fails,
`connect()` must dispose that process before rethrowing; the manager cannot clean up a session it never
received.

## Tabs vs archive

These are two distinct concepts that used to be conflated:

| Concept                    | Scope      | Triggers                   |
| -------------------------- | ---------- | -------------------------- |
| **Tab** (workspace layout) | Per-client | User opens/closes a view   |
| **Archive** (lifecycle)    | Global     | Explicit lifecycle gesture |

Closing a tab on a **root agent** still archives — the tab is the agent's home, so closing it means "I'm done with this agent." The tab's menu says **Archive chat** there and **Close** on every other tab. A confirm dialog names the agents and background jobs that stop, subagents included; `/exit`, `/clear` and bulk close ask the same question (`packages/app/src/workspace/archive-impact.ts`).

Closing a tab on a **subagent** (any agent with `parentAgentId`) is **layout-only**. The app clears the current client's open-tab label before removing the tab. Another client's open tab remains protected. The agent stays unarchived and stays in its parent's track, so a later parent archive cascades to it when no client still has it open. The user can re-open the tab from the track at any time. Single and bulk tab close apply the same policy.

The asymmetry is intentional: a subagent's persistent relationship lives in the parent's track. Same-workspace subagents are not auto-opened as tabs; the user opens one from that track when needed. A cross-workspace subagent is also auto-opened as a tab in its own workspace so opening that workspace does not appear empty. It remains in the parent's track until it is actually detached.

Because closing a root agent's tab archives it, a workspace can end up with every agent archived and no tab open. The New tab screen lists the workspace's latest three archived root agents under the launchers, with Show all leading to the Command Center list (`packages/app/src/archived-agents/internal/launcher.ts`). Opening one shows it read-only with its Unarchive action, in place of the New tab. Archived subagents stay out, as in every archived list: they belong to their parent.

## Workspace activity

Agent lifecycle status stays literal: a parent agent is `idle` when its own turn is idle, even if a child is running.

Workspace status is an aggregate activity signal computed **per `workspaceId`**. Ownership is never derived from `cwd` — many workspaces may share one directory, and same-`cwd` siblings do not clump under one status. Root agents and cross-workspace subagents contribute their normal state bucket to their own workspace. This makes a cross-workspace subagent behave like a detached agent for workspace visibility and status without removing its parent relationship.

Running same-workspace descendants and running provider-native subagents count toward the workspace that owns their nearest workspace root. The descriptor carries that count as `runningSubagentCount`.

A workspace whose root agent's turn ended, with nothing for you, but whose background jobs or subagents are still busy, has status `waiting`: a dashed ring in the sidebar, and the descriptor's `waitingOn` counts what its agents wait on. The status follows the root agent alone (`computeStatusAggregation` and `applySubagentContributions` in `packages/server/src/server/workspace-directory.ts`): busy subagents turn a `done` or `attention` root into `waiting`, never into `running`, and a question, an awaited answer, a permission and a failure all win over it. The moving ring means the agent itself writes or thinks.

The sidebar uses the same ownership to place workspaces. Workspace W renders as an indented child row under workspace P when every unarchived workspace-root agent in W (an agent whose parent is not in W) is a subagent of an unarchived agent in P. W's own same-workspace helpers do not count. A root agent in W, or subagents of a second workspace, keep W at the top level. Detach and parent archive (which detaches cross-workspace children) return it there without user action. Nesting chains, and a parent cycle still places every row once. The client derives this from its agent list (`packages/app/src/subagents/workspace-parents.ts`); the daemon sends no relationship field.

A child row keeps its own status, actions, and pin. It follows its parent's row: a collapsed project hides both, and pinning the parent brings its children into Pinned beneath it. A child pinned on its own stays a top-level row in Pinned when its parent is not. A child in a different project from its parent stays in its own project. Status grouping sorts only thread heads: a child row follows its parent into the parent's status group, whatever its own status, so a thread reads the same in both groupings. A subagent workspace's status does not roll up into its parent's row, so a folded child that needs input shows only once its thread is unfolded.

### Sidebar thread children

Every thread row in the sidebar carries its subagents behind one fold row ("3 subagents"), folded by default. Unfolding is remembered per thread in the sidebar's persisted collapse state (`expandedThreadKeys`); there is no global toggle. The count covers three kinds of children, all derived from state the client already holds:

- Same-workspace Paseo subagents (and their descendants), using the root rule from [Workspace activity](#workspace-activity): an agent whose parent shares its workspace has no row of its own, so it shows here (`packages/app/src/subagents/thread-children.ts`). Tapping opens it as an agent tab.
- Provider subagents of any agent in the workspace. They are read-only rows; tapping opens their transcript tab in the thread's workspace. The sidebar issues no list request of its own: a provider subagent shows once its parent has been listed (the subagents track lists the agent you open, and reconnects re-list it) or once the daemon announced it live. A thread whose parent you have not opened since the app started shows only the provider subagents that started meanwhile.
- Subagent workspace rows nested under this one. They fold with the thread instead of rendering as indented rows.

Detached children have no parent label, so they are top-level rows like any other agent.

Unfolded, the rows are a tree (`buildThreadChildTree`): an agent sits under the agent that spawned it (`paseo.parent-agent-id`), and a provider subagent under the agent that owns it. A row whose parent is not a row here (a root agent, archived, elsewhere) renders at the top level, so nothing is hidden. Indent stops growing after two levels so rows keep their width on a phone. The fold count is the total across every depth; the chat footer chip counts only an agent's direct children, so the two numbers differ for a deep tree.

The fold row's kebab holds **Archive finished (N)** for the whole thread: every idle or errored Paseo subagent at any depth plus every finished provider row, after a confirm that states N. It reuses the track's `archive-finished` engine with a thread scope (`useArchiveFinishedThread`). Running agents are never archived, and subagent workspaces that nest under the thread are not touched (they are rows of their own).

Only the parent's current runtime makes a provider child running. A child's stored status is the last report about it, and that report can come from provider history or from a runtime an earlier daemon ran, so a stored `running` child does not make the workspace running or keep the parent's runtime alive. It counts again once the live session reports it running. Closing a runtime cancels the children that runtime reported running; children it never reported keep their stored status.

A finished or failed workspace can be marked unread after it has been reviewed. The daemon restores
attention on its newest eligible workspace-root agent, `error` for an agent whose lifecycle is
`error` and `finished` otherwise, without sending a new notification. Opening a workspace restores
its selected tab; attention on another agent remains unread until that agent is focused or the
workspace is explicitly marked read.

Attention is set by the agent finishing or failing and acknowledged by deliberate focus or
interaction with its chat, including repeat clicks in an already focused pane. A completion
arriving while focused stays unread until the next interaction; leaving does not acknowledge it.
"Mark as read" in the sidebar row menu clears it for the whole workspace through
`workspace.clear_attention`.

When a turn ends with an assistant reply that has a line starting with `❓`, the daemon flags the
finished attention with `awaitingAnswer` (`packages/server/src/server/agent/awaiting-answer.ts`) and
the agent's bucket becomes `needs_input`, so the row shows the question icon instead of the unread
dot. The flag lives and clears with the attention: reading the chat or "Mark as read" drops it, and a
new turn outranks it until it finishes and the flag is recomputed. The workspace status carries the
result, so older apps show it too. Marking a stored agent unread restores plain `finished`
attention, because the stored reply is a truncated preview.

The questions themselves outlive the attention. At the same turn end the daemon parses each `❓`
question in the reply into an open question on the agent (`openQuestions` on the snapshot), and an
idle agent with open questions stays `needs_input` after it is read, until a user message answers
them. Parsing, and what counts as an answer, are in [questions.md](questions.md).

A new main agent (labels `role=main`) also counts as unread until the user opens it. The daemon
stamps the label `paseo.unseen=true` when it creates such an agent; internal agents, helpers and
later `update_agent` label changes never get it. Any root agent carrying the label gives its
workspace row a "New" badge and a bold title; on touch the badge is its dot without the word, to
leave the name the room. Reading the chat drops the label
through `clear_agent_attention`, and "Mark as read" drops it through `workspace.clear_attention`. An
agent waiting on a permission loses only the label there, since its attention clears only when the
permission is answered. The state is a label rather than a wire field so it persists and reloads with
the agent, and old clients ignore it.

Loading an agent's runtime neither sets nor clears attention, so resuming carries the stored
attention and the stored last-activity time through untouched. Forging either makes a background
resume look like the user read a workspace and like the agent worked in it just now, which rewrites
the sidebar timestamp permanently — persisted `updatedAt` is what workspace `statusEnteredAt` is
re-derived from on the next daemon start.

The `failed` bucket follows unread `error` attention, not lifecycle status. An agent stays `error`
until its next turn starts, so reading the chat dismisses the red dot the same way it dismisses the
green one. For the same reason every new failure raises `error` attention, including a failed reload
that leaves the lifecycle at `error`, and replaces unread `finished` attention; otherwise the failed
agent would show the green dot or none. Subagents track marks are the exception: they follow the
child's lifecycle, because the track is where a failed child stays visible.

## Background work

Background work is what an agent keeps going outside its turn: provider shells and monitors,
daemon watches, and heartbeats. The daemon keeps one list per agent
(`packages/server/src/server/agent/background-work/`) and puts a summary on the agent payload;
the app shows it as the Background pill above the composer (`packages/app/src/background-work/`).
Every row opens a details page (a flyout beside the list on wide screens, a page of the sheet on
compact ones): why the agent started it, the command, its run time, and its last 20 output lines,
with Stop and Copy output. Providers that stream output send it as the item's `outputTail`. Output
changes the list every second, so the session sends the agent payload again only when the summary
changed (`forwardBackgroundWork` in `session.ts`).

A daemon item can carry a `url`, the page it is about. A PR/MR watch (`subscribe_change_request`,
`change-request-watches/`) publishes its link that way and, as its `outputTail`, the updates it has
delivered to the agent so far (failed and passed checks, comments, reviews), newest last. A watch
ends when its PR does, so the closing update never shows.
It records them when the 30-second digest reaches the agent's queue; the list is held in memory, so
a daemon restart starts it empty. The details page shows the link as the "Why" and no output
until the first update. A heartbeat's page shows its next run in place of the run time and has no
output section.

Work that runs now and work that waits for a time look different. A shell counts as running and
draws the running ring. A heartbeat is `countsAsRunning: false` and carries `nextRunAt`, so the
agent and its workspace stay idle, and the pill, its list row and the sidebar row show a clock and
"next <time>" instead of a spinner. The schedule service republishes `nextRunAt` on every schedule
write, so the time moves on after each run. The sidebar takes the earliest `nextRunAt` among the
workspace's root agents from the client-side activity index, not from the workspace descriptor.

An agent whose turn is blocked on a job is waiting, not working. The provider marks that item
`waitedOn`, and the summary names it in `waitingOn`. The chat shows a Waiting pill with an
hourglass that opens the job's details, the turn footer swaps its loader for the same hourglass
and label, and the sidebar row shows an hourglass and "Waiting: <job>" in place of the running
ring. The app reads `waitingOn` only while the turn is open; when the turn moves on, the ring comes
back. The "why" on the details page is the tool call's `intent`, which OMP sends only when intent
tracing is on; without it the page starts at the command.

A script job is a long script an agent started outside its provider (a fork build), registered with
`paseo job start`. It is a daemon item with a `job` field and gets its own pill with a progress bar
instead of a row in the Background pill; a settled chat waits on it by name. See
[script-jobs.md](script-jobs.md).

OMP jobs come from its RPC events with no OMP change (`providers/omp/background-jobs.ts`). A
`bash` or `eval` call with `async: true` ends with `details.async = {state: "running", jobId}`,
then keeps sending `tool_execution_update` frames under the same tool call id, with the output so
far and, last, a `completed`, `failed` or `cancelled` state. The `wait` tool reports the jobs it
blocks on every 500 ms. Stop sends `/jobs kill <id>` as a prompt; OMP answers with
`command_output`, which the provider swallows so it does not land in the chat. `task` jobs are
subagents and stay in the subagents track.

## The queue track

The queue track shows the messages the host holds for the open agent
(`packages/app/src/composer/queue/`). It is one pill in the row above the composer, however many
wait; tap it for the list, in a sheet on a phone and a popover on a wide window. Nothing you need
not act on takes room of its own above the message box, so do not add a second lane for the queue.

- **Your messages** (what you typed, and what a hidden chat passed on for you) have a pill after
  the open questions and waiting commands. One waiting message shows its words ("Next: ..."), more
  show their number. A held queue says "Paused · N" there, so you see it without opening the list.
- **Notes for the agent** are the rest: what scripts and plugins send in your name, agent
  messages, finish notifications, change-request updates. They are a quiet group under your messages
  in the list. Only while none of yours wait do they get a pill, the last in the row. The host
  steers most notes within a second, so a note's pill waits that long
  (`NOTE_SETTLE_MS`) and a passing note draws nothing. A list of notes alone has no Pause. Clear
  takes what the list's title counts: your messages, or in a list of notes alone, the notes.

The host's queue holds both in one order, and `moveAgentQueueItem` counts in that order:
`hostIndexFor` turns a place among your messages into one.

The pill row stands inside the composer on a phone and beside it on a wide window. The composer
offers its message box through `QueueMessageBoxProvider`, so Edit in the list reaches it. Whatever
mounts `ComposerQueuePill` needs that provider around both.

The host owns the [queue](#relationships). `packages/app/src/agent-queue/` reads it as the open
agent's `agent.queue` synced collection through `packages/app/src/sync/`, subscribed while the
agent's panel is visible. A hidden panel keeps its last rows and releases the subscription. When you
return or the host reconnects, the client sends its cursor and gets back only the rows added,
changed, or removed since. A queued message therefore survives a reload, is sent with
every client closed, and shows on every client that views the agent. Files upload to the host before
the message is queued, so any device can open a row's attachments.

Rows take these commands:

- **Send now** promotes the row as `interrupt` when your send behavior setting is `interrupt`, and as `steer` otherwise (including `queue`, where the row is already waiting and Send now should not cancel the turn).
- **Edit** is offered on your own messages only. It withdraws the row, then replaces the composer
  draft with its text and attachments, and stages the row's provider switch again. The queue holds
  files ahead of images, so the app puts them back in the order their `[Image #1]` and `[File #2]`
  tokens number them. If the host already started sending the row, the draft stays as it is.
- **Cancel** withdraws the row.

A message you send directly (`steer` or `interrupt`) runs right away without sweeping the queue track;
queued rows stay visible in place and dispatch after the turn ends (unless held by Stop).

A message sent mid-turn with a staged provider switch is queued whatever the send behavior, and its
row names the target.

A row the host is `dispatching` takes no command. A held queue shows a paused notice. The notice
does not name Stop, because a refused turn start holds the queue too.

A host with `server_info.features.agentQueueControls` (the fork's daemon) adds four controls:

- **Reorder.** Drag a row by its grip, or use the row menu (Move to top, up, down; a page of the
  same sheet on a phone). The host hands the seqs in use out again in the new order, so a later Send now still
  takes everything above the row. A `dispatching` row cannot move.
- **Pause and Resume** in the list's title. Pause is the same hold a Stop leaves, so the next
  prompt you send still releases it; Resume releases it without one and saves that, so a restart
  does not hold it again.
- **Clear** in the title asks first, then withdraws every row the host has not started sending.

Queue a message while the row is swiped to its end and the row goes back to its start, where the pill
is. It does not move under a finger, and while the keyboard moves it waits until that is done
(`pill-row-start.ts`): Send closes the keyboard on a phone, so both start from one tap.

To check it again: `packages/app/src/composer/queue/pill.browser.test.tsx` opens the list at a
phone's and a computer's size, and `packages/app/e2e/browser/queue-controls.spec.ts` drives it on a
real host. By hand, start a long turn, queue two messages and send a finish notice from another
agent: you see one pill with "2 queued", and the notice under your messages in its list.

A host without `server_info.features.agentMessageQueue` has no queue track. The composer offers no
Queue action there, and a `queue` send behavior sends as `steer`, so it does not cut the running
turn.

## The subagents track

The track is a pill at the foot of an agent's pane (`packages/app/src/subagents/track.tsx`): a count you can read at a glance, and a panel behind it — a popover on wide screens, a sheet on compact ones — holding the rows. The popover opens 6 px above the pill and starts with a small gray title row repeating the pill's text ("Subagents · 1 working"), so it reads as the pill's own list; the sheet shows the panel title in its header instead. It floats over the transcript rather than sitting in a band above the composer, so the timeline scrolls underneath it; `packages/app/src/panels/agent-tracks.tsx` owns that placement, and the pill frame is shared with the task list in `packages/app/src/composer/tracks.tsx`.

The rows combine two kinds of children:

- **Paseo subagents** are full managed agents. Their membership rule (`packages/app/src/subagents/select.ts`) is:

```
parentAgentId === thisAgent.id  AND  !archivedAt
```

- **Provider subagents** are child executions owned by Claude, Codex, OpenCode, or OMP (its `task` tool, `packages/server/src/server/agent/providers/omp/subagent-index.ts`). They are not inserted into `AgentManager` as managed agents. Providers emit a separate descriptor and timeline stream through `agent.provider_subagents.*`; the client keeps that state outside the normal agent store and merges only the presentation rows into the track and the [sidebar thread](#sidebar-thread-children). A descriptor's optional `parentSubagentId` identifies its direct provider-subagent parent; an absent value identifies a direct child of the managed agent.

Clicking either kind opens a workspace tab. On compact layouts it opens in a [sheet](explorer-sidebar.md#sheets) instead, replacing the subagents list in place (Back returns to the list); the sheet hides the composer and shows the agent's model and thinking as one line in its place (`PaneSubtitle`, the row provider subagents already use), and a Paseo subagent's sheet offers **Open as tab** (the full-screen glyph in the header) to get the composer back. A Paseo subagent tab is a normal interactive agent pane. A provider subagent tab is a read-only timeline pane with no composer, archive, detach, rewind, or fork actions. It shows its own direct children in a subagents track. Every subagent pane links back to its parent (`packages/app/src/subagents/parent/`): a pill above the composer when there is one, a parent box in the composer's place when there is not. Both panes use `AgentStreamView`, so message, reasoning, tool-call, and layout rendering stay identical.

Provider timelines use the same structural timeline item format but deliberately have a separate lifecycle and transport. A provider thread/session identifier is not a Paseo agent identifier, and closing its tab is always layout-only.

Provider descriptors may include one compact subtitle. The provider owns its contents and formatting; clients display and truncate it without interpreting provider-specific model, thinking, or usage fields.

### Claude provider subagents: the task protocol

Claude Code announces subagent lifecycle on the SDK stream (`task_started` / `task_updated` / `task_notification` / `task_progress`), and Paseo reads those announcements rather than reconstructing them from sidechain frames. The live source (`subagents/live-source.ts`) and the replay source (`subagents/replay-source.ts`) both translate into one observation vocabulary (`subagents/observation.ts`), so a fact is derived once for both paths instead of once per path. Gotchas that are not obvious from the SDK types:

- **Not every announced task belongs in the track.** Task subagents announce as `local_agent` and workflows as `local_workflow`; a backgrounded shell announces as `local_bash` with the same `tool_use_id` shape, and ambient housekeeping sets `skip_transcript`. The Claude provider normalizes a workflow to a generic provider-subagent descriptor titled `Workflow`, using Claude's summary as its description and timeline opener. Shared storage, protocol, and UI do not distinguish it from another provider subagent.
- **A task that was never declared gets no descriptor, by any route.** Filtered tasks still emit `task_notification`s carrying a `tool_use_id`, and still emit frames carrying `parent_tool_use_id`. Attributing either produces a descriptor with no identity and a defaulted `running` status — a nameless row that never finishes. Status, presentation updates, and sidechain frames all route through the declaration table.
- **Task ids are session-scoped, not turn-scoped.** Cancelling a turn must not clear the routing table: a backgrounded child settles after the interrupt and needs its descriptor to still exist. Cancellation instead terminalizes the declared children that were running in the foreground, and a later `task_notification` is free to correct that guess. Backgrounded children are identified by `is_backgrounded` on `task_started` (set at spawn; a resumed subagent is always background) or, when moved there later, on `task_updated.patch`.
- **A resumed task can be announced again with a new `tool_use_id`.** The first Task tool id remains the canonical descriptor and later ids are routing aliases for the same session-scoped task. The resumed prompt is added to that child timeline.
- **Effort is only reachable through hooks.** It appears nowhere on the message stream at any depth, and the level Paseo requests is not necessarily the level that runs — a model that does not support it is silently downgraded. A hook firing inside a subagent reports the active post-downgrade level next to its `agent_id`, which is the same id `task_started` calls `task_id`.
- **Backgrounded subagents emit no frames carrying `parent_tool_use_id` at all.** Everything keyed off that field sees nothing for one; they are visible only because the task protocol announces them.
- **Only `system/init` and `result` bracket a main-session turn.** Background subagents emit neither on the main stream, while their task frames, their own background jobs' `task_notification`, and `rate_limit_event` arrive with no `parent_tool_use_id`, the same shape as main-session work. `session_state_changed` stays `running` for as long as any background subagent lives (Claude Code 2.1.280), so it cannot open a turn; its `idle` can close one.
- **Nested ownership comes from the launching sidechain, not `spawn_depth` alone.** A sidechain's Agent or Bash tool call records the direct owner of that `tool_use_id`; the following `task_started` inherits it. This routes a grandchild descriptor and child-owned background notifications without relying on labels or flattening them into the managed parent.
- **On replay, `<session>/subagents/` holds every descendant beside the root.** Resolve the tree one proven generation at a time: the root transcript admits direct children, then each admitted sidechain transcript admits its children by `toolUseId`. `spawnDepth` orders candidates but does not establish ownership. Unresolved sidecars remain excluded as ambient or unrelated work.
- **Replay `totalTokens` is a context-size reading, not cumulative spend.** Claude Code finalizes a subagent by summing the _last_ assistant message's usage block and shipping that as `usage.total_tokens`. Summing per-entry usage instead multiplies the cached prefix by the turn count and reports a number several times larger than the live path.

Archived Paseo subagents disappear from the track, by design. To remove one from the track without closing its tab, use the **archive button** on the row — it opens a confirm dialog and archives the subagent on confirm. Provider-owned rows have no individual Paseo lifecycle controls.

The **Archive finished** row at the foot of the panel covers every finished row. It archives idle or errored managed Paseo subagents one at a time, and hides completed, failed, or canceled provider-owned rows in the current app session. Native sessions and timelines are untouched. Running and initializing children remain in the track. If a hidden provider child starts running again, the app brings it back to the track.

To keep the agent alive but remove it from the parent's track, use **detach**. The daemon clears the relationship lifecycle labels, emits the normal agent update, and every client reclassifies the agent from subagent to root/sibling from that updated snapshot. The user stays in the parent chat; a toast offers to open the detached one.

## Why this shape

The decision was to **decouple "close tab" from "archive" only for subagents**, rather than universally:

- **Closing a tab on a root agent still archives** — preserves the existing UX users are trained on
- **Closing a tab on a subagent is layout-only** — fixes the lossy "click to read, close to dismiss view, lose the row" flow
- **Archive button on track rows** — gives subagents an explicit lifecycle gesture in their home surface
- **Detach button on track rows** — lets a subagent continue independently without killing its work
- **Cascade archive on parent** — keeps subagents from leaking when the parent is archived

We considered universal decoupling (no tab close ever archives, archive is always explicit) but rejected it: it changes a behavior root-agent users rely on.

## Limitations

### Subagent accumulation under long-lived parents

A parent that spawns many subagents will see the panel's list grow; the pill only counts them. Managed Paseo subagents can be archived individually or with **Archive finished**. That action hides finished provider-owned rows locally; this presentation state resets when the app restarts.

### Cross-client tab dismissal

Closing a subagent's tab on one client doesn't affect other clients' layouts. This is the expected behavior of decoupled tabs and is consistent with how layouts have always worked. Archive remains the global gesture for cross-client cleanup.

## Storage

Each agent is one record in the daemon database, keyed by agent id. See
[data-model.md](data-model.md#1-agent-record). Fields relevant to this doc:

| Field                                        | Type          | Meaning                                                                            |
| -------------------------------------------- | ------------- | ---------------------------------------------------------------------------------- |
| `id`                                         | `string`      | Stable identifier                                                                  |
| `archivedAt`                                 | `string?`     | Soft-delete timestamp (ISO 8601)                                                   |
| `labels["paseo.parent-agent-id"]`            | `string?`     | Parent agent ID, set automatically for agent-scoped creation and removed by detach |
| `labels["paseo.open-agent-tab.<client-id>"]` | `string?`     | `"true"` protects an open tab on that client; detach clears every matching label   |
| `lastStatus`                                 | `AgentStatus` | `initializing` / `idle` / `running` / `error` / `closed`                           |

See [`docs/data-model.md`](./data-model.md) for the full agent record.
