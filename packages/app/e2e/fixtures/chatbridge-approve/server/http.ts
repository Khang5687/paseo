import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import { MAX_MESSAGES } from "../shared/approval";
import { EMAIL } from "../shared/mail";
import { isPlainName, type SendRequest } from "./ask";
import { gapsOf } from "./content";
import type { Mailboxes } from "./mailboxes";
import { editCommand, notedOf } from "./rewrite";
import type { Sends } from "./sends";
import { filesOf, type SendRecord } from "./store";

/** Raised when the two sides stop understanding each other. Each side refuses the other's number. */
export const WIRE_VERSION = 2;
/** Of an ask, and of what fills it. An older plugin refuses the number: it would send a `{blank}` as it stands. */
const ASK_VERSION = 4;
/** Of an email. A plugin from before refuses it: it would show the words without the addresses. */
const MAIL_VERSION = 5;
const MAX_BODY = 4 * 1024 * 1024;

const absolute = z.string().startsWith("/");
const fileName = z.string().refine(isPlainName, "must be a plain file name");
/** Unix seconds, up to the year 9999. A bigger number is no date, and no app could read the list with it. */
const unixTime = z.number().min(0).max(253_402_300_799);
const askBody = z.object({
  v: z.literal(ASK_VERSION),
  platform: z.string().min(1),
  ref: z.string().min(1),
  chat_id: z.string().min(1),
  chat_name: z.string().nullable(),
  profile: z.string().min(1),
  agent_id: z.string().min(1).nullable(),
  /** Unix seconds: the time the agent proposes. */
  at: unixTime.nullable(),
  /** Goes out when the agent's job is done. */
  job: z.object({ sentence: z.string().nullable(), wait: z.number().min(0).max(7 * 24 * 3600).nullable() }).nullable(),
  messages: z
    .array(
      z.object({
        text: z.string(),
        images: z.array(absolute).max(30),
        files: z.array(absolute).max(30),
        later: z.array(fileName).max(30),
      }),
    )
    .min(1)
    .max(MAX_MESSAGES),
});
type Ask = z.infer<typeof askBody>;

const thread = z.object({
  /** Goes into a request to Gmail, so nothing but an id. */
  id: z.string().regex(/^[\w-]{1,200}$/, "must be the id of a Gmail thread"),
  from: z.string().min(1).max(300),
  at: unixTime,
  text: z.string().min(1).max(4000),
});
const mailBody = askBody.extend({
  v: z.literal(MAIL_VERSION),
  platform: z.literal(EMAIL),
  mail: z.object({ to: z.array(z.string()).max(1000), cc: z.array(z.string()).max(1000), thread: thread.nullable() }),
});

const toRequest = (b: Omit<Ask, "v">): SendRequest => ({
  platform: b.platform,
  ref: b.ref,
  chatId: b.chat_id,
  chatName: b.chat_name,
  profile: b.profile,
  agentId: b.agent_id,
  at: b.at === null ? null : b.at * 1000,
  job: b.job && { sentence: b.job.sentence, waitMs: b.job.wait === null ? null : Math.round(b.job.wait * 1000) },
  messages: b.messages,
});

const fillBody = z.object({
  v: z.literal(ASK_VERSION),
  profile: z.string().min(1),
  id: z.string().min(1),
  values: z.record(z.string(), z.string().max(4000)),
  files: z.array(absolute).max(600),
  refused: z.string().nullable(),
  give_up: z.string().min(1).nullable(),
});

