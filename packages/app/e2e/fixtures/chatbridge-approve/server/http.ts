import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import { MAX_MESSAGES } from "../shared/approval";
import type { MessageRequest, SendRequest, Sends } from "./sends";
import type { SendRecord } from "./store";

/** Raised when the two sides stop understanding each other. Each side refuses the other's number. */
export const WIRE_VERSION = 2;
/** An ask with several messages. A plugin from before them refuses the number, so it cannot send only the first. */
const SET_VERSION = 3;
const MAX_BODY = 4 * 1024 * 1024;

const absolute = z.string().startsWith("/");
const askBody = z.object({
  v: z.literal(WIRE_VERSION),
  kind: z.enum(["send", "allow"]),
  platform: z.string().min(1),
  ref: z.string().min(1),
  chat_id: z.string().min(1),
  chat_name: z.string().nullable(),
  profile: z.string().min(1),
  agent_id: z.string().min(1).nullable(),
  qid: z.string().min(1).nullable(),
  /** Unix seconds. */
  planned_at: z.number().nullable(),
});
type AskBody = Omit<z.infer<typeof askBody>, "v"> & { messages: MessageRequest[] };

const oneMessage = z.object({
  text: z.string(),
  images: z.array(absolute).max(30),
  files: z.array(absolute).max(30),
});
const sendOne = askBody.extend(oneMessage.shape);
const sendMany = askBody.extend({
  v: z.literal(SET_VERSION),
  kind: z.literal("send"),
  messages: z.array(oneMessage).min(2).max(MAX_MESSAGES),
});

/** No limits here: a send that was refused for its size has to be told too. */
const missed = { qid: z.string().min(1), reason: z.string().min(1), maybe_out: z.boolean() };
const anyMessage = z.object({ text: z.string(), images: z.array(z.string()), files: z.array(z.string()) });
const missedOne = askBody.omit({ kind: true }).extend({ ...missed, ...anyMessage.shape });
const missedMany = askBody
  .omit({ kind: true })
  .extend({ ...missed, v: z.literal(SET_VERSION), messages: z.array(anyMessage).min(2) });

const inList = <T extends MessageRequest>({ text, images, files, ...rest }: T) => ({
  ...rest,
  messages: [{ text, images, files }],
});
const toRequest = (b: AskBody): SendRequest => ({
  kind: b.kind,
  platform: b.platform,
  ref: b.ref,
  chatId: b.chat_id,
  chatName: b.chat_name,
  profile: b.profile,
  agentId: b.agent_id,
  qid: b.qid,
  plannedAt: b.planned_at === null ? null : b.planned_at * 1000,
  messages: b.messages,
});

const lookupBody = z.object({ v: z.literal(WIRE_VERSION), profile: z.string().min(1), id: z.string().optional() });
const withdrawBody = z.object({ v: z.literal(WIRE_VERSION), profile: z.string().min(1), id: z.string() });

const mark = z.object({ name: z.string(), sha256: z.string() });
const consumeBody = z.object({
  v: z.literal(WIRE_VERSION),
  token: z.string().min(1),
  platform: z.string().min(1),
  chat_id: z.string().min(1),
  text: z.string(),
  images: z.array(mark),
  files: z.array(mark),
});

class BadRequest extends Error {}

function reply(res: ServerResponse, status: number, body: unknown, reason?: string): void {
  const payload = JSON.stringify(body);
  const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(payload) };
  if (reason) res.writeHead(status, reason, headers);
  else res.writeHead(status, headers);
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new BadRequest("content-type must be application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new BadRequest("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const isSet = (body: unknown): boolean => z.object({ v: z.literal(SET_VERSION) }).safeParse(body).success;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const { v } = z.object({ v: z.number().default(1) }).parse(body);
  if (v !== WIRE_VERSION) {
    throw new BadRequest(`this Paseo plugin speaks version ${WIRE_VERSION}, chatbridge asked in version ${v}; update the older one`);
  }
  return schema.parse(body);
}

