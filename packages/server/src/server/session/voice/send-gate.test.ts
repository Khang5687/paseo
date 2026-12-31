import {
  array,
  assert as assertProperty,
  asyncProperty,
  constant,
  constantFrom,
  nat,
  oneof,
  record,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  CANCELLED_SPEECH,
  NOTHING_TO_CANCEL_SPEECH,
  OVER_REMINDER_MS,
  VOICE_SEND_HOLD_MS,
  VoiceSendGate,
  WORD_HOLD_MS,
} from "./send-gate.js";
import type { VoiceSendMode } from "./send-words.js";

function createGate(
  initialMode: VoiceSendMode = "auto",
  options: { smartEnd?: boolean; draftFails?: boolean } = {},
) {
  let mode = initialMode;
  const smartEnd = options.smartEnd ?? false;
  const sent: string[] = [];
  const spoken: string[] = [];
  const shortWord: boolean[] = [];
  const traces: string[] = [];
  const traceLines: { event: string; fields?: Record<string, unknown> }[] = [];
  const drafts: string[] = [];
  const waitingForOver: boolean[] = [];
  let reminders = 0;
  let cues = 0;
  const gate = new VoiceSendGate({
    getMode: () => mode,
    isSmartEnd: () => smartEnd,
    send: async (text) => {
      sent.push(text);
    },
    playSendCue: () => {
      cues += 1;
    },
    speak: (text) => spoken.push(text),
    setExpectingShortWord: (expecting) => shortWord.push(expecting),
    onSendError: (error) => {
      throw error;
    },
    saveDraft: async (text) => {
      if (options.draftFails) throw new Error("This host does not sync drafts.");
      drafts.push(text);
    },
    setWaitingForOver: (waiting) => waitingForOver.push(waiting),
    remindOver: () => {
      reminders += 1;
    },
    trace: (event, fields) => {
      traces.push(event);
      traceLines.push({ event, fields });
    },
  });
  return {
    traces,
    traceLines,
    gate,
    sent,
    spoken,
    shortWord,
    drafts,
    waitingForOver,
    reminders: () => reminders,
    cues: () => cues,
    setMode: (next: VoiceSendMode) => {
      mode = next;
    },
  };
}

