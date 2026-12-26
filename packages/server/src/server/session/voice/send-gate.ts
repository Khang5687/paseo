import { endsUnfinished } from "./end-holds.js";
import { isCancelCommand, takeOverWord, type VoiceSendMode } from "./send-words.js";

/**
 * How long a finished message waits after the send beep before it goes to the agent. Saying
 * "cancel" in this window drops it. 2 s covers hearing the beep (~0.3 s), starting to speak
 * (~0.5-1 s) and the short-word speech confirm (0.3 s); speech that starts inside the window
 * holds the message until that speech is transcribed, so a slow STT never sends it early. In auto
 * mode that speech joins the held message and the hold starts over.
 */
export const VOICE_SEND_HOLD_MS = 2000;

/**
 * Speech confirm window while a short word is expected (a held message, or over mode with
 * text waiting). The normal 800 ms never confirms a lone "over" (~0.7 s) or "cancel" (~0.8 s),
 * measured with Kokoro clips through the Silero VAD.
 */
export const SHORT_WORD_CONFIRM_MS = 300;

/**
 * Smart end-of-talk: how long a message that ends on a word like "and" or "wait" keeps listening
 * for more before it goes on to the beep. It starts when the transcript arrives, so with the quiet
 * before it the speaker gets about 5 s in all.
 */
export const WORD_HOLD_MS = 4000;

/**
 * Over mode: how long words may wait for "over" in quiet before the reminder plays. Long enough
 * that a speaker who pauses to think is not nagged; short enough that a forgotten or misheard
 * "over" is noticed while the owner still waits for an answer.
 */
export const OVER_REMINDER_MS = 8000;
export const OVER_REMINDER_SPEECH = "Say over to send.";

export const CANCELLED_SPEECH = "Cancelled.";
export const NOTHING_TO_CANCEL_SPEECH = "Nothing to cancel.";

export interface VoiceSendGateDeps {
  getMode(): VoiceSendMode;
  /** Smart end-of-talk is on (auto mode only): words that end a message early can hold it. */
  isSmartEnd?(): boolean;
  /** Deliver a message to the agent. */
  send(text: string): Promise<void>;
  /** The short beep that says "about to send". */
  playSendCue(): void;
  /** A short spoken confirmation ("Cancelled."). */
  speak(text: string): void;
  /** `true` while a short word ("over", "cancel") may come next. */
  setExpectingShortWord(expecting: boolean): void;
  onSendError(error: unknown): void;
  /**
   * Voice is going off with words that never got their "over": put them in the chat's message
   * box. Rejects when they could not be kept there.
   */
  saveDraft?(text: string): Promise<void>;
  /** `true` while words wait for "over" (over mode), so the app can say so. */
  setWaitingForOver?(waiting: boolean): void;
  /** Words have waited for "over" in quiet for `OVER_REMINDER_MS`: say how to send them. */
  remindOver?(): void;
  /** One line in the voice trace (`voice-trace.ts`): what the gate did and why. */
  trace?(event: string, fields?: Record<string, unknown>): void;
}

interface HeldMessage {
  text: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The hold window is over; the message goes once no transcript is pending. */
  expired: boolean;
  /** Speech started during the hold; the message waits for its transcript. */
  heardSpeech: boolean;
}

/** A message that ended on an unfinished word: no beep yet, more speech may join it. */
interface WordHold {
  timer: ReturnType<typeof setTimeout>;
  expired: boolean;
  heardSpeech: boolean;
}

/**
 * Decides when a spoken utterance becomes a message for the agent: the send mode ("over"),
 * the beep, the hold and "cancel". Owns no audio; the voice session feeds it speech starts
 * and transcripts.
 */
export class VoiceSendGate {
  private readonly deps: VoiceSendGateDeps;
  /** Over mode: utterances said so far, waiting for "over". */
  private waiting: string[] = [];
  private held: HeldMessage | null = null;
  private expectingShortWord = false;
  private wordHold: WordHold | null = null;
  private waitingForOver = false;
  /** Runs while words wait for "over" and nobody speaks; fires the reminder. */
  private overReminder: ReturnType<typeof setTimeout> | undefined;
  /** The reminder already played for the words waiting now. */
  private overReminded = false;

  constructor(deps: VoiceSendGateDeps) {
    this.deps = deps;
  }

  get hasHeldMessage(): boolean {
    return this.held !== null;
  }

  /** Detected speech: a held message now waits for what this speech turns out to be. */
  handleSpeechStarted(): void {
    if (this.held) this.held.heardSpeech = true;
    if (this.wordHold) this.wordHold.heardSpeech = true;
    this.clearOverReminder();
  }

