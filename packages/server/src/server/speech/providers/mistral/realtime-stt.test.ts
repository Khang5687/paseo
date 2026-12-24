import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech-provider.js";
import { MistralRealtimeSTT, MistralSttError } from "./realtime-stt.js";
import { initializeMistralStt } from "./runtime.js";
import type { MistralSttConfig } from "./stt-config.js";

const logger = pino({ level: "silent" });

interface FakeVoxtral {
  config: MistralSttConfig;
  requests: IncomingMessage[];
  /** Messages each connection received, parsed. */
  received: Record<string, unknown>[][];
}

let server: WebSocketServer | null = null;

afterEach(async () => {
  const closing = server;
  server = null;
  if (!closing) return;
  for (const client of closing.clients) client.terminate();
  await new Promise<void>((resolve) => closing.close(() => resolve()));
});

const send = (socket: WebSocket, message: Record<string, unknown>) =>
  socket.send(JSON.stringify(message));

/** A local stand-in for Voxtral's realtime endpoint, driven by `onMessage`. */
async function startVoxtral(
  params: {
    refuseStatus?: number;
    acceptSettings?: boolean;
    onMessage?: (socket: WebSocket, message: Record<string, unknown>) => void;
  } = {},
): Promise<FakeVoxtral> {
  const requests: IncomingMessage[] = [];
  const received: Record<string, unknown>[][] = [];
  server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (_info, done) =>
      params.refuseStatus ? done(false, params.refuseStatus) : done(true),
  });
  server.on("connection", (socket, request) => {
    const messages: Record<string, unknown>[] = [];
    requests.push(request);
    received.push(messages);
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      messages.push(message);
      if (message.type === "session.update" && params.acceptSettings !== false) {
        send(socket, { type: "session.updated" });
      }
      params.onMessage?.(socket, message);
    });
    send(socket, { type: "session.created" });
  });
  await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    requests,
    received,
    config: {
      apiKey: "test-key",
      baseUrl: `ws://127.0.0.1:${port}`,
      model: "voxtral-mini-transcribe-realtime-3-1",
      keyterms: ["Paseo", "Omen", "over"],
    },
  };
}

function record(session: StreamingTranscriptionSession) {
  const transcripts: StreamingTranscriptionEvent[] = [];
  const committed: string[] = [];
  const errors: unknown[] = [];
  session.on("transcript", (event) => transcripts.push(event));
  session.on("committed", ({ segmentId }) => committed.push(segmentId));
  session.on("error", (error) => errors.push(error));
  return { transcripts, committed, errors, finals: () => transcripts.filter((e) => e.isFinal) };
}

// These tests talk to a real local WebSocket server, whose I/O fake timers cannot drive, so they
// wait on the condition itself, polled, and the timeout cases use a 100 ms response timeout.
async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const speech = Buffer.alloc(3200, 1);

async function openSession(voxtral: FakeVoxtral, responseTimeoutMs?: number) {
  const session = new MistralRealtimeSTT(voxtral.config, logger, {
    responseTimeoutMs,
  }).createSession({ logger });
  const events = record(session);
  await session.connect();
  return { session, events };
}