const editBody = z.object({
  v: z.literal(WIRE_VERSION),
  profile: z.string().min(1),
  id: z.string().min(1),
  message: z.number().int().min(1).nullable(),
  round: z.number().int().min(1),
  text: z.string(),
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
  /** Only an email has it. Without it the token of one is good for nothing. */
  mail: z
    .strictObject({ from: z.string(), to: z.array(z.string()), cc: z.array(z.string()), thread: z.string().nullable(), signature: z.boolean() })
    .optional(),
  /** The short name of the mailbox: its key proves to the sender whose yes this is. */
  ref: z.string().optional(),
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

function parse<T>(schema: z.ZodType<T>, body: unknown, version = WIRE_VERSION): T {
  const { v } = z.object({ v: z.number().default(1) }).parse(body);
  if (v !== version) {
    throw new BadRequest(`this Paseo plugin speaks version ${version} here, chatbridge asked in version ${v}; update the older one`);
  }
  return schema.parse(body);
}

/** The box says which address it is and what he signs with. The agent only names it. */
function toMailRequest(b: z.infer<typeof mailBody>, boxes: Mailboxes): SendRequest {
  const box = boxes.find(b.ref);
  if (box.address !== b.chat_id) throw new BadRequest(`the mailbox ${b.ref} is ${box.address}, not ${b.chat_id}`);
  const { to, cc, thread: answered } = b.mail;
  const mail = { from: box.address, to, cc, thread: answered && { ...answered, at: answered.at * 1000 }, signature: box.signature };
  const request = toRequest(b);
  return { ...request, messages: request.messages.map((m) => ({ ...m, mail })) };
}

/** What an agent may know about its own sends. One message keeps the fields it had before there were sets. */
function toWire(r: SendRecord) {
  const messages = r.messages.map((m) => ({
    text: m.text,
    text_before_edit: m.originalText,
    ...(m.mail ? { mail: { to: m.mail.to, cc: m.mail.cc, to_before_edit: m.mail.agentTo, cc_before_edit: m.mail.agentCc } } : {}),
    files: filesOf(m).map((a) => a.name),
    state: m.state,
    msg_ids: m.msgIds,
    parts: m.parts,
    maybe_out: m.maybeOut,
    error: m.error,
  }));
  const [one, ...more] = messages;
  return {
    id: r.id,
    state: r.state,
    platform: r.platform,
    chat_id: r.chatId,
    chat_name: r.chatName,
    asked_at: r.askedAt / 1000,
    state_at: r.stateAt / 1000,
    at: r.at === null ? null : r.at / 1000,
    due: r.due === null ? null : r.due / 1000,
    // The commands that hand in what he asked for with his notes.
    edits: r.state === "rewriting" ? notedOf(r).map(({ number }) => editCommand(r, number)) : [],
    job: r.job && { wait: r.job.waitMs / 1000, valid_until: r.job.validUntil && r.job.validUntil / 1000, done: r.job.done, open: gapsOf(r) },
    ...(one && more.length === 0
      ? { text: one.text, text_before_edit: one.text_before_edit, ...("mail" in one ? { mail: one.mail } : {}), files: one.files, parts: one.parts }
      : { messages }),
    msg_ids: messages.flatMap((m) => m.msg_ids),
    maybe_out: messages.some((m) => m.maybe_out),
    error: r.error,
  };
}

/**
 * Loopback endpoints for chatbridge. There is deliberately none that answers a card: `/send` puts one
 * up and returns at once, `/fill` hands in what a yes from before left open, `/rewrite` the edit he asked for with a
 * note, `/status` and `/withdraw` follow them, and a sender spends its token on `/consume`.
 */
export function startServer(sends: Sends, port: number, boxes: Mailboxes): Promise<{ port: number; close(): Promise<void> }> {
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
      const isMail = z.object({ v: z.literal(MAIL_VERSION) }).safeParse(body).success;
      const b = isMail ? parse(mailBody, body, MAIL_VERSION) : parse(askBody, body, ASK_VERSION);
      for (const { text, images, files, later } of b.messages) {
        if (!text.trim() && images.length + files.length + later.length === 0) throw new BadRequest("nothing to send");
      }
      return reply(res, 200, toWire(await sends.request("mail" in b ? toMailRequest(b, boxes) : toRequest(b))));
    }
    if (route === "POST /fill") {
      const { give_up: giveUp, v: _v, ...b } = parse(fillBody, await readJson(req), ASK_VERSION);
      return reply(res, 200, toWire(await sends.fill({ ...b, giveUp })));
    }
    if (route === "POST /rewrite") {
      const { v: _v, ...b } = parse(editBody, await readJson(req));
      return reply(res, 200, toWire(await sends.edit(b)));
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
      const ok = sends.consume(b.token, { platform: b.platform, chatId: b.chat_id, text: b.text, images: b.images, files: b.files, mail: b.mail });
      return reply(res, 200, { ok, ...(ok && b.mail && b.ref ? { proof: boxes.prove(b.ref, b.token) } : {}) });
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