  /**
   * The speaker's turn is over, with or without words: the quiet before the "over" reminder
   * counts from here.
   */
  handleTurnEnded(): void {
    this.armOverReminder();
  }

  /**
   * First look at every transcript, before question cards or chat. Returns true when the
   * transcript is used up: "cancel" dropped the held message, it was noise, or (auto mode) it
   * joined the held message. `command` marks words that are a voice command, not talk: they send
   * the held message first and go on to their own handler.
   */
  async settleHeldMessage(
    transcript: string,
    options: { command?: boolean } = {},
  ): Promise<boolean> {
    const held = this.held;
    if (!held) return this.settleWordHold(transcript);
    if (isCancelCommand(transcript)) {
      this.trace("gate.cancel", { what: "held" });
      this.dropHeld();
      this.deps.speak(CANCELLED_SPEECH);
      return true;
    }
    if (!transcript.trim()) {
      this.trace("gate.noise", { holdOver: held.expired });
      held.heardSpeech = false;
      if (held.expired) await this.release("hold ended");
      return true;
    }
    if (!options.command && this.deps.getMode() === "auto") {
      // One long talk is one message: words after a pause join the held message, which then
      // waits out a new hold (and beeps again) or a word hold.
      this.trace("gate.join", { heldChars: held.text.length });
      clearTimeout(held.timer);
      this.held = null;
      this.waiting.push(held.text);
      await this.handleUtterance(transcript);
      return true;
    }
    // Over mode already had its "over", and a command acts on its own: the message goes now.
    await this.release(options.command ? "voice command" : "new words in over mode");
    return false;
  }

  /** A transcript that is not an answer to a question card: chat, "over" or "cancel". */
  async handleUtterance(transcript: string): Promise<void> {
    const text = transcript.trim();
    if (!text) return;
    if (isCancelCommand(text)) {
      if (this.waiting.length > 0) {
        this.trace("gate.cancel", { what: "waiting" });
        this.waiting = [];
        this.clearWordHold();
        this.deps.speak(CANCELLED_SPEECH);
      } else {
        this.trace("gate.cancel", { what: "nothing" });
        this.deps.speak(NOTHING_TO_CANCEL_SPEECH);
      }
      this.refreshShortWord();
      return;
    }

    if (this.deps.getMode() === "over") {
      this.clearWordHold();
      const { over, text: rest } = takeOverWord(text);
      if (rest) this.waiting.push(rest);
      if (over && this.waiting.length > 0) {
        this.hold(this.takeWaiting());
        return;
      }
      this.trace("gate.waiting_over", { parts: this.waiting.length });
      this.refreshShortWord();
      this.armOverReminder();
      return;
    }

    // Auto mode: a closing "over" sends at once, with no beep, hold or word hold (owner Q366).
    const { over, text: rest } = takeOverWord(text);
    if (over) {
      this.clearWordHold();
      if (rest) this.waiting.push(rest);
      if (this.waiting.length === 0) {
        this.refreshShortWord();
        return;
      }
      const message = this.takeWaiting();
      this.trace("gate.over_send", { chars: message.length });
      await this.sendNow(message);
      return;
    }

    if (this.deps.isSmartEnd?.()) {
      // An unfinished ending keeps listening a little longer.
      this.waiting.push(text);
      if (endsUnfinished(text)) {
        this.trace("gate.word_hold", { parts: this.waiting.length });
        this.startWordHold();
        return;
      }
      this.clearWordHold();
      this.hold(this.takeWaiting());
      return;
    }

    // Text left from over mode (the setting changed mid-message) goes with this message.
    this.waiting.push(text);
    this.hold(this.takeWaiting());
  }

  /**
   * Voice is turning off. A held message was already confirmed (beep played), so it goes now.
   * Words still waiting for "over" (or for more talk in a word hold) were never confirmed: they
   * go to the chat's message box, never to the agent (owner Q492).
   */
  async flush(): Promise<void> {
    const parts = this.waiting.length;
    const waiting = this.takeWaiting();
    this.clearWordHold();
    this.refreshShortWord();
    if (waiting) await this.saveDraft(waiting, parts);
    if (this.held) await this.release("voice off");
    this.refreshShortWord();
  }

  /**
   * "Stop listening": voice is going off on the owner's word, so a held message and any text
   * still waiting for "over" are dropped, not sent. The owner chose to leave; a message the
   * beep announced a second ago is not worth sending behind their back.
   */
  discard(): void {
    if (this.held || this.waiting.length > 0) this.trace("gate.discard");
    this.waiting = [];
    this.dropHeld();
  }

