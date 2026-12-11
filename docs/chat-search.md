# Chat search

Chat search finds any word in any chat on a host, archived chats included. The daemon owns a word index of its own chats and answers `agent.messages.search.request`; the app asks every connected host and merges what comes back. Chat find (the find bar inside one open chat) is a separate feature: it searches one history on demand and needs no index.

## What is indexed

- User messages as typed, and assistant replies as the text blocks chat find searches (`searchableBlocks` in `packages/server/src/server/agent/chat-search/index.ts`), so a hit always lands on text the chat shows.
- Never reasoning, tool calls, tool output, or provider subagent histories.
- Only root histories the timeline (`paseo.db`) holds. A chat whose history was never imported into the timeline is not searchable until it is read in (see Old chats).

## The index file

`$PASEO_HOME/search/messages.db`, a SQLite file opened through `openDaemonDatabase`, apart from `paseo.db` so a broken or oversized index never touches agent data. Everything in it is derived from `paseo.db`. When it cannot be opened (corrupt, or written by a newer Paseo), the daemon deletes it and builds a new one. When even that fails, the host does not advertise `messageSearch`.

- Matching uses an FTS5 `trigram` table over folded text: any part of a word of three or more characters matches ("desk" finds "libredesk"). Shorter terms are matched by scanning. Every term must appear in the message.
- Folding lowercases, strips accents and maps đ to d, one code point at a time, keeping each folded character the same UTF-16 length as the original so match offsets in folded text mark the original text. See `internal/fold.ts`.
- When nothing matches exactly, terms of four or more characters also match indexed words within a small edit distance (`fuzzyPolicyForToken` in `@getpaseo/protocol/search/text-match`), so "libredsk" finds "libredesk". The word list only grows; a stale word matches nothing.
- Rows carry a `host` column, empty for the daemon's own chats, so a later change can keep another host's chats in the same file.

## How the index follows the timeline

The indexer pulls; the timeline knows nothing about it. Every 3 s, and for up to 100 ms before each search, it reads every root history head from `paseo.db` and compares it with what it indexed:

- a head that is gone: its messages are removed;
- a new epoch or retirement count (history replaced, rewound, or switched provider): the agent is indexed again from the start;
- a higher next seq: only messages whose `seq_end` reached the old next seq are read again, which covers new messages and messages that grew while streaming.

Work runs in 20 ms slices on the daemon's event loop, saved batch by batch, so a large first build never blocks the daemon and resumes after a restart where it stopped.

## Old chats

Chats from before the timeline owned history have none in `paseo.db`. Once the index is caught up, the daemon reads those in one at a time, newest first, through the same path as opening the chat (`loadAgentHistory`), and closes the runtime again. Rules:

- only Claude, Codex and OMP, whose history is read from local files at no token cost;
- only while no agent is running or starting, and at most one chat every 2 s;
- each chat is tried once (`message_search_backfill`); a failure is logged and counted as read;
- reading stops when the index file passes 1 GB (`backfill: "size_limit"`);
- the host setting `agents.messageSearchBackfill` (default on) turns it off (`backfill: "off"`).

`indexing` in every response reports `indexed` of `total` histories, where `total` includes old chats still waiting to be read.

## Results

One result per chat, ordered by the chat's newest matching message, since recency compares across hosts and ranks do not. The shown hit is the chat's best ranked match, as a one-line snippet with the matched ranges, plus how many other messages matched. `hit.seq` is the message's last seq, the same anchor chat find returns, and `hit.epoch` is the wire epoch for the asking client. Filters on chat fields (archived, provider, project, status, labels) apply after matching; author and date apply in SQL.

## Check route

1. Start an isolated daemon (`docs/ad-hoc-daemon-testing.md`), create a chat, send "open the libredesk ticket".
2. `searchAgentMessages({ query: "desk" })` returns that chat with "desk" marked in the snippet.
3. `packages/server/src/server/agent/message-search/message-search.test.ts` and `message-search.daemon.test.ts` cover folding, part-word and short-word matches, typos, filters, history replacement, deletion, and index rebuild.
