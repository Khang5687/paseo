# Architecture

Cross-package invariants for Paseo's daemon, protocol, client, app, CLI, relay, and desktop wrapper. See [connected-hosts.md](connected-hosts.md), [hub.md](hub.md), [relay-endpoint-security.md](relay-endpoint-security.md), and [SECURITY.md](../SECURITY.md) for boundary details.

## Package boundaries

- **Server subpath imports:** Desktop and CLI must import `@getpaseo/server/daemon-control`, `/configuration`, or `/process`, never the root export. The root export loads daemon bootstrap and wire schemas eagerly. Shared configuration schemas belong in protocol leaf modules.
- **Terminal worker:** PTYs run in a detached worker process that survives daemon restarts, crashes, and upgrades. See [terminal.md](terminal.md).
- **Project Git observer vs checkout watcher:** The daemon keeps one global non-recursive watch on each active project root's `.git` entry (including empty projects, with no clients connected). It is deliberately separate from the recursive working-tree watcher, which intentionally drops non-Git directories.
- **Workspace git and forge runtime store:** In-memory and keyed by directory. Refcounted watches control refresh only; session cleanup and archive retain snapshots. Only removing the final active workspace for a directory clears it.
- **App data-reading boundary:** Read data in `packages/app/src` only through `@/sync`, `@/data/host-query`, or `@/data/query`. Raw TanStack Query hooks are restricted to `packages/app/src/data/`. Query keys must name host and resource, never connection state.
- **Client creation adapter exception:** `packages/client/src/creation/` adapts keyed creation to legacy create/send on old hosts. This adapter is an explicit exception to the no-fallback rule in [protocol-compatibility.md](protocol-compatibility.md).

## WebSocket protocol