/** What the voice session does with one transcript. */
async function say(gate: VoiceSendGate, transcript: string): Promise<void> {
  gate.handleSpeechStarted();
  if (await gate.settleHeldMessage(transcript)) return;
  await gate.handleUtterance(transcript);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("rule: hands-free, words I add before a message goes are sent with it, and nothing I say is lost or sent twice", async () => {
  const talk = array(
    record({
      // From the last text to the start of this speech, around the hold as well as far from it.
      quietMs: oneof(
        nat({ max: 5000 }),
        constantFrom(0, VOICE_SEND_HOLD_MS - 1, VOICE_SEND_HOLD_MS, VOICE_SEND_HOLD_MS + 1),
      ),
      // Speech to text can come long after the hold would have ended.
      textMs: nat({ max: 5000 }),
      words: oneof(
        { weight: 3, arbitrary: constantFrom("Open fedex.", "and the logs", "yes", "thêm ảnh") },
        { weight: 1, arbitrary: constant("") },
      ),
    }),
    { minLength: 1, maxLength: 6 },
  );
  await assertProperty(
    asyncProperty(talk, async (parts) => {
      const { gate, sent } = createGate();
      const messages: string[][] = [];
      let now = 0;
      let goesAt = 0;
      for (const { quietMs, textMs, words } of parts) {
        await vi.advanceTimersByTimeAsync(quietMs);
        now += quietMs;
        const held = now < goesAt;
        gate.handleSpeechStarted();
        await vi.advanceTimersByTimeAsync(textMs);
        now += textMs;
        if (!(await gate.settleHeldMessage(words))) await gate.handleUtterance(words);
        // Noise adds no words and no wait.
        if (words === "") continue;
        if (held) messages.at(-1)?.push(words);
        else messages.push([words]);
        goesAt = now + VOICE_SEND_HOLD_MS;
      }
      await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
      expect(sent).toEqual(messages.map((said) => said.join(" ")));
    }),
  );
});

describe("auto mode", () => {
  test("a finished utterance beeps, waits out the hold, then goes to the agent", async () => {
    const { gate, sent, cues } = createGate();
    await say(gate, "Fix the login bug.");
    expect(cues()).toBe(1);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["Fix the login bug."]);
  });

  test("'cancel' in the hold drops the message and says so", async () => {
    const { gate, sent, spoken } = createGate();
    await say(gate, "Delete the staging database.");
    await vi.advanceTimersByTimeAsync(800);
    await say(gate, "Cancel.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
  });

  test("'cancel' still counts when STT finishes after the hold window", async () => {
    const { gate, sent, spoken } = createGate();
    await say(gate, "Deploy to production.");
    await vi.advanceTimersByTimeAsync(1500);
    gate.handleSpeechStarted();
    // Transcription of the speech that started inside the window lands late.
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([]);
    expect(await gate.settleHeldMessage("cancel")).toBe(true);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
  });

  test("noise in the hold does not cancel: the message goes once the window is over", async () => {
    const { gate, sent } = createGate();
    await say(gate, "Run the tests.");
    gate.handleSpeechStarted();
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS + 500);
    expect(sent).toEqual([]);
    expect(await gate.settleHeldMessage("")).toBe(true);
    expect(sent).toEqual(["Run the tests."]);
  });

  test("noise early in the hold leaves the timer to send the message", async () => {
    const { gate, sent } = createGate();
    await say(gate, "Run the tests.");
    gate.handleSpeechStarted();
    expect(await gate.settleHeldMessage("")).toBe(true);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Run the tests."]);
  });

  test("talk in the hold joins the held message and the hold starts over", async () => {
    const { gate, sent, cues } = createGate();
    await say(gate, "Fix the bug.");
    await vi.advanceTimersByTimeAsync(500);
    await say(gate, "And add a test.");
    expect(sent).toEqual([]);
    expect(cues()).toBe(2);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["Fix the bug. And add a test."]);
  });

  test("talk whose transcript lands after the hold window still joins", async () => {
    const { gate, sent } = createGate();
    await say(gate, "I think we should");
    await vi.advanceTimersByTimeAsync(1500);
    gate.handleSpeechStarted();
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent).toEqual([]);
    expect(await gate.settleHeldMessage("move the button to the top.")).toBe(true);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["I think we should move the button to the top."]);
  });

  test("'cancel' after joined talk drops the whole message", async () => {
    const { gate, sent, spoken } = createGate();
    await say(gate, "Delete the branch.");
    await say(gate, "And the tag.");
    await say(gate, "Cancel.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
  });

  test("a voice command in the hold sends the held message first", async () => {
    const { gate, sent } = createGate();
    await say(gate, "Fix the bug.");
    gate.handleSpeechStarted();
    expect(await gate.settleHeldMessage("go to fitup", { command: true })).toBe(false);
    expect(sent).toEqual(["Fix the bug."]);
  });

  test("a sentence that only contains 'cancel' is sent as text", async () => {
    const { gate, sent } = createGate();
    await say(gate, "Cancel the build and restart it.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Cancel the build and restart it."]);
  });

  test("'cancel' with nothing pending is not sent to the agent", async () => {
    const { gate, sent, spoken } = createGate();
    await say(gate, "cancel");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([NOTHING_TO_CANCEL_SPEECH]);
  });

  test("a closing 'over' sends at once: no beep, no hold, and the word is not sent", async () => {
    const { gate, sent, cues, traces } = createGate();
    await say(gate, "Fix the login bug, over.");
    expect(sent).toEqual(["Fix the login bug"]);
    expect(cues()).toBe(0);
    expect(traces).toEqual(["gate.over_send"]);
  });

  test("a lone 'over' in the hold sends the held message now", async () => {
    const { gate, sent, cues } = createGate();
    await say(gate, "Fix the login bug.");
    await vi.advanceTimersByTimeAsync(500);
    await say(gate, "Over.");
    expect(sent).toEqual(["Fix the login bug."]);
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(sent).toEqual(["Fix the login bug."]);
  });

  test("a lone 'over' with nothing said sends nothing", async () => {
    const { gate, sent, cues } = createGate();
    await say(gate, "Over.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual([]);
    expect(cues()).toBe(0);
  });

  test("'over' inside a sentence is plain text and the pause still sends", async () => {
    const { gate, sent, cues } = createGate();
    await say(gate, "Move it over there.");
    expect(cues()).toBe(1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Move it over there."]);
  });
});

