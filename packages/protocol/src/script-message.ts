// The owner's scripts open what they send with `paseo send` with a `system-agent-home` tag, since no
// sender comes with such a message. The agent gets the tag; the app shows the words alone.
const SCRIPT_ENVELOPE = /^\s*<system-agent-home\b[^>]*>\n?([\s\S]*?)\n?<\/system-agent-home>\s*$/;

/** The words of a script's message, or null when the text is not one. */
export function unwrapScriptMessage(text: string): string | null {
  const match = SCRIPT_ENVELOPE.exec(text);
  return match ? match[1] : null;
}