  /** Session closed: nothing more is sent. */
  dispose(): void {
    this.waiting = [];
    this.clearWordHold();
    this.clearOverReminder();
    clearTimeout(this.held?.timer);
    this.held = null;
  }

  private async saveDraft(text: string, parts: number): Promise<void> {
    try {
      if (!this.deps.saveDraft) throw new Error("No message box to keep the words in.");
      await this.deps.saveDraft(text);
      this.trace("gate.draft", { parts, chars: text.length });
    } catch {
      // `paseo voice recover` finds them here.
      this.trace("turn.lost", { reason: "hung up before over", text });
    }
  }

  /** Starts the quiet count before the reminder, once per message and only in over mode. */
  private armOverReminder(): void {
    this.clearOverReminder();
    if (!this.waitingForOver || this.overReminded || !this.deps.remindOver) return;
    this.overReminder = setTimeout(() => {
      this.overReminder = undefined;
      if (!this.waitingForOver) return;
      this.overReminded = true;
      this.trace("gate.over_reminder", { parts: this.waiting.length });
      this.deps.remindOver?.();
    }, OVER_REMINDER_MS);
  }

  private clearOverReminder(): void {
    clearTimeout(this.overReminder);
    this.overReminder = undefined;
  }

  private startWordHold(): void {
    this.clearWordHold();
    const wordHold: WordHold = {
      timer: setTimeout(() => {
        wordHold.expired = true;
        if (this.wordHold === wordHold && !wordHold.heardSpeech) this.endWordHold();
      }, WORD_HOLD_MS),
      expired: false,
      heardSpeech: false,
    };
    this.wordHold = wordHold;
    this.refreshShortWord();
  }

  private clearWordHold(): void {
    clearTimeout(this.wordHold?.timer);
    this.wordHold = null;
  }

  /** Nothing more came: the words said so far are the message. */
  private endWordHold(): void {
    this.clearWordHold();
    this.trace("gate.word_hold_end", { parts: this.waiting.length });
    if (this.waiting.length > 0) this.hold(this.takeWaiting());
    else this.refreshShortWord();
  }

  /** Noise while words wait: the hold goes on, or ends if its time is up. */
  private settleWordHold(transcript: string): boolean {
    const wordHold = this.wordHold;
    if (!wordHold || transcript.trim()) return false;
    wordHold.heardSpeech = false;
    if (wordHold.expired) this.endWordHold();
    return true;
  }

  private takeWaiting(): string {
    const message = this.waiting.join(" ");
    this.waiting = [];
    return message;
  }

  private hold(text: string): void {
    const held: HeldMessage = { text, timer: undefined, expired: false, heardSpeech: false };
    held.timer = setTimeout(() => {
      held.expired = true;
      if (this.held !== held) return;
      if (held.heardSpeech) {
        this.trace("gate.hold_waits_for_transcript");
        return;
      }
      this.release("hold ended").catch((error) => this.deps.onSendError(error));
    }, VOICE_SEND_HOLD_MS);
    this.held = held;
    this.trace("gate.hold", { chars: text.length });
    this.deps.playSendCue();
    this.refreshShortWord();
  }

  private dropHeld(): void {
    clearTimeout(this.held?.timer);
    this.held = null;
    this.refreshShortWord();
  }

  private async release(why: string): Promise<void> {
    const held = this.held;
    if (!held) return;
    clearTimeout(held.timer);
    this.held = null;
    this.trace("gate.send", { why, chars: held.text.length });
    await this.sendNow(held.text);
  }

  /** Sends a message that is no longer held: its hold ended, or "over" skipped it. */
  private async sendNow(text: string): Promise<void> {
    // The short-word window ends once the send is done, so the mic flow goes from listening
    // straight to asleep instead of opening a reply window for the length of the send.
    try {
      await this.deps.send(text);
    } finally {
      this.refreshShortWord();
    }
  }

  private trace(event: string, fields?: Record<string, unknown>): void {
    this.deps.trace?.(event, fields);
  }

  private refreshShortWord(): void {
    this.refreshWaitingForOver();
    const expecting = this.held !== null || this.wordHold !== null || this.waitingForOver;
    if (expecting === this.expectingShortWord) return;
    this.expectingShortWord = expecting;
    this.deps.setExpectingShortWord(expecting);
  }

  private refreshWaitingForOver(): void {
    const waiting = this.deps.getMode() === "over" && this.waiting.length > 0;
    if (waiting === this.waitingForOver) return;
    this.waitingForOver = waiting;
    if (!waiting) {
      this.clearOverReminder();
      this.overReminded = false;
    }
    this.deps.setWaitingForOver?.(waiting);
  }
}
