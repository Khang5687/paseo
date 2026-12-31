import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import type {
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech-provider.js";
import { NO_VOICE_TERMS } from "../../voice-terms.js";
import { ElevenLabsRealtimeSTT, ElevenLabsSttError } from "./realtime-stt.js";
import type { ElevenLabsSttConfig } from "./stt-config.js";

const logger = pino({ level: "silent" });

interface FakeScribe {
  config: ElevenLabsSttConfig;
  requests: IncomingMessage[];
  /** Messages each connection received, parsed. */
  received: Record<string, unknown>[][];
  sockets: WebSocket[];
}

let server: WebSocketServer | null = null;

afterEach(async () => {
  const closing = server;
  server = null;
  if (!closing) return;
  for (const client of closing.clients) client.terminate();
  await new Promise<void>((resolve) => closing.close(() => resolve()));
});

/** A local stand-in for Scribe's realtime endpoint, driven by `onMessage`. */
async function startScribe(params: {
  refuseStatus?: number;
  sessionStarted?: boolean;
  onMessage?: (socket: WebSocket, message: Record<string, unknown>) => void;
}): Promise<FakeScribe> {
  const fake: Omit<FakeScribe, "config"> = { requests: [], received: [], sockets: [] };
  server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (_info, done) =>
      params.refuseStatus ? done(false, params.refuseStatus) : done(true),
  });
  server.on("connection", (socket, request) => {
    const received: Record<string, unknown>[] = [];
    fake.requests.push(request);
    fake.received.push(received);
    fake.sockets.push(socket);
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      received.push(message);
      params.onMessage?.(socket, message);
    });
    if (params.sessionStarted !== false) {
      socket.send(JSON.stringify({ message_type: "session_started", session_id: "s1" }));
    }
  });
  await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    ...fake,
    config: {
      apiKey: "test-key",
      baseUrl: `ws://127.0.0.1:${port}`,
      model: "scribe_v3_live",
      keyterms: ["Paseo", "Omen", "subagent"],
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
  return { transcripts, committed, errors };
}

function isFinal(event: StreamingTranscriptionEvent): boolean {
  return event.isFinal;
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

describe("ElevenLabs Scribe realtime speech-to-text", () => {
  test("asks for the model, manual commits, every keyterm and multilang, with the key in a header", async () => {
    const scribe = await startScribe({});
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger).createSession({ logger });
    await session.connect();
    session.appendPcm16(speech);
    await until(() => scribe.requests.length === 1);

    const request = scribe.requests[0]!;
    const url = new URL(request.url!, "ws://localhost");
    expect(url.pathname).toBe("/v1/speech-to-text/realtime");
    expect(url.searchParams.get("model_id")).toBe("scribe_v3_live");
    expect(url.searchParams.get("audio_format")).toBe("pcm_16000");
    expect(url.searchParams.get("commit_strategy")).toBe("manual");
    expect(url.searchParams.getAll("keyterms")).toEqual(["Paseo", "Omen", "subagent"]);
    expect(url.searchParams.get("multilang_mode")).toBe("true");
    expect(url.searchParams.has("language_code")).toBe(false);
    expect(url.search).not.toContain("test-key");
    expect(request.headers["xi-api-key"]).toBe("test-key");
    session.close();
  });

  test("each segment asks for the chat's words as they are when it opens", async () => {
    const scribe = await startScribe({});
    let word = "Pepetools";
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger).createSession({
      logger,
      terms: () => ({ ...NO_VOICE_TERMS, terms: [{ word, heard: [] }] }),
    });
    await session.connect();
    session.appendPcm16(speech);
    await until(() => scribe.requests.length === 1);
    word = "Maddisons";
    session.clear();
    session.appendPcm16(speech);
    await until(() => scribe.requests.length === 2);

    expect(
      scribe.requests.map((request) =>
        new URL(request.url!, "ws://localhost").searchParams.getAll("keyterms"),
      ),
    ).toEqual([
      ["over", "Pepetools", "Paseo", "Omen", "subagent"],
      ["over", "Maddisons", "Paseo", "Omen", "subagent"],
    ]);
    session.close();
  });

  test("streams partial text, then the final text for the committed segment", async () => {
    const scribe = await startScribe({
      onMessage: (socket, message) => {
        if (message.commit === true) {
          socket.send(JSON.stringify({ message_type: "partial_transcript", text: "hello" }));
          socket.send(
            JSON.stringify({ message_type: "committed_transcript", text: "hello Paseo" }),
          );
        }
      },
    });
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger).createSession({ logger });
    const events = record(session);
    await session.connect();
    session.appendPcm16(speech);
    session.appendPcm16(speech);
    session.commit();
    await until(() => events.transcripts.some(isFinal));

    expect(events.errors).toEqual([]);
    expect(events.committed).toHaveLength(1);
    const audio = scribe.received[0]!.filter((message) => message.commit === false);
    expect(audio).toHaveLength(2);
    expect(audio[0]).toMatchObject({
      message_type: "input_audio_chunk",
      audio_base_64: speech.toString("base64"),
      sample_rate: 16000,
    });
    expect(events.transcripts).toEqual([
      {
        segmentId: events.committed[0],
        transcript: "hello",
        isFinal: false,
        provider: "elevenlabs",
      },
      {
        segmentId: events.committed[0],
        transcript: "hello Paseo",
        isFinal: true,
        provider: "elevenlabs",
      },
    ]);
    session.close();
  });

  test("a Scribe error message fails the segment with its type as the reason", async () => {
    const scribe = await startScribe({
      onMessage: (socket) => {
        socket.send(
          JSON.stringify({ message_type: "quota_exceeded", error: "You have used your credits" }),
        );
      },
    });
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger).createSession({ logger });
    const events = record(session);
    await session.connect();
    session.appendPcm16(speech);
    await until(() => events.errors.length > 0);

    expect(events.errors[0]).toBeInstanceOf(ElevenLabsSttError);
    expect(events.errors[0]).toMatchObject({ reason: "quota_exceeded" });
    session.close();
  });

  test("a refused key at the upgrade fails with the HTTP status", async () => {
    const scribe = await startScribe({ refuseStatus: 401 });
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger).createSession({ logger });
    const events = record(session);
    await session.connect();
    session.appendPcm16(speech);
    await until(() => events.errors.length > 0);

    expect(events.errors[0]).toMatchObject({ reason: "401" });
    session.close();
  });

  test("no final in time after the commit fails the segment", async () => {
    const scribe = await startScribe({});
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger, {
      responseTimeoutMs: 100,
    }).createSession({ logger });
    const events = record(session);
    await session.connect();
    session.appendPcm16(speech);
    session.commit();
    const startedAt = Date.now();
    await until(() => events.errors.length > 0);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(90);
    expect(events.errors[0]).toMatchObject({
      reason: "timeout: no committed_transcript",
      segmentId: events.committed[0],
    });
    expect(events.transcripts.filter((event) => event.isFinal)).toEqual([]);
    session.close();
  });

  test("no session_started in time fails the segment", async () => {
    const scribe = await startScribe({ sessionStarted: false });
    const session = new ElevenLabsRealtimeSTT(scribe.config, logger, {
      responseTimeoutMs: 100,
    }).createSession({ logger });
    const events = record(session);
    await session.connect();
    session.appendPcm16(speech);
    await until(() => events.errors.length > 0);

    expect(events.errors[0]).toMatchObject({ reason: "timeout: no session_started" });
    session.close();
  });
});
