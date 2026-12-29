# Timeline sync

Cross-process invariants for owned agent history, live streaming, gap recovery, rewind retirements, and client replica lifetimes. See [chat-timeline.md](chat-timeline.md) for rendering and reveal behavior.

## Core delivery and bounding

- **Two paths:** Live `agent_stream` events provide immediacy; `fetch_agent_timeline_request` is authoritative. Bounded pages never mean partial catch-up: recovery completes only when `hasNewer: false`.
- **Presence is not delivery:** Heartbeats route notifications only. Never gate `agent_stream` correctness on focus or heartbeat state.
- **Item size bounding:** Every item is bounded before entering either delivery path to avoid crossing the 64 MiB outbound WebSocket close limit. Tool calls get 64 KiB and other items 256 KiB. Strings up to 1 KiB survive intact; oversized `data:` URLs are replaced; arrays drop trailing elements without a marker; bounding is idempotent. Sizes are serialized UTF-8 JSON bytes, so the budget also covers wide objects and multi-byte text.
- **Page size bounding:** Every page holds at most 200 rows and 512 KiB, in every direction and for provider children, and always at least one whole row. `limit: 0` and `wholeTurns` stay inside that budget, so a large turn can split across pages. Clients without `bounded_timeline_pages` treat both as complete and still get complete pages (`COMPAT(boundedTimelinePages)`).

## Owned history

