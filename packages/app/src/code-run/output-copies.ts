import { splitOutputLinks } from "./output-links";

/** Something in a command's output he is likely to need by itself. */
export interface OutputCopy {
  kind: "code" | "link";
  text: string;
}

const MAX_COPIES = 3;
/** Box and quote characters a program draws around a code on its own line. */
const FRAME = /^[\s"'`*│┃║|]+|[\s"'`*│┃║|]+$/g;

// Two to four groups of letters and digits, as in ABCD-1234. Capitals only: kebab words are names.
const GROUPED = "[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3}";
const PLAIN = "[A-Z0-9]{4,10}";
const TOKEN = `(?<![\\w./\\\\@#$-])(${GROUPED}|${PLAIN})(?![\\w/\\\\@-]|\\.\\w)`;
const NOUN = "(?:code|passcode|otp|pin)";
const QUOTE = "[\"'`(]?";

/** Where a code stands on the line that names it. */
const NAMED = [
  // one-time code: ABCD-1234 · enter the code C7NX8QK2D to · your PIN is 1234
  new RegExp(`\\b${NOUN}(?:\\s+is)?\\s*:?\\s+${QUOTE}${TOKEN}`, "gi"),
  // Enter this code in your browser: ABCD-1234
  new RegExp(`\\b${NOUN}\\b[^:]{1,60}:\\s*${QUOTE}${TOKEN}`, "gi"),
  // enter WDJB-MJHT at github.com
  new RegExp(`\\benter\\s+${QUOTE}${TOKEN}`, "gi"),
  // 123456 is your verification code
  new RegExp(`${TOKEN}\\s+is\\s+your\\b.{0,30}\\b${NOUN}\\b`, "gi"),
];
const MENTIONS = new RegExp(`\\b(?:${NOUN}|enter)\\b`, "i");
const ALONE = new RegExp(`^(?:${GROUPED}|${PLAIN})$`);
const NOUN_IN_LINE = new RegExp(`\\b${NOUN}\\b`, "i");
/** A line that asks for the code under it, and not one that only mentions a code. */
const ASKS = /:\s*$|\b(?:enter|copy|use|type|paste|below|following|your)\b/i;
/** Says the code is one to type somewhere, which a bare number or word needs to count. */
const TO_TYPE =
  /\b(?:your|enter|one[- ]?time|verification|verify|security|log[- ]?in|sign[- ]?in|authenticat\w*|confirmation|access|device|user|pairing|expires|2fa|otp|passcode)\b|\bPIN\b/i;
/** Codes nobody types: exit codes, error codes, postal codes. */
const OTHER_CODE =
  /\b(?:exit|status|return|response|reason|http|zip|postal|country|area|language|currency|product|source|region|key|char|bar|qr)(?:ed)?[\s-]+(?:with\s+)?code\b/i;
const FAILURE =
  /\b(?:err|errno|error|errors|fail|failed|failure|exception|invalid|expired|wrong)\b/i;
/** Names that look like a grouped code. */
const STANDARD = /^(?:SHA|ISO|UTF|AES|RSA|CVE|RFC|ERR|ERROR|HTTP)\b/;

/**
 * What to offer under a command's output to copy by itself: the codes first, then the addresses,
 * each newest first and once. A code counts only where the output says it is one to type, since a
 * version, a hash or an exit code offered as a code is worse than none.
 */
export function findOutputCopies(output: string): OutputCopy[] {
  const links: string[] = [];
  // An address can hold the code too, or a word that looks like one.
  let prose = "";
  for (const segment of splitOutputLinks(output)) {
    if (segment.isUrl) links.push(segment.text);
    prose += segment.isUrl ? "…" : segment.text;
  }
  return [
    ...newestFirst(findCodes(prose)).map((text) => ({ kind: "code" as const, text })),
    ...newestFirst(links).map((text) => ({ kind: "link" as const, text })),
  ].slice(0, MAX_COPIES);
}

function newestFirst(found: readonly string[]): string[] {
  return [...new Set(found.toReversed())];
}

function findCodes(output: string): string[] {
  const codes: string[] = [];
  let lineAbove = "";
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    codes.push(...codesInLine(line, lineAbove));
    lineAbove = line;
  }
  return codes;
}

function codesInLine(line: string, lineAbove: string): string[] {
  const alone = line.replace(FRAME, "");
  if (ALONE.test(alone)) {
    return NOUN_IN_LINE.test(lineAbove) && ASKS.test(lineAbove) && isCode(alone, lineAbove)
      ? [alone]
      : [];
  }
  const found = new Map<number, string>();
  if (!MENTIONS.test(line)) return [];
  for (const pattern of NAMED) {
    for (const match of line.matchAll(pattern)) {
      const at = match.index + match[0].indexOf(match[1]);
      if (isCode(match[1], line)) found.set(at, match[1]);
    }
  }
  return [...found].sort(([left], [right]) => left - right).map(([, code]) => code);
}

function isCode(token: string, context: string): boolean {
  // The patterns ignore case for their words, and a code is in capitals.
  if (token !== token.toUpperCase()) return false;
  if (OTHER_CODE.test(context) || FAILURE.test(context) || STANDARD.test(token)) return false;
  const hasDigit = /\d/.test(token);
  const hasLetter = /[A-Z]/.test(token);
  const grouped = token.includes("-");
  if (grouped && hasDigit) return hasLetter || /^\d{3}-\d{3}$/.test(token);
  // READ-ONLY has the shape of a code too.
  if (!TO_TYPE.test(context)) return false;
  if (grouped) return true;
  return hasLetter ? hasDigit && token.length >= 6 : token.length <= 8;
}
