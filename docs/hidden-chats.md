# Hidden chats

A chat hidden from agents is out of sight of every agent: agent tools, the `paseo` CLI an agent
runs, agent-home's scripts, and MCP Server clients. The owner still sees and uses it everywhere in
the app. Use it for a coach chat that reads other chats while no agent can find, message or archive
it. Fork-only.

Code: `packages/server/src/server/hidden-chats/` (view, delivery guard, RPC session),
`packages/protocol/src/hidden-chats/schemas.ts`. The app side lives with the chat menus, the sidebar
row and the New chat form; search for `hiddenFromAgents`, and `ownerRelay` for messages.

## The flag

`hiddenFromAgents: true` on the agent record, beside `pausedAt`. Hiding and showing change only
the flag: id, title, labels, parent and subscriptions stay. Showing a chat again gives back the same
id and the same parent and subagent links. Never rewrite ids or labels to hide a chat.

The owner sets it from the New chat switch ("Hidden from agents"), or from the chat menu ("Hide
from agents" / "Show to agents", both behind a confirm). Only the owner's app may change it:
`agent.hidden.set.request` from an agent-facing socket answers "Only the owner's app can do this".

## Who is an agent

| Caller                                            | Sees hidden chats                                      |
| ------------------------------------------------- | ------------------------------------------------------ |
| App sockets (`clientType` `mobile`, `browser`)    | All                                                    |
| CLI and MCP sockets (`clientType` `cli`, `mcp`)   | None                                                   |
| Plugins (`cli` with lifecycle `ephemeral-plugin`) | All: plugins run with the daemon's trust               |
| Agent tools with a caller id                      | Itself, its hidden parent, its hidden direct subagents |
| Agent tools with no caller id (MCP Server)        | None                                                   |

Every `cli` socket counts as an agent, including the owner's own `paseo` in a terminal: the daemon
cannot tell the owner's shell from an agent's. Use the app to reach a hidden chat.

A CLI socket cannot prove which chat runs it, so a hidden chat's own CLI does not see itself or its
subagents either; its agent tools do. For the same reason every request with a hidden chat's id in
any field, its sender or a label too, answers "not found" there. A hidden chat writes to other
chats with `send_agent_prompt` and `ask_agent`, never with `paseo send`.

## What an agent gets

- A hidden chat's id, exact or as a prefix, answers "not found" (`Agent <id> not found` from tools,
  `Agent not found: <id>` with code `agent_not_found` over the socket). Lists, search and status
  leave it out.
- Links are cut: a child of a hidden parent shows no parent, no label names a hidden chat, and a
  label filter on its id finds nothing. A message it sent before it was hidden has the sender
  `unknown`.
- Agent-facing sockets hear no news about a hidden chat: `agent_update`, `agent_stream` and other
  unrequested messages about it, or about its subagents, are dropped. An `agent.queue.update` names
  no chat, so hiding ends the follow itself; asking again answers "not found". So does a reply about
  a chat the owner hid while the request ran.
- The socket guard goes by the id, not by the field's name, so a new field cannot leak.
  `every-field.test.ts` sends a hidden id through every field of every message. When it names a new
  field, `session-view.ts` needs a rule for it: leave it out, set it to null, or drop the message.
  It finds such a field by its name (`...AgentId`, `chatId`, `...By`). A field with another name
  leaks nothing either, but the test cannot say whether a client can still read the message.
- A schedule or heartbeat that prompts a hidden chat answers "Schedule not found: <id>" and is in no
  list. An agent-facing socket cannot make one: `schedule/create` for a hidden chat answers "Agent
  not found: <id>", and so does an id nobody has, so trying ids finds no hidden chat. The owner's
  schedules in the app and a hidden chat's own `create_heartbeat` work; its
  `paseo schedule create --target self` does not.

Where it is enforced: tool inputs and outputs in `registerTool` (`agent/tools/paseo-tools.ts`),
`AgentDirectory`'s `view`, and the session's agent-facing view (`session.ts`, inbound guard and
`messageForClient`). Text tool content (activity text, ask answers) is not scrubbed; only
structured results are.

A copy that a hidden chat questions with `ask_agent` reads "another agent" as the asker, with no title
or id: the copy's session file keeps that prompt.

Session delivery authorizes a message by object identity, and `emitForSource` projects a reply
twice. So `scrubHiddenAgents` returns the same object when it removes nothing; a scrub that always
copied would leave every reply to a CLI unsent.

## Hidden chats and their subagents

