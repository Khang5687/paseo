import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";

export { OWNER_DRAFT_GUIDANCE } from "./delivery-guard.js";

export const REMOTE_SEND_REFUSED =
  "You are hidden from agents, so you cannot message chats on another host. Ask the owner to send it.";

/**
 * The draft a hidden chat's answer to a visible chat's question box or approval prompt becomes
 * (docs/hidden-chats.md). The owner reads it in that chat's message box and decides.
 */
export function permissionAnswerDraft(input: {
  answers?: Record<string, string[]>;
  response?: AgentPermissionResponse;
}): string {
  const lines: string[] = [];
  for (const [header, choices] of Object.entries(input.answers ?? {})) {
    lines.push(`${header}: ${choices.join(", ")}`);
  }
  const response = input.response;
  if (response?.behavior === "allow") {
    lines.push(response.selectedActionId ? `Allow (${response.selectedActionId})` : "Allow");
  } else if (response?.behavior === "deny") {
    lines.push(response.message ? `Deny: ${response.message}` : "Deny");
  }
  return lines.join("\n");
}
