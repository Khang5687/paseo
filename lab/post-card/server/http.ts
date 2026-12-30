import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import { MAX_TEXT, agentPosts } from "../shared/post";
import { editCommand } from "./notices";
import { siteOf } from "./pages";
import { PostError, type Posts } from "./posts";
import type { PostRecord } from "./store";

/** Raised when the two sides stop understanding each other. */
export const WIRE_VERSION = 1;
const MAX_BODY = 4 * 1024 * 1024;

const words = z.string().max(MAX_TEXT);
const line = z.string().trim().min(1).max(200);
const files = z
  .array(z.object({ kind: z.enum(["image", "video", "file"]), path: z.string().startsWith("/"), seconds: z.number().nullable() }))
  .max(20);
const agent = z.object({ v: z.literal(WIRE_VERSION), agent_id: z.string().min(1).nullable() });
const one = agent.extend({ id: z.string().min(1) });
/** Unix seconds. */
const time = z.number().nullable();

const askBody = agent.extend({
  site: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,40}$/),
  to: line.nullable(),
  where: line.nullable(),
  page: z.string().max(2000),
  title: line.nullable(),
  their_words: words.min(1).nullable(),
  live_text: words.nullable(),
  text: words,
  files,
  not_before: time,
});
const reviseBody = one.extend({ text: words, title: line.nullable(), files: files.nullable(), not_before: time });
const doneBody = one.extend({ link: z.string().max(2000), on_page: words.min(1), title_on_page: z.string().max(400).nullable() });
const editBody = one.extend({ text: words, round: z.number().int().min(1) });
const failedBody = one.extend({ why: z.string().trim().min(1).max(2000), maybe_out: z.boolean() });

const millis = (seconds: number | null): number | null => (seconds === null ? null : seconds * 1000);

function reply(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new PostError("content-type must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new PostError("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** What an agent may know about a post. The files' paths only when it takes them. */
function toWire(r: PostRecord) {
  return {
    ...{ id: r.id, state: r.state, site: r.site, to: r.to, where: r.where, page: r.page, title: r.title },
    ...{ text: r.text, text_before_edit: r.agentText, wish: r.wish, version: r.version, agent_id: r.agentId },
    /** The command that hands in what he asked for with notes inside the text. */
    edit: r.state === "changing" && r.wish === null ? editCommand(r) : null,
    files: r.files.map((f) => f.name),
    not_before: r.notBefore === null ? null : r.notBefore / 1000,
    asked_at: r.askedAt / 1000,
    state_at: r.stateAt / 1000,
    ...{ error: r.error, link: r.link, on_page: r.onPage },
  };
}

function check(b: z.infer<typeof askBody>): void {
  if (b.to !== null && b.their_words === null) throw new PostError("a reply needs --their-words: he has to see what he answers");
  if (b.text.trim() === "" && b.files.length === 0) throw new PostError("nothing to post");
  if (!agentPosts(b.site)) {
    if (b.not_before !== null) throw new PostError(`he posts on ${b.site} himself, so --not-before has no use there`);
  } else if (b.agent_id === null) {
    throw new PostError("no chat to tell when he says yes: run this from a Paseo chat");
  }
}

/**
 * Loopback endpoints for `agent-home post`. There is deliberately none that answers a card: `/ask` and `/revise`
 * put a text on one and return at once, `/edit` works only while he waits for one, and `/take`
 * hands out only what he said yes to in the Paseo UI.
 */
export function startServer(posts: Posts, port: number): Promise<{ port: number; close(): Promise<void> }> {
  const allowedHosts = new Set<string>();
  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (!(err instanceof PostError || err instanceof z.ZodError)) console.error("post card: request failed", err);
      if (res.headersSent) return;
      const message = err instanceof z.ZodError ? z.prettifyError(err) : err instanceof Error ? err.message : String(err);
      reply(res, 400, { error: message });
    });
  });

  const routes: Record<string, (body: unknown) => unknown> = {
    "POST /ask": (body) => {
      const asked = askBody.parse(body);
      const site = siteOf(asked.site, asked.page);
      if (site === null) throw new PostError(`${asked.page} is not an https page of ${asked.site}`);
      const b = { ...asked, site };
      check(b);
      const { agent_id: agentId, their_words: theirWords, live_text: liveText, not_before, v, ...rest } = b;
      return toWire(posts.ask({ ...rest, agentId, theirWords, liveText, notBefore: millis(not_before) }));
    },
    "POST /revise": (body) => {
      const { agent_id: agentId, not_before, v, ...rest } = reviseBody.parse(body);
      return toWire(posts.revise({ ...rest, agentId, notBefore: millis(not_before) }));
    },
    "POST /edit": (body) => {
      const b = editBody.parse(body);
      return toWire(posts.edit(b.id, b.agent_id, b.text, b.round));
    },
    "POST /list": (body) => {
      agent.parse(body);
      return { posts: posts.list().map(toWire) };
    },
    "POST /take": (body) => {
      const { id, agent_id } = one.parse(body);
      const record = posts.take(id, agent_id);
      return { ...toWire(record), take: record.files.map(({ path, name }) => ({ path, name })) };
    },
    "POST /done": (body) => {
      const b = doneBody.parse(body);
      return toWire(posts.done(b.id, b.agent_id, b.link, b.on_page, b.title_on_page));
    },
    "POST /failed": (body) => {
      const b = failedBody.parse(body);
      return toWire(posts.failed(b.id, b.agent_id, b.why, b.maybe_out));
    },
    "POST /cancel": (body) => {
      const { id, agent_id } = one.parse(body);
      return toWire(posts.withdraw(id, agent_id));
    },
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A web page must not reach this through DNS rebinding.
    if (!allowedHosts.has(req.headers.host ?? "")) return reply(res, 403, { error: "bad host" });
    const route = `${req.method} ${req.url}`;
    if (route === "GET /ping") return reply(res, 200, { ok: true, plugin: "post-card", v: WIRE_VERSION });
    const run = Object.hasOwn(routes, route) ? routes[route] : undefined;
    if (!run) return reply(res, 404, { error: "not found" });
    return reply(res, 200, run(await readJson(req)));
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
