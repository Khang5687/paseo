Holds every outgoing Chatbridge message until you tap Send in Paseo. When an agent wants to write to a Zalo or WhatsApp chat, a card comes up above that chat's message box and in Needs you: who it goes to, the exact text, and each file, which you can open first. Tap the text to change it; Done or closing the keyboard keeps your words, and only Send sends them. A card can hold several messages to that chat; you can edit or remove any of them, and one Send sends the rest in order. The agent goes on working and hears how it ended.

A yes can also be for later. Pick a time on the card, or tap **Send when done** before a long job starts: the agent fills in the marked parts when it is ready, you get a notification, and you have 10 minutes to stop it. That time, the night hours and how long such a yes lasts are on the card, with their start values in the settings. The Sends page lists everything that waits, is scheduled or ended in the last 7 days.

The card waits as long as it takes, also over a Paseo restart. Folding it is not a no. After a day, Send asks once more. When the buttons change, they sleep for a second, so a double tap never lands on a new one.

Chatbridge talks to the plugin on `127.0.0.1:47821` (set `CHATBRIDGE_APPROVE_PORT` in the daemon's environment to change it). A tap makes a one-time token for that chat, one text and its file contents, and Chatbridge's senders spend it before they send. `CHATBRIDGE_BIN` names the `chat` command when it is not in `~/working/projects/chatbridge/bin/chat`.

Needs a Paseo with plugin subscriptions, and Chatbridge from the same version on the same machine. Anything that runs as you and holds the daemon's credential can answer a card, so this stops accidental sends and sends by agents, not a hostile local process.
