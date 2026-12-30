# Agent lifecycle

Cross-cutting invariants for agent state, recovery, residency, parentage, settlement, archive, and queue tracks. For agent record storage see [data-model.md](data-model.md#daemon-database); for history sync see [timeline-sync.md](timeline-sync.md#owned-history).

## Recovery, residency, and cancellation

- **Restart recovery:** On by default in the fork; `agents.resumeOnStartup: false` turns it off ([details](#daemon-restart-recovery)). Selects `running`-only candidates before anything repairs persisted status. Continuation is best-effort (a crash between saving intent and dispatching can lose or repeat a turn). Disabling recovery consumes pending intent; re-enabling does not revive old work.
- **Idle runtime cleanup:** `closed` means resumable without a live runtime, not archived or deleted. Reload closes the old runtime before resuming because an idle provider can hold an exclusive writer lock; close failure retains the runtime and blocks replacement.
- **Provider veto rules:** Optional `canStopRuntime()` can only veto collection (errors and timeouts keep ownership); returning `true` cannot override daemon blockers. A fresh idle hour starts once protected work ends, with no deadline overriding a veto.
- **Cancellation contract:** `AgentSession` interrupt is idempotent and resolves only when the prior foreground turn can no longer run. If interruption rejects or times out, keep the active turn; accepting new work after an ambiguous interrupt creates a split-brain session.
- **Process ownership on connect:** Provider `connect()` must dispose any process it spawned if initialization, resume, or hydration fails before registration with `AgentManager`.

## Relationships

- **Tab vs archive split:** Closing a root-agent tab archives globally. Closing a subagent tab is layout-only (clears that client's `paseo.open-agent-tab.<client-id>` label). Parent archive detaches instead of cascading any child in another workspace or with any `true` open-tab label.
- **Detach semantics:** Detach clears `paseo.parent-agent-id`, `paseo.parent-server-id`, and every open-tab label, and deletes parent-bound subscriptions (`boundToParent: true`) while preserving explicit peer subscriptions. Closing a still-open detached tab therefore archives it immediately.
- **Workspace ancestry:** `parentWorkspaceId` is informational only; archiving a parent workspace preserves its children's records and parentage.
- **Setup ownership:** Setup belongs to the workspace, never the chat timeline. Output is read from per-command snapshots, never concatenated into timeline rows.
- **Subscription settlement:** Durable edges live in `paseo.db` ([data-model.md](data-model.md#agent-subscriptions)). `finished` emits only when a target settles to `idle` with `waitingOn === 0` (no active turn, pending permission, provider background work, active watch, queued prompts, or reachable awaited work). Reachability is cycle-safe so mutual watches cannot inflate `waitingOn`. Heartbeats (`countsAsRunning: false`) do not hold settlement.
- **Loop and noise controls:** A turn triggered solely by an `agent-notification` from subscriber `S` does not emit `finished` back to `S`. Direct reporting via `send_agent_prompt` with no further non-reporting tool calls skips the redundant `finished` notice while keeping the subscription. Errors, permissions, and active closures are never suppressed. Permission requests are checkpoints, not the end of the subscription.
- **Delivery and queue invariants:** Messages persist with a receipt before provider dispatch (cap 100 per recipient). One ordered queue per recipient prevents overtaking. Direct human `steer` or `interrupt` runs immediately without sweeping queued rows, except in a chat that [compacts](#compaction). Stop holds admitted messages until reopened by a direct non-command prompt, a new message, or Send now. Out-of-band slash commands run alone without ending the turn.
- **Provider switches and compatibility:** `agent.provider.switch.request` sends no prompt. A pending permission always blocks the switch. A running turn blocks it unless the caller requests an interrupt, which waits for target availability (not a Stop, does not hold the queue). A queued `send_agent_message_request` with `providerSwitch` (`activeTurnBehavior: "queue"`) splits the queue around the switch. Shutdown sends nothing new (waits only for in-flight dispatches). Hosts without `agentActiveTurnBehaviors` read an agent sender's `steer` as `queue`. Hosts without `nonAgentMessageQueue` refuse non-agent `queue` before sending.
- **Provider-managed children:** Providers own their native runtime; Paseo records a row only for tracking and archive cascade. Do not treat provider thread IDs as Paseo agent IDs.
- **Heartbeats and running turns:** A due heartbeat never replaces a turn and never fails because of one. Its last run steers into the turn, or waits for the end when the provider takes no steer; any other run waits. The due slot in the schedule file is the only record of the wait, so an owed last run also outlives a restart and its expiry.

## Background visibility

`background` (`agent.background || workspace.background`) is fixed at creation and controls discovery only. Background agents remain ordinary durable agents for history, hooks, parentage, notifications, archive, and recovery.

- **Capability gating:** Sources without `background_agents` receive workspace-only visibility on inclusive reads (older apps auto-open a tab per root agent and would spam tabs per helper run).
- **Canonical collections:** Sequenced directories keep complete collections; filtered reads must never replace them. Inclusive and default observations use separate cursor scopes.

### Private daemon helpers

Branch-name and commit-message generators use disposable unpersisted runtimes excluded from public discovery and plugin hooks. Exact-ID results remain briefly after archive to cover completion before a waiter attaches.

## Archive

- **Shared archive lane:** One lane per workspace across all connections. Requests enqueue before their first `await` so arrival order wins (an undo sent right behind an archive cancels it).
- **Point of no return:** Deleting the worktree directory is irreversible on undo; later undo recreates the worktree through workspace recovery.
- **Projectless folder order:** On restore or undo of a projectless workspace, recreate `$PASEO_HOME/workspaces/<workspaceId>` **before** unarchiving the record. The reconciler immediately re-archives an active managed workspace whose folder is missing.
- **Archive heads invariant:** `archive.agent` and `workspace.archive` heads rebuild only on row-affecting mutations. Streaming agent writes must never read or rebuild heads.
- **History resume purpose:** Catch-up may use a runtime-only `history` resume that releases the provider process after replay and never loads or unarchives a native thread.

## Workspace activity

- **Per-workspace status:** Compute workspace status per `workspaceId`, never `cwd`. Root agents and cross-workspace subagents contribute normally; same-workspace descendants turn a `done` or `attention` root into `waiting`, never into `running` ([details](#workspace-status-and-child-rows)).
- **Provider child liveness:** Only the parent's live runtime makes a provider child `running`. Stored `running` status does not count toward workspace activity or keep the parent alive.
- **Attention and `updatedAt` trap:** Background resume must never forge `attention` or `updatedAt`. Persisted `updatedAt` is used to re-derive `statusEnteredAt` on the next daemon start.
- **Failed bucket:** Follows unread `error` attention, not lifecycle status. Every new failure raises `error` attention and replaces unread `finished` attention. Subagent track marks follow lifecycle status instead.

## The queue track

The queue track is the host-owned `agent.queue` synced collection for the open agent. Hidden panels release their subscription while retaining last rows.

- Direct sends leave queued rows in place.
- Send now promotes as `interrupt` only when send behavior is `interrupt`, and as `steer` otherwise.
- Edit withdraws the row before replacing the draft; if dispatch already started, the draft stays unchanged.
- Hosts without `server_info.features.agentMessageQueue` omit the queue track and send `queue` as `steer`.

## In the fork

### Daemon restart recovery

Interrupted agents resume after a graceful shutdown or a crash. Turn it off with
`agents.resumeOnStartup: false` in host config or in Settings → Host → Daemon; a host that already has
`false` there stays off. Customize the prompt with `agents.resumePrompt` or the same settings page.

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

### Waking a provider

Every start and wake-up of a provider shares one availability check. The check gets two tries with a
deadline each, and then every caller gets an error; the error is not cached, so the next message
checks again. The rest of a wake-up has no deadline, because a long chat can take minutes to open.
A start or wake-up over 30 seconds logs one warning with the agent id and the step it is in. The
deadline counts time the event loop was free to work (`utils/stall-tolerant-timer.ts`): after a stall,
overdue timers run before waiting input is read, so a plain timer gives up on an answer that has
already arrived.

A pending subscription to an unreachable host keeps the parent's runtime from idle cleanup until the
host answers, the host is removed, or the parent is archived.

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

### Creating and messaging agents

Without `workspaceId` a detached agent gets a new local workspace in the caller's directory, because the sidebar shows one row per workspace and a root agent left in the caller's workspace would only be a tab there. Use it when the user asks for a separate or main agent; `fork_agent` is the tool for a new agent that needs the caller's conversation.

A subscription fires on every settle of its target, not once: an agent that wanted a single notice unsubscribes after it.

The fork still accepts the old `notifyOnFinish` flag (`packages/server/src/server/agent/tools/paseo-tools.ts`, `COMPAT(notifyOnFinish)`) until agent-home moves to `subscribe`. On `create_agent` it stands in for `subscribe` when `subscribe` is absent. On `send_agent_prompt`, `notifyOnFinish: true` subscribes the caller to the recipient before the prompt goes out, unless the caller is already subscribed; `false` or no flag changes nothing.

Rules for a message that cannot start or enter a turn:

- A run the provider starts by itself, such as OMP answering a background job result, takes steers like a prompted turn; for that, the provider session must name the run in its `turn_started` event and accept that id in `steerActiveTurn`.
- When a provider that can steer refuses a steer, the message waits in the queue, and the daemon offers it again while the turn runs: after 5 seconds, then at doubling intervals up to a minute. A Stop ends these offers. The daemon log says `Steer waits in the queue` with the reason the first time a steer has to wait, and `Steer from the queue delivered late` with the wait when it arrives.
- A start that fails, and a turn that fails because the account's usage limit or balance is used up (`isUsageUsedUp`), holds the queue with its error in `heldReason`. At a used-up limit daemon notices wait too, and another agent's message tries alone. Clients show the reason; it is not saved, so after a daemon restart the queue only says that it waits. The chat gets an error `notification` and not the message, which is recorded only when a turn takes it: a refused message in the chat would get a "Try again" that sends a copy beside the queued one.
- A direct prompt has no queue to stay in, so a refused one is recorded, with `rejected`. When its sender still has the text (`keptBy: "sender"`, a client's own send) the message also carries `returned`, and clients offer no "Try again" for it. The first message of a new chat does not carry it: no box holds that one. When a start passes its timeout and the provider takes the turn later, the message leaves the queue then, and the queue goes on; Send now on it waits until that is known, and an interrupting one gives that start up first.
- A recipient that cannot wake up holds its queue too: the chat gets an error notification, and the agents whose steers and interrupts wait get one notice per message. They get the same notice when a steer or interrupt has started no turn on an idle recipient after a minute, and the daemon log then names the step the wake-up is in.

The labels that tie queued images to the text (`[Image #1]: <path>`) live in daemon memory only: a message still queued across a restart is sent with its images but without those labels.

On its first start the fork's daemon moves each agent's old `queuedMessages` (from the agent's JSON
record, written by the fork's retired queue) into this queue, in order. A paused old queue arrives
held. Imported messages keep their images but not their inline labels
(`packages/server/src/server/agent/fork-queue-import.ts`).

Any agent can answer another agent's request, but never its own: `respond_to_permission` refuses it, and so does `paseo permit` in that agent's shell. The CLI only knows its agent from `PASEO_AGENT_ID`, so there the check is a guard rail, not a boundary.

### Background or hidden

Background is the opposite of a chat hidden from agents: background hides work from the owner's
app, `hiddenFromAgents` hides a chat from agents while the owner keeps it. See
[hidden-chats.md](hidden-chats.md).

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

### Unarchive and save before archive

Archiving a workspace from the app first asks to save a chat whose last reply still lists open
work; the host then archives it after the chat's `RETIRE` reply. See
[Save before archive](save-before-archive.md).

Agents unarchive another agent with the `unarchive_agent` tool; `paseo agent unarchive` and the
`agent.unarchive.request` RPC do the same. The subagents that archive took along come back too:
the cascade gives them the parent's exact `archivedAt`, so one archived on its own keeps another
time and stays archived. Unlike the app's Unarchive it starts no turn and loads
no runtime: it runs the native unarchive hook, clears `archivedAt`, and publishes the stored record
so the agent reappears in every client's lists. It restores the agent's archived workspace first
when the workspace directory exists. When the directory is gone it leaves the workspace archived,
since workspace **Restore** can recreate a removed worktree, and returns a warning: the agent cannot
run until its directory exists again.

`search_agents` finds archived and active agents by their title, labels, first user message, and latest assistant message. The agent record carries truncated copies of those two messages (`firstUserMessage`, `lastAssistantMessage`), refreshed on every snapshot write. Agents last written before those fields existed match on title and labels only. Search reads records and loaded timelines; it never resumes a provider session.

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

### Closing a chat

The tab's menu says **Archive chat** on a root agent's tab and **Close** on every other tab. A confirm dialog names the agents and background jobs that stop, subagents included; `/exit`, `/clear` and bulk close ask the same question (`packages/app/src/workspace/archive-impact.ts`).

Because closing a root agent's tab archives it, a workspace can end up with every agent archived and no tab open. The New tab screen lists the workspace's latest three archived root agents under the launchers, with Show all leading to the Command Center list (`packages/app/src/archived-agents/internal/launcher.ts`). Opening one shows it read-only with its Unarchive action, in place of the New tab. Archived subagents stay out, as in every archived list: they belong to their parent.

### Workspace status and child rows

Running same-workspace descendants and running provider-native subagents count toward the workspace that owns their nearest workspace root. The descriptor carries that count as `runningSubagentCount`.

A workspace whose root agent's turn ended, with nothing for you, but whose background jobs or subagents are still busy, has status `waiting`: a dashed ring in the sidebar, and the descriptor's `waitingOn` counts what its agents wait on. The status follows the root agent alone (`computeStatusAggregation` and `applySubagentContributions` in `packages/server/src/server/workspace-directory.ts`): busy subagents turn a `done` or `attention` root into `waiting`, never into `running`, and a question, an awaited answer, a permission and a failure all win over it. The moving ring means the agent itself writes or thinks.

The sidebar uses the same ownership to place workspaces. Workspace W renders as an indented child row under workspace P when every unarchived workspace-root agent in W (an agent whose parent is not in W) is a subagent of an unarchived agent in P. W's own same-workspace helpers do not count. A root agent in W, or subagents of a second workspace, keep W at the top level. Detach and parent archive (which detaches cross-workspace children) return it there without user action. Nesting chains, and a parent cycle still places every row once. The client derives this from its agent list (`packages/app/src/subagents/workspace-parents.ts`); the daemon sends no relationship field.

A child row keeps its own status, actions, and pin. It follows its parent's row: a collapsed project hides both, and pinning the parent brings its children into Pinned beneath it. A child pinned on its own stays a top-level row in Pinned when its parent is not. A child in a different project from its parent stays in its own project. Status grouping sorts only thread heads: a child row follows its parent into the parent's status group, whatever its own status, so a thread reads the same in both groupings. A subagent workspace's status does not roll up into its parent's row, so a folded child that needs input shows only once its thread is unfolded.

### Sidebar thread children

Every thread row in the sidebar carries its subagents behind one fold row ("3 subagents"), folded by default. Unfolding is remembered per thread in the sidebar's persisted collapse state (`expandedThreadKeys`); there is no global toggle. The count covers three kinds of children, all derived from state the client already holds:

- Same-workspace Paseo subagents (and their descendants), using the root rule from [Workspace status and child rows](#workspace-status-and-child-rows): an agent whose parent shares its workspace has no row of its own, so it shows here (`packages/app/src/subagents/thread-children.ts`). Tapping opens it as an agent tab.
- Provider subagents of any agent in the workspace. They are read-only rows; tapping opens their transcript tab in the thread's workspace. The sidebar issues no list request of its own: a provider subagent shows once its parent has been listed (the subagents track lists the agent you open, its open list each row's agent, and reconnects re-list them) or once the daemon announced it live. A thread whose parent you have not opened since the app started shows only the provider subagents that started meanwhile.
- Subagent workspace rows nested under this one. They fold with the thread instead of rendering as indented rows.

Detached children have no parent label, so they are top-level rows like any other agent.

Unfolded, the rows are a tree (`buildThreadChildTree`): an agent sits under the agent that spawned it (`paseo.parent-agent-id`), and a provider subagent under the agent that owns it. A row whose parent is not a row here (a root agent, archived, elsewhere) renders at the top level, so nothing is hidden. Indent stops growing after two levels so rows keep their width on a phone. The fold count is the total across every depth; the chat footer chip counts only an agent's direct children, so the two numbers differ for a deep tree.

The fold row's kebab holds **Archive finished (N)** for the whole thread: every idle or errored Paseo subagent at any depth plus every finished provider row, after a confirm that states N. It reuses the track's `archive-finished` engine with a thread scope (`useArchiveFinishedThread`). Running agents are never archived, and subagent workspaces that nest under the thread are not touched (they are rows of their own).

### Unread, questions and new chats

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

### Background work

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

### The queue pill

The queue track shows the messages the host holds for the open agent
(`packages/app/src/composer/queue/`). It is one pill in the row above the composer, however many
wait; tap it for the list, in a sheet on a phone and a popover on a wide window. Nothing you need
not act on takes room of its own above the message box, so do not add a second lane for the queue.

- **Your messages** (what you typed, and what a hidden chat passed on for you) have the first pill
  of the row, before open questions and waiting commands: further along, a long pill pushes them out
  of sight and you miss that they wait. Only a subagent's pill back to its parent stands before
  them. One waiting message shows its words ("Next: ..."), more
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

**Edit**: the queue holds files ahead of images, so the app puts them back in the order their
`[Image #1]` and `[File #2]` tokens number them.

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

**The motion** is an answer to one tap: "did it go in?" A copy of the message goes from Send to the
pill (`flight-layer.tsx`), the pill swells and wears the accent color for a moment, and counts the
message only then (`pill-motion.tsx`). It plays for what this message box has just queued, never for
a queue that was there, another device or a note, and nothing waits for it. A second message ends
the first one's way, so two never fly. Less motion leaves the color and the words.

"Sent" is a claim, so it needs proof: the message has left the queue _and_ the chat shows it
(`observedDeliveredQueueIds`). The queue often lets go a frame earlier; the pill keeps its last
words for that long. A message he took back, one another device removed and one the host gave up on
just go. On a phone the pill's line closes when "Sent" is read, so the box moves then, not at the
moment the agent takes the message.

To check it again: `packages/app/src/composer/queue/pill.browser.test.tsx` opens the list at a
phone's and a computer's size, and `packages/app/e2e/browser/queue-controls.spec.ts` drives it on a
real host. By hand, start a long turn, queue two messages and send a finish notice from another
agent: you see one pill with "2 queued", and the notice under your messages in its list. For the
motion, queue one message, then two in a hurry, with the keyboard open on a phone: each lands on the
pill, the number goes up as it does, and when the turn ends the pill counts down and says "Sent".

### A subagent's message box

A subagent's chat looks like any other, so people write to it by mistake. Its box therefore says who
gets the message (`packages/app/src/subagents/parent/`): in the hint of the empty box, and on a line
at the top that stays while you type or speak. The box also has a frame color of its own
(`subagentFrame`), which nothing else in the composer uses. All of it hangs on the parent label, so
a main agent's box is untouched, and a detached subagent's box too.

The line ends with a button that moves the unsent message to the direct parent's box, under what
waits there, and opens that chat. It sends nothing, and Undo puts both boxes back. What to keep:

- A photo still loading and a voice text still being written belong to the message, so the move
  waits for them. When one fails, nothing moves.
- No button while the parent is archived or its host is away; the line stays.
- The host's copy of a photo (`uploadId`) belongs to one chat's draft and is deleted with it, so it
  never moves: the other box uploads its own.
- Quotes belong to a workspace, not to a draft, so they move only when the parent is in another one.
  Review comments cannot move, so a message with those stays.
- A parent on another host cannot read files uploaded to this one, so such a message stays and the
  app says why.
- After Undo, words written in the parent's box since the move stay there, and the subagent's box
  gets its copy back.

### The subagents track

The popover opens 6 px above the pill and starts with a small gray title row repeating the pill's text ("Subagents · 1 working"), so it reads as the pill's own list; the sheet shows the panel title in its header instead.

Provider subagents are child executions owned by Claude, Codex, OpenCode, or OMP (its `task` tool, `packages/server/src/server/agent/providers/omp/subagent-index.ts`).

A row's gray line starts with the subagents that subagent has itself, "3 subagents, 2 working". It counts with `useSubagentsForParent`, the hook of the pill in that subagent's own chat, so the two agree: direct ones only, on every host, without hidden ones. The app learns a provider's subagents only from a list request, so an open list sends one per row whose host has not answered yet. That request is `storedOnly`: the host answers from the history it holds and never starts the agent's program. A host without `providerSubagentsStoredOnly` is asked only about agents that are open there, and the reconnect catch-up (`resyncProviderSubagents`) follows the same rule for a parent known only from a row.

After Detach the user stays in the parent chat; a toast offers to open the detached one.