describe("over mode", () => {
  test("utterances collect until one ends with 'over'; the word is not sent", async () => {
    const { gate, sent, cues } = createGate("over");
    await say(gate, "Fix the login bug.");
    await say(gate, "Then go over the tests.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 3);
    expect(sent).toEqual([]);
    expect(cues()).toBe(0);

    await say(gate, "And push it, over.");
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Fix the login bug. Then go over the tests. And push it"]);
  });

  test("a lone 'over' after a pause sends what was said before", async () => {
    const { gate, sent } = createGate("over");
    await say(gate, "Rename the file.");
    await say(gate, "Over.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Rename the file."]);
  });

  test("'over' with nothing said sends nothing", async () => {
    const { gate, sent, cues } = createGate("over");
    await say(gate, "Over.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual([]);
    expect(cues()).toBe(0);
  });

  test("false positives never send", async () => {
    const { gate, sent, cues } = createGate("over");
    for (const words of [
      "Let's go over the plan.",
      "Overall it looks fine.",
      "I have a hangover.",
      "Over. Then fix the tests.",
    ]) {
      await say(gate, words);
    }
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(sent).toEqual([]);
    expect(cues()).toBe(0);
  });

  test("'cancel' before 'over' clears what was said", async () => {
    const { gate, sent, spoken } = createGate("over");
    await say(gate, "Delete everything.");
    await say(gate, "cancel");
    await say(gate, "Keep the backups, over.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
    expect(sent).toEqual(["Keep the backups"]);
  });

  test("'cancel' after 'over' drops the message in its hold", async () => {
    const { gate, sent, spoken } = createGate("over");
    await say(gate, "Force push to main, over.");
    await say(gate, "Cancel that.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
  });

  test("new words after 'over' send the held message and start the next one", async () => {
    const { gate, sent } = createGate("over");
    await say(gate, "Fix the bug, over.");
    await say(gate, "Then the docs.");
    expect(sent).toEqual(["Fix the bug"]);
  });

  test("expects short words while text waits for 'over' and while a message is held", async () => {
    const { gate, shortWord } = createGate("over");
    await say(gate, "Fix the bug.");
    expect(shortWord).toEqual([true]);
    await say(gate, "over");
    expect(shortWord).toEqual([true]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(shortWord).toEqual([true, false]);
  });

  test("switching to auto mid-message sends the waiting text with the next utterance", async () => {
    const { gate, sent, setMode } = createGate("over");
    await say(gate, "Fix the bug.");
    setMode("auto");
    await say(gate, "Then run the tests.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Fix the bug. Then run the tests."]);
  });
});

describe("voice turning off", () => {
  test("a held message goes at once", async () => {
    const auto = createGate();
    await say(auto.gate, "Fix the bug.");
    await auto.gate.flush();
    expect(auto.sent).toEqual(["Fix the bug."]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(auto.sent).toEqual(["Fix the bug."]);
    expect(auto.drafts).toEqual([]);
  });

  test("text still waiting for 'over' goes to the message box as a draft, not to the agent", async () => {
    const over = createGate("over");
    await say(over.gate, "Reboot the Omen.");
    await say(over.gate, "Then check the GPU.");
    await over.gate.flush();
    expect(over.sent).toEqual([]);
    expect(over.drafts).toEqual(["Reboot the Omen. Then check the GPU."]);
    expect(over.traceLines).toContainEqual({
      event: "gate.draft",
      fields: { parts: 2, chars: 36 },
    });
    expect(over.waitingForOver.at(-1)).toBe(false);
  });

  test("a draft that cannot be saved stays in the trace as lost words", async () => {
    const over = createGate("over", { draftFails: true });
    await say(over.gate, "Half a thought");
    await over.gate.flush();
    expect(over.sent).toEqual([]);
    expect(over.traceLines).toContainEqual({
      event: "turn.lost",
      fields: { reason: "hung up before over", text: "Half a thought" },
    });
  });

  test("'stop listening' still drops waiting text: no draft", async () => {
    const over = createGate("over");
    await say(over.gate, "Delete the staging database.");
    over.gate.discard();
    await over.gate.flush();
    expect(over.sent).toEqual([]);
    expect(over.drafts).toEqual([]);
  });
});

describe("waiting for 'over'", () => {
  test("the app is told while words wait, and told again once they are sent", async () => {
    const { gate, waitingForOver } = createGate("over");
    await say(gate, "Fix the bug.");
    await say(gate, "And the docs.");
    expect(waitingForOver).toEqual([true]);
    await say(gate, "Over.");
    expect(waitingForOver).toEqual([true, false]);
  });

  test("after 8 quiet seconds the reminder plays once per message", async () => {
    const { gate, reminders, traces } = createGate("over");
    await say(gate, "Fix the bug.");
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS - 1);
    expect(reminders()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reminders()).toBe(1);
    expect(traces).toContain("gate.over_reminder");

    await say(gate, "And the docs.");
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS * 3);
    expect(reminders()).toBe(1);

    await say(gate, "Over.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    await say(gate, "Next message.");
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS);
    expect(reminders()).toBe(2);
  });

  test("speech holds the reminder; the quiet counts again from the end of the turn", async () => {
    const { gate, reminders } = createGate("over");
    await say(gate, "Fix the bug.");
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS - 1000);
    gate.handleSpeechStarted();
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS * 2);
    expect(reminders()).toBe(0);
    // A turn that came back without words still ends the speech.
    gate.handleTurnEnded();
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS - 1);
    expect(reminders()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reminders()).toBe(1);
  });

  test("'cancel' and voice off stop the reminder", async () => {
    const cancelled = createGate("over");
    await say(cancelled.gate, "Fix the bug.");
    await say(cancelled.gate, "Cancel.");
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS * 2);
    expect(cancelled.reminders()).toBe(0);

    const off = createGate("over");
    await say(off.gate, "Fix the bug.");
    await off.gate.flush();
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS * 2);
    expect(off.reminders()).toBe(0);
  });

  test("auto mode never waits for 'over'", async () => {
    const { gate, reminders, waitingForOver } = createGate("auto", { smartEnd: true });
    await say(gate, "Run the tests and");
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS * 2);
    expect(reminders()).toBe(0);
    expect(waitingForOver).toEqual([]);
  });
});

