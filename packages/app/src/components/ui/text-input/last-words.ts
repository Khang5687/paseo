import { AppState, Platform } from "react-native";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

/** For a keyboard that never says it closes. */
const CLOSE_LIMIT_MS = 300;
/**
 * Android's keyboard has its last letter in by then. While it still takes keys, what reaches the
 * phone within this time belongs to the message, and later letters to the next: a finger needs
 * longer from Send back to a key.
 */
const LAST_LETTER_MS = 200;
/** For an input that never says its focus is gone. */
const FOCUS_LIMIT_MS = 100;

const isAndroid = () => Platform.OS === "android";

/**
 * Listens to an input whose text is on its way, until the keyboard has handed over its last word.
 *
 * A keyboard is another program: a tap on Send can overtake the letter before it, and an input
 * that loses its focus hears nothing more. So the input keeps its focus while the keyboard is asked
 * to close. Up to Android 15 the keyboard takes its keys and that request in the order they came,
 * so once it closes, every letter from before the tap is in, and none from after it. Android 16
 * starts to close it without asking it: that sign alone is too early there, and the keyboard takes
 * keys while it slides away. So `LAST_LETTER_MS` counts too. Some phones close it that way and still
 * say Android 15.
 *
 * iOS settles its last word while the input lets go of its focus, so there it lets go at once.
 */
export class LastWords {
  readonly heard: Promise<string>;
  /** Another input has taken this one's place on screen. */
  isLeftBehind = false;
  private closesKeyboard = false;
  private isLettingGo = false;
  private isOver = false;
  private resolve: (text: string) => void = () => {};
  private timer: ReturnType<typeof setTimeout>;
  private readonly startedAt = performance.now();
  private readonly subscriptions: { remove(): void }[] = [];

  constructor(
    private text: string,
    /** When his finger was on Send. Only Android has it on the clock of a change's time. */
    private readonly pressedAt: number,
    private readonly input: { blur(): void; giveFocusToNext(): void; onOver(): void },
  ) {
    this.heard = new Promise((resolve) => {
      this.resolve = resolve;
    });
    this.timer = setTimeout(this.letGo, isAndroid() ? LAST_LETTER_MS : 0);
    // Timers stand still while Android has the app in the background.
    this.subscriptions.push(AppState.addEventListener("change", this.end));
  }

  /** `reportedAt` is when the phone got this change. Returns what he has of his next message. */
  hear(text: string, reportedAt: number): string {
    const stillTakesKeys = isAndroid() && (!this.closesKeyboard || Number(Platform.Version) >= 35);
    const isOfNext =
      stillTakesKeys && this.isLeftBehind && reportedAt - this.pressedAt > LAST_LETTER_MS;
    // A tone put on the last word late is no new letter.
    if (isOfNext && text.startsWith(this.text)) return text.slice(this.text.length);
    this.text = text;
    return "";
  }

  closeKeyboard(): void {
    if (this.closesKeyboard) return;
    this.closesKeyboard = true;
    if (!isAndroid()) {
      this.letGo();
      return;
    }
    if (!KeyboardController.isVisible()) return;
    const handleClosing = () => {
      if (this.isLettingGo) return;
      this.setTimer(this.letGo, this.startedAt + LAST_LETTER_MS - performance.now());
    };
    this.subscriptions.push(KeyboardEvents.addListener("keyboardWillHide", handleClosing));
    this.setTimer(this.letGo, CLOSE_LIMIT_MS);
    void KeyboardController.dismiss({ keepFocus: true });
  }

  /** The input's own report of the lost focus follows every change it reported before. */
  private readonly letGo = (): void => {
    if (this.isOver || this.isLettingGo) return;
    this.isLettingGo = true;
    if (!this.closesKeyboard && !this.isLeftBehind) {
      this.end();
      return;
    }
    this.setTimer(this.end, FOCUS_LIMIT_MS);
    if (this.closesKeyboard) this.input.blur();
    else this.input.giveFocusToNext();
  };

  readonly end = (): void => {
    if (this.isOver) return;
    this.isOver = true;
    clearTimeout(this.timer);
    for (const subscription of this.subscriptions) subscription.remove();
    this.resolve(this.text);
    this.input.onOver();
  };

  private setTimer(run: () => void, ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(run, ms);
  }
}
