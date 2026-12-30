/**
 * Where a spoken message came from, which decides how the agent should answer it.
 * - `voice`: Voice mode, with the speak tool ready.
 * - `voice-without-speak-tool`: Voice mode, spoken while the agent was working and before it has
 *   the speak tool.
 * - `dictation`: the message box mic. The user reads the chat, so the agent answers normally.
 */
export type SpokenInputSource = "voice" | "voice-without-speak-tool" | "dictation";

// Every instruction starts with this sentence so `unwrapSpokenInput` can tell a Paseo envelope
// from user-written XML. Envelopes from before the `spoken_input` tag start with it too.
const SPOKEN_PREFIX = "This message was spoken by the user";

const MISHEARD_RISK =
  "turned into text by speech-to-text, so words, names and numbers may be misheard or missing";
const ASK_NOTE =
  "for meaning, not word for word. If something that matters is unclear, ask before acting.";
const MISHEARD_NOTE = `${SPOKEN_PREFIX} and ${MISHEARD_RISK}. Read it ${ASK_NOTE}`;

const REPLY_NOTE: Record<SpokenInputSource, string | null> = {
  voice:
    "The user is in voice mode and may not be looking at the chat, so respond using the speak tool only, not normal messages.",
  "voice-without-speak-tool":
    "The user spoke it while you were working and you have no speak tool yet, so answer in normal messages.",
  dictation: null,
};

/** Wraps the user's spoken words for the agent, with an instruction that explains itself. */
export function wrapSpokenInput(text: string, source: SpokenInputSource): string {
  const reply = REPLY_NOTE[source];
  return wrap(text, reply ? `${MISHEARD_NOTE} ${reply}` : MISHEARD_NOTE);
}

/**
 * Wraps a message of answers, one per line, of which only some were spoken: the instruction names
 * those (`spoken`) and says the user typed or tapped the rest. The names stand after the answers,
 * and a reader takes the first line that names a question, so they answer nothing.
 */
export function wrapPartlySpokenAnswers(text: string, spoken: readonly string[]): string {
  return wrap(
    text,
    `${SPOKEN_PREFIX} in part. Only these answers were ${MISHEARD_RISK}: ${spoken.join(", ")}. Read those ${ASK_NOTE} The user typed or tapped the other answers.`,
  );
}

function wrap(text: string, instruction: string): string {
  return `<spoken_input>\n${text}\n</spoken_input>\n<instruction>${instruction}</instruction>`;
}

// The whole message must be one envelope: the current `spoken_input` tag or the older
// `spoken-input` one, then optionally an instruction that starts with the spoken prefix.
// Quoted examples and other XML stay as they are.
const SPOKEN_INPUT_ENVELOPE = new RegExp(
  `^\\s*<(spoken_input|spoken-input)>([\\s\\S]*?)</\\1>(?:\\s*<instruction>${SPOKEN_PREFIX}[\\s\\S]*?</instruction>)?\\s*$`,
);

/** The user's words from a spoken-input envelope, or null when the text is not one. */
export function unwrapSpokenInput(text: string): string | null {
  const match = SPOKEN_INPUT_ENVELOPE.exec(text);
  return match ? match[2].trim() : null;
}
