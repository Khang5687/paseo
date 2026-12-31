/**
 * Where a spoken message came from, which decides how the agent should answer it.
 * - `voice`: Voice mode, with the speak tool ready.
 * - `voice-without-speak-tool`: Voice mode, spoken while the agent was working and before it has
 *   the speak tool.
 * - `dictation`: the message box mic. The user reads the chat, so the agent answers normally.
 */
export type SpokenInputSource = "voice" | "voice-without-speak-tool" | "dictation";

// Every instruction, old and new, starts with this, so `unwrapSpokenInput` in every app and daemon
// can tell a Paseo envelope from user-written XML.
const SPOKEN_PREFIX = "This message was spoken by the user";

// The tag alone says the words were spoken. An instruction only says how to answer.
const REPLY_NOTE: Record<SpokenInputSource, string | null> = {
  voice: `${SPOKEN_PREFIX}, who is in voice mode and may not be looking at the chat, so respond using the speak tool only, not normal messages.`,
  "voice-without-speak-tool": `${SPOKEN_PREFIX} while you were working. You have no speak tool yet, so answer in normal messages.`,
  dictation: null,
};

const OPENING = "<spoken_input>";
const CLOSING = "</spoken_input>";

/** Wraps the user's spoken words for the agent. */
export function wrapSpokenInput(text: string, source: SpokenInputSource): string {
  const reply = REPLY_NOTE[source];
  return reply ? `${tag(text)}\n<instruction>${reply}</instruction>` : tag(text);
}

/**
 * One message of answers, one line each. The tag stands around each run of spoken lines, on lines
 * of its own, so the agent reads typed and picked answers word for word and the readers of
 * `Q5 (Title) …` lines see those lines unchanged.
 */
export function wrapSpokenAnswers(answers: readonly { line: string; spoken: boolean }[]): string {
  const blocks: { lines: string[]; spoken: boolean }[] = [];
  for (const { line, spoken } of answers) {
    const last = blocks.at(-1);
    if (last?.spoken === spoken) last.lines.push(line);
    else blocks.push({ lines: [line], spoken });
  }
  return blocks
    .map(({ lines, spoken }) => (spoken ? tag(lines.join("\n")) : lines.join("\n")))
    .join("\n");
}

function tag(text: string): string {
  return `${OPENING}\n${text}\n${CLOSING}`;
}

// The whole message is one envelope: the current `spoken_input` tag or the older `spoken-input`
// one, then optionally an instruction that starts with the spoken prefix. Quoted examples and
// other XML stay as they are.
const SPOKEN_INPUT_ENVELOPE = new RegExp(
  `^\\s*<(spoken_input|spoken-input)>([\\s\\S]*?)</\\1>(?:\\s*<instruction>${SPOKEN_PREFIX}[\\s\\S]*?</instruction>)?\\s*$`,
);

// How `formatAnswerLine` opens a line: "Q5 (Theme) dark", "(Theme) dark".
const ANSWER_LINE = /^(?:Q\d+ )?\(/;

/** The answer lines of a `wrapSpokenAnswers` message, or null when any other line is in it. */
function unwrapSpokenAnswers(text: string): string | null {
  if (!text.includes(OPENING)) return null;
  const answers: string[] = [];
  let inTag = false;
  for (const line of text.trim().split("\n")) {
    if (line === (inTag ? CLOSING : OPENING)) inTag = !inTag;
    else if (ANSWER_LINE.test(line)) answers.push(line);
    else return null;
  }
  return inTag ? null : answers.join("\n");
}

/** The user's words from a spoken message, or null when the text is not one. */
export function unwrapSpokenInput(text: string): string | null {
  // Answers first: with a typed line between two spoken ones, the envelope pattern would take the
  // first opening tag and the last closing one and leave the two between.
  const answers = unwrapSpokenAnswers(text);
  if (answers !== null) return answers;
  const match = SPOKEN_INPUT_ENVELOPE.exec(text);
  return match ? match[2].trim() : null;
}
