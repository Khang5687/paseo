# Connected hosts

A saved host belongs to the daemon that stores it. The app's saved connections are a separate list. The user guide is [connected hosts](../public-docs/server/connected-hosts.md).

## Ownership and authority

- Credentials never come back through a read API. Keep `hosts.json` private in diagnostics and backups.
- A routed call gets the caller's grants intersected with the link's current authority.
- A routed API cannot take a second hop. Saving a host grants it no access back.
- A producer that registers through a routed API is namespaced as `route:<link principal>:<origin serverId>:<producer>`. A direct client cannot claim its source key.
- Trusted server plugins keep their runtime's authority. This feature does not sandbox them.

## Delegating agents

- A remote operation never falls back to the local daemon.
- The caller's filesystem defaults apply only on the calling daemon.
- Remote creation and the local subscription commit separately. A failure can leave the agent created, so inspect before you retry.

## Recovery

- A mutation with no response has an unknown outcome. Never replay it automatically. Only idempotent creation resumes, under its original identity.
- A host's identity is pinned at discovery. A changed destination needs explicit replacement.
- Multiplexing changes only the transport. Permission errors and recovery match a direct client.

## In the fork

### Accounts and scope over a link

Changing a parent's scope, like changing its grants, closes its open channels; reconnect admits them again.

A virtual session carries the account of the link when A's owner opened it, so a person is the same
account on B whether they connect directly or through A: to plugins, as the author of a message, in the
access audit and in the client list. A plugin, agent tools or another person on A use the same link but
are not that person, so B gives them the link's authority without its account, and plugins see `system`.
That holds for a plugin on A that acts for A's owner too: it opens the route as `plugin:<id>`. Plugins on B read who
opened the route in `origin.via`. A tells B this; B trusts A's word because A holds the link's credential.
The account is a name here, not a way in: account management over a link stays refused.

### Tools that take a host

Besides creating, prompting, subscribing and reading agents, these tools take `serverId`: `fork_agent`,
`ask_agent`, `list_pending_permissions`, `respond_to_permission`, `archive_agent`, `cancel_agent`,
`kill_agent`, `set_agent_mode`, `update_agent` and `search_agents`. Without it they act on the calling
daemon.

`fork_agent` forks on the destination from a source agent that lives there, so a remote call needs an explicit `agentId`; the fork is a main agent with no parent link and no subscription.

### Subscriptions to a host that is away

An unreachable host never ends a subscription, and neither does a failing remote RPC (the origin cannot tell those apart from an offline host): the observation reopens with capped backoff until the host answers, then reports the target's real outcome, including a finish that happened while the host was away. A confirmed removed host registration ends subscriptions to that host and notifies subscribers of host unavailability; that notice never claims the target finished. Archiving or deleting the remote target ends the subscription according to the [agent subscription archive rules](agent-lifecycle.md#relationships).

### File copies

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
lists them with `files.copies.list`. Storage and limits are in [data-model.md](data-model.md#file-copies).

The same target also keeps a copy of the source's search index, so search finds its chats while it
sleeps; see [chat search](chat-search.md#copies-of-a-sleeping-host).
