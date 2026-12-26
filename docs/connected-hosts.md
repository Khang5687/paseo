# Connected hosts

A saved host belongs to the daemon that stores it. The app's saved connections remain a separate list.
Connect A to B through `paseo --host A host` or `paseo.hosts`. Consumers select B by its learned `serverId`; management uses the stable
`registrationId` created before B is reachable.

## Ownership and authority

Credentials live in A's `hosts.json`, written atomically with mode `0600` on POSIX systems. Discovery returns a safe
target description. Replacement inputs never come back through a read API. Keep this file private
when collecting diagnostics or backing up daemon state.

The authenticated producer owns its source key. Repeating an unchanged add returns the saved entry,
including a user's disabled state. Changed input requires an explicit update. Display labels and
access can be changed by users with `tunnel.manage`; connection and metadata changes require the
producer or `access.manage`. Removing a producer-managed entry allows that producer to add it again.
Disabling retains the opt-out.

Each enabled registration owns one physical daemon link, shared by status monitoring and every
routed API scope. Each scope owns an isolated virtual session on B. A derives its identity from the
admitted origin session, producer, and logical SDK scope. B admits virtual sessions under the actual
physical link principal, then intersects forwarded caller grants with that link's current authority.
Changing or resuming a parent's grants or scope closes its existing channels; reconnect re-admits demand with
current authority. A routed API cannot select a second hop, and saving a host grants no reverse access.

A virtual session carries the account of the link when A's owner opened it, so a person is the same
account on B whether they connect directly or through A: to plugins, as the author of a message, in the
access audit and in the client list. A plugin, agent tools or another person on A use the same link but
are not that person, so B gives them the link's authority without its account, and plugins see `system`.
That holds for a plugin on A that acts for A's owner too: it opens the route as `plugin:<id>`. Plugins on B read who
opened the route in `origin.via`. A tells B this; B trusts A's word because A holds the link's credential.
The account is a name here, not a way in: account management over a link stays refused.

A producer that registers a host through a routed API is qualified on B as
`route:<B principal>:<A serverId>:<A producer>`, with each component percent-encoded. This namespace belongs to the authenticated link
principal. An ordinary direct B consumer does not become that producer by supplying a source key.
The optional `server_info.sourceId` reports this producer identity separately from the authenticated admission principal.
Trusted server plugins retain the authority of their runtime; they are not sandboxed by this feature.

## Delegating agents

Agent MCP discovers destination IDs with `list_hosts`. `create_workspace`, `list_workspaces`,
`create_agent`, `send_agent_prompt`, `subscribe_agent`, `unsubscribe_agent`, `fork_agent`,
`get_agent_status`, `get_agent_activity`, `ask_agent`, `list_pending_permissions`,
`respond_to_permission`, `list_agents`, `archive_agent`, `cancel_agent`, `kill_agent`,
`set_agent_mode`, `update_agent`, and `search_agents` accept `serverId`; omission selects the
calling daemon. Remote creation requires a destination workspace and explicit provider/model.
Caller filesystem defaults apply only on the calling daemon. Prompting a remote agent leaves
existing subscriptions untouched and reports `subscribed: true | false`. Remote agent lists have no
caller-directory default; pass `cwd` to filter them. `fork_agent` forks on the destination from a
source agent that lives there, so a remote call needs an explicit `agentId`; the fork is a main
agent with no parent link and no subscription.

The parent’s Subagents track shows qualified children across connected hosts. Opening a child uses
the ordinary conversation on the destination's session. The runtime selects among that host's
connection candidates, including direct connections and routes discovered through another daemon.
Adding a direct connection to a discovered host adds another candidate. If no candidate connects,
the destination workspace keeps its existing disconnected or reconnecting behavior.

