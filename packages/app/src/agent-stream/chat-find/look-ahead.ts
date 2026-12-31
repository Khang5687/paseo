/** Puts a page read earlier into the chat. */
export type ShowPage = () => Promise<unknown>;

/** How long a page waits for the reader; it holds the text of some forty rows. */
const HOLD_MS = 60_000;

/**
 * Reads the pages around the reader's match ahead of the next press and keeps them out of the
 * chat until then: rows that join the chat by themselves can move the text being read, and leave
 * a gap in the history the reader never asked for.
 */
export class LookAhead {
  private wanted: number[] = [];
  private epoch = "";
  private pages = new Map<number, ShowPage>();
  private reading = false;
  private expiry: ReturnType<typeof setTimeout> | undefined;

  constructor(private read: (epoch: string, seq: number) => Promise<ShowPage>) {}

  /** Reads the pages of these messages, one at a time, and lets go of all others. */
  async keep(epoch: string, seqs: number[]): Promise<void> {
    if (epoch !== this.epoch) this.drop();
    this.epoch = epoch;
    this.wanted = seqs;
    for (const seq of this.pages.keys()) if (!seqs.includes(seq)) this.pages.delete(seq);
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.drop(), HOLD_MS);
    if (this.reading) return;
    this.reading = true;
    for (let seq = this.missing(); seq !== undefined; seq = this.missing()) {
      await this.readPage(this.epoch, seq);
    }
    this.reading = false;
  }
  /** Whether this message's page is here or on its way. */
  has(seq: number): boolean {
    return this.wanted.includes(seq);
  }
  private missing(): number | undefined {
    return this.wanted.find((seq) => !this.pages.has(seq));
  }
  private async readPage(epoch: string, seq: number): Promise<void> {
    try {
      const page = await this.read(epoch, seq);
      if (epoch === this.epoch && this.wanted.includes(seq)) this.pages.set(seq, page);
    } catch {
      // The press reads the page again and reports what is wrong.
      this.wanted = this.wanted.filter((other) => other !== seq);
    }
  }

  take(seq: number): ShowPage | undefined {
    const page = this.pages.get(seq);
    this.pages.delete(seq);
    this.wanted = this.wanted.filter((other) => other !== seq);
    return page;
  }

  drop(): void {
    clearTimeout(this.expiry);
    this.wanted = [];
    this.pages.clear();
  }
}
