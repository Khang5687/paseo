import equal from "fast-deep-equal";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";

/**
 * An agent can ask again under the same id, with another command. The host leaves empty objects out
 * of an agent it is asked for, but not out of the event that announces the request.
 */
export function isSameRequest(a: AgentPermissionRequest, b: AgentPermissionRequest): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    equal(withoutEmptyObjects(a.input), withoutEmptyObjects(b.input))
  );
}

function withoutEmptyObjects(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutEmptyObjects).filter((item) => item !== undefined);
  }
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).flatMap(([key, entry]) => {
    const kept = withoutEmptyObjects(entry);
    return kept === undefined ? [] : [[key, kept] as const];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
