import { z } from "zod";

// Fork-only (Khang5687/paseo): chats hidden from agents. A hidden chat is out of sight of every
// agent (agent tools, the CLI, agent-home's scripts); the owner still sees it in the app. A hidden
// chat's message to a visible chat never reaches that chat's agent: it waits as an owner draft
// in that chat's message box until the owner sends it. Gate every request on
// `server_info.features.hiddenChats`; upstream daemons never send it. See docs/hidden-chats.md.

/** Text a hidden chat left for the owner to send to this chat. Oldest first on the agent. */
export const AgentOwnerDraftSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.string(),
});

export type AgentOwnerDraft = z.infer<typeof AgentOwnerDraftSchema>;

/** Hides a chat from every agent, or shows it to them again. Ids and links never change. */
export const AgentHiddenSetRequestSchema = z.object({
  type: z.literal("agent.hidden.set.request"),
  requestId: z.string(),
  agentId: z.string(),
  hidden: z.boolean(),
});

export const AgentHiddenSetResponseSchema = z.object({
  type: z.literal("agent.hidden.set.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    hidden: z.boolean(),
    error: z.string().nullable(),
  }),
});

/**
 * The app put these drafts into the chat's message box; the daemon forgets them. Ids it no
 * longer holds are ignored, so two devices taking the same draft is harmless.
 */
export const AgentOwnerDraftsTakeRequestSchema = z.object({
  type: z.literal("agent.owner_drafts.take.request"),
  requestId: z.string(),
  agentId: z.string(),
  draftIds: z.array(z.string()),
});

export const AgentOwnerDraftsTakeResponseSchema = z.object({
  type: z.literal("agent.owner_drafts.take.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    error: z.string().nullable(),
  }),
});