/** What an agent may know about its own sends. One message keeps the fields it had before there were sets. */
function toWire(r: SendRecord) {
  const messages = r.messages.map((m) => ({
    text: m.text,
    text_before_edit: m.originalText,
    files: m.attachments.map((a) => a.name),
    state: m.state,
    msg_ids: m.msgIds,
    parts: m.parts,
    maybe_out: m.maybeOut,
    error: m.error,
  }));
  const [one, ...more] = messages;
  return {
    id: r.id,
    kind: r.kind,
    state: r.state,
    platform: r.platform,
    chat_id: r.chatId,
    chat_name: r.chatName,
    qid: r.qid,
    asked_at: r.askedAt / 1000,
    state_at: r.stateAt / 1000,
    allowed_until: r.allowedUntil === null ? null : r.allowedUntil / 1000,
    ...(one && more.length === 0
      ? { text: one.text, text_before_edit: one.text_before_edit, files: one.files, parts: one.parts }
      : { messages }),
    msg_ids: messages.flatMap((m) => m.msg_ids),
    maybe_out: messages.some((m) => m.maybe_out),
    error: r.error,
  };
}

/**
 * Loopback endpoints for chatbridge. There is deliberately none that answers a card: `/send` puts one
 * up and returns at once, `/missed` puts up one that nothing can send, `/status` and `/withdraw` follow
 * them, and a sender spends the token of a tap on `/consume`.
 */
export function startServer(sends: Sends, port: number): Promise<{ port: number; close(): Promise<void> }> {
  const allowedHosts = new Set<string>();
  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (res.headersSent) return;
      const message = err instanceof z.ZodError ? z.prettifyError(err) : err instanceof Error ? err.message : String(err);
      reply(res, 400, { error: message });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A web page must not reach this through DNS rebinding.
    if (!allowedHosts.has(req.headers.host ?? "")) return reply(res, 403, { error: "bad host" });
    const route = `${req.method} ${req.url}`;
    if (route === "GET /ping") return reply(res, 200, { ok: true, plugin: "chatbridge-approve", v: WIRE_VERSION });
    if (route === "POST /approve") {
      // The call of a chatbridge from before the send card. It prints the reason phrase.
      const reason = "this chatbridge is older than the Paseo plugin - update it";
      return reply(res, 409, { error: reason }, reason);
    }
    if (route === "POST /send") {
      const body = await readJson(req);
      const b = isSet(body) ? sendMany.parse(body) : inList(parse(sendOne, body));
      for (const { text, images, files } of b.messages) {
        if (!text.trim() && images.length + files.length === 0) throw new BadRequest("nothing to send");
      }
      return reply(res, 200, toWire(await sends.request(toRequest(b))));
    }
    if (route === "POST /missed") {
      const body = await readJson(req);
      const b = isSet(body) ? missedMany.parse(body) : inList(parse(missedOne, body));
      return reply(res, 200, toWire(await sends.missed(toRequest({ ...b, kind: "send" }), b.reason, b.maybe_out)));
    }
    if (route === "POST /status") {
      const b = parse(lookupBody, await readJson(req));
      const one = b.id === undefined ? null : sends.find(b.id, b.profile);
      return reply(res, 200, { sends: (b.id === undefined ? sends.list(b.profile) : one ? [one] : []).map(toWire) });
    }
    if (route === "POST /withdraw") {
      const b = parse(withdrawBody, await readJson(req));
      return reply(res, 200, { ok: await sends.withdraw(b.id, b.profile) });
    }
    if (route === "POST /consume") {
      const b = parse(consumeBody, await readJson(req));
      return reply(res, 200, {
        ok: sends.consume(b.token, { platform: b.platform, chatId: b.chat_id, text: b.text, images: b.images, files: b.files }),
      });
    }
    return reply(res, 404, { error: "not found" });
  }

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const bound = (server.address() as { port: number }).port;
      allowedHosts.add(`127.0.0.1:${bound}`).add(`localhost:${bound}`);
      resolve({
        port: bound,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
