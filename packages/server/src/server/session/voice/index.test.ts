import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SessionOutboundMessage } from "../../messages.js";
import { SessionDelivery, type OwnedOperation } from "../owned-subscriptions/index.js";
import {
  FIND_CHATS_TIMEOUT_MS,
  FindChatsRequests,
  MediaPickRequests,
  VoiceSessions,
  isVoiceOutput,
} from "./index.js";
import { MEDIA_PICK_TIMEOUT_MS } from "./voice-attach-media.js";
import type { StreamingTranscriptionSession } from "../../speech/speech-provider.js";

class FakeStream extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate = 16000;
  async connect() {}
  appendPcm16() {}
  commit() {}
  clear() {}
  close() {}
}

function createVoiceSessions(
  delivery: SessionDelivery,
  stt: StreamingTranscriptionSession,
  demandChanged: (hasDemand: boolean) => void = () => {},
): VoiceSessions {
  const voice = new VoiceSessions(
    {
      sessionId: "voice-test",
      logger: pino({ level: "silent" }),
      host: {
        emit() {},
        async loadAgent() {
          throw new Error("Unexpected agent load");
        },
        async reloadAgentSession() {
          throw new Error("Unexpected agent reload");
        },
        async rewriteClosedAgentConfig() {
          throw new Error("Unexpected agent config rewrite");
        },
        async sendSpokenInput() {
          throw new Error("Unexpected spoken input");
        },
        async interruptAgentIfRunning() {},
        hasActiveAgentRun: () => false,
        async waitForAgentIdle() {},
      },
      stt: null,
      tts: null,
      dictation: { stt: { id: "local", createSession: () => stt } },
    },
    delivery,
    () => demandChanged(voice.hasDemand),
  );
  return voice;
}

test("a failed speech close reports the failure without retaining observation demand", async () => {
  class BrokenCloseStream extends FakeStream {
    override close() {
      throw new Error("Speech worker close failed");
    }
  }
  const source = {};
  const delivery = new SessionDelivery(() => {});
  delivery.attach(source, true);
  const demands: boolean[] = [];
  const voice = createVoiceSessions(delivery, new BrokenCloseStream(), (hasDemand) =>
    demands.push(hasDemand),
  );
  const request = {
    type: "dictation_stream_start" as const,
    dictationId: "recording",
    format: "audio/pcm;rate=16000;bits=16",
  };
  await delivery.request(source, request, () => voice.handleMessage(request));
  expect(voice.hasDemand).toBe(true);
  await expect(delivery.detach(source)).rejects.toThrow();
  expect(voice.hasDemand).toBe(false);
  expect(demands.at(-1)).toBe(false);
});

test("closing voice source replies with retryable dictation_stream_error instead of dropping dictation stream messages", async () => {
  const sent: Array<{ source: object; message: SessionOutboundMessage; permitted: boolean }> = [];
  let activeOwner: OwnedOperation | null = null;
  let capturedDuringStart = 0;
  let released = false;
  class CapturingDelivery extends SessionDelivery {
    override operation(
      accepts: (message: SessionOutboundMessage) => boolean,
      stop: () => void | Promise<void>,
    ): OwnedOperation {
      const owner = super.operation(accepts, stop);
      if (!activeOwner) {
        activeOwner = owner;
      }
      if (!released) {
        capturedDuringStart += 1;
      }
      return owner;
    }
  }

  const delivery = new CapturingDelivery((source, message) => {
    sent.push({ source, message, permitted: delivery.permits(source, message) });
  });
  const requester = {};
  const bystander = {};
  delivery.attach(requester, true);
  delivery.attach(bystander, true);

  const voice = createVoiceSessions(delivery, new FakeStream());

  const startMsg = {
    type: "dictation_stream_start" as const,
    dictationId: "d-start",
    format: "audio/pcm;rate=16000;bits=16",
  };
  const chunkMsg = {
    type: "dictation_stream_chunk" as const,
    dictationId: "d-chunk",
    seq: 0,
    audio: "",
    format: "audio/pcm;rate=16000;bits=16",
  };
  const finishMsg = {
    type: "dictation_stream_finish" as const,
    dictationId: "d-finish",
    finalSeq: 0,
  };
  const cancelMsg = {
    type: "dictation_stream_cancel" as const,
    dictationId: "d-cancel",
  };

  // Queue messages while the source is open, then begin closing its active voice owner
  // before the dispatched microtasks execute (while the socket itself remains attached).
  const pending = Promise.all([
    delivery.request(requester, startMsg, () => voice.handleMessage(startMsg)),
    delivery.request(requester, chunkMsg, () => voice.handleMessage(chunkMsg)),
    delivery.request(requester, finishMsg, () => voice.handleMessage(finishMsg)),
    delivery.request(requester, cancelMsg, () => voice.handleMessage(cancelMsg)),
  ]);
  expect(capturedDuringStart).toBe(1);
  expect(activeOwner).not.toBeNull();
  released = true;
  const releasing = activeOwner!.release();
  await Promise.all([pending, releasing]);

  const errors = sent.filter((entry) => entry.message.type === "dictation_stream_error");
  expect(errors.map((entry) => entry.message)).toEqual([
    {
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-start",
        error: "Voice session is closing",
        retryable: true,
      },
    },
    {
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-chunk",
        error: "Voice session is closing",
        retryable: true,
      },
    },
    {
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-finish",
        error: "Voice session is closing",
        retryable: true,
      },
    },
  ]);
  for (const entry of errors) {
    expect(entry.source).toBe(requester);
    expect(entry.permitted).toBe(true);
  }
  expect(sent.filter((entry) => entry.source === bystander)).toEqual([]);
  expect(delivery.registrationCount).toBe(0);
});

