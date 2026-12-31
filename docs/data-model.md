# Data Model

Un-encodable persistence, downgrade, caching, and priority-lane invariants across the daemon (`$PASEO_HOME`) and client stores.

## Store surface and identity rules

- **Store surface:** Each store method maps to one SQL statement or transaction. Callers never coordinate read-merge-write locks, queues, or uniqueness races outside the store.
- **Opaque IDs and lexical roots:** Normalize project roots with `path.resolve`, never `realpath`. New `projectId` (`prj_<16 hex>`) and `workspaceId` (`wks_<hex>`) values are opaque; never parse or rekey them. Legacy path- or remote-shaped IDs remain readable without merging.
- **`projectKey`:** Persisted cross-host equivalence metadata. Consumers never derive it from live Git.
- **`cwd` vs `worktreeRoot`:** Intentionally differ for subprojects inside a worktree. Archive runs lifecycle teardown from `cwd` and removes `worktreeRoot` only after its last active reference disappears.
- **Memory caching:** Only unarchived agents and active workspaces stay cached in memory (long-lived hosts carry roughly 100 archived rows per active row). Queries that include archived records must use SQLite indexes; never load the whole table.

## Daemon database

`$PASEO_HOME/paseo.db` uses `node:sqlite` (requires Node 22.16 or newer) and stores agents, workspaces, timelines, message queues, receipts, subscriptions, access control, and MCP tokens.

- **Migrations and downgrades:** Pending migrations run in one startup transaction. Mark destructive changes `breaking` so `schema_versions.min_reader_version` stops older daemons with `DatabaseSchemaTooNewError`. Additive migrations keep older daemons working.
- **Open failures:** `DatabaseOpenError` stops the daemon. Never delete or recreate `paseo.db`.
- **Permissions and durability:** Enforce mode `0600` on `paseo.db`, `-wal`, and `-shm` on every open. Use WAL with `synchronous = NORMAL`.
- **Checkpointing:** SQLite auto-checkpoint stalled the event loop for up to 100 ms during streaming. Keep auto-checkpoint disabled in favor of the worker thread (re-enable only if the worker exits).
- **Synchronous callbacks:** `read` and `write` callbacks must stay synchronous so transactions never span an `await` or interleave.
- **JSON-string columns:** Store text and structured payloads as JSON strings so NUL bytes and lone surrogates round-trip through `node:sqlite`.
- **Legacy migration and copy scripts:** Older daemons cannot read records moved into `paseo.db`. Restoring `agents.migrated/` or `workspaces*.json.migrated` is the only rollback. Tools copying `$PASEO_HOME` metadata must use `scripts/copy-stored-agents.mjs` and `scripts/copy-stored-workspaces.mjs`.
- **Access control downgrade:** Downgrading to `v0.22.4` keeps host passwords enforced, but drops access control and invite-only relay enforcement until re-upgrade (data stays intact on disk).
- **Receipts retention:** Finished receipts expire after 14 days. In-flight creations and `pending` messages are never deleted because their outcome is unknown.

### Agent message queues

Undelivered per-recipient messages persist in `paseo.db` as JSON strings so NUL bytes and lone surrogates survive restarts. See [agent-lifecycle.md](agent-lifecycle.md).

### Agent subscriptions

