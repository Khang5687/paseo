import type { OmpAssistantMessageEvent } from "./rpc-types.js";

/**
 * Claude returns the words it writes to the user between tool calls as a signed thinking block.
 * OMP reads the signature when the block ends and marks the block `narration`.
 */
export function canNarrateInThinking(api: string | undefined): boolean {
  return api === "anthropic-messages" || api === "bedrock-converse-stream";
}

export function isNarrationEnd(event: OmpAssistantMessageEvent): boolean {
  if (event.type !== "thinking_end") return false;
  const block = event.block ?? event.partial?.content[event.contentIndex ?? -1];
  return block?.narration === true;
}
