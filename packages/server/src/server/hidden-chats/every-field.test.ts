import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "@getpaseo/protocol/messages";
import { expect, test } from "vitest";
import type { z } from "zod";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { messagesThrough, type FieldMessage } from "./test-utils/message-fields.js";
import { agentSocketRefusal, createSocketAgentView } from "./session-view.js";

const HIDDEN = "5f1c1f7e-3c1b-4a53-9d0e-2b7a6c0f9a11";
const storage = { isHiddenFromAgents: (id: string) => id === HIDDEN, hasHiddenChats: () => true };
const agentClient = createSocketAgentView(storage, () => true);
const ownerApp = createSocketAgentView(storage, () => false);

const fieldsOf = (schema: z.ZodType) => messagesThrough(schema, HIDDEN);
const name = ({ type, path }: FieldMessage) => `${type} ${path}`;
const unique = (names: string[]) => [...new Set(names)].toSorted();

/**
 * Fields that hold a chat's id, by their name. Every other string only has to keep a hidden id to
 * itself.
 */
const CHAT_FIELD =
  /(?:(?:agent|chat)Ids?(?:\[\])?|[a-z]By|\.removedAgents\[\]|\.(?:agents?|final|info|sender|suggest)(?:\[\])?\.id|\.agents\.\{key\})$/i;
/** Named like one, but a provider's own subagent, a device, a person or an app. */
const NOT_A_CHAT = /(?:subagentIds?(?:\[\])?|\.updatedBy|\.enabledBy|\.refreshedBy)$/i;
const holdsChat = ({ path }: FieldMessage) => CHAT_FIELD.test(path) && !NOT_A_CHAT.test(path);

const requests = fieldsOf(SessionInboundMessageSchema);
const messages = fieldsOf(SessionOutboundMessageSchema);

test("the sweep reaches the fields it is about", () => {
  expect(requests.map(name)).toEqual(
    expect.arrayContaining([
      "agent.queue.sync.request .args.agentId",
      "clear_agent_attention .agentId[]",
      "create_terminal_request .ownerAgentId",
      "workspace.archive.save_and_archive.request .handovers[].to",
    ]),
  );
  expect(messages.map(name)).toEqual(
    expect.arrayContaining([
      "agent.provider_subagents.update .payload.subagent.parentAgentId",
      "agent_stream .payload.event.item.agentMessage.sender.id",
      "fetch_agents_response .payload.entries[].agent.pausedBy",
      "terminals_changed .payload.terminals[].ownerAgentId",
    ]),
  );
});

test("a request that names a hidden chat in any field is refused, and never in the owner's app", () => {
  const passed = requests.filter(
    ({ message }) => !agentSocketRefusal(message as SessionInboundMessage, agentClient),
  );
  // These answer for themselves, as for an id nobody has (daemon-e2e/hidden-chats.e2e.test.ts).
  const listFilter = /^fetch_(?:agents|agent_history)_request \.filter\./;
  expect(unique(passed.map(name)).filter((field) => !listFilter.test(field))).toEqual([
    "schedule/create .target.agentId",
  ]);
  const refused = requests.filter(({ message }) =>
    agentSocketRefusal(message as SessionInboundMessage, ownerApp),
  );
  expect(unique(refused.map(name))).toEqual([]);
});

/** What reaches a client; null when the message is held back. */
function sentTo(view: typeof agentClient, { message }: FieldMessage) {
  const visible = view.visible(message as SessionOutboundMessage);
  return view.isHiddenNews(visible) ? null : visible;
}

test("no field of any message shows an agent's client a hidden chat's id", () => {
  const leaks = messages.filter((field) =>
    JSON.stringify(sentTo(agentClient, field))?.includes(HIDDEN),
  );
  // The one goodbye to a client that knew the chat (docs/hidden-chats.md).
  expect(unique(leaks.map(name))).toEqual(["agent_update .payload.agentId"]);
});

test("the owner's app gets every message as it is", () => {
  const changed = messages.filter((field) => sentTo(ownerApp, field) !== field.message);
  expect(unique(changed.map(name))).toEqual([]);
});

// A message about one chat: the one a request named, or the one something happened to.
const ABOUT_ONE_CHAT = new Set([
  // The chat whose browser tab an app is asked to drive.
  ".agentId",
  ".payload.agentId",
  ".payload.parentAgentId",
  ".payload.notification.data.agentId",
  ".payload.event.notification.data.agentId",
  ".payload.open.agentId",
  ".payload.agent.id",
  ".payload.final.id",
  ".payload.info.id",
  ".payload.creation.agent.id",
  ".payload.creation.agentId",
  ".payload.snapshot.agent.id",
  ".payload.snapshot.agentId",
  ".payload.descriptor.parentAgentId",
  ".payload.subagent.parentAgentId",
  ".payload.subagents[].parentAgentId",
  ".payload.message.authorAgentId",
  ".payload.note.anchor.agentId",
  ".payload.query.agentId",
  ".payload.schedule.target.agentId",
  ".payload.topic.agentId",
]);

test("a message about more than a hidden chat loses only that chat, and stays readable", () => {
  const broken: string[] = [];
  const lost: FieldMessage[] = [];
  for (const field of messages.filter(holdsChat)) {
    const sent = sentTo(agentClient, field);
    if (!sent || sent.type === "rpc_error") lost.push(field);
    else if (!SessionOutboundMessageSchema.safeParse(sent).success) broken.push(name(field));
  }
  // A name here is a field with no rule: give it one in session-view.ts.
  expect(unique(broken)).toEqual([]);
  const unruled = lost.filter(({ path }) => !ABOUT_ONE_CHAT.has(path));
  expect(unique(unruled.map(name))).toEqual([]);
});