- **Handshake:** There is no separate welcome frame. The daemon sends one initial `status.server_info` after accepting `hello`.
- **Logical sessions and provenance:** One logical `Session` spans multiple physical sockets. Each socket owns its capabilities, subscriptions, and in-flight operations. `session.supports(...)` reads the requesting or observing source socket; a socket must never borrow a sibling's capabilities.
- **Application liveness (`ping`/`pong`):** Clients send top-level JSON `ping`/`pong` every 10 seconds, not RFC6455 control pings or session RPCs. A client routed through a connected host sends none ([Liveness on a slow link](#liveness-on-a-slow-link)). Two missed windows tear the socket down. On foregrounding, the client runs two fresh 5-second windows, discarding pre-suspension misses and timers that fired late after another suspension. The first ping claims an ownership lease; raw/legacy sockets that never send ping never enter the lease and never expire.
- **Slow-client limit and RPC timeout:** Every physical send path enforces an 8 MiB outbound high-water mark (above the terminal 4 MiB soft threshold). Broadcast JSON is serialized once; crossing the limit terminates only that physical socket without disturbing siblings on the same logical session. Default session RPC timeout is 60 seconds.
- **Terminal PTY resize:** Last-interacting-client-wins. Passive attach, restore, font settling, or refit must never emit resize frames.
- **Creation ownership:** Creation is daemon-owned across socket lifetimes. Workspace readiness publishes before provider startup. Agent registration commits creation, so a rejected first prompt is a turn error on that agent, never a creation failure. Receipt replay must not resend the prompt.
- **Directory search:** `directory_suggestions_request` is one daemon-owned engine. Clients may prepend recent projects for bare queries, but must not parse filesystem query syntax or re-filter the daemon response.

### Compatibility rules

Schema rules, capability gating, `COMPAT(...)` tags, RPC naming, and AOT validation live in [protocol-compatibility.md](protocol-compatibility.md).

## Right-sidebar boundary: directory-backed vs workspace-owned

Two workspaces can share one `cwd`. Right-sidebar surfaces stay consistent by keying state on what owns it:

- **Directory-backed — keyed by `(serverId, cwd)`, never `workspaceId`:** git status, git diff, forge change request status, change request timeline, file preview content, and directory listings.
- **Workspace-owned — keyed by opaque `workspaceId` (`cwd` fallback only for old payloads):** review draft comments, working diff comparison, composer attachments, and file-explorer open/expand state.

Do not "fix" same-`cwd` sharing away. Re-keying directory-backed queries by `workspaceId` makes two views of the same checkout diverge. Re-keying workspace-owned state by `cwd` leaks drafts and UI state between siblings. Duplicate listing caches inside `workspaceId`-keyed explorer state are acceptable because both read the same directory.

## Desktop and supervisor invariants

- **`desktopManaged` flag:** Only Desktop launch writes `desktopManaged: true` to `paseo.pid`; CLI strips it. Bundled CLIs before v0.9.0 exported it, so Desktop replaces those daemons on update. Quit, Settings, and host removal stop only daemons launched by the current session, matched by `{pid, startedAt}`.
- **Supervisor `paseo.pid` trust boundary:** Only the supervisor publishes its ready worker's endpoint in `paseo.pid`, clearing it before respawn. `config.json` expresses desired state, never an endpoint fallback. This metadata is not cryptographic listener ownership (edited endpoints, PID reuse, and address takeover races remain outside it). A stale heartbeat never reclaims a live lock.
- **In-app browser partitions and ownership:** Partition names `(route, profile)` are identity (`persist:paseo-browser` and `persist:paseo-browser-host-<16hex>` predate profiles; never rename them). Active browser state is keyed by `(host window, workspace)`. Agent keys use `skipIfUnhandled` so unhandled Enter stops in the guest instead of reaching the host composer.
- **Multi-window geometry:** Only the first window persists saved geometry. Additional windows cascade at default size to avoid overwriting the single window-state store.

## Relay

- `packages/protocol/src/relay-endpoints.ts` is the only module that parses relay addresses and chooses their default TLS setting.
- `relay-runtime.ts` alone starts, stops, or moves the outbound transport for `daemon.relay.set`, config patches, and `paseo reload`. Leaving a relay revokes its tunnel tickets and ends its client sessions immediately, without the reconnect grace window.
- A relay switch runs on `setImmediate` so the response leaves before a caller on the old relay disconnects. `daemon.relay.set` requires `confirmed: true` before applying a change that disconnects active relay clients.

## Outbound networking

The daemon and its plugins honor `HTTPS_PROXY`, `HTTP_PROXY`, and `NO_PROXY`. Lowercase forms take precedence. Loopback (`localhost`, `127.0.0.1`, `::1`) always connects direct. SOCKS-only `ALL_PROXY` and system proxy settings are unsupported. Agent and terminal environments stay untouched.

## In the fork

### Rows the host no longer has

Once the host's list is in, cached rows it lacks are ignored and deleted: the host's cursor is already past their removal, so no later sync would name them. The cursor itself is stored only after that read, so an app closed in between hears of the removal again.

### Liveness on a slow link

Uploads need credit of their own: the ping queues behind the outbound bytes and the daemon has nothing to answer until they arrive, so a large send on a slow link (pictures to a connected host over SSH from a hotel) would otherwise be torn down after about 45 seconds. Two things give that credit. The WebSocket transport reports every drop in `bufferedAmount` through `onSendProgress` until the socket is all but empty (its last MiB alone outlasts two windows at 20 KB/s), and the client counts it like an inbound frame. A dead socket stops draining once the OS send buffer is full, so this delays detection by that buffer and never hides it. `uploadFile` also sends a session ping after every 128 KiB, so the daemon's pongs show the bytes arriving where the socket cannot: React Native never sets `bufferedAmount`, and the kernel, an SSH tunnel or a relay holds megabytes the socket no longer counts. One big message gets only the first credit, so a native client can still lose the link while it sends one; photos go as files.

Clients routed through a connected host do not ping at all (`livenessHeartbeat: false`): the client's connection to the origin daemon and that daemon's host link each run this check and close the route on loss, while a routed ping would wait behind an upload on the slower link with no drain the client can see.

### Uploads

Uploads (composer files and images, terminal paste and drop) use the same binary file-transfer frames as downloads, the other way. The client reads the file through a `FileUploadSource`, one 1 MiB block at a time (`Blob.slice` on web, a file handle on native, a ranged read of a managed copy on desktop), and splits each block into 128 KiB chunks, so a 5 GB file never sits in memory. The app refuses a file over the limit chosen in Settings > General (50 MB to 10 GB, default 500 MB) before it reads a byte. The daemon refuses a file over 10 GB, or one that would leave under 2 GB free on the uploads disk, when `FileBegin` arrives, and writes chunks through one open handle (`packages/server/src/server/file-upload/index.ts`). Read-back of an uploaded image for a provider still stops at 50 MB; that cap is separate from the upload limit.

Every file a user attaches lands at `uploads/<YYYY-MM-DD>/<name>` (host local date, original name sanitized). A name taken that day becomes `name-2.ext`, `name-3.ext`; a file is never overwritten. The upload id is that path relative to `uploads/`; draft sync and `files.copies` address uploads by id, so go through `file-upload/upload-location.ts` rather than joining paths. Pasted pictures arrive as base64, which providers take as is, so the daemon also writes each to `image-<N>.<ext>` (N is its `[Image #N]` label) before the prompt reaches any provider, and the prompt note reads `[Image #N]: <absolute path>`.

Why short, readable paths: users ask agents to save an upload into a project weeks later, and a random folder name in the path pollutes the agent's context. Uploads are never pruned. Older `upload_<uuid>/<name>` folders keep working. File-copy uploads (`.paseo-file-copy`) stay in that older layout because the copy flow deletes the whole folder.

Those notes are also how a past message shows its pictures. The provider transcript keeps them, so the daemon turns every `[Image #N]: <path>` and `[File #N]: <path>` note back into `user_message.attachmentFiles`, on the live row and on every row rebuilt from history, including after a daemon restart (`projectAgentMessages` in `agent-messages/envelope.ts`). A client with no local copy of the message's pictures, which is every client but the sender, reads those paths with the ordinary file read and shows the thumbnails (`packages/app/src/attachments/use-user-message-files.ts`). Messages sent before the daemon wrote paths into the notes have only the bare `[Image #N]:` note, so they have nothing to show.

### File watches

Attaching a working-tree watch walks every folder that Git does not ignore, thousands in a large checkout, on the daemon's main thread. Workspace Git therefore keeps the watch attached for 30 minutes after its last user, at most eight of them: a phone that comes back every few minutes, or a chat that starts to work again, finds the watch in place. An unused watch reads no Git status. A Linux watch hangs on the folder and not on its path, and says nothing when the folder is deleted or swapped, so whoever takes up an unused watch first compares the folder's inode and time of birth. It closes instead of polling when it fails, and after 1,000 changes, because following a clone or the removal of a worktree costs more than a new walk. Windows closes the watch at once, since an open handle can block the folder's deletion.

The Files tree does not use the recursive working-tree watch. Each open folder gets its own non-recursive watch through `fs.directory.subscribe.request` (`packages/server/src/server/file-explorer/directory-observer.ts`), the way an open file uses `fs.file.subscribe.request` (`file-explorer/observer.ts`). Do not route the tree through WorkspaceGit's working-tree watch: it skips Git-ignored paths, and agent output such as `out/clip.mp4` is often ignored.

The daemon shares one watcher per resolved folder across subscribers and notifies only when the set of entry names or kinds changes. It ignores `change` events, so a file being appended does not re-list its folder. A watcher that fails to start or errors falls back to a 5-second poll, and a deleted folder switches to polling until it reappears, since a recreated folder is a new inode the old watcher never sees. `unsubscribe()` is synchronous; a check already in flight delivers nothing after it.

The app (`packages/app/src/file-explorer/live-directories.ts`) watches `.` plus every expanded folder whose ancestors are expanded, releases a watch when its folder collapses or the tree unmounts, and re-lists every changed folder once per 300 ms window. The re-list is quiet: no spinner, no error, and an unchanged listing keeps the same object. Open folders also re-list when the app returns to the foreground or the host reconnects. A host without `server_info.features.fsDirectorySubscriptions` gets those two re-lists and the Refresh button only.
