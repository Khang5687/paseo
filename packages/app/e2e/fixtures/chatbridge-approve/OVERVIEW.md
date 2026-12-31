Holds every outgoing Chatbridge message and email until you tap Send in Paseo. When an agent wants to write to a Zalo or WhatsApp chat, a card comes up above that chat's message box and in Needs you: who it goes to, the exact text, and each file, which you can open first. Tap the text to change it; Done or closing the keyboard keeps your words, and only Send sends them. A card can hold several messages to that chat; you can edit or remove any of them, and one Send sends the rest in order. The agent goes on working and hears how it ended.

Want the agent to change it? Write what you want inside the text, in braces: `{make this shorter}`. The big button then says **Let agent edit**. The agent gets your notes, and the card comes back with the new words marked. A note never goes out: while one is there the message cannot be sent, unless you say that the braces belong to it.

A yes can also be for later. Pick a time on the card, or tap **Send when done** before a long job starts: the agent fills in the marked parts when it is ready, you get a notification, and you have 10 minutes to stop it. That time, the night hours and how long such a yes lasts are on the card, with their start values in the settings. The Sends page lists everything that waits, is scheduled or ended in the last 7 days.

An email card shows From, To, Cc, the subject, the text with your signature, the files, and the mail it answers. Tap To, Cc, the subject or the text to change it. Only that exact email goes out, from that mailbox, once.

The card waits as long as it takes, also over a Paseo restart. Folding it is not a no: it goes into a pill above the message box, whose list has every send of that chat, with Cancel for each that can still be stopped. After a day, Send asks once more. When the buttons change, they sleep for a second, so a double tap never lands on a new one.

When you change the words of a message, the switch **Learn from this** shows on the card, on from the start. Once the message is out, the agent's text and yours are kept in `~/.local/share/owner-edits/` on the host, for a later talk about how you write. The settings show how many there are and delete them all.

Chatbridge talks to the plugin on `127.0.0.1:47821` (set `CHATBRIDGE_APPROVE_PORT` in the daemon's environment to change it). A tap makes a one-time token for that chat, one text and its file contents, and Chatbridge's senders spend it before they send. `CHATBRIDGE_BIN` names the `chat` command when it is not in `~/working/projects/chatbridge/bin/chat`.

Needs a Paseo with plugin subscriptions, and Chatbridge from the same version on the same machine. Anything that runs as you and holds the daemon's credential can answer a card, so this stops accidental sends and sends by agents, not a hostile local process.
