Holds every outgoing Chatbridge message until you tap Send in Paseo. When an agent wants to write to a Zalo or WhatsApp chat, a card comes up above that chat's message box and in Needs you: who it goes to, the exact text, and each file, which you can open first. Edit the text on the card if you like. A card can hold several messages to that chat; you can edit or remove any of them, and one Send sends the rest in order. The agent goes on working and hears how it ended.

The card waits as long as it takes, also over a Paseo restart. Folding it is not a no. After a day, Send asks once more. When the buttons change, they sleep for a second, so a double tap never lands on a new one.

Chatbridge talks to the plugin on `127.0.0.1:47821` (set `CHATBRIDGE_APPROVE_PORT` in the daemon's environment to change it). A tap makes a one-time token for that chat, one text and its file contents, and Chatbridge's senders spend it before they send. `CHATBRIDGE_BIN` names the `chat` command when it is not in `~/working/projects/chatbridge/bin/chat`.

Needs a Paseo with plugin subscriptions, and Chatbridge from the same version on the same machine. Anything that runs as you and holds the daemon's credential can answer a card, so this stops accidental sends and sends by agents, not a hostile local process.
