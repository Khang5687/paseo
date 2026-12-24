import { z } from "zod";

/**
 * Fork (docs/hidden-chats.md): the owner's ask, passed on by a hidden chat. `agentId` is that chat,
 * for the owner's app only: the daemon removes it for every reader an agent uses. Absent also when
 * the hidden chat is on another host.
 */
export const OwnerRelaySchema = z.object({ agentId: z.string().min(1).optional() });

export type OwnerRelay = z.infer<typeof OwnerRelaySchema>;

/** Who an owner relay reads as being from, for agents and for apps that predate `ownerRelay`. */
export const OWNER_RELAY_SENDER = {
  id: "owner",
  title: "The owner, passed on by a helper",
} as const;

/** Semantic provenance, independent of provider envelopes and timeline presentation. */
export const AgentMessageSchema = z.object({
  event: z.enum(["message", "finished", "errored", "permission-required", "closed"]),
  sender: z.object({
    id: z.string().min(1),
    serverId: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
  }),
  text: z.string(),
  /** Present when the message is an owner relay; `sender` is then OWNER_RELAY_SENDER. */
  ownerRelay: OwnerRelaySchema.optional(),
});

export type AgentMessage = z.infer<typeof AgentMessageSchema>;
