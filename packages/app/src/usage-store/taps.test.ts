import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageTapCount } from "@getpaseo/protocol/usage-store/schemas";
import {
  resolveTapForm,
  resolveTapPlatform,
  screenForPathname,
  TAP_SEND_DELAY_MS,
  TapRecorder,
} from "./taps";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 20, 9, 59, 50);

describe("TapRecorder", () => {
  let nowMs = START;
  let sent: UsageTapCount[][];
  let recorder: TapRecorder;

  beforeEach(() => {
    vi.useFakeTimers();
    nowMs = START;
    sent = [];
    recorder = new TapRecorder(() => nowMs);
    recorder.setDevice({ platform: "android", form: "phone" });
    recorder.setEnabled(true);
    recorder.setSender(async (taps) => {
      sent.push(taps);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends a few seconds of taps as one batch, counted per hour", () => {
    recorder.record("send");
    recorder.record("send");
    nowMs += 20_000;
    recorder.record("send");
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(TAP_SEND_DELAY_MS);
    const hour = START - (START % HOUR);
    expect(sent).toEqual([
      [
        { hourMs: hour, event: "send", platform: "android", form: "phone", count: 2 },
        { hourMs: hour + HOUR, event: "send", platform: "android", form: "phone", count: 1 },
      ],
    ]);
  });

  it("records nothing while off, and turning it off drops what was waiting", () => {
    recorder.record("attach");
    recorder.setEnabled(false);
    recorder.record("attach");
    vi.advanceTimersByTime(TAP_SEND_DELAY_MS);
    recorder.flush();
    expect(sent).toEqual([]);
  });

  it("keeps taps until a host takes them", () => {
    recorder.setSender(null);
    recorder.record("new_chat");
    vi.advanceTimersByTime(TAP_SEND_DELAY_MS);
    expect(sent).toEqual([]);
    recorder.setSender(async (taps) => {
      sent.push(taps);
    });
    vi.advanceTimersByTime(TAP_SEND_DELAY_MS);
    expect(sent.flat().map((tap) => tap.event)).toEqual(["new_chat"]);
  });

  it("a failed send loses only that batch", async () => {
    recorder.setSender(() => Promise.reject(new Error("offline")));
    recorder.record("send");
    recorder.flush();
    await Promise.resolve();
    recorder.setSender(async (taps) => {
      sent.push(taps);
    });
    recorder.record("stop_agent");
    recorder.flush();
    expect(sent.flat().map((tap) => tap.event)).toEqual(["stop_agent"]);
  });

  it("counts a screen once per opening and a chat once per different chat", () => {
    recorder.showScreen("screen_chat");
    recorder.showChat("host\u0000a");
    recorder.showScreen("screen_chat");
    recorder.showChat(null);
    recorder.showChat("host\u0000a");
    recorder.showChat("host\u0000b");
    recorder.showScreen("screen_settings");
    recorder.showScreen("screen_chat");
    recorder.showChat("host\u0000b");
    recorder.flush();
    const counts = Object.fromEntries(sent.flat().map((tap) => [tap.event, tap.count]));
    expect(counts).toEqual({ screen_chat: 2, chat_opened: 3, screen_settings: 1 });
  });

  it("counts the screen on show when recording is turned on", () => {
    recorder.showScreen("screen_needs_you");
    recorder.setEnabled(false);
    recorder.setEnabled(true);
    recorder.showScreen("screen_needs_you");
    recorder.flush();
    expect(sent.flat().map((tap) => [tap.event, tap.count])).toEqual([["screen_needs_you", 1]]);
  });
});

describe("screenForPathname", () => {
  it("names each screen and leaves out ids", () => {
    expect(screenForPathname("/h/srv_1/workspace/w1")).toBe("screen_chat");
    expect(screenForPathname("/h/srv_1/agent/a1")).toBe("screen_chat");
    expect(screenForPathname("/h/srv_1/settings/hosts")).toBe("screen_settings");
    expect(screenForPathname("/settings/general")).toBe("screen_settings");
    expect(screenForPathname("/h/srv_1/plugin/x/y")).toBe("screen_plugin");
    expect(screenForPathname("/needs-you")).toBe("screen_needs_you");
    expect(screenForPathname("/agent-usage")).toBe("screen_agent_usage");
    expect(screenForPathname("/saved/file")).toBe("screen_saved");
  });

  it("gives no screen for routes that only redirect or that it does not know", () => {
    expect(screenForPathname("/")).toBeNull();
    expect(screenForPathname("/h/srv_1")).toBeNull();
    expect(screenForPathname("/constructor")).toBeNull();
  });
});

describe("device kind", () => {
  it("native goes by the screen, the web by the window and the pointer", () => {
    const base = { screenShortSide: 0, compactWindow: false, finePointer: false };
    expect(resolveTapForm({ ...base, native: true, screenShortSide: 411 })).toBe("phone");
    expect(resolveTapForm({ ...base, native: true, screenShortSide: 820 })).toBe("tablet");
    expect(resolveTapForm({ ...base, native: false, compactWindow: true })).toBe("phone");
    expect(resolveTapForm({ ...base, native: false })).toBe("tablet");
    expect(resolveTapForm({ ...base, native: false, finePointer: true })).toBe("wide");
  });

  it("names Electron desktop apart from the browser", () => {
    expect(resolveTapPlatform("ios", false)).toBe("ios");
    expect(resolveTapPlatform("web", true)).toBe("desktop");
    expect(resolveTapPlatform("web", false)).toBe("web");
  });
});