describe("Mistral Voxtral realtime speech-to-text", () => {
  test("sets the format, words and languages before any audio, with the key in a header", async () => {
    const voxtral = await startVoxtral();
    const { session } = await openSession(voxtral);
    session.appendPcm16(speech);
    await until(() => voxtral.received[0]?.length === 2);

    const request = voxtral.requests[0]!;
    const url = new URL(request.url!, "ws://localhost");
    expect(url.pathname).toBe("/v1/audio/transcriptions/realtime");
    expect(url.searchParams.get("model")).toBe("voxtral-mini-transcribe-realtime-3-1");
    expect(url.search).not.toContain("test-key");
    expect(request.headers.authorization).toBe("Bearer test-key");
    expect(voxtral.received[0]).toEqual([
      {
        type: "session.update",
        session: {
          audio_format: { encoding: "pcm_s16le", sample_rate: 16000 },
          context_bias: ["Paseo", "Omen", "over"],
          languages: ["en", "vi"],
        },
      },
      { type: "input_audio.append", audio: speech.toString("base64") },
    ]);
    session.close();
  });

  test("a site language replaces the language list", async () => {
    const voxtral = await startVoxtral();
    voxtral.config.language = "vi";
    const { session } = await openSession(voxtral);
    session.appendPcm16(speech);
    await until(() => (voxtral.received[0]?.length ?? 0) > 0);

    expect(voxtral.received[0]![0]!.session).toMatchObject({ language: "vi" });
    expect(voxtral.received[0]![0]!.session).not.toHaveProperty("languages");
    session.close();
  });

  test("flushes at the commit and gives each turn its own text", async () => {
    let turn = 0;
    const voxtral = await startVoxtral({
      onMessage: (socket, message) => {
        if (message.type !== "input_audio.flush_now") return;
        turn += 1;
        send(socket, { type: "transcription.text.delta", text: ` turn ${turn}` });
        send(socket, { type: "transcription.text.delta", text: " over." });
        send(socket, { type: "transcription.flush_done" });
      },
    });
    const { session, events } = await openSession(voxtral);
    session.appendPcm16(speech);
    session.commit();
    await until(() => events.finals().length === 1);
    session.appendPcm16(speech);
    session.commit();
    await until(() => events.finals().length === 2);

    expect(events.errors).toEqual([]);
    expect(voxtral.received[0]!.map((message) => message.type)).toEqual([
      "session.update",
      "input_audio.append",
      "input_audio.flush_now",
    ]);
    const [first, second] = events.committed;
    const provider = "mistral";
    expect(events.transcripts).toEqual([
      { segmentId: first, transcript: "turn 1", isFinal: false, provider },
      { segmentId: first, transcript: "turn 1 over.", isFinal: false, provider },
      { segmentId: first, transcript: "turn 1 over.", isFinal: true, provider },
      { segmentId: second, transcript: "turn 2", isFinal: false, provider },
      { segmentId: second, transcript: "turn 2 over.", isFinal: false, provider },
      { segmentId: second, transcript: "turn 2 over.", isFinal: true, provider },
    ]);
    session.close();
  });

  test("an error event fails the segment with its code as the reason", async () => {
    const voxtral = await startVoxtral({
      acceptSettings: false,
      onMessage: (socket) => {
        send(socket, { type: "error", error: { message: "No such language", code: 3051 } });
      },
    });
    const { session, events } = await openSession(voxtral);
    session.appendPcm16(speech);
    await until(() => events.errors.length > 0);

    expect(events.errors[0]).toBeInstanceOf(MistralSttError);
    expect(events.errors[0]).toMatchObject({ reason: "error 3051" });
    session.close();
  });

  test.each([
    ["no session.updated", { acceptSettings: false }, false, "timeout: no session.updated"],
    ["no flush_done", {}, true, "timeout: no transcription.flush_done"],
  ])("%s in time fails the segment", async (_name, behavior, commit, reason) => {
    const voxtral = await startVoxtral(behavior);
    const { session, events } = await openSession(voxtral, 100);
    session.appendPcm16(speech);
    if (commit) session.commit();
    await until(() => events.errors.length > 0);

    expect(events.errors[0]).toMatchObject({ reason });
    expect(events.finals()).toEqual([]);
    session.close();
  });

  test("a refused key hands the turn to the local model", async () => {
    const voxtral = await startVoxtral({ refuseStatus: 401 });
    const local: SpeechToTextProvider = {
      id: "local",
      createSession: () => {
        const session = Object.assign(new EventEmitter(), {
          requiredSampleRate: 16000,
          connect: async () => {},
          appendPcm16: () => {},
          commit: () => {
            session.emit("transcript", {
              segmentId: "l",
              transcript: "from Parakeet",
              isFinal: true,
            });
          },
          clear: () => {},
          close: () => {},
        });
        return session;
      },
    };
    const provider = initializeMistralStt({
      requested: { provider: "mistral", explicit: true, enabled: true },
      site: "voice",
      config: voxtral.config,
      localSttProvider: local,
      logger,
    })!;
    const session = provider.createSession({ logger });
    const events = record(session);
    await session.connect();
    session.appendPcm16(speech);
    session.commit();
    await until(() => events.finals().length === 1);

    expect(provider.id).toBe("mistral");
    expect(events.errors).toEqual([]);
    expect(events.finals()[0]).toMatchObject({
      transcript: "from Parakeet",
      provider: "local",
      fallbackReason: "401",
    });
    session.close();
  });
});
