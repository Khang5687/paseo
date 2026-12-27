export interface OutputSegment {
  text: string;
  /** Where the text starts in the output; stable while output is only added. */
  start: number;
  isUrl: boolean;
}

// The rule xterm's web-links addon uses, so the card and the terminal link the same text:
// punctuation that ends a sentence or closes a quote or bracket is not part of the address.
const URL_PATTERN = /https?:\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/gi;

/** Cuts command output into plain text and web addresses; the pieces join back to `output`. */
export function splitOutputLinks(output: string): OutputSegment[] {
  const segments: OutputSegment[] = [];
  let end = 0;
  for (const match of output.matchAll(URL_PATTERN)) {
    if (match.index > end) {
      segments.push({ text: output.slice(end, match.index), start: end, isUrl: false });
    }
    segments.push({ text: match[0], start: match.index, isUrl: true });
    end = match.index + match[0].length;
  }
  if (end < output.length) segments.push({ text: output.slice(end), start: end, isUrl: false });
  return segments;
}
