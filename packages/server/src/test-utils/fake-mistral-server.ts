import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeMistralRequest {
  authorization: string | undefined;
  body: {
    model: string;
    temperature: number;
    messages: Array<{ role: string; content: string }>;
  };
}

export interface FakeMistralReply {
  /** The completion text. */
  content?: string;
  /** HTTP status; 200 when unset. */
  status?: number;
  /** Waits this long before answering. */
  delayMs?: number;
}

/** A local stand-in for Mistral's chat completions endpoint: no network, no key. */
export interface FakeMistralServer {
  baseUrl: string;
  requests: FakeMistralRequest[];
  /** How the next requests are answered, from the raw transcript the request carried. */
  reply: (transcript: string) => FakeMistralReply;
  close(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** The raw transcript inside the user prompt `buildVoiceCleanupUserPrompt` writes. */
export function transcriptOf(request: FakeMistralRequest): string {
  const user = request.body.messages.find((message) => message.role === "user")?.content ?? "";
  return /<<<RAW_TRANSCRIPTION\n([\s\S]*)\nRAW_TRANSCRIPTION$/.exec(user)?.[1] ?? "";
}

export async function startFakeMistralServer(
  reply: (transcript: string) => FakeMistralReply = (transcript) => ({ content: transcript }),
): Promise<FakeMistralServer> {
  const fake: Omit<FakeMistralServer, "baseUrl" | "close"> = { requests: [], reply };
  const server = createServer((request, response) => {
    void (async () => {
      const recorded: FakeMistralRequest = {
        authorization: request.headers.authorization,
        body: JSON.parse(await readBody(request)),
      };
      fake.requests.push(recorded);
      const answer = fake.reply(transcriptOf(recorded));
      if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
      if (response.destroyed) return;
      response.writeHead(answer.status ?? 200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: answer.content } }] }),
      );
    })();
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return Object.assign(fake, {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => {
      const closed = Promise.withResolvers<void>();
      server.closeAllConnections();
      server.close(() => closed.resolve());
      return closed.promise;
    },
  });
}
