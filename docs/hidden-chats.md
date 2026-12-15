# Hidden chats

A chat hidden from agents is out of sight of every agent: agent tools, the `paseo` CLI an agent
runs, agent-home's scripts, and MCP Server clients. The owner still sees and uses it everywhere in
the app. Use it for a coach chat that reads other chats while no agent can find, message or archive
it. Fork-only.

Code: `packages/server/src/server/hidden-chats/` (view, delivery guard, owner drafts, RPC session),
`packages/protocol/src/hidden-chats/schemas.ts`. The app side lives with the chat menus, the sidebar
row and the New chat form; search for `hiddenFromAgents`.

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

A CLI socket names no caller, so a hidden chat's own CLI does not see itself or its subagents
either; its agent tools do.

## What an agent gets

- A hidden chat's id, exact or as a prefix, answers "not found" (`Agent <id> not found` from tools,
  `Agent not found: <id>` with code `agent_not_found` over the socket). Lists, search and status
  leave it out.
- Links are cut: a child of a hidden parent shows no parent, and a label filter on the hidden
  parent's id finds nothing.
- Agent-facing sockets hear no news about a hidden chat: `agent_update`, `agent_stream` and other
  unrequested messages naming it are dropped. Replies to the socket's own request pass, so a hidden
  chat's CLI that starts a subagent still gets its answer.

Where it is enforced: tool inputs and outputs in `registerTool` (`agent/tools/paseo-tools.ts`),
`AgentDirectory`'s `view`, and the session's agent-facing view (`session.ts`, inbound guard and
`messageForClient`). Text tool content (activity text, ask answers) is not scrubbed; only
structured results are.

Session delivery authorizes a message by object identity, and `emitForSource` projects a reply
twice. So `scrubHiddenAgents` returns the same object when it removes nothing; a scrub that always
copied would leave every reply to a CLI unsent.

## Hidden chats and their subagents

Everything a hidden chat starts is hidden too: `create_agent`, a create over the socket with its
`callerAgentId`, and forks of it (Fork, By the way's Make it a chat). A hidden chat sees its hidden
parent and hidden children, so a hidden family keeps working.

## Owner drafts

A hidden chat's message to a visible chat never reaches that chat's agent (owner decision Q467).
`send_agent_prompt` and `respond_to_permission` from a hidden caller to a visible chat add an
owner draft (`ownerDrafts` on the target's record, oldest first) and answer that it was left for
the owner. The app puts every draft into that chat's message box when it opens, then sends
`agent.owner_drafts.take.request` with their ids. The daemon keeps a draft until taken, so none is
lost.

`guardHiddenChatDelivery` (`hidden-chats/delivery-guard.ts`) wraps the agent message queue as the
last gate: any other route that queues a hidden chat's message for a visible chat makes a draft,
and finish or permission notifications from a hidden chat to a visible subscriber are dropped.

A hidden caller cannot message a chat on another host: the tool refuses, since the other host
cannot hold a draft yet.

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
6. Tests: `npx vitest run src/server/hidden-chats/ src/server/daemon-e2e/hidden-chats.e2e.test.ts`
   in `packages/server`.
