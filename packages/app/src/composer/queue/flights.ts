import { createContext } from "react";
import { AccessibilityInfo } from "react-native";
import { isNative } from "@/constants/platform";
import type { Flight } from "./flight-place";

export interface FlightsView {
  flight: Flight | null;
  hasLanded: boolean;
  /** What a screen reader says. */
  said: string;
}

const AT_REST: FlightsView = { flight: null, hasLanded: false, said: "" };

/**
 * What goes from the message box to the pill above it. The box says which message he has just
 * queued, the pill says when to start and when it is there, and `QueueFlightLayer` draws it.
 */
export class QueueFlights {
  /** How many the box has put in the queue. */
  queuedCount = 0;
  private queuedId: string | null = null;
  private readonly failedIds = new Set<string>();
  private view = AT_REST;
  private readonly listeners = new Set<() => void>();

  /** The box has just put this message in the queue. */
  readonly queued = (messageId: string): void => {
    this.queuedId = messageId;
    this.queuedCount += 1;
    this.failedIds.delete(messageId);
  };

  /** Its send failed, and the queue lets go of it. */
  readonly failed = (messageId: string): void => {
    this.failedIds.add(messageId);
  };

  /** Whether that is why this message left, once. */
  readonly takeFailed = (messageId: string): boolean => this.failedIds.delete(messageId);

  /** The message he has just queued, once, when the queue has it. */
  takeQueued(waiting: readonly string[]): string | null {
    const id = this.queuedId;
    if (id === null || !waiting.includes(id)) return null;
    this.queuedId = null;
    return id;
  }

  /** Any other flight ends at once. */
  start(flight: Flight): void {
    this.show({ flight, hasLanded: false });
  }

  land(): void {
    if (this.view.flight && !this.view.hasLanded) this.show({ hasLanded: true });
  }

  clear(): void {
    if (this.view.flight) this.show({ flight: null, hasLanded: false });
  }

  say(words: string): void {
    if (isNative) AccessibilityInfo.announceForAccessibility(words);
    else this.show({ said: words });
  }

  /** The same words count as new after this. */
  readonly hush = (): void => {
    if (this.view.said) this.show({ said: "" });
  };

  readonly getView = (): FlightsView => this.view;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private show(change: Partial<FlightsView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** Null for a message box with no queue beside it, such as a new chat's. */
export const QueueFlightsContext = createContext<QueueFlights | null>(null);
