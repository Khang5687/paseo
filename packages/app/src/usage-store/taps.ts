import type {
  UsageTapCount,
  UsageTapEvent,
  UsageTapForm,
  UsageTapPlatform,
  UsageTapScreen,
} from "@getpaseo/protocol/usage-store/schemas";

const HOUR_MS = 3_600_000;
/** How long taps gather before one message carries them all. */
export const TAP_SEND_DELAY_MS = 5_000;
/** The wire's list limit. A host that never takes taps keeps at most this many counts here. */
const MAX_COUNTS = 500;

/** Sends one batch to the host whose usage store the Agent usage page reads. */
export type TapSender = (taps: UsageTapCount[]) => Promise<unknown>;

export interface TapDevice {
  platform: UsageTapPlatform;
  form: UsageTapForm;
}

/**
 * The owner's taps as counts per hour, name and kind of device, collected on this device and sent
 * in batches (docs/usage-page.md). Only fixed names from the protocol list go in; nothing about
 * which chat, workspace or file.
 */
export class TapRecorder {
  private readonly counts = new Map<string, UsageTapCount>();
  private enabled = false;
  private device: TapDevice = { platform: "web", form: "wide" };
  private sender: TapSender | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private screen: UsageTapScreen | null = null;
  private chat: string | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Off clears what was waiting; nothing is recorded until it is on again. The screen and chat on
   * show when recording starts count as opened then.
   */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.screen = null;
    this.chat = null;
    if (enabled) return;
    this.counts.clear();
    this.cancelTimer();
  }

  setDevice(device: TapDevice): void {
    this.device = device;
  }

  /** Null while no host takes taps; taps wait (up to the cap) until one does. */
  setSender(sender: TapSender | null): void {
    this.sender = sender;
    if (sender && this.counts.size > 0) this.schedule();
  }

  record(event: UsageTapEvent): void {
    if (!this.enabled) return;
    const nowMs = this.now();
    const hourMs = nowMs - (nowMs % HOUR_MS);
    const { platform, form } = this.device;
    const key = `${hourMs}|${event}|${platform}|${form}`;
    const entry = this.counts.get(key);
    if (entry) entry.count += 1;
    else if (this.counts.size < MAX_COUNTS) {
      this.counts.set(key, { hourMs, event, platform, form, count: 1 });
    }
    this.schedule();
  }

  /** The screen on show now; counts once each time a different screen opens. */
  showScreen(screen: UsageTapScreen | null): void {
    if (screen === this.screen) return;
    this.screen = screen;
    // Coming back to the chat screen from elsewhere opens a chat again.
    if (screen !== "screen_chat") this.chat = null;
    if (screen) this.record(screen);
  }

  /**
   * The chat on show now, as a key only this device sees. Counts once each time a different chat
   * comes up; a moment with no chat between two shows of the same one does not count.
   */
  showChat(chatKey: string | null): void {
    if (chatKey === null || chatKey === this.chat) return;
    this.chat = chatKey;
    this.record("chat_opened");
  }

  /** Sends what is waiting now, as when the app goes to the background. */
  flush(): void {
    this.cancelTimer();
    if (!this.sender || this.counts.size === 0) return;
    const batch = [...this.counts.values()];
    this.counts.clear();
    // A batch that does not arrive is lost; taps are not worth a retry queue.
    void this.sender(batch).catch(() => undefined);
  }

  private schedule(): void {
    if (this.timer || !this.sender) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, TAP_SEND_DELAY_MS);
  }

  private cancelTimer(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

export const tapRecorder = new TapRecorder();

/** Counts one press of a button on the protocol's list. */
export function recordTap(event: UsageTapEvent): void {
  tapRecorder.record(event);
}

const SCREENS_BY_SEGMENT = new Map<string, UsageTapScreen>([
  ["workspace", "screen_chat"],
  ["agent", "screen_chat"],
  ["new", "screen_new_chat"],
  ["needs-you", "screen_needs_you"],
  ["board", "screen_board"],
  ["sessions", "screen_sessions"],
  ["settings", "screen_settings"],
  ["notes", "screen_notes"],
  ["schedules", "screen_schedules"],
  ["open-project", "screen_open_project"],
  ["saved", "screen_saved"],
  ["spend", "screen_spend"],
  ["agent-usage", "screen_agent_usage"],
  ["plugin", "screen_plugin"],
  ["welcome", "screen_welcome"],
]);

/** The screen a route shows, or null for routes that only redirect (`/`, `/h/<host>`). */
export function screenForPathname(pathname: string): UsageTapScreen | null {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  const first = segments[0] === "h" ? segments[2] : segments[0];
  return first === undefined ? null : (SCREENS_BY_SEGMENT.get(first) ?? null);
}

/**
 * Phone, tablet or wide. A native device is a tablet when its screen's short side is 600 points
 * or more, whatever the window; on the web a phone-width window is a phone, and a wider one is a
 * tablet when touch drives it (iPad Safari) and wide when a mouse does.
 */
export function resolveTapForm(input: {
  native: boolean;
  screenShortSide: number;
  compactWindow: boolean;
  finePointer: boolean;
}): UsageTapForm {
  if (input.native) return input.screenShortSide >= 600 ? "tablet" : "phone";
  if (input.compactWindow) return "phone";
  return input.finePointer ? "wide" : "tablet";
}

export function resolveTapPlatform(os: string, electron: boolean): UsageTapPlatform {
  if (os === "ios" || os === "android") return os;
  return electron ? "desktop" : "web";
}