Subscription notifications name the destination server and target agent. The caller's daemon owns
durable `agent_subscriptions` rows in SQLite and restores observation across reconnects and daemon
restarts. Restarting the caller's daemon does not imply that a remote target stopped. An unreachable
host never ends a subscription, and neither does a failing remote RPC (the origin cannot tell those
apart from an offline host): the observation reopens with capped backoff until the host answers,
then reports the target's real outcome, including a finish that happened while the host was away.
A confirmed removed host registration ends subscriptions to that host and notifies subscribers of
host unavailability; that notice never claims the target finished. Archiving or deleting the remote
target ends the subscription according to the
[agent subscription archive rules](agent-lifecycle.md#relationships).

Remote creation and local subscription persistence are separate commits. A failed local write reports
failure even if the destination already created the agent; inspect it before retrying creation.
See [agent subscription lifetime](agent-lifecycle.md#relationships) for durability, settlement,
and loop-suppression semantics.

## File copies

A host that sleeps can name an always-on host in `files.copies.targetServerId` (`files.copies.update_settings`
sets it; nothing infers it from the connected hosts). When one of its agents finishes a turn with assistant text,
`FileCopySender` (`packages/server/src/server/file-copies/sender.ts`) collects the files that text names, with the
same grammar the app uses to linkify them (a mirror under `file-copies/mentions/`; keep it in step with
`packages/app/src/assistant-file-links/`). Only existing regular files within `maxFileBytes` count. Fenced code and
shell commands inside code spans are not mentions. Secrets never leave the host: names matching `.env*`, `*.pem`,
`*.key` or `id_*`, and anything under `~/.ssh` or `~/.paseo`, are skipped, and so is a link that resolves to one.

The sender goes through the ordinary routed API to the target, one turn at a time:
`files.copies.record_mentions` sends paths and revisions and gets back the ones the target lacks at that revision,
then each of those goes up with `file.upload` under the name `.paseo-file-copy` and is committed with
`files.copies.put`, which takes only uploads with that name. The target takes the source `serverId` from the routed
session's producer, never from the request, and refuses both calls from a direct client. A failure is logged and
never reaches the agent; the next mention of the file tries again. A copy upload whose put never came is deleted
when the target starts and the upload is a day old. A target without `server_info.features.fileCopies` is skipped
with a log line.

Any client of the target reads a copy with `files.copies.read` (bytes as file-transfer frames, then the entry) and
lists them with `files.copies.list`. Storage and limits are in [data-model.md](data-model.md#6b-file-copies).

The same target also keeps a copy of the source's search index, so search finds its chats while it
sleeps; see [chat search](chat-search.md#copies-of-a-sleeping-host).

## Connections and recovery

The shared Node connector owns the target grammar and each connection attempt, including a fresh
SSH process. SSH reaches an already running daemon. The shared client connection lifecycle owns
physical reconnect and keepalive; the registry retains configuration, identity acceptance, and recovery
status. Unreachable registrations remain saved. Identity is pinned when discovered. Self and duplicate
registrations remain inspectable; a changed destination requires explicit identity replacement.

Both daemons advertise `connectedHosts`; the shared link additionally requires `hostMultiplexing`.
A completes capability and pinned-identity checks on each physical recovery before admitting channels. There is no local fallback. An older daemon continues to serve existing local
operations; requesting this feature gives update guidance. The registry retries an older destination
with capped backoff, so it comes online once updated. SSH-level failures (a locked agent, a missed
approval prompt, a host key added later) stay `offline` and retry with the same backoff. Self,
duplicate, changed-identity, and authentication failures rejected by the destination daemon stay in
`error` until an update changes the connection, `enabled`, or
`replaceIdentity`, or A restarts.

Disposing a routed API releases its observations and session. It does not remove the saved host or
affect sibling API scopes. Disposing the origin cascades to its derived scopes. Observations restore
through the usual owned-subscription contract. The ordinary client queues new requests while connecting
within its existing deadline and rejects requests while disconnected. Connection loss clears old
waiters and queued sends. Submitted requests with no response fail with `DaemonConnectionError`
(`DAEMON_CONNECTION_LOST`), optional `outcome: "unknown"` and known `serverId`. Inspect the destination
before retrying a mutation.
Ordinary non-recoverable mutations are not automatically replayed. Existing acknowledged/idempotent
creation recovery retains its request identity and resumes through the ordinary creation lifecycle. Multiplexing changes only the transport: ordinary permission
RPC codes pass through unchanged, and connection/recovery behavior matches direct clients.

Text session envelopes carry a channel identifier. Binary routing adds an opcode, a bounded UTF-8
channel identifier, and the original terminal or file-transfer bytes. It never converts those bytes to
base64 JSON. The existing direct binary opcodes and 100 MiB message limit remain unchanged; routed
payloads reserve space for the routing header inside that limit. Relay encryption retains its own
existing frame limit.

Host links cap saved registrations, simultaneous channels, handshake lifetime, frames, physical
output, and aggregate queued bytes. Capacity checks use the actual escaped outer JSON or binary
frame size. Awaitable output completes when the physical send completes. An overflowing channel
closes without closing siblings or the saved link. Routed sessions release resources on disconnect;
subscription demand is rebuilt by its owning client on reconnect.

See the [SDK reference](../public-docs/reference/sdk.md#clienthosts),
[CLI reference](../public-docs/reference/cli.md#paseo-host), and
[plugin reference](../public-docs/reference/plugins.md#connected-hosts).
