import { getStreamItemMessageId, type StreamItem } from "@/types/stream";

/** Where the reader was: the row at the top of the screen, in the host's numbering. */
export interface Place {
  epoch: string;
  seq: number;
}

export interface ReadingPlaceOperations {
  /** The place saved for this chat before it was opened. */
  read(): Place | null;
  /** Null forgets it: the reader is at the end. */
  save(place: Place | null): void;
  isConnected(): boolean;
  /**
   * Reads the page that holds the place; the returned function puts it into the chat. Fails at once
   * for a chat drawn from what the device kept, before its host is connected.
   */
  load(place: Place): Promise<() => Promise<unknown>>;
  /** Opens a folded turn or older rows so the message can be drawn. */
  reveal(messageId: string): void;
  isShown(messageId: string): boolean;
  scrollTo(messageId: string): void;
}

/** The message the place is in, or null when the history around it is not loaded. */
function findMessage(items: readonly StreamItem[], place: Place): StreamItem | null {
  let message: StreamItem | null = null;
  for (const item of items) {
    const cursor = item.timelineCursor;
    if (cursor?.epoch !== place.epoch) continue;
    if (cursor.seq > place.seq && message) break;
    if (cursor.seq > place.seq) return null;
    if (item.kind === "user_message" || item.kind === "assistant_message") message = item;
  }
  return message;
}

/**
 * Brings a chat that opens anew back to where it was being read, and keeps that place while it is
 * read. A chat left at its end opens at its end.
 */
export class ReadingPlace {
  private returning: Place | null | undefined = undefined;
  private isLoading = false;
  private hasLoaded = false;

  constructor(private operations: ReadingPlaceOperations) {}

  /** The chat shows. Call it on every change of its history or connection until it returns true. */
  open(epoch: string | null, items: readonly StreamItem[]): boolean {
    if (this.returning === undefined) this.returning = this.operations.read();
    const place = this.returning;
    if (!place) return true;
    if (epoch === null) return false;
    // The host numbered the history anew, so the place means nothing.
    if (epoch !== place.epoch) return this.stop();
    // The rows of the page can be here before the load has settled, and nothing may change after it.
    const message = findMessage(items, place);
    if (!message) {
      if (this.isLoading) return false;
      if (this.hasLoaded) return this.stop();
      void this.load(place);
      return false;
    }
    const messageId = getStreamItemMessageId(message);
    if (!this.operations.isShown(messageId)) {
      this.operations.reveal(messageId);
      return false;
    }
    this.operations.scrollTo(messageId);
    return this.stop();
  }

  private async load(place: Place): Promise<void> {
    this.isLoading = true;
    try {
      const show = await this.operations.load(place);
      // Rows of a place the reader has left would push away what is on the screen now.
      if (this.returning) await show();
      this.hasLoaded = true;
    } catch {
      // Without a connection it is asked for again once the host is there. Else the chat stays
      // where it is, also when a later jump brings the place along.
      if (this.operations.isConnected()) this.stop();
    } finally {
      this.isLoading = false;
    }
  }

  /** The reader took over, or something else decides where the chat opens. */
  stop(): true {
    this.returning = null;
    return true;
  }

  /** The row at the top of the screen, or null when it has no place in the history yet. */
  report(place: Place | null, isFollowingEnd: boolean): void {
    // The chat is still on its way back to the saved place.
    if (this.returning !== null) return;
    if (isFollowingEnd) this.operations.save(null);
    else if (place) this.operations.save(place);
  }
}
