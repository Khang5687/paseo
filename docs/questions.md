# Questions agents ask in chat text

Agents ask the user questions in plain reply text, in the grilling format:

```
❓ **Q12** - **Strip icons**: round or square?

➡️ square icons with the project letter
```

The daemon turns each one into an open question on the agent, so every client counts the same questions and a question stays findable after the reply scrolls away or the chat is compacted. Code: `packages/server/src/server/agent/text-questions.ts`; wire shape `AgentOpenQuestion` on `AgentSnapshotPayload.openQuestions`.

## Finding questions

- Only a line that starts with `❓` opens a question, the same rule as the needs-you icon (`awaiting-answer.ts`). A `❓` after a bullet, indent or quote is prose.
- The label (`Q12`), the bold title and the `➡️` pick are each optional. Without bold, the title runs to the first colon. A question without a label gets an id from its title.
- The body runs to the `➡️` line. Without a pick nothing marks the end, so the body is the first paragraph and the list right after it, the options you choose from; the rest of a reply (Goal, Left to do) is not part of the question.
- The pick runs to the next blank line, rule (`---`) or question, and keeps the agent's words. A leading "My pick:", bold or not, is dropped, because each app writes that label itself, in its own language.
- When a turn ends, the daemon parses every reply written since the last turn it read, the ones before a message the owner sent mid-turn included, in order with the owner's messages between them. It remembers how far it read as a timeline position per agent, in memory. An owner message in that stretch answers only the questions the stretch asked before it, so an earlier reply cannot reopen a question the owner answered after it; it answered the older questions when it arrived. A turn that fails is read with the next one. With no position to start from (the first turn after a daemon restart), the daemon reads only the reply that ends the turn, and only when no user message came after it, so a turn that ends without text cannot re-read an older reply and reopen answered questions.
- A question asked again replaces its earlier copy. The same words keep the half-written answer; new words drop it ([an answer belongs to one wording](#an-answer-belongs-to-one-wording)). An agent keeps at most 50 open questions; the oldest go first.
- A line that starts with `✖️` withdraws one of the agent's own open questions: `✖️ Q630 → Q653: folded into "When the pause ends"` or `✖️ Q640: dropped, no longer needed`. The same parse rules apply: line start only, in every reply the daemon reads. A reply may hold several. An unknown label is ignored, and a label the same reply asks again with `❓` stays open. The parser is shared with the app: `packages/protocol/src/question-withdraw.ts`.
- A line that starts with `⏸️` puts the agent's own open questions on hold: `⏸️ Q742 Q743 Q744: after the demo page`. Same parse rules as `✖️`. The questions stay open with `hold: { reason, heldAt }`; asking a label again with `❓` clears its hold. The parser is shared with the app: `packages/protocol/src/question-hold.ts`.
- A line that starts with `✅` closes the agent's own open questions the owner answered in plain words that name no label: `✅ Q818: answered, you said "q828 yes"`, or `✅ Q818 Q819: answered, …`. Same parse rules as `✖️`; it belongs in the first reply after the owner's message, even when the owner wrote mid-turn and the agent works on after it. It closes held questions too. An unknown label is ignored, and a label the same reply asks again with `❓` stays open. The parser is shared with the app: `packages/protocol/src/question-answered.ts`.
- Internal and background agents raise no attention and track no questions: they report to their creator.

## What closes a question

A question closes when a user message answers it, when the agent withdraws it, when the agent says the owner answered it (a `✅` line), or when a tool outside the chat closes it. Either way it leaves `openQuestions`, so the purple count, Needs you, the questions bar and the rail peek drop it on every device at once, and the stored record keeps it closed through a restart.

A user message answers:

- every open question whose label it names with an answer. The words for a label are the text after it, up to the next label; labels with only a comma or "and" between them share the words after the last (`Q5 Q6 gwr`). Any words answer (`Q12 yes`, `Q1 a Q2 b`, `Q380 (Search engine) yes`, where an echoed title is skipped, `Q104 round chips first` typed in the questions bar) unless they push back: a pushback word or a `?` (`Q380 ... Research`, `Q386 merged? idk challenge my idea`). Pushback and a bare `Q12` leave it open, so the agent holds or asks it again. `Q12 (Title) go with the agent's pick "<pick>"` is what "Go with pick" writes and always answers, whatever words the pick holds, or the ones you added behind it (`, and in my own words: …`); so do the older `yes: the agent's pick "<pick>"` and `yes: <pick>`. The names in a trailing `[files: …]` are never read as words. A line that opens with a question's own title, `Q12 (Same as Q9?) yes: like Q4`, answers Q12 alone; another label in it counts only with its own title after it, and none counts after a card's pick, in either form, since a pick may quote another card. Brackets with other words in them are your own shorthand, so `Q1 (icons) yes, Q2 no` answers both. The word lists live in `packages/server/src/server/agent/question-words.ts` and mirror agent-home's `hooks/question-log/answer-words.json`, so agent-home's question log closes the same questions; change both together;
- with no label named, a short blanket answer (`gwr`, `yes`, `ok go`, 120 characters at most) answers the unheld questions from the latest reply that asked any. `gwr for all` answers every unheld question. A held question closes only when a message names its label. These are the owner's answer words (agent-home `GLOSSARY.md`: gwr, "a plain yes takes your pick");
- a question without a label, whatever the message says, since nothing can name it.

A question a message names but leaves open keeps your words as `reply: { text, sentAt }`, and the typed answer they came from is cleared on every device. The card then reads `You sent: "…". Waiting for the agent.`, so sent words are neither lost nor sent twice.

A blanket answer is `gwr`, whatever follows it, or a message with only answer and thank-you words: `yes`, `go ahead`, `yes do it`, `ok, thanks` (`isBlanketAnswer` in `question-words.ts`). One other word makes it a message about something else: `go on with the rail` and `yes, and make it bigger` leave the questions open.

Anything else leaves labelled questions open. Messages from other agents arrive as user messages too; only the user's own words answer. Neither does a script's message sent with `paseo send` that opens with `[agent-watchdog]` or `<system-agent-home`.

### Closing from outside the chat

A tool that tracks the owner's answers somewhere else (agent-home `q close`) closes questions with:

```bash
paseo agent question close <agent-id> Q12 Q13 [--json] [--host <host>]
```

It takes an ID, prefix or name, and `Q12`, `q12` or `12` for a label. It sends `agent.question.close.request` and prints the labels it closed and the ones that were not open; `--json` prints `{ "agentId", "closed", "notOpen" }`. An archived agent's record is closed too, without starting it. The daemon keeps no record of why a question closed, so the command takes no reason; the caller keeps its own. A host without `features.questionClose` makes the command fail with `DAEMON_UPDATE_REQUIRED`.

A question asked in a reply of a turn that still runs is not open until the turn ends, so the command reports it under not open; close it again after the turn.

To check it again: `npx vitest run src/server/agent/agent-manager.test.ts -t "mid-turn"` from `packages/server` covers the mid-turn read and the close. For the command, start a test daemon from `packages/server` with `createTestPaseoDaemon` and `createTestAgentClients` (`test-utils/`), create a codex agent, and run it with the prompt `respond with exactly: ❓ **Q12** - **Port**: 6769?`, which opens Q12. Then, from the repo root with `PASEO_HOME` set to a scratch folder, `npm run cli -- agent question close <id prefix> Q12 13 --host 127.0.0.1:<port> --json` prints `"closed": ["Q12"]` and `"notOpen": ["Q13"]`, and the agent's record under the daemon's `agents/` folder has no `openQuestions` left.

## Status

An idle agent with open questions is `needs_input` (`deriveAgentStateBucket`, `openQuestionCount`) even after its chat is read, unlike the `awaitingAnswer` flag, which clears with the attention. A running agent shows as running. For a read chat the workspace's `statusEnteredAt` is when the newest open question was asked. Held questions do not count: `openQuestionCount` comes from `countUnheldQuestions`, so an agent that only holds questions is not waiting on you. A to-do that names a command waits the same way ([docs/owner-todos.md](owner-todos.md)).

## One question, one box

Only the chat that owns a topic asks you about it (owner decision Q447). A reply that asks a question another chat on the host has open makes no box, purple count or question push in the second chat. Its `❓` words stay readable, with one gray line above them, "Asked in <chat title>", that opens the other chat. The daemon does this (`packages/server/src/server/agent/question-elsewhere.ts`), and agent-home's `hooks/question-log` uses the same rule, which stays as the fallback for older hosts. Change one with the other. The hook asks `paseo inspect` about the first chat: `Archived` and `OnHold` say whether it can still be one.

- **The same question** is the same label in the same project. A chat's project is the one `agent-home q next` gave it that number in (`~/.local/state/agent-home/q-issued.jsonl`), else the repository of its folder, worktrees included. A chat that never drew a number repeats another chat's question wherever that chat drew it. A question without a label is never matched.
- **The first chat** is one that is not archived, not [on hold](pause.md), and has it open, with a `⏸️` held question counting as open. A chat that asks its own open question again replaces its own copy. Once the first chat answers, drops or closes it, a re-ask elsewhere opens as usual.
- **A chat on hold keeps no question**, because its box is out of Needs you. A waiting copy opens in the other chat when the hold starts, and a new ask opens there. The held chat keeps its own box. Answering or dropping the question in the other chat closes the held one too. On Resume, a question open twice stays with the chat that asked first and the other one marks it.
- **The second chat's copy waits** when the first lets go without an answer: a `✖️ Q12: moved to …` line, an archive or a delete opens it there. A line that names an agent id picks that chat; else the chat that asked last gets it. "Dropped" and "→ Q13" move nothing.
- Chats are checked one at a time, so two that ask at once get one box. An unarchived chat whose question opened elsewhere meanwhile marks it the same way.
- A [hidden chat](hidden-chats.md) that keeps a question is named to your app only: agent-facing sockets and agent tools get the field without it.

To check it again: `npx vitest run src/server/agent/question-elsewhere.test.ts` from `packages/server` (with property tests over random chats, projects, numbers, holds and resumes); `npx vitest run src/server/daemon-e2e/hidden-chats.e2e.test.ts` there; `npx vitest run src/questions/question-lines.test.ts` from `packages/app`; `npx playwright test --project=browser e2e/browser/question-asked-elsewhere.spec.ts` from `packages/app`, which saves phone and desktop screenshots under `test-results/`.

## Withdrawn questions

A `✖️` line shows in the chat as one small gray line, "Q630 withdrawn → Q653", without the agent's reason; the old `❓` question keeps its words. Tapping a line that names a replacement jumps to the newest loaded reply that asks it: on web to the question's own line, which flashes once; on native to the top of that reply. A replacement that is not in the loaded chat shows a toast. Hosts without `features.questionWithdraw` do not close withdrawn questions, so the app shows their `✖️` lines as plain Markdown.

A withdrawn question's half answer goes with it. The host refuses `agent.question.answer.set` for a question that is not open, so a late write from another device cannot reopen it, and each device drops its own copy once the question leaves `openQuestions` (`packages/app/src/questions/answer-store.ts`), so the same label asked again starts empty.

## Answered lines

The owner often answers in words that carry no label ("the round ones, and the new port"), so the daemon's label rules close nothing. The agent knows which questions the words answer and says so with a `✅` line. The chat shows it as one small gray line, "Q818 · Q820 answered", without the agent's note (owner decision Q291); the note stays in the reply's source for whoever reads it. The line is not a control. Consecutive `✅` lines in one reply share one gray line. Hosts without `features.questionAnswered` do not close the questions, so the app shows their `✅` lines as plain Markdown.

To check it again: `npx vitest run src/server/agent/text-questions.test.ts` and `npx vitest run src/server/agent/agent-manager.test.ts -t "✅ line"` from `packages/server`; `npx vitest run src/question-answered.test.ts` from `packages/protocol`; `npx vitest run src/questions/question-lines.test.ts` from `packages/app`; `npx playwright test --project=browser e2e/browser/answered-questions.spec.ts` from `packages/app`. The spec seeds a mock agent that asks Q818-Q821, then answers two and then the rest with `✅` lines after owner messages that name no label, and saves phone and desktop screenshots under `test-results/`.

## Questions on hold

An agent holds a question when it cannot be answered yet: it waits on a demo, a fact or a build (owner decision Q244). The question stays open, so nothing is lost, but nothing asks you for it: no purple count, no Needs you card, no rail peek, and voice says it is on hold instead of waiting. When the thing is ready, the agent asks it again with `❓` and the same label, and it is a normal open question again.

- **Chat:** each `⏸️` line shows as one small gray line, "Q742 · Q743 · Q744 on hold: after the demo page", keeping the reason because it says what the questions wait on. Each `❓` line whose question is held now gets a small "on hold" tag.
- **Questions bar:** with only held questions the pill is gray, "3 on hold · after the demo page", and its panel lists them in gray with nothing to answer. Beside open questions the purple pill counts only the open ones, and the held ones are listed in gray under the cards; Send and Copy answers skip them.
- **Needs you:** one gray line per chat at the bottom, "On hold: project › chat · 3 · after the demo page" (the phone drops the reason). Tapping it opens the chat.

Hosts without `features.questionHold` keep held questions open and waiting, so the app shows their `⏸️` lines as plain Markdown.

To check it again: `npx vitest run src/server/agent/text-questions.test.ts` and `npx vitest run src/server/agent/agent-manager.test.ts -t "⏸️"` from `packages/server`; `npx vitest run src/questions/question-lines.test.ts src/needs-you/model.test.ts` from `packages/app`; `npx playwright test --project=browser e2e/browser/held-questions.spec.ts` from `packages/app`. The spec seeds a mock agent that asks Q742-Q744, holds them, then asks Q742 again, and saves phone and desktop screenshots under `test-results/`.

## The questions bar

A chat with open questions shows a pill in the composer track, "2 open questions · Q100 · Q104" (`packages/app/src/questions/questions-track.tsx`). On a phone with other pills in the row it says "2 questions". While cards hold answers or words nobody sent, the pill says that first: "2 answers not sent · 3 open questions". Tapping it opens every card in one panel: a popover on wide screens, a sheet on the phone, like every track pill. The cards scroll; the row with the count, Copy answers, All picks, To message box and Send stays under them, over the keyboard too ([floating-panels.md](floating-panels.md#a-button-that-has-to-stay-on-the-screen)). A card has "Go with pick", a field for your own answer, and a paperclip for up to 100 files. The pick and your words go together: words typed with the pick lit, or a pick taken over words, are one answer. An answered card folds to a green line with Change, your words on a line of their own ("You added: …"). A folded pick also has Add words, which opens the card with the pick still lit and the cursor in the field. Change takes the pick back, on every device, so what you write next is your whole answer; without words the card is unanswered again and Send and Copy answers skip it. Tapping a lit "Go with pick" does the same. Your words stay either way, to be edited. Files stay either way (`togglePick`, `answerAfterChange` in `packages/app/src/questions/answer-message.ts`).

Send writes one message with one line per answered card, in the order the agent asked them, and leaves the skipped cards open:

```
Q100 (Strip icons) round, like the avatars
Q104 (Sidebar order) go with the agent's pick "newest first" [files: order.png]
```

The line names the title and carries the pick's own words, because a bare "yes" means nothing once the reply that asked has left the agent's context. They are quoted as the agent's: you did not say them, and an agent that saves a decision must not quote them as yours. No `yes` stands in front, where it reads as your yes to the title. A host without `features.questionGoWithPick` leaves such a line open when the pick holds a `?` or a pushback word, so the app sends it `yes: the agent's pick "<pick>"`. A pick without words sends a plain `yes`. Words of yours on top of the pick stand behind it, outside the quotes: `Q104 (Sidebar order) go with the agent's pick "newest first", and in my own words: but pinned ones on top`. agent-home reads what follows `and in my own words:` as yours and nothing before it (`hooks/_adapters/tapped-pick.ts` there), so change the two together. `formatAnswerLine` in `packages/protocol/src/question-answer-line.ts` is the one writer of these lines. The words are English on every locale: agents read them and the daemon matches the label.

Your own words go on while you type: the field grows to five lines, Enter finishes the answer and folds the card, Shift+Enter breaks the line. With a keyboard the cursor goes on to the next open question, and to Send after the last one (`move-on.web.ts`); a pick with the mouse or a finger moves nothing. Words you left without Enter are a **draft** once the card closes, and on every other device from the start. A draft shows in its field with "Not finished, so Send skips it." and "Use it". The card you are typing in counts as answered, so Send right after typing works.

### From the chat to a card, and on to the next

A tap on an open question in the chat opens the panel with that question's card at the top of the list, and a line around the card fades after a second. The whole question takes the tap, from its ❓ line to the end of its pick. A question that is closed, on hold, or whose answer is on its way does nothing. A press that selects text or clears a selection, a long press, and a tap on a link, a picture or a code block do what they always did. With a mouse and on native the panel waits 300 ms, because a second press makes it a double click, which selects a word.

A finished reply is one native text view, so there is no view per question to press. The text view tells what stands in the reply up to the tapped line (`onTextPress`, our addition to the Markdown library), and `findTappedQuestion` (`packages/app/src/questions/tapped-question.ts`) finds the question in it. On the Web the same words come from the page (`use-question-tap.web.ts`). Text in a table or a quote belongs to no question.

"5 stay open" under the cards is a button when more than one question stands there. It brings the list to the next card without an answer, and after the last one to the first. The list may be too short to put that card at its top; the line around it shows which one is meant. After you scroll, it goes on from what you see.

With one open question, nothing answered and a pick, Send says "Send the pick" and one tap sends it. The pick goes on the card first, so a Send that fails or is taken back leaves it there. With nothing to send, the button says "Send" and is off. Needs you, the project peek and the Board keep their own Send.

To check it again, from `packages/app`: `npx vitest run --project unit src/questions/tapped-question.test.ts`, `npx vitest run --project browser src/questions/question-tap.browser.test.tsx src/questions/questions-track.browser.test.tsx` and `npx playwright test --project=browser e2e/browser/open-questions-bar.spec.ts -g "three helps"`, which saves pictures at both text sizes under `test-results/`. The Android press is in `LongPressSelectionInterceptTest.kt`, which no check runs.

### To message box

To message box puts every answer you gave in the chat's message box, one line each as Send writes them, behind what is there, with your files as attachments and an empty line under them for more. Nothing is sent. The text of the box is the only record of the move (`packages/app/src/questions/in-message-box.ts`): while it holds a question's line, the card is one line with Show, and Send, All picks, Needs you and the Board leave that question to the box; once you delete the line, the card is back with its answer. Once the host takes the message, the answers are emptied on every device, whatever you made of their lines. The pill counts the other questions, and says "In your message box · Q100" when no other is open. A question you are still speaking to stays on its card. What you write under the lines belongs to no question, on the host and in agent-home alike: both read an answer line by line. Once the host has the message, the device drops the answers it held.

### A tap and a hold on Send

Send here, in the project peek, on Needs you, on the project page and on the Board does what the message box's Send does (`packages/app/src/composer/send-to-chat.ts`, on the rules in `composer/input/state.ts`): a tap follows the Send setting, a hold does the other one, with a short buzz. Each chat decides for itself at the moment of the press, so one Send can queue in a chat that works and go straight to one that is idle. With no turn running a hold is a tap. A second tap right after the first sends nothing.

Answers that queue wait in the agent's queue as one message, with Edit, Cancel and Send now like any other. The host marks each question that a queued message of yours answers (`AgentOpenQuestion.queued`, `markQueuedAnswers` in `agent-manager.ts`), and every device leaves those cards out, so nobody answers twice. Cancel brings the cards back with their answers: this device keeps its copies until the question closes (`settleSentAnswers`). Edit puts the lines in the message box, as To message box does. A message that leaves the queue on its way to the agent keeps the mark until it arrives, or its cards would flash. A host without `features.questionQueued` never gets answers queued; there "queue" sends as `steer`.

To check it again: `npx vitest run --project unit src/questions/queued-answers.test.ts` and `npx playwright test --project=browser e2e/browser/open-questions-bar.spec.ts -g "while the agent works"` from `packages/app`.

### Speaking an answer

The mic at the end of the field is the message box's dictation, with its speech engine, word list, Retry and kept recordings. The recording belongs to the question, not to the card (`packages/app/src/questions/spoken-answer.ts`): the card can fold, move or leave the screen, and the words still land behind what that answer held. On the card they count like typed words, beside a pick you took; landed out of sight, or on a question asked again with new words, they are a draft, because you have not read them. Nothing is sent. A question that closes, goes on hold or is answered elsewhere while you talk keeps a small card with only the recording in the questions panel, and its words go to the chat's message box as `Q12 (Title) your words`, with a toast. So do words that land while that question's answer is being sent, and landed words nobody sent before the question closed (`isLeftOver` in `answer-store.ts`): spoken words are never dropped with their question, and their files go along as attachments. A device that was away cannot tell what another one sent: a draft comes back to the message box here, even if it went out there; a finished answer counts as sent when any message of yours went out meanwhile. The answer carries `spoken`, and Send tells the agent which answers may be misheard ([voice-send.md](voice-send.md#what-the-agent-gets)). The [Board](control-board.md) draws its own card and has no mic.

To check it again: `npx vitest run --project unit src/questions/spoken-answer.test.ts`, `npx vitest run --project browser src/questions/question-card.browser.test.tsx -t "speaking an answer"` and `npx playwright test --project=browser e2e/browser/question-spoken-answer.spec.ts` from `packages/app`. The spec speaks through a fake microphone, answers for the speech engine, and saves pictures of the recording, the landed words and a question that closed meanwhile, at phone, keyboard-up and desktop sizes, under `test-results/`.

A pick is the agent speaking, so every place that shows one names the speaker: "My pick: …" on the question (the card in the chat and on Needs you, the project peek, the Board), "Agent's pick: …" once you took it, where "my" would mean you (`questions.myPick`, `questions.agentPick`). A pick that opens with "Yes: …" shows as written after the label.

Card text is Markdown. One-line places (the folded card's pick, the rail peek) show it as plain text through `stripMarkdownToText`.

A quick second tap on "Go with pick" never answers the question that comes up under the finger ([docs/needs-you.md](needs-you.md#a-quick-second-press)).

**All picks** takes the agent's pick on every card you did nothing with and folds it, and sends nothing. What you did yourself stays: an answer, half-typed words, a draft from another device, and words you sent that the agent has not answered. It shows when two or more questions have a pick, here, on each chat of [Needs you](needs-you.md) and on the [Board](control-board.md), which adds one for all chats. The rule is `listAgentPicks` in `packages/app/src/questions/take-picks.ts`.

Copy answers sits left of Send and puts that same text on the clipboard without sending anything, so every question stays open. It is an icon, disabled at 0 answered, and shows a check for 1.5 s after a tap. It calls `buildAnswerMessage`, the builder Send uses, never a second formatter; the Needs you page copies the same lines per chat ([docs/needs-you.md](needs-you.md#one-send-for-many-chats)). Pasted into a message box behind other words, the answers start a line of their own (`onOwnLines` in `packages/app/src/composer/insert-text.ts`). A phone's own paste cannot do that, so the host also reads "we can doQ12 (Theme) yes" as an answer to Q12: a label glued to a word counts only with its question's own title behind it (`ungluedAnswers` in `question-words.ts`).

### Half answers on every device

A half-answered set of cards shows the same answers on every device. The app writes each answer to the host with `agent.question.answer.set` once typing pauses, and the host keeps it on the question (`AgentOpenQuestion.answer`) and sends it with the agent. The newer copy wins on `updatedAt`, this device's or the host's (`resolveAnswer`); a cleared answer keeps its time so an older write cannot bring it back. Files are uploaded to the host when you pick them, so the answer carries only their upload record. Hosts without `features.questionAnswers` never see half answers: they stay on the device until sent.

Send gives the host the newest words before the message with them (`pushAnswersBeforeSend`), so the host knows them and clears them. Holding older words, it would keep those, and the card would offer words you replaced. Words typed while the message is on its way stay on the card.

The device keeps its answers on disk until the question closes, 30 days at most. An answer given while the host is away goes to it on the next connection (`syncAnswers` in `answer-store.ts`), once per connection.

### An answer belongs to one wording

Agents ask a label again with new words. `questionVersion` (`packages/protocol/src/question-version.ts`) names a wording by its title, body and pick, and every saved answer carries the version it was given for. An answer to an older wording never answers the new one: the host refuses it, and a device that still holds one takes its pick back and shows its words as a draft. An answer without a version, from an older app, is taken as given for the wording that is open. A host from before versions cannot refuse one, so the app does not push an answer to a wording it knows is gone, and does not trust such a host's copy of its own answer.

To check it again: `npx vitest run src/server/agent/text-questions.test.ts` and `npx vitest run src/server/agent/agent-manager.test.ts -t "open questions"` from `packages/server`; `npx vitest run --project unit src/questions` (`message-box.test.ts` is To message box), `npx vitest run --project browser src/questions/question-card.browser.test.tsx` and `npx playwright test --project=browser e2e/browser/open-questions-bar.spec.ts` from `packages/app` (it seeds a mock agent whose reply asks Q100, Q101 and Q104, and saves phone and desktop screenshots under `test-results/`).

## Question boxes

A provider's own multi-question box (`AskUserQuestion`, a pending permission with `kind: "question"`, `packages/app/src/components/question-form-card.tsx`) follows the same rules where they fit:

- **Picks on every device.** The box writes its picks, typed words and files to the host with `agent.permission.draft.set` once typing pauses. The host keeps them on the pending permission (`AgentPermissionRequest.draftAnswers`) and sends them with the agent's state, so a box opened on another device starts from them, and an open box takes a newer copy as it arrives. The newer `updatedAt` wins. The draft lives only as long as the box is pending: the daemon does not persist it, so a daemon restart, which ends the box anyway, drops it. Hosts without `features.questionBoxDrafts` keep the picks on the device.
- **Send what I have.** With more than one question, at least one answered and not all, the box offers "Send what I have". It answers the box with every open question set to `No answer yet: use your pick or ask me again` (`NO_ANSWER_YET`), so the agent goes on with what it has. Unlike the questions bar, the provider's tool call needs an answer for every question to return, which is why the box fills them in instead of leaving them open.
- **Files.** Each question takes up to 100 files through the same paperclip as the questions bar (`packages/app/src/questions/answer-files.tsx`). Its answer ends with `Files: <path>, <path>`, the host paths of the uploads.

To check it again: `npx vitest run src/server/agent/agent-manager.test.ts -t "question box"` from `packages/server`; `npx vitest run src/components/question-form-card-core.test.ts` from `packages/app`.
