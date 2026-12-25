/** Longer than it takes him to see that the box has changed under his fingers. */
const NOT_SEEN_YET_MS = 1000;

/** What goes on with the words before it, so it is no new message. */
const GOES_ON = /^[\s.,;:!?)]/u;

/**
 * Keeps a message that comes back whole when he is already typing the next one. A failed send puts
 * its words in the box by itself, and the letters under his fingers at that moment were meant for
 * an empty box, or for the words he had typed since. They get lines of their own below.
 */
export class ReturnedWords {
  private last: { words: string; held: string; shown: string } | null = null;
  /** The editor has reported an edit of the words that came back, so it shows them. */
  private inEditor = false;
  private at = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** `words` came back above `held`, and the box shows `shown`. */
  cameBack(last: { words: string; held: string; shown: string }): void {
    this.last = last.words === "" ? null : last;
    this.inEditor = false;
    this.at = this.now();
  }

  /** The box got other words: a send, a recalled message. */
  forget(): void {
    this.last = null;
  }

  /** The text an edit has to become, or null when it stands as typed. */
  apart(next: string): string | null {
    if (!this.last || this.now() - this.at >= NOT_SEEN_YET_MS) return null;
    const { words, held, shown } = this.last;
    let typed: string;
    if (!this.inEditor && isTypedIntoOldText(next, held, shown)) {
      typed = next;
    } else {
      this.inEditor = true;
      if (!next.startsWith(words)) return null;
      typed = next.slice(words.length);
      if (typed === "" || GOES_ON.test(typed)) return null;
    }
    this.at = this.now();
    return `${words}\n\n${typed}`;
  }
}

/** The editor can still report a key pressed before it showed the words that came back. */
function isTypedIntoOldText(next: string, held: string, shown: string): boolean {
  const added = next.length - held.length;
  return next.startsWith(held) && added > 0 && added < shown.length - next.length;
}
