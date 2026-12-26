import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MIN_WAKE_WINDOW_MS,
  VoiceMicFlow,
  WINDOW_CLOSE_GRACE_MS,
  type VoiceListenMode,
  type VoiceListenState,
} from "./mic-flow.js";

function setup(options: { mode?: VoiceListenMode; replyWindowMs?: number } = {}) {
  let mode: VoiceListenMode = options.mode ?? "wake";
  let replyWindowMs = options.replyWindowMs ?? 5000;
  const states: VoiceListenState[] = [];
  const closed = vi.fn();
  const flow = new VoiceMicFlow({
    getMode: () => mode,
    getReplyWindowMs: () => replyWindowMs,
    emit: (state) => states.push(state),
    onClosed: closed,
  });
  return {
    flow,
    states,
    closed,
    last: () => states.at(-1),
    setMode: (next: VoiceListenMode) => {
      mode = next;
    },
    setReplyWindowMs: (next: number) => {
      replyWindowMs = next;
    },
  };
}

/** The agent speaks its reply and stops. */
function agentSpeaks(flow: VoiceMicFlow): void {
  flow.setActivity({ playing: true, expectingInput: false });
  flow.setActivity({ playing: false, expectingInput: false });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("VoiceMicFlow", () => {
  test("without the app's opt-in the mic always listens and nothing is sent", () => {
    const { flow, states } = setup();
    flow.start(false);
    flow.messageSent();
    vi.advanceTimersByTime(60_000);
    expect(flow.acceptsAudio()).toBe(true);
    expect(states).toEqual([]);
  });

  test("always mode never sleeps, after a send or in silence", () => {
    const { flow, last } = setup({ mode: "always" });
    flow.start(true);
    expect(last()).toEqual({ state: "listening", mode: "always" });
    flow.messageSent();
    vi.advanceTimersByTime(60_000);
    expect(flow.acceptsAudio()).toBe(true);
    expect(last()).toEqual({ state: "listening", mode: "always" });
  });

  test("a sent message sleeps the mic; the agent's speech opens it; then a reply window", () => {
    const { flow, last, closed } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.ownerSpeechStarted();
    flow.ownerTurnEnded();
    flow.messageSent();
    expect(last()).toEqual({ state: "asleep", mode: "wake" });
    expect(flow.acceptsAudio()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);

    flow.setActivity({ playing: true, expectingInput: false });
    expect(last()).toEqual({ state: "listening", mode: "wake" });
    expect(flow.acceptsAudio()).toBe(true);

    flow.setActivity({ playing: false, expectingInput: false });
    expect(last()).toEqual({
      state: "reply_window",
      mode: "wake",
      windowMs: 5000,
      remainingMs: 5000,
    });
  });

  test("the window closes after its length plus the grace, then waits for a wake", () => {
    const { flow, last, closed } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.messageSent();
    agentSpeaks(flow);
    closed.mockClear();

    vi.advanceTimersByTime(5000);
    // Still open: speech that started at the last second is still being confirmed.
    expect(flow.acceptsAudio()).toBe(true);
    vi.advanceTimersByTime(WINDOW_CLOSE_GRACE_MS);
    expect(last()).toEqual({ state: "waiting_for_wake", mode: "wake" });
    expect(flow.acceptsAudio()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  test("speech that starts inside the window keeps the mic open past the window", () => {
    const { flow } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.messageSent();
    agentSpeaks(flow);
    vi.advanceTimersByTime(4900);
    flow.ownerSpeechStarted();
    vi.advanceTimersByTime(20_000);
    expect(flow.acceptsAudio()).toBe(true);
    // The utterance was not a send (noise, a "Paseo, ..." question): the owner gets a fresh window.
    flow.ownerTurnEnded();
    vi.advanceTimersByTime(MIN_WAKE_WINDOW_MS - 1);
    expect(flow.acceptsAudio()).toBe(true);
    vi.advanceTimersByTime(WINDOW_CLOSE_GRACE_MS + 1);
    expect(flow.acceptsAudio()).toBe(false);
  });

  test("a reply that started while asleep cannot be heard until something opens the mic", () => {
    const { flow } = setup();
    flow.start(true);
    flow.messageSent();
    // A chunk of the owner talking while the agent works is dropped; no turn can start.
    expect(flow.acceptsAudio()).toBe(false);
    expect(flow.wake()).toBe(true);
    expect(flow.acceptsAudio()).toBe(true);
  });

  test("a question read aloud while asleep opens the mic, and the window follows it", () => {
    const { flow, last } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.messageSent();
    agentSpeaks(flow);
    expect(last()?.state).toBe("reply_window");
  });

  test("an agent run that ends with no speech still opens the reply window", () => {
    const { flow, last } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.messageSent();
    flow.agentRunEnded();
    expect(last()).toMatchObject({ state: "reply_window", windowMs: 5000 });
  });

  test("a run end after the mic already opened changes nothing", () => {
    const { flow, states } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.messageSent();
    agentSpeaks(flow);
    const count = states.length;
    flow.agentRunEnded();
    expect(states).toHaveLength(count);
  });

  test("a held message or a waiting short word keeps the mic open with no countdown", () => {
    const { flow, last } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.setActivity({ playing: false, expectingInput: true });
    expect(last()).toEqual({ state: "listening", mode: "wake" });
    vi.advanceTimersByTime(60_000);
    expect(flow.acceptsAudio()).toBe(true);
  });

  test("the hold ends with the message sent: asleep, not a window", () => {
    const { flow, last } = setup();
    flow.start(true);
    flow.ownerSpeechStarted();
    flow.ownerTurnEnded();
    flow.setActivity({ playing: false, expectingInput: true });
    flow.messageSent();
    flow.setActivity({ playing: false, expectingInput: false });
    expect(last()).toEqual({ state: "asleep", mode: "wake" });
    expect(flow.acceptsAudio()).toBe(false);
  });

  test("a tap wakes a waiting mic for at least 8 s and says so only when it was closed", () => {
    const { flow, last } = setup({ replyWindowMs: 0 });
    flow.start(true);
    flow.messageSent();
    agentSpeaks(flow);
    vi.advanceTimersByTime(WINDOW_CLOSE_GRACE_MS);
    expect(last()?.state).toBe("waiting_for_wake");

    expect(flow.wake()).toBe(true);
    expect(last()).toMatchObject({ state: "reply_window", windowMs: MIN_WAKE_WINDOW_MS });
    // Already open: the window restarts, no second cue.
    vi.advanceTimersByTime(3000);
    expect(flow.wake()).toBe(false);
    expect(last()).toMatchObject({ remainingMs: MIN_WAKE_WINDOW_MS });
  });

  test("a wake does nothing in always mode", () => {
    const { flow } = setup({ mode: "always" });
    flow.start(true);
    expect(flow.wake()).toBe(false);
  });

  test("voice turning off stops the countdown; turning on again starts open", () => {
    const { flow, states, last } = setup({ replyWindowMs: 5000 });
    for (const reach of ["asleep", "reply_window", "waiting_for_wake"] as const) {
      flow.start(true);
      flow.messageSent();
      if (reach !== "asleep") agentSpeaks(flow);
      if (reach === "waiting_for_wake") vi.advanceTimersByTime(5000 + WINDOW_CLOSE_GRACE_MS);
      expect(last()?.state).toBe(reach);

      flow.stop();
      const count = states.length;
      vi.advanceTimersByTime(60_000);
      expect(states).toHaveLength(count);
      expect(flow.acceptsAudio()).toBe(true);
    }
    flow.start(true);
    expect(last()).toMatchObject({ state: "reply_window", windowMs: MIN_WAKE_WINDOW_MS });
  });

  test("switching to always in settings opens a sleeping mic at the next chunk", () => {
    const { flow, setMode, last } = setup();
    flow.start(true);
    flow.messageSent();
    expect(flow.acceptsAudio()).toBe(false);
    setMode("always");
    expect(flow.acceptsAudio()).toBe(true);
    expect(last()).toEqual({ state: "listening", mode: "always" });
  });

  test("the reply window length is read when the agent stops speaking", () => {
    const { flow, setReplyWindowMs, last } = setup({ replyWindowMs: 5000 });
    flow.start(true);
    flow.messageSent();
    setReplyWindowMs(15_000);
    agentSpeaks(flow);
    expect(last()).toMatchObject({ state: "reply_window", windowMs: 15_000 });
  });
});