test("detached socket during queued dictation_stream_start resolves without unhandled errors or leaked registrations", async () => {
  const delivery = new SessionDelivery(() => {});
  const source = {};
  delivery.attach(source, true);
  const voice = createVoiceSessions(delivery, new FakeStream());

  const start = {
    type: "dictation_stream_start" as const,
    dictationId: "d-detach",
    format: "audio/pcm;rate=16000;bits=16",
  };
  const startPromise = delivery.request(source, start, () => voice.handleMessage(start));
  await delivery.detach(source);
  await expect(startPromise).resolves.toBeUndefined();
  expect(voice.hasDemand).toBe(false);
  expect(delivery.registrationCount).toBe(0);
});

test("live text and alerts from a voice session reach the app", async () => {
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((_source, message) => {
    sent.push(message);
  });
  const source = {};
  delivery.attach(source, true);
  const liveText: SessionOutboundMessage = {
    type: "voice.live_text",
    payload: { text: "Run the" },
  };
  const alert: SessionOutboundMessage = { type: "voice.alert", payload: { kind: "no_text" } };
  const request = { type: "set_voice_mode" as const, enabled: true, requestId: "voice-on" };
  await delivery.request(source, request, async () => {
    const owner = delivery.operation(isVoiceOutput, () => {});
    owner.emit(liveText);
    owner.emit(alert);
  });
  await vi.waitFor(() => expect(sent).toEqual(expect.arrayContaining([liveText, alert])));
});

describe("asking the app for chats on its other hosts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function requestIdOf(message: SessionOutboundMessage | undefined): string {
    if (message?.type !== "voice.navigate.find_chats.request") throw new Error("No request sent");
    return message.payload.requestId;
  }

  test("no answer in time goes on with this host's chats only", async () => {
    vi.useFakeTimers();
    const requests = new FindChatsRequests();
    const asked = requests.ask({}, () => {}, { kind: "name", target: "groceries" });
    let answer: unknown = "pending";
    void asked.then((value) => {
      answer = value;
      return value;
    });
    await vi.advanceTimersByTimeAsync(FIND_CHATS_TIMEOUT_MS - 1);
    expect(answer).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
  });

  test("only the socket that was asked can answer", async () => {
    vi.useFakeTimers();
    const requests = new FindChatsRequests();
    const appSocket = {};
    const sent: SessionOutboundMessage[] = [];
    const asked = requests.ask(appSocket, (message) => sent.push(message), {
      kind: "name",
      target: "groceries",
    });
    const requestId = requestIdOf(sent[0]);
    requests.answer({}, { requestId, hostName: "Intruder", matches: [] });
    requests.answer(appSocket, { requestId, hostName: "Omen", matches: [] });
    await expect(asked).resolves.toEqual({ hostName: "Omen", matches: [] });
  });
});

describe("asking the app to open its photo picker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("the asked socket's answer is the pick; a picker left open times out as nothing picked", async () => {
    vi.useFakeTimers();
    const requests = new MediaPickRequests();
    const appSocket = {};
    const sent: SessionOutboundMessage[] = [];
    const answered = requests.ask(appSocket, (message) => sent.push(message), "agent-1");
    const request = sent[0];
    if (request?.type !== "voice.attach_media.request") throw new Error("No request sent");
    expect(request.payload.agentId).toBe("agent-1");
    requests.answer({}, { requestId: request.payload.requestId, attachments: [], failed: true });
    requests.answer(appSocket, {
      requestId: request.payload.requestId,
      attachments: [],
      tooLarge: ["big.mov"],
    });
    await expect(answered).resolves.toEqual({
      attachments: [],
      tooLarge: ["big.mov"],
      failed: false,
    });

    const forgotten = requests.ask(appSocket, () => {}, "agent-1");
    await vi.advanceTimersByTimeAsync(MEDIA_PICK_TIMEOUT_MS);
    await expect(forgotten).resolves.toBeNull();
  });
});