Everything a hidden chat starts with `create_agent` is hidden too, and so are forks of it (Fork, By
the way's Make it a chat). A hidden chat sees its hidden parent and hidden children, so a hidden
family keeps working.

A chat starts hidden only from the owner's app or from a hidden chat's own tools. On an agent-facing
socket `agentSocketRefusal` (`hidden-chats/session-view.ts`) refuses a create with
`hiddenFromAgents`, or with a hidden chat as `callerAgentId`, alone or inside
`workspace.create.request`. So `paseo run` from a hidden chat's shell fails and names the tool to use.
A new way to create an agent over the socket needs the same check.

## Owner relay

A hidden chat's message to a visible chat goes through the normal queue and reads there as the
owner's ask, passed on by a helper (owner decision Q640). The text ends in a marker with
`kind="owner-relay"`, a message id and a `note` that says in plain words how to take it. The marker
names no chat, because the provider's session file keeps it and any agent can read that file.

**Who makes one.** `guardHiddenChatDelivery` (`hidden-chats/delivery-guard.ts`) wraps the queue and
turns an agent message into a relay when its sender is hidden and its recipient is not. That is the
only place on a host that makes one, so a visible agent, the CLI or an MCP client cannot ask for it.
A marker copied into a message body stays text. Inside a hidden family messages stay ordinary agent
messages.

**What it is not.** The owner did not type it. The timeline row is an `agent_message` tool call, not
a `user_message`, so everything that reads the owner's words skips it: questions, to-dos, Needs you.
agent-home's hooks go by the marker. A relay always goes out in a prompt of its own, because those
hooks take a whole prompt for the owner's when its last message is. `respond_to_permission` from a
hidden chat to a visible one answers "Only the owner can answer this".

**Who sees the sender.** The row and the queue entry carry `ownerRelay.agentId`, the hidden chat, for
the owner's app only. `scrubHiddenAgents` empties it for every agent-facing reader, also after the
chat is shown again. The app draws a normal bubble with "Sent by your hidden chat <title>" under it;
a tap opens the chat. A chat that is gone reads "Sent by a hidden chat". Providers echo prompts
back; the daemon drops a relay's echo, which would wipe the sender from the row.

**Notices.** A hidden chat's finish, error and permission notices to a visible subscriber are
dropped. The other way round works: a hidden chat may subscribe to a visible one, and no tool or
socket shows the visible one that it did.

**Other hosts.** A hidden caller's `send_agent_prompt` to a connected host sends `ownerRelay: true`
and no sender, so the hidden chat's id never leaves its host and the app there says "Sent by a hidden
chat". The receiving daemon takes the flag only from another daemon's agent tools
(`AGENT_TOOLS_SOURCE_ID`); from any other client it means nothing. A host without
`features.ownerRelay` gets nothing, and the tool says to update it.

The other tools that reach another host leave the id out too. `ask_agent` gives that host a made-up
id that stays the same for one chat (`hiddenAskerAlias`), because the host keeps the thread under it.
An agent a hidden chat starts there has no parent link and is an ordinary visible agent on that host;
the hidden chat still gets its notices. Archiving the hidden chat does not archive it.

**Old owner drafts.** Until 2026-12-23 such a message waited in the visible chat's message box
instead (`ownerDrafts` on the record). Nothing writes drafts any more. Saved ones still go into the
box once, then the app sends `agent.owner_drafts.take.request`. The reading side is tagged
`COMPAT(ownerDrafts)`.

## Hiding a chat agents already follow

When the owner hides a chat, every agent that loses sight of it gets what an archive would give
it, with no word about hiding (`AgentManager.setHiddenFromAgents` fires the hidden callback in
`bootstrap.ts`):

- Its subscriptions to the chat end (`AgentSubscriptions.onAgentHidden`). A subscriber hears the
  archive notice ("was archived", "Your subscription to this agent has been removed") by the
  archive rules: only when the chat was busy and the subscriber is active. A hidden chat of the
  same family keeps its subscription. The delivery guard lets this `closed` notice through.
- An agent socket's `wait_for_finish` on it answers `Agent not found: <id>`, and its agent
  updates get one `remove` for it. Another host's subscription watches through such a socket,
  so it ends too, with that host's "was deleted" notice.
- Showing the chat again replays nothing: ended subscriptions stay ended.

The agent updates service sends hidden chats to no agent subscription, not even as a remove (a
remove would name them), so the remove from hiding is the only one an agent socket gets.

## Limits

- An agent can still act on a hidden chat through a workspace operation that does not name it (for
  example archiving its workspace). It is out of sight, not locked.

## Check route

1. Start a dev daemon and the web app from the worktree (docs/development.md), open it at 390×844.
2. New chat: turn on "Hidden from agents", send a prompt. The sidebar row shows a crossed-out eye
   and is dimmer; the open chat's top bar says "Hidden from agents".
3. From a terminal: `npm run cli -- ls -a -g` does not list it; `npm run cli -- inspect <id>`
   answers not found.
4. Tap another chat row's ⋮ button (or the top bar's ⋯ menu), tap "Hide from agents", confirm.
   It drops out of `paseo ls`. A `paseo wait <id>` running in another terminal ends with "not
   found".
5. Open the same menu again, tap "Show to agents", confirm. `paseo ls` lists it with its old id
   and parent.
6. In the hidden chat, ask its agent to send a message to a visible chat. Open the visible chat: the
   message is there at once, with "Sent by your hidden chat <title>" under it, and a tap opens the
   hidden chat. The visible chat's open ❓ questions stay open.
7. From a terminal: `npm run cli -- logs <visible id>` shows the message and neither the hidden
   chat's id nor its title.
8. Tests: `npx vitest run src/server/hidden-chats/ src/server/daemon-e2e/hidden-chats.e2e.test.ts`
   in `packages/server`; `src/server/connected-hosts/hosts.e2e.test.ts -t "never names the chat"` for
   another host; `e2e/browser/hidden-chats.spec.ts` in `packages/app` for the line, at 390 px and
   wide.