Durable subscriber-to-target edges in `paseo.db` are unique per `(subscriber_agent_id, target_agent_id, COALESCE(target_server_id, ''))`. Legacy `finish-subscriptions.json` migrates once and renames to `.migrated`. See [agent-lifecycle.md](agent-lifecycle.md#relationships).

## Daemon config and compound commits

- **`config.json` strict parsing:** `PersistedConfigSchema` parses strictly, so older daemons drop unknown fields on write. Gate new config UI on `server_info.features.*`.
- **Profile list semantics:** `terminalProfiles` and `agentProfiles` replace wholesale (never merge). For `terminalProfiles`, absent means defaults while `[]` means none; for `agentProfiles`, both mean none.
- **`paseoTools` scope:** Controls catalog visibility only. It is not a security boundary for agents with shell access.
- **Skill selection:** `agents.skills.selection` does not persist installed state; installed state is derived from disk.
- **Workspace label compound commit:** `workspace-labels.transaction.json` flipping to committed is the durable commit point. Recovery rolls back prepared-only transactions and never reapplies stale after-images over later mutations. If state is uncertain live, writes freeze with `workspace_label_storage_uncertain` until restart.

## Client stores

### Replica row store

IndexedDB (web/Electron) and `expo-sqlite` (native) store typed `(serverId, kind, id)` rows. The store is unencrypted at rest.

- **Cap and eviction:** 64 MiB budget across every host; chats go before directories ([details](#what-the-replica-cache-drops)). Track `(key, utf8ByteSize)` only in memory, never payloads.
- **IndexedDB size index:** Opening an IndexedDB written before the size index existed drops its rows so uncounted rows cannot bypass the budget.
- **Cross-tab safety:** Tabs commit directory deltas only when the persisted checkpoint revision matches the revision they read or wrote.
- **Schema stability:** Add new row kinds without bumping the schema version; a bump drops every cached row. Older builds skip unknown kinds and delete them on the next baseline replacement, so new kinds must be optional on read.
- **Atomicity:** Directory changes and their checkpoint commit together. Invalid directory rows repair together with their checkpoint so a launch cannot accept a partial baseline.
- **Accounts row:** Holds host account metadata for prompt authors across disconnects; permissions, devices, and invites are never saved.

### Saved hosts

`@paseo:daemon-registry` is shared across all builds on a device (including downgrades) and holds passwords. Never remove this key. Read entries individually, skip unreadable ones, and write them back on every save.

## Git process limits

Every daemon Git command shares global rate (default 64 starts/s) and concurrency (default 8) limits across three priority lanes: `high` (worktree create/archive), `normal` (caller-waited operations such as diffs), and `background` (reconciliation, watcher/poll refreshes, fetches).

Daemon-initiated fan-out must run in `background`. One rescan over ~90 worktrees queues over 1,000 commands and starved cold diffs when run in `normal`.

## In the fork

### Files only the fork writes

Under `$PASEO_HOME`:

- `notes.json`: notes on chat and terminal selections ([below](#notes)).
- `side-topics.json` and `side-topics-open-forks.json`: "By the way" topics ([below](#side-topics)), and the provider forks of their copies to delete at the next start.
- `file-copies/`: copies of files that other hosts' agents mentioned ([below](#file-copies)).
- `sidebar-sync.json`: sidebar state every device shares ([below](#shared-sidebar-state)).
- `uploads/{YYYY-MM-DD}/{file name}`: chat uploads and pasted pictures ([architecture.md](architecture.md#uploads)).

### Agent record

- `draft`: the unsent composer draft every client shows: `{ text, attachments, revision, updatedAt, updatedBy }`. Only `AgentDraftService` writes it (`AgentStorage.mutateDraft`); every other record write keeps the stored value, because those writers build records from older reads. Last write wins on the writing client's `updatedAt`. A client that typed while it was offline joins its words with the host's before it writes, its own first (`agent-draft-sync.ts`).
- `draftHistory`: up to 10 earlier drafts for "Restore draft", newest first, recorded when the box is emptied, loses more than half its text, or a stale write overwrites another client's text. Pruned past `agents.draftHistoryRetentionDays` (default 7). Cleared with `draft` on archive. An image upload neither field references any more is deleted. File uploads never are: a sent message names their path, and the composer drops them from the draft before that message reaches the agent.

Of an archived agent, memory holds an `AgentRow`: the few fields lists and searches filter, order
and match by. The first list or search that includes archived agents decodes each record once, a
few at a time, and record writes keep the rows current. A record this daemon cannot read has no row.
Filter on `listRows`, then read the records of the page.

History ordered by title or status, `fetch_agents` and the MCP tools `list_agents` and `search_agents`
go through every row instead of using an index.

### Going back to an older build

Restoring the `.migrated` names alone is not enough for a build from before v0.22.4: use the script in [fork-integrator.md](fork-integrator.md#going-back-past-the-move-into-paseodb).

### Checkpoints and power loss

A power loss can drop the commits of about the last second, or of the time a checkpoint takes while
one runs.
The first write after a checkpoint still waits for the disk: it starts the WAL over, and SQLite syncs
the new header on the writing thread. So the worker checkpoints only once the WAL holds 4,000 pages or
commits have waited 5 minutes, then waits until no sync took over 20 ms for 10 seconds (or the WAL
holds 12,000 pages), and syncs the WAL itself every second in between.

### Config: `files.copies`

Read on every use, so an edit applies without a restart.

| Key              | Default | Meaning                                                 |
| ---------------- | ------- | ------------------------------------------------------- |
| `targetServerId` | none    | Host that keeps copies of files this host's agents name |
| `keepDays`       | 30      | A copy is dropped this long after the last mention      |
| `maxTotalBytes`  | 5 GiB   | Over it, the least recently mentioned go first          |
| `maxFileBytes`   | 64 MiB  | Bigger files are never sent                             |

### Speech configuration

Next to `local` and `openai`, a speech site can name `elevenlabs` or `mistral`.

Dictation has one more variant, `{ provider: "voice" }`, also what an unset dictation site means:
it follows voice mode's speech-to-text. `resolveDictationSttInputs` in
`speech-config-resolver.ts` puts voice mode's site and env vars in dictation's place before any
provider resolver runs, so local, OpenAI and Scribe need no case for it, and a reload that
changes voice mode moves dictation too. The read reports voice mode's site as `dictation.stt`
with `sttFollowsVoiceMode: true`, so an app that predates the choice still shows the engine in
use instead of an unknown provider.

In a config patch an unset dictation site counts as `voice`, every other unset site as `local`.

### Project icons

Three ways in, all through `project.icon.set.request`: the editor in Project settings, the
Change icon row in the sidebar's project menus (right-click the project header or chip; hold the
header or chip on a phone), and `paseo project icon <picture>` (`--automatic` to go back; the project comes
from the current directory, or `--cwd <dir>` / `--project <id>`). None of them write a file into
the repository. The icon is per host, but the sidebar shows a project's icon from the first host in
its host order that has one, so Change icon writes to every connected host of the project; a host
that only had the automatic icon would otherwise keep hiding the new one behind an earlier host.
Project settings edits the one host it is open on.

To check it again: `e2e/browser/sidebar-project-change-icon.spec.ts` (from `packages/app`) sets an
icon through Change icon on a project that lives on two hosts, checks both hosts store it and the
sidebar draws it, then goes back to automatic from the chip menu at 390×844
(`project-change-icon-compact.png` in its output folder), then, with touch input, holds the project
header and checks its menu opens and the header does not drag. For the CLI, start a daemon with its own
`PASEO_HOME` and `PASEO_LISTEN`, run `paseo --home <home> project create` in a repository, then
`paseo --home <home> project icon <png>` from a subfolder: `projects/icons/` in that home gets one
file, `git status` in the repository stays clean, and `--automatic` removes the file.

### Workspace title

`titleSetByUser` marks a title the user gave the workspace, so "Rename chat" on its one chat leaves it. It is absent on titles set before the mark existed.

### Shared sidebar state

**Path:** `$PASEO_HOME/sidebar-sync.json`

```json
{
  "projectOrder": { "order": ["<project view key>", "..."], "updatedAt": 1767225600000 },
  "workspaceOrder": {
    "projects": {
      "<project view key>": {
        "order": ["<serverId>:<workspaceId>", "..."],
        "updatedAt": 1767225600000
      }
    },
    "sort": { "value": "manual", "updatedAt": 1767225600000 }
  }
}
```

The sidebar's project order, each project's manual workspace order, and the workspace sort, so
every device that connects to the host shows the same sidebar. `updatedAt` is the clock of the
device that made the change, in epoch ms. The daemon keeps the newest stamp; the app does the same
on its side (`packages/app/src/sidebar-sync/`), so a device that reordered while a host was asleep
sends its change when the host comes back, and every host converges on the last change.

- `projectOrder` is one entry: a set with an older stamp is answered with what the host holds.
- `workspaceOrder` stamps each project's order and the sort on their own and merges entry by entry
  (`mergeSidebarWorkspaceOrder` in `packages/protocol/src/sidebar-workspace-order.ts`), so a reorder
  in one project never undoes a reorder made in another on a different device. `sort.value` is a
  plain string, so a sort a newer app adds passes through an older daemon, and an app that does not
  know it keeps its own.

Projects and workspaces the sidebar appends on its own are not stamped, so a new one on one device
never overrides a reorder made on another. Device clocks decide ties between hosts; a device whose
clock runs far ahead wins until someone changes the order after it.

Keys the daemon does not know survive a write, so later shared sidebar state can sit beside these
and a downgraded daemon keeps it.

### Notes

**Path:** `$PASEO_HOME/notes.json`

`{ "notes": Note[] }`, where `Note` is `NoteSchema` in `packages/protocol/src/notes/schemas.ts`. Each entry is parsed on its own at load, so one invalid note is skipped and logged instead of dropping the file. Written atomically on every change. What the fields mean and how waiting-on notes fire is in [notes.md](notes.md).

### Side topics

**Path:** `$PASEO_HOME/side-topics.json`

`{ "topics": SideTopic[] }`, where `SideTopic` is `SideTopicSchema` in `packages/protocol/src/side-topics/schemas.ts`. Each entry is parsed on its own at load, so one invalid topic is skipped and logged. Written atomically on every change. At load every topic is asleep, since its copy did not survive the restart. What the fields mean is in [by-the-way.md](by-the-way.md).

### File copies

**Path:** `$PASEO_HOME/file-copies/` (written by `FileCopyStore` in `packages/server/src/server/file-copies/store.ts`)

A host keeps copies of files that agents on other hosts named in their final replies, so a phone can open a Mac's file while the Mac sleeps. `manifest.json` maps `(sourceServerId, absolute path)` to a `FileCopyEntry` (`packages/protocol/src/file-copies/schemas.ts`) plus its blob name, and records each source's home directory so a `~/…` path resolves. Blobs are immutable: a new revision is written under a new name and the old blob is deleted after the manifest commits. On start, blobs the manifest does not list and entries whose blob is missing are dropped.

Pruning runs on start, hourly, after every put and on a limit change: expired entries and entries over `maxFileBytes` go first, then the least recently mentioned until the total fits `maxTotalBytes`. A mention of an unchanged revision only refreshes `lastMentionedAt`. How copies arrive is in [connected-hosts.md](connected-hosts.md#file-copies).

### What the replica cache drops

Over the cap the cache drops timeline rows, least recently saved first, and keeps every directory row, so the sidebar and every other cached chat still open offline. Chats stay in the cache until something newer pushes them out; there is no age limit. A real chat tail is 40 KB to 1 MB (about 240 KB on average), so the cap holds roughly 270 chats. Do not go back to evicting whole hosts for timeline growth: when one host holds most of the cache, a single new chat wipes that host's sidebar and every chat with it, and offline the app shows "Connecting" with an empty sidebar.

Save order lives in the timeline payload as `savedAt`, the payload's first key, so it reads from the row's prefix without parsing the rest. The startup index carries sizes, not payloads, so the save times of chats stored before the app started are read once, when the budget first has to evict a chat. Chats saved since then count as newer. Rows without a `savedAt` count as the oldest. Only when the directories alone, or the chats in the current write, pass the cap does the cache evict whole hosts, oldest written first. After a host eviction, only a baseline replacement stores that host's directory again.

### Pictures in a message

Every store keeps the picture as attached. Resizing happens only when a message is sent (`encodeAttachmentsForSend` in `packages/app/src/attachments/service.ts`): each picture goes to 2000 px on its long side as JPEG, so a message with many phone photos fits the 100 MiB WebSocket message limit, and previews still read the full picture. A send whose pictures still exceed the limit is refused in the composer before anything goes on the wire.

The "Send original size" row in the composer's attach menu skips the resize for the next message that carries pictures, then turns itself off. The composer marks the outgoing copies with `sendOriginal`, not the stored metadata, so the choice survives the queue and parent-managed sends without any of them taking a flag.
