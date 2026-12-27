import { AppState, Platform } from "react-native";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

/** For a keyboard that never says it closes. */
const CLOSE_LIMIT_MS = 300;
/**
 * A keyboard that stays open, or floats, gives no sign that its last letter is in. Letters that
 * reach the phone within this time belong to the message, later ones to the next: a finger needs
 * longer from Send back to a key.
 */
const NO_SIGN_MS = 150;
/** For an input that never says its focus is gone. */
const FOCUS_LIMIT_MS = 100;

/**
 * Listens to an input whose text is on its way, until the keyboard has handed over its last word.
 *
 * A keyboard is another program: a tap on Send can overtake the letter before it, and an input
 * that loses its focus hears nothing more. So the input keeps its focus while the keyboard is asked
 * to close. The keyboard takes its keys and that request in the order they came, so once it
 * closes, every letter from before the tap is in, and none from after it.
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
  private readonly subscriptions: { remove(): void }[] = [];

  constructor(
    private text: string,
    /** When his finger was on Send, on the clock of `performance.now()`. */
    private readonly pressedAt: number,
    private readonly input: { blur(): void; giveFocusToNext(): void; onOver(): void },
  ) {
    this.heard = new Promise((resolve) => {
      this.resolve = resolve;
    });
    this.timer = setTimeout(this.letGo, NO_SIGN_MS);
    // Timers stand still while Android has the app in the background.
    this.subscriptions.push(AppState.addEventListener("change", this.end));
  }

  /** `reportedAt` is when the phone got this change. Returns what he has of his next message. */
  hear(text: string, reportedAt: number): string {
    const isOfNext = !this.closesKeyboard && reportedAt - this.pressedAt > NO_SIGN_MS;
    // A tone put on the last word late is no new letter.
    if (isOfNext && text.startsWith(this.text)) return text.slice(this.text.length);
    this.text = text;
    return "";
  }

  closeKeyboard(): void {
    if (this.closesKeyboard) return;
    this.closesKeyboard = true;
    // iOS settles its word while the input lets go of its focus.
    if (Platform.OS !== "android") {
      this.letGo();
      return;
    }
    if (!KeyboardController.isVisible()) return;
    this.subscriptions.push(KeyboardEvents.addListener("keyboardWillHide", this.letGo));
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