describe("smart end-of-talk (auto mode)", () => {
  const smart = () => createGate("auto", { smartEnd: true });

  test("a finished sentence goes the same way as without smart end", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Fix the login bug.");
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Fix the login bug."]);
  });

  test("a message ending on 'and' waits silently, then goes through the beep and hold", async () => {
    const { gate, sent, cues, shortWord } = smart();
    await say(gate, "Run the tests and");
    expect(cues()).toBe(0);
    expect(shortWord).toEqual([true]);
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS - 1);
    expect(cues()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(cues()).toBe(1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Run the tests and"]);
  });

  test("words that come in the hold join the message", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Run the tests and");
    await vi.advanceTimersByTimeAsync(2000);
    await say(gate, "tell me which ones fail.");
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Run the tests and tell me which ones fail."]);
  });

  test("a second unfinished piece keeps listening and joins both", async () => {
    const { gate, sent } = smart();
    await say(gate, "Take the number");
    await vi.advanceTimersByTimeAsync(1000);
    await say(gate, "forty two and");
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS + VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Take the number forty two and"]);
  });

  test("speech in flight when the hold ends is waited for, not cut off", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Fix it because");
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS - 500);
    gate.handleSpeechStarted();
    await vi.advanceTimersByTimeAsync(1500);
    expect(cues()).toBe(0);
    await gate.handleUtterance("the login is broken.");
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Fix it because the login is broken."]);
  });

  test("noise after the hold ran out lets the held words go", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Fix it and");
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS - 500);
    gate.handleSpeechStarted();
    await vi.advanceTimersByTimeAsync(1000);
    expect(cues()).toBe(0);
    expect(await gate.settleHeldMessage("")).toBe(true);
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Fix it and"]);
  });

  test("'over' sends at once and is not part of the message", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Fix the login bug, over.");
    expect(cues()).toBe(0);
    expect(sent).toEqual(["Fix the login bug"]);
  });

  test("'over' after an unfinished message ends the wait and sends what was said", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Fix the login and");
    expect(cues()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    await say(gate, "over");
    expect(cues()).toBe(0);
    expect(sent).toEqual(["Fix the login and"]);
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS + VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Fix the login and"]);
  });

  test("'go over the plan' is plain text", async () => {
    const { gate, sent } = smart();
    await say(gate, "Let's go over the plan.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Let's go over the plan."]);
  });

  test("'cancel' while words wait drops them", async () => {
    const { gate, sent, spoken, cues } = smart();
    await say(gate, "Delete the database and");
    await say(gate, "Cancel.");
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS + VOICE_SEND_HOLD_MS);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
    expect(cues()).toBe(0);
    expect(sent).toEqual([]);
  });

  test("'cancel' in the hold after the beep still works", async () => {
    const { gate, sent, spoken } = smart();
    await say(gate, "Deploy to production.");
    await vi.advanceTimersByTimeAsync(800);
    await say(gate, "Cancel.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(sent).toEqual([]);
    expect(spoken).toEqual([CANCELLED_SPEECH]);
  });

  test("turning voice off drops words that never got their beep", async () => {
    const { gate, sent, cues, shortWord } = smart();
    await say(gate, "Fix it and");
    await gate.flush();
    await vi.advanceTimersByTimeAsync(WORD_HOLD_MS + VOICE_SEND_HOLD_MS);
    expect(sent).toEqual([]);
    expect(cues()).toBe(0);
    expect(shortWord).toEqual([true, false]);
  });

  test("a spoken wait word holds even with a full stop", async () => {
    const { gate, sent, cues } = smart();
    await say(gate, "Wait.");
    expect(cues()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    await say(gate, "Use the staging database instead.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Wait. Use the staging database instead."]);
  });

  test("without smart end an ending 'and' goes like any message", async () => {
    const { gate, sent, cues } = createGate("auto");
    await say(gate, "Run the tests and");
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Run the tests and"]);
  });

  test("over mode ignores smart end", async () => {
    const { gate, sent, cues } = createGate("over", { smartEnd: true });
    await say(gate, "Run the tests and");
    expect(cues()).toBe(0);
    await say(gate, "tell me which fail, over.");
    expect(cues()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(sent).toEqual(["Run the tests and tell me which fail"]);
  });
});
