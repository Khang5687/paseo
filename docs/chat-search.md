# Chat search

Chat search finds any word in any chat on a host, archived chats included. The daemon owns a word index of its own chats and answers `agent.messages.search.request`; the app asks every connected host and merges what comes back. Chat find (the find bar inside one open chat) reads the same index: see [Find in the open chat](#find-in-the-open-chat).

## What is indexed

- User messages as typed, and assistant replies as the text blocks chat find searches (`searchableBlocks` in `packages/server/src/server/agent/timeline/internal/search.ts`), so a hit always lands on text the chat shows.
- Never reasoning, tool calls, tool output, or provider subagent histories.
- Only root histories the timeline (`paseo.db`) holds. A chat whose history was never imported into the timeline is not searchable until it is read in (see Old chats).

## The index file

`$PASEO_HOME/search/messages.db`, a SQLite file opened through `openDaemonDatabase`, apart from `paseo.db` so a broken or oversized index never touches agent data. Everything in it is derived from `paseo.db`. When it cannot be opened (corrupt, or written by a newer Paseo), the daemon deletes it and builds a new one. When even that fails, the host does not advertise `messageSearch`.

- Matching uses an FTS5 `trigram` table over folded text: any part of a word of three or more characters matches ("desk" finds "libredesk"). Shorter terms are matched by scanning. Every term must appear in the message.
- Folding lowercases, strips accents and maps đ to d, one code point at a time, keeping each folded character the same UTF-16 length as the original so match offsets in folded text mark the original text. See `internal/fold.ts`.
- When nothing matches exactly, terms of four or more characters also match indexed words within a small edit distance (`fuzzyPolicyForToken` in `@getpaseo/protocol/search/text-match`), so "libredsk" finds "libredesk". The word list only grows; a stale word matches nothing.
- Rows carry a `host` column: empty for the daemon's own chats, the source's serverId for a copy another host pushed (see Copies of a sleeping host).
- A NUL in a prompt is stored as U+FFFD, because `node:sqlite` reads a text only up to its first NUL.

## How the index follows the timeline

The indexer pulls; the timeline knows nothing about it. Every 3 s, and for up to 100 ms before each search, it reads every root history head from `paseo.db` and compares it with what it indexed:

- a head that is gone: its messages are removed;
- a new epoch or retirement count (history replaced, rewound, or switched provider): the agent is indexed again from the start;
- a higher next seq: only messages whose `seq_end` reached the old next seq are read again, which covers new messages and messages that grew while streaming. They are found through `timeline_source_ranges`: no index holds `seq_end`, and asking for it reads the whole chat.

Work runs in 20 ms slices on the daemon's event loop, saved batch by batch, so a large first build never blocks the daemon and resumes after a restart where it stopped.

## Old chats

Chats from before the timeline owned history have none in `paseo.db`. Once the index is caught up, the daemon reads those in one at a time, newest first, through the same path as opening the chat (`readHistoryInBackground` in `agent/agent-loading.ts`), and closes the runtime again. Rules:

- a chat that anything else opens or loads while the read holds it (the owner opening it, a prompt, a tool) stays open; so does one that was already loaded;
- only Claude, Codex and OMP, whose history is read from local files at no token cost;
- only while no agent is running or starting, and at most one chat every 2 s;
- each chat is tried once (`message_search_backfill`); a failure is logged and counted as read;
- reading stops when the index file passes 1 GB (`backfill: "size_limit"`);
- the host setting `agents.messageSearchBackfill` (default on) turns it off (`backfill: "off"`).

`indexing` in every response reports `indexed` of `total` histories, where `total` includes old chats still waiting to be read.

## Copies of a sleeping host

A laptop daemon sleeps most of the day, so its chats would drop out of search. A host that names an always-on host in `files.copies.targetServerId` (the same setting as [file copies](connected-hosts.md#file-copies)) also keeps a copy of its index there. Without that setting nothing is copied and nothing changes: the app shows the usual "not reached" line.

- The source pushes; the target never connects to it. Every 15 s while anything changed (and every 10 min regardless, in case the target lost its copy), the source asks the target how far its copy goes (`agent.messages.copy.state`) and sends the difference (`agent.messages.copy.put`). An unreachable target is retried after 60 s. Code: `packages/server/src/server/agent/message-search/internal/copies.ts`.
- What is sent is the source's own index rows, so the copy holds exactly what the source searches: no reasoning, no tool output, no internal chats. Each chat also sends its own fields (title, project, archived, labels, status), since the target has no record of it, with a hash so unchanged chats are skipped.
- The target keeps, per copied chat, the same scope bookkeeping as its own index (epoch, retirement count, synced seq, pass cursor). A new epoch starts that chat over; a higher seq sends only messages that changed since; a cut-short pass resumes at its cursor. A chat gone from the source, or turned internal, is removed from the copy on the next push.
- The target takes the source from the routed session's producer, never from the request, and refuses both calls from a direct client.
- Copies share the target's index file and its 1 GB limit: past it the target still takes removals and chat fields but refuses messages, and its own reading of old chats stops with `size_limit` as usual.
- `agent.messages.search` with `sourceServerId` searches the copy of that host instead of the target's own chats; filters apply to the copied chat fields. A plain search never returns copied chats.

Gate: `server_info.features.messageSearchCopies` on the target, checked by the source before pushing and by the app before asking.

## Results

One result per chat, ordered by the chat's newest matching message, since recency compares across hosts and ranks do not. The shown hit is the chat's best ranked match, as a one-line snippet with the matched ranges, plus how many other messages matched. `hit.seq` is the message's last seq, the same anchor chat find returns, and `hit.epoch` is the wire epoch for the asking client. Filters on chat fields (archived, provider, project, status, labels) apply after matching; author and date apply in SQL.

The hits of all chats on a page come from one query. Ranking reads every match in the index, however few chats are asked for, so a query per chat took seconds for a common word. Every query of a search reads the whole index, and waits for the disk when the index is not in memory, so these queries run on a thread with its own read-only connection (`internal/search-thread.ts`), never on the daemon's. It ends after a minute without a search. On a disk where SQLite cannot use WAL mode, indexing waits for a query that runs, on the daemon's thread.

## In the app

Code: `packages/app/src/message-search/`. The app asks every connected host whose `server_info.features.messageSearch` is set, all at once, and merges the pages by `hit.at`. A host that has not answered within 2 s, or answered with an error, gets a "<host> not reached" line; a host without the feature gets an "update" line. The last results stay on screen while the next query runs.

A host that is offline or not answering is also searched through any copy of it (`mergeHostPages`, `messageCopyAsks` in `internal/merge.ts`): the app asks each other connected host with `messageSearchCopies` for its copy of that host, with that host's own filters. Copied matches carry a "<host> asleep" badge, and tapping one shows "This chat opens when <host> wakes" instead of opening it. The line under the matches then says "<host> asleep: searched its copy on <holder>" instead of "not reached"; a holder with no chats of that host does not count. Once the host answers itself, its copy is dropped, so no chat shows twice.

- Cmd+K All shows the newest 5 chats under Workspaces, then "See all". "See all" shows whenever anything matched, since it is the only way to the filter chips.
- "See all" opens the `messages` sub-list, which keeps the typed query and shows the filter chips (Archived, Host, Project, Date, More). It asks each host for 100 chats, the most a host sends, and says so when a host had more. The chips stay set while the app runs. The Host chip shows only with two or more hosts.
- The chips open a menu on desktop and a sheet on the phone, from inside the Cmd+K modal. A menu or sheet drawn outside a web `Modal` fights the modal's focus trap and freezes the page, so `Modal` hands its own layer to `OverlayRootProvider` (`src/lib/overlay-root.ts`) and Cmd+K hosts its own sheets (`SheetHostScope`). Anything else that portals to `getOverlayRoot()` from inside a modal needs `useModalOverlayRoot()` the same way.
- A project lives on several hosts under a different ID on each, so the Project chip sends each host its own ID and skips hosts without the project.
- The indexing line ("Still reading old chats", then "Every chat searched") shows for a few seconds and fades.
- Tapping a row puts a jump in `internal/jump.ts` and opens the chat. Chat find takes the jump when that chat shows: `ChatFindModel.land` loads the message if needed, scrolls to it and marks the words without opening the find bar; the mark holds 2 s, then fades. "+N more matches" opens the find bar on the query instead.
  - Web (`agent-stream/chat-find/landing.web.ts`) marks the rendered text with a CSS highlight.
  - Native (`agent-stream/chat-find/index.tsx`) steps from message to message, since its text has no ranges to count. The message draws the mark itself: a reply wraps the words in `==` and turns on the Markdown engine's highlight flag only while the mark shows, never inside code or link targets (`utils/text-mark.ts`); a user message marks the matched text itself. The mark has the web mark's two theme colors (`findMarkStyle`); it goes around bold words and links, whose own text color would win inside them. The mark stays while the find bar is open. With reduced motion it goes away without the fade.

## Find in the open chat

The find bar searches one chat's whole history. The host answers `agent.timeline.search` from the word index, not from the timeline:

- `MessageSearch.findInChat` brings that one chat's index up to date, then lists every matching message with its count. A chat the index does not hold yet is indexed first; every search that waits for it shares that work.
- It scans the chat's text with `findPattern` (`packages/protocol/src/search/find-text.ts`) and does not use the trigram table, so any query matches exactly as it does in the app, one letter or punctuation included. The text of the last chat searched stays in the daemon's memory for a minute (`internal/chat-text.ts`): reading it from the index costs many times more than scanning it.
- The index joins a reply's blocks with a line break, and a match never runs from one block into the next. The first match in a reply that crosses a line break has the reply parsed again, to learn which line breaks end a block; that stays in memory beside the text.
- Counting lets the event loop run every 8 ms. After each turn the chat is brought up to date again and only new or changed messages are counted, so the answer is one state of the history.
- An empty query matches nothing and gets the text ready, for the moment the find bar opens.
- With `anyAccent` (gate: `server_info.features.timelineSearchAnyAccent`), words typed without accents also find accented ones: "duoc" finds "được". Words typed with an accent match as typed. The client must mark with the same setting.
- Without an index (`messages.db` did not open), `searchTimeline` reads every row and parses every reply. It takes over a second on a long chat. The property in `message-search.test.ts` holds the two to the same answer.

The app (`packages/app/src/agent-stream/chat-find/model.ts`) does not wait for that answer:

- It searches the loaded messages itself, on every letter, and shows the newest match. The host's list adds the messages that are not loaded. A loaded message is always counted from its own text, so the host's answer changes the position and the total, never the match on screen.
- Match 1 is the newest. Enter, the Search key and the up arrow go to the next older one; Shift+Enter and the down arrow go back. The newest part of a chat is loaded, so the first match needs no wait. A step starts over at the other end only once every match is known: until the host has answered or failed, it waits on the current match and the bar says "Searching".
- "1 of 3+" means part of the chat is still unsearched. "No matches" waits for the whole list. When the host cannot be reached, the loaded matches still work under the error line.
- After it lands on a match, the app reads the pages of the next older and newer match ahead (`chat-find/look-ahead.ts`). A page joins the chat only when the reader steps to its match, never by itself: it would move the text being read and can leave a gap in the loaded history. A page the chat has outgrown since is loaded again. After a second at the newest match it reads the oldest match's page too, for the press that goes round.
- Each find bar has at most two questions open at the host, and of those that wait it sends only the newest. A host without `timelineSearchAnyAccent` reads the whole chat for each question, which takes seconds: it gets one at a time and never the empty one.

Cmd+F (Ctrl+F off Apple) opens the bar, also from a keyboard on an iPad. On touch, so does the magnifier after the chat's title. **Find in this chat** in the chat menu opens it everywhere (`agent-stream/chat-find/request.ts`).

- Web puts the bar at the top right. Native puts it at the bottom, above the message box: the chat moves up with the keyboard, so a bar at the top would leave the screen while you type in it. The chat fades out just above the bar and is covered from there to the message box.
- On native a match lands in the free area between the header's fade and the find bar, with the keyboard up or away, and moves back there when the keyboard comes up later (`agent-stream/match-placement.ts`). It jumps there without a glide, and the chat stays still when the match is in view already. Rows of a page that was just loaded get their real heights after the landing; until they stop changing, at most 5 seconds, the match's own row is the one that keeps its place. A drag ends that. The arrows and the Search key leave the keyboard as it is.
  - The open keyboard lifts the whole chat, so the top of the list is off the screen. A message near the start of the chat gets extra room above it; when find closes, the chat glides past that room if it shows, and the room goes without moving the text; the end of the chat gets room for the bar.
  - A message taller than the free area shows the part its first match is in. Native text does not say where its lines are, so that place is counted from the source text and can miss in messages with long code, tables or pictures.

## Check route

1. Start an isolated daemon ([ad-hoc daemon testing](testing.md#ad-hoc-daemon-testing)), create a chat, send "open the libredesk ticket".
2. `searchAgentMessages({ query: "desk" })` returns that chat with "desk" marked in the snippet.
3. `packages/server/src/server/agent/message-search/message-search.test.ts` and `message-search.daemon.test.ts` cover folding, part-word and short-word matches, typos, filters, history replacement, deletion, and index rebuild.
4. In the web app against that daemon, press Cmd+K and type "desk": the chat shows under Workspaces with "desk" marked. Tap it: the chat opens on the message with "desk" marked, and the mark fades. "See all" lists the same chat under the chips; set Archived to "Only archived" and it goes away. At 390 px wide, open the sidebar, tap search, and do the same: each chip opens a sheet above Cmd+K.
5. `packages/app/src/message-search/internal/merge.test.ts`, `command-center/sections.test.ts` and `agent-stream/chat-find/model.test.ts` cover merging, per-host filters, the All preview and full list, and landing on a match. `utils/text-mark.test.ts` and `components/markdown/find-mark.browser.test.tsx` cover where the native mark goes.
6. On a phone (fork Android build), search a word and tap the result: the chat opens with that message under the header and the word tinted for about 3 s. Then find a word in the chat: the tinted word shows above the keyboard while you type, for the newest message, the oldest one, and one far down a long reply.
7. Copies: start two isolated daemons (`devrun`, each with its own home and port), save the second as a connected host of the first, and set the first's `files.copies.targetServerId` to the second's serverId. Send "open the libredesk ticket" on the first. Within 15 s, `searchAgentMessages({ query: "desk", sourceServerId: <first serverId> })` against the second returns that chat. Add both to the web app, stop the first daemon, search "desk": the chat shows with "<first> asleep", tapping it shows the toast, and the line reads "<first> asleep: searched its copy on <second>". Start the first again: the same chat shows once, without the badge. `message-search.test.ts` ("MessageSearch copies") and `internal/merge.test.ts` ("copies of a sleeping host") cover the push, deletion, history replacement, filters, and the merge rules.
