# Post card (Paseo plugin)

Shows the owner every public post an agent wrote for him before it goes out: who it answers and their words, his exact text, pictures and videos. He posts it, edits it, asks for other words, or says no. Above the message box of the chat that asked, and in Needs you. Owner decisions: `decisions/paseo.md` q673-post-card, `decisions/paseo-post-card.md` q674-who-posts. How agents use it: skill `post-card`. Plan and results: paseo repo `.agents/briefs/post-card.md`.

## How a post goes

`agent-home post` (`libexec/agent-home-post`) talks to this plugin on `127.0.0.1:47822` (`POST_CARD_PORT` in the daemon's environment changes it).

| State | Means | Next |
|---|---|---|
| waiting | no yes. With a reason on it: a yes ran out | his tap |
| changing | he asked for other words, in a wish or in notes inside the text | the agent sends a new version, or its edit; notes come back after 15 minutes |
| planned | yes, not yet time | ready at its time; Cancel |
| ready | the agent was told to post | `take`; Cancel; after 2 hours back to waiting |
| posting | the agent has the text | `done` or `failed`; after 30 minutes unclear |
| copied | he posts it himself | I posted it, or Not yet |
| unclear | may be out | he says it is out, or posts again after a second yes. It stays so through a cancel or a restart, until the agent looked at the page |
| failed | not out | Try again, or It is out |
| posted | out. Other words on the page: the card stays and shows both | Close |

- XDA: `take` hands the approved text to the agent once. Every other site: the button copies the text and opens the page, and only he says that it is out.
- White space at the end of a text is dropped when the card is made, and from his own words too.
- **A yes lives in memory only.** A restart turns planned and ready back into waiting, tells him and tells the agent "on hold". The Omen's Paseo restarts at 04:00 when a build waits, so a yes in the evening for the next day may need a second tap.
- "posting" is on disk before the text leaves, so a crash can never look like "not posted".
- Only the owner's Paseo app can answer (`server/copied/caller.ts`). A yes, a copy and an ask for a change name the exact version, state and try that was on the screen, taken when the finger goes down; the buttons sleep for a second after the card changed or moved. The other answers send nothing out and need no such check.
- Stored in the plugin's data folder, one folder per post with its own copy of each file, 30 days after its end.

## Notes inside the text

He writes `{say which version}` where it belongs, by hand or with **Note to agent**, and taps **Let agent edit**. The rules are the send card's (chatbridge `docs/send-approval.md`, "Notes to the agent"); what a note is stands in `shared/copied/notes.ts`.

- While a note stands in the text, `post` and `copied` are refused, so it reaches neither the agent that posts nor his clipboard. `take` checks once more. **Post as it is** asks again and then holds for these words.
- The agent hands in its edit with `agent-home post edit <id> --text-file <file>`. That works only while he waits for one, and only without a note left in it. `--new-version-of` is refused then, and also while the card holds notes he took back, as it would write over his words.
- The edit is a new version, marked against his words. **Undo** brings them back.
- After 15 minutes, or when the chat is gone, the card is his again with his words.
- Check: `npx tsx --test server/rewrite.test.ts`; on film chatbridge's phone run with `-f cases=notes`.

## Texts to learn from

Once he changed the words, the switch **Learn from this** shows by the "Changed" line, on from the start (decision `decisions/paseo-send.md` q703-learn-from-my-edits). When the post is known to be out (the agent read it back, or he said so) and the switch is on, one line is added to `~/.local/share/owner-edits/edits.jsonl`: `id`, `at`, `source` (the site), `to`, `agentText`, `ownText`, and `notes` when he wrote any to the agent. The folder is private, in no repo and not synced.

- Nothing is kept of a post he left as it was, did not post, or sent back with a wish, nor while it is unclear.
- The switch belongs to the card. It is no part of a yes and is in no digest, so turning it asks him nothing again.
- The send card writes to the same file. Its settings (plugin **Chatbridge send card**, **Sends**) show the count and have **Delete all**. By hand: delete the file.
- Check: change the text of a post, post it, then `tail -1 ~/.local/share/owner-edits/edits.jsonl`.

## Look

At most one card is open above the message box, and only when it needs his tap. All other posts of the chat are in two pills in the line above the box (`client/post-pill.tsx`): what waits for him stands first, what goes on without him after his queue. A tap opens the list, with Cancel where the post can still be stopped; one post that waits opens at once. What the pills and the open card share is in `client/use-chat-posts.ts`.

`client/copied/`, `server/copied/` and `shared/copied/` hold files of the send card (chatbridge `paseo-plugin/`), because Paseo refuses an import from outside a plugin's folder. Change them there, then copy them here; `server/copied/copied.test.ts` fails while they differ. What only a post has is in `client/`.

## Install

```bash
paseo plugin install ~/git/agent-home/paseo-plugins/post-card   # on each machine
paseo plugin reload post-card                                   # after a change
```

Needs the fork's Paseo for the place above the message box and for Needs you. An older app shows the card at the end of the chat.

## Check route

- `npm install && npm test` here: the life of a post, and the real command against the real loopback server. No site is reachable from it.
- `npm run typecheck` needs the fork's types: `npm pack` in the fork's `packages/plugin`, then `npm install --no-save <that .tgz>`.
- Pictures: paseo repo, branch `check/post-card-pictures`, `packages/app/e2e/browser/post-card.spec.ts`, started with `gh workflow run fork-check.yml --ref check/post-card-pictures`.

## Limits

- An agent that is signed in on XDA could post there without this card. The skill forbids it; nothing here can stop it.
- In Needs you a card of another plugin that leaves can move a post card up without the second of sleep.
- The chat id on the loopback door is what the caller says it is, so another agent on this machine could take an approved text.
- The read-back comes from the agent. It catches a wrong paste, not a lie.
- The read-back may say "other words" for a good post: when the forum turns an address into a player, or for a link with other tags inside it. Then his card shows both texts and he closes it.
- Whoever holds the Paseo daemon's credential can answer as the owner, as with the send card.
