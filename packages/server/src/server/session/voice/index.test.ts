import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SessionOutboundMessage } from "../../messages.js";
import { SessionDelivery } from "../owned-subscriptions/index.js";
import {
  FIND_CHATS_TIMEOUT_MS,
  FindChatsRequests,
  MediaPickRequests,
  VoiceSessions,
  isVoiceOutput,
} from "./index.js";
import { MEDIA_PICK_TIMEOUT_MS } from "./voice-attach-media.js";
import type { StreamingTranscriptionSession } from "../../speech/speech-provider.js";

test("a failed speech close reports the failure without retaining observation demand", async () => {
  class BrokenCloseStream extends EventEmitter implements StreamingTranscriptionSession {
    readonly requiredSampleRate = 16000;
    async connect() {}
    appendPcm16() {}
    commit() {}
    clear() {}
    close() {
      throw new Error("Speech worker close failed");
    }
  }
  const source = {};
  const delivery = new SessionDelivery(() => {});
  delivery.attach(source, true);
  const demands: boolean[] = [];
  const voice = new VoiceSessions(
    {
      sessionId: "failed-speech-close",
      logger: pino({ level: "silent" }),
      host: {
        emit() {},
        async loadAgent() {
          throw new Error("Unexpected agent load");
        },
        async reloadAgentSession() {
          throw new Error("Unexpected agent reload");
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
      dictation: { stt: { id: "local", createSession: () => new BrokenCloseStream() } },
    },
    delivery,
    () => demands.push(voice.hasDemand),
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
