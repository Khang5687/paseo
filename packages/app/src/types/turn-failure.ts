/** How the host marks a failed turn's reason, which it writes into the chat as assistant text. */
const SYSTEM_ERROR_PREFIX = "[System Error]";

export interface TurnFailure {
  /** Why the turn failed, in one paragraph. */
  reason: string;
  /** What the provider added below it: an error code, a diagnostic. */
  details: string | null;
}

export function readTurnFailure(text: string): TurnFailure | null {
  if (!text.startsWith(SYSTEM_ERROR_PREFIX)) return null;
  const [reason, ...details] = text
    .slice(SYSTEM_ERROR_PREFIX.length)
    .trim()
    .split(/\n\s*\n/);
  if (!reason) return null;
  return { reason, details: details.length > 0 ? details.join("\n\n") : null };
}