History is stored in `paseo.db` ([data-model.md](data-model.md#daemon-database)) and is append-only. Rewind, import, reload, and archive never delete or rewrite a row.

- **Import and verification:** Provider history is imported only when an agent has no history. Reload and Unarchive require matching prompt IDs and text in order; mismatches leave history unchanged and report an error. Existing or retired provider children are never imported again.
- **Delete order:** Remove history and all child scopes before deleting the agent record so a failed delete leaves the agent listed and retryable.
- **Open rewinds:** Resume settles an open rewind before accepting prompts. If resumed history cannot prove the outcome, the rewind stays open and refuses prompts with an unknown-outcome error.

## Cursors, gap recovery, and rewind

- **Who fetches a gap:** Only a caught-up chat fetches missing rows. While a catch-up is owed or running, a row that skips ahead waits, because the rows before it are still on their way.
- **Dropping a waiting row:** Drop it only when a gap read sent after it arrived moves the loaded end nowhere, as after the daemon loses its last rows to a power loss. Never answer a gap read from a request already in flight.
- **Empty chat start rule:** A live row starts coverage on an empty chat only at `seq === 1`. A later seq waits for the rows before it, so missed rows are never skipped.
- **Foreign epoch:** A live row with a different epoch triggers `after` recovery (which returns a reset tail), never a silent drop.
- **Subscribe-with-cursor:** The daemon attaches before comparing `{ epoch, seq }`, and the client drops messages until the ack arrives. Any row sent before the ack therefore forces `behind`. Subscribe never loads an agent.
- **Pagination semantics:** `tail` fetches the latest rows; `before` is exclusive (prompt jumps request `target.seq + 1`); `after` pages forward until `hasNewer: false`. `tail` and `before` split history by where a row starts, so an older row updated recently is not in the tail. Only `after` and live events follow updates.
- **Prompt jumps:** The page budget goes to the target prompt and its reply first, then to earlier rows, so a large earlier turn cannot push the reply off the page.
- **Rewind retirements:** `{ seq, retireFromSeq }` retires `[retireFromSeq, seq)` and spawned child descendants in one commit. Clients without `timeline_rewind_operations` receive a derived wire epoch change instead (`COMPAT(timelineRewindOperations)`).
- **Turn footer hold:** While a check or catch-up is owed during an open turn, the timeline owner holds the running footer until commit clears it (even offline). Other surfaces read true agent status.

## Prompt identity and agent-message markup

- **Single send path:** Every human send must go through `dispatchComposerAgentMessage`. Calling `client.sendAgentMessage` directly skips the submitted row and pending footer and permanently drops attachments.
- **Canonical identity:** Accepted human prompts carrying `clientMessageId` record that exact ID as the immutable wire `messageId`. The daemon stamps `author` from the session account, never the request.
- **Liveness carry-over:** `nextTurnPending: true` keeps turn liveness active across queued follow-up drain until the claim releases.
- **Trailing message markers:** Delivered text starts at character 0 (preserving slash commands), unescaped, with a trailing `<paseo-message ... length="N"/>` marker bounded from the end. Legacy leading `<paseo-system>` envelopes remain behind `COMPAT(leadingPaseoSystemEnvelope)`.
- **Message vs tool call:** Peer messages (`agent_message`) and notifications (`agent_finished`, `agent_errored`, `agent_needs_permission`, `agent_closed`, `heartbeat`, change-request updates) are tool calls, never `user_message.author`. Register new turn-triggering tool names in `isTimelineTurnTrigger`.

## Selective delivery

Restored workspace layout is a **release** signal, never a subscription source. Subscribing from restored layout spawns a provider per historical tab at launch and stamps every workspace as just used ([agent-lifecycle.md](agent-lifecycle.md#workspace-activity)).

## Client replica lifetime

- **Active-list race:** Active-list reconciliation must never release transcripts; a fresh History fetch can arrive before the active list omits the archived agent.
- **Retention hooks:** `useAgentStreamTail` only reads. Surfaces rendering transcripts outside the chat panel must call `useMountedAgentTimeline`, or the hidden retention limit will evict them.
- **Persistence bounds:** Stored chats cap at 200 items and 2 MiB UTF-8 inside the 64 MiB replica cache ([data-model.md](data-model.md#replica-row-store)). Drop the range and store a display-only tail instead of slicing items with a stale range. Unreconciled local submissions are never persisted.
- **Sync ownership:** Only the viewed-timeline owner releases draft-create handoff (when catch-up completes, not on the first page).

## Projected row upserts

- Rows key by `(epoch, seqStart)`. Newer seq wins regardless of arrival order.
- Neighboring rows never merge at page seams or inside pages.
- A same-epoch `tail` page with `window.maxSeq <= endCursor` is a display no-op (advances bookkeeping only), except on Reload agent, which replaces the loaded history.
- A newer `tail` page merges only if it reaches back to the first loaded row. Otherwise, or on an epoch change, it replaces the loaded history atomically: an earlier row may have changed, and no later `after` read would bring the change.
- Provider child transcripts require `features.projectedSubagentTimeline` and use the same row upsert rules.

## In the fork

### When a heartbeat goes out

The host compares the last activity time with its own clock, so a heartbeat goes out when what it reports changes and not on a timer: an app nobody touches sends one every 6 hours, which keeps its push token from lapsing on the host. Only a terminal on screen repeats it, because the host clears a terminal's attention mark when it hears of a viewer.

### One history request per direction

A chat has one history request on the wire per direction. `fetchAgentTimelineOnce` is the only way
the app asks: the same question joins the open request, and a different one waits for it. When the
connection drops, the waiting ones fail with the open one, so a reconnect asks once instead of
adding to a pile. The request may take `TIMELINE_FETCH_TIMEOUT_MS`. A shorter limit asked again for
a page that was still on its way down a slow link, and the link then carried that page twice.

A fresh read (Reload agent) never joins an open request, but it still waits its turn behind it.

### Opening a chat

An answer of only `current` to a subscribe request waits until a phone's switch to the chat has ended (`whenRevealed`): storing it draws nothing new and would hold the JS thread before the chat is on screen. Only its use waits: the subscription it replaced ends at once, or two would deliver each row twice. A row or page of a chat takes the waiting answer in first, so the row extends a cursor that is already current.

A chat opened from its notification skips that question: it surely has news, so it sends its
`after` fetch beside the subscribe request and no cursor, which saves a trip to the host. A tap in
the list keeps the question, also for a chat whose row says it has news: there the page arrived
while the chat was being built, and the first words came later for it.

That early `after` can read history before the subscription is attached, and a row appended in between reaches neither. After the response, the chat therefore reads once more, after the page it applied. This read waits until the chat is on screen and painted.

After a sign-in the chat on screen hears about the link from the client, not from the next render, and
asks in the same turn: the app draws itself again there, and that would come first. Its fetch then
goes out before the subscribe request, because the client first restores the subscriptions it had.

### Footer and send state on a slow link

While the turn footer is held, working dots under an idle agent would claim work that is over, so after `SLOW_MESSAGES_DELAY_MS` a quiet "Loading the reply. Slow connection." line takes their place, and the Updating messages toast steps aside for it.

A message the app sent keeps its turn open until the host has it. Its canonical row is one proof.
The agent row is the other, and arrives first on a slow link: a `lastUserMessageAt` newer than the
one the row held at the send means the host took the prompt, so the row's own status counts from
there on. Without it, a finished agent kept its working dots and Stop button until the history came.

A send can lose its answer after the request left the app: the socket drops, or no reply comes
before the deadline. The client marks that failure `outcome: "unknown"`, because the host may have
run the prompt. Handing the text back to the composer then gets it sent twice, so the composer
keeps the submitted row and, once the host is connected again, asks it: the agent's queue first,
then the history after the cursor the app had when it sent. Only a message found in neither fails
the send and goes back to the composer (`packages/app/src/composer/submission/delivery.ts`).

When a tail page replaces the history, a local copy of a send the host already accepted has its host row in older history, so the replacement drops the copy instead of carrying it under later turns. A page with nothing new past the cursor is otherwise discarded, but it still settles a local copy whose host row it holds, because no later page will bring that row again.

### Which chats stay live

- Selective daemons receive the chats the platform's live scope keeps (`TimelineLiveScope` in
  `viewed-timeline-sync.ts`):
  - Desktop and browser keep the chats this session has opened, plus any visible agent pane. A chat
    enters that set the first time the user opens it and leaves when its tab closes, when its
    transcript is [released](#client-replica-lifetime), or when the session ends. Switching
    workspaces, evicting a retained view, app backgrounding, and reconnect do not by themselves
    remove it. Hidden chats update the replica while their retained presentation stays suspended
    until revealed.
  - iOS and Android keep only the chats on screen, and none while the app is not active. Each live
    update is decrypted, parsed and committed, which a phone pays for in battery for chats nobody
    sees. Showing a chat again catches up from its cached cursor like any reopen. Navigating away
    ends the catch-up obligation; backgrounding keeps it.

iOS and Android do not try to keep a socket alive in the background: ten seconds after the app leaves the foreground they close host sockets and stop probing, and foregrounding reconnects at once. Push notifications cover attention while the app is away. The policy is `NATIVE_BACKGROUND_POLICY` in `packages/app/src/runtime/host-runtime.ts`.

### Reading ahead

A tap waits for the host when the device lacks the chat's last messages: the chat is new here, or got
news since it was last shown. `packages/app/src/timeline/read-ahead.ts` fetches those beforehand: one
chat at a time over all hosts, only while the app is in front and no chat loads, with a share of reads
and data per hour. A chat that works is read when it settles or asks, because half an answer looks
finished. A chat that is not in memory gets its page in the replica only; the session store stays as
it is. It asks with `storedOnly`, so
the host answers from stored history and never starts the agent. A host without
`server_info.features.timelineStoredOnly` would start it, so nothing is read ahead there.
