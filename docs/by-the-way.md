# By the way

"By the way" lets you ask a working chat a side question without stopping it. A forked copy of the
chat answers; the chat keeps working and never sees the side talk. Each side question is a topic,
topics take follow-ups, and a chat can have several at once.

Fork-only: it needs the `sideTopics` host feature (`server_info.features.sideTopics`).

## Where you see it

- **Panel.** `By the way · <chat> keeps working`, one tab per topic, `+` for a new one, `✕` closes
  the current one. It is a workspace tab of kind `btw` (`packages/app/src/side-topics/panel.tsx`):
  beside the chat on a wide screen, a bottom sheet on a phone (`compactSheet: { openAsTab: false }`
  in `panels/panel-manifest.ts`). In the sheet the panel drops its own title row and hide button:
  the sheet's title and Close do that job. Which tab shows is kept per device; the topics are not.
  `✕` offers Undo for 6 seconds. The host deletes the topic only when that offer is gone
  (`side-topics/close-with-undo.ts`), so an app that dies in between keeps the topic, and another
  device still shows it until then.
- **Chat menu.** `By the way`, under Pause in every [chat menu](design.md#the-chat-menu), with the
  number of topics and a dot while an answer is unread (`side-topics/menu-item.tsx`). It is there
  with no topics too, and opens the empty panel. From another chat's sidebar menu it goes to that
  chat first.
- **Chip.** The panel's icon and `By the way · N topics` above the message box, with a dot while an
  answer is unread (`side-topics/chip.tsx`). It shows only when the chat has topics. While an answer
  is unread it is the first pill of the row: on a phone the pills that ask for him fill the row, and
  the chip after them is scrolled out of sight. Read, it stands after the queue and the running
  work. On a phone it says `By the way · N` while other pills share the row.
- **The cursor.** With a mouse or trackpad every way in puts it in the reply box. On a phone the
  keyboard would cover the topic, so there it waits for a tap.
- **`/btw`.** `/btw <question>` starts a topic and opens the panel on it; `/btw` alone opens the
  panel. It is a client command (`client-slash-commands/index.ts`, `takesArgument`), so the agent
  never sees it.
- **Meta line.** `Copy of <chat> · read-only`, the number of questions, and the copy's age. Once the
  chat finishes a turn after the copy was made, the line warns `<chat> did N turns since this copy`
  (`sourceTurnsSince`): the copy does not know that work. While a topic's first answer or the answer
  after a sleep is being written, the line says no age: the host marks the copy live only once it
  has answered.

## How a topic works

`SideTopicsService` (`packages/server/src/server/side-topics/side-topics-service.ts`) owns topics.
It runs its own `AskAgentThreads` pool, so side copies are the same kind of copy as
[ask_agent copies](agent-lifecycle.md#ask_agent-copies), with these differences:

- **Asker.** The asker id is `btw:<topicId>`, so every topic has its own thread and copy.
- **Separate limit.** At most 3 live copies per chat (`liveCopiesPerChat`). Asking a 4th topic puts
  the one asked longest ago to sleep: its copy closes and the topic says so. This never counts
  against `agents.askAgent.maxOpenThreads`.
- **Asleep topics.** A copy closes on 10 minutes idle, on the round limit, when the copy fills up and compacts, when the
  chat is archived, or when the daemon restarts. The topic stays. Its next question makes a fresh copy
  and hands over the earlier talk in the opening prompt, capped at 24,000 characters, newest kept.
- **Tools.** A side copy may read and may use `ask_agent`; every other Paseo tool that changes
  things is refused (`sideTopicCopies` in `agent/tools/paseo-tools.ts`). Copies another copy opened
  close with it.
- **Restart.** Topics are saved to `$PASEO_HOME/side-topics.json` and survive a restart, all asleep.
  A question that was still being answered gets "Paseo restarted before the answer came. Ask
  again." Open side forks are recorded in `side-topics-open-forks.json` and deleted at the next
  start, like ask_agent's.

## Send to chat and Make it a chat

- **Send to chat** asks a live copy for a short note (`SUMMARY_PROMPT`), or, when the copy is
  asleep, takes the first paragraph of the last answer without a model call. The app inserts it
  into the chat's message box to edit; nothing is sent until you send it.
- **Make it a chat** forks the chat into a new sidebar chat in the same workspace (the `/fork`
  path, `side-topics/make-chat.ts`), titled after the topic, and sends it the side talk as its
  first message. It has full power. The topic's copy closes; the topic stays as `moved` with a
  link to the new chat until you close it.

## By voice

"Paseo, ask <chat> <question>" starts a topic and speaks the answer (user behavior:
[public-docs/voice.md](../public-docs/voice.md#asking-a-chat-by-the-way)). The pieces:

- `VoiceSession.startAskChat` runs inside the side helper's "Paseo, ..." route, before the side
  helper model. A name that matches no chat here leaves the question to the side helper, so "ask"
  in a normal helper question still works. Only this host's chats: a side topic lives on the
  chat's daemon, and voice cannot reach another host's service.
- The chat name is split from the question by scoring each split of up to 6 words with the go-to
  matcher (`resolveAskChat` in `session/voice/voice-side-topic.ts`); the longer name wins a tie, a
  comma ends the name, and a project named alone means its newest chat.
- `VoiceSession.sideTopicThread` keeps the last spoken topic for 2 minutes after its answer.
  "and…" and "what about…" in that window follow up in it, with or without "Paseo,"; "new
  question" starts a fresh topic in the same chat (alone, it waits for the next words). This
  check runs before "Paseo, ..." routing and counts as a voice command, so a held message is sent
  first. The cost of the window: plain "and…" talk to the agent inside it goes to the side topic.
- The wait is 2 minutes, not the side helper's 20 s: a first answer reads the whole chat (6.4 s
  on a 147k-token chat, longer on a busy host). Past it voice says the answer will be in the panel;
  the copy still answers. Spoken answers stop near 600 characters at a sentence end.

## Check route

1. Start a dev daemon and the web app; open a chat that is working.
2. Type `/btw why is this slow?` and send. The panel opens with the question and "Asking a copy of
   this chat…", then the answer. The chat keeps running.
3. Ask a follow-up in the panel's reply box; it answers from the same copy (no "Fresh copy" line).
4. Ask 4 topics; the first one shows "Copy closed: …" and its next question shows "Fresh copy of
   … handed over".
5. At 390×844 the panel is a bottom sheet reached from the chip or from ⋯ › By the way, with one
   title row and one Close (the sheet's).
6. Tap `✕` on a topic, then Undo: the topic is back with its talk. Tap `✕` again and wait for the
   message to go: the topic is gone, also after a reload.
7. In the sidebar, open another chat's menu and tap By the way: that chat opens with its panel.
8. By voice, with the isolated daemon and spliced Kokoro clips as in
   [voice-side-helper.md](voice-side-helper.md#checking-it-again): say "Paseo, ask <chat>, why is
   it slow?", then "And the cache?", then "New question, who wrote it?". Expect three spoken
   answers, the panel showing one topic with two questions and a second topic, and no
   `user_message` in the chat voice is on.

Daemon tests: `packages/server/src/server/side-topics/side-topics-service.test.ts`; voice:
`session/voice/voice-side-topic.test.ts` and the side topic tests in the "VoiceSession side
helper" block of `session/voice/voice-session.test.ts`.
