import { readFileSync, statSync } from "node:fs";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isOwner, type Caller } from "./server/copied/caller";
import { EditBook, OWNER_EDITS } from "./server/copied/owner-edits";
import { startServer } from "./server/http";
import { NoticeRunner, postName } from "./server/notices";
import { Posts } from "./server/posts";
import { PostStore } from "./server/store";
import { decidePost, openPosts, previewImage, type PostCard } from "./shared/post";

const DEFAULT_PORT = 47822;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const PREVIEW_MAX_BYTES = 3 * 1024 * 1024;

/** A picture as a data URI, from its first bytes and not its name. Null when it is large or not one. */
function pictureUri(path: string | null): string | null {
  if (!path) return null;
  try {
    if (statSync(path).size > PREVIEW_MAX_BYTES) return null;
    const bytes = readFileSync(path);
    const head = bytes.toString("latin1", 0, 12);
    const type = head.startsWith("\x89PNG")
      ? "png"
      : head.startsWith("\xff\xd8\xff")
        ? "jpeg"
        : head.startsWith("GIF8")
          ? "gif"
          : head.startsWith("RIFF") && head.endsWith("WEBP")
            ? "webp"
            : null;
    return type && `data:image/${type};base64,${bytes.toString("base64")}`;
  } catch {
    return null; // taken back meanwhile
  }
}

/** A new card in a chat is seen there. What nobody asked for in a chat, or what came back by itself, has to knock. */
function knockFor(card: PostCard): string | null {
  const name = postName(card);
  if (card.state === "waiting" && card.error) return `Tap Post again: ${name}`;
  if (card.state === "waiting" && !card.agentId) return `Waits for you: ${name}`;
  if (card.state === "unclear") return `Is it out? ${name}`;
  if (card.state === "posted" && card.onPage !== null) return `Other words on the page: ${name}`;
  return null;
}

export default function contribute(server: PluginServerContext) {
  const store = new PostStore(server.dataDir);
  const edits = new EditBook(OWNER_EDITS);
  const posts = new Posts(store, {
    readyMs: 2 * HOUR,
    postingMs: 30 * MINUTE,
    lateMs: HOUR,
    keepMs: 30 * 24 * HOUR,
    keepEdit: (edit) => edits.add(edit),
    now: Date.now,
  });
  const notices = new NoticeRunner(posts, {
    async tell(agentId, text, messageId) {
      const agent = server.paseo.agents.ref(agentId);
      const found = await agent.refresh();
      if (!found || agent.archivedAt) return false; // a message would bring an archived chat back
      // Into a running turn: at its end is too late to act on it, and until then it fills the owner's queue.
      await agent.send(text, { messageId, activeTurnBehavior: "steer" });
      return true;
    },
  });

  // The tap. Only the card's buttons in the Paseo UI call this.
  server.handle(decidePost, (input, context) => {
    const owner = isOwner(context);
    if (!owner) {
      const { account, origin }: Caller = context;
      console.warn("post card: answer refused, not the owner", {
        account: account.id,
        service: account.service,
        transport: origin.transport,
        agentId: origin.agentId,
        via: origin.via,
      });
    }
    const reason = owner ? posts.decide(input) : ("not-owner" as const);
    return { ok: reason === null, reason };
  });

  server.handle(openPosts, (_input, { push, signal }) => {
    const publish = (): void => void push({ now: Date.now(), cards: posts.cards() });
    const stop = posts.subscribe(publish);
    signal.addEventListener("abort", stop, { once: true });
    publish();
  });

  server.handle(previewImage, ({ id, version, index }) => ({ uri: pictureUri(posts.image(id, version, index)) }));

  const knocked = new Set<string>();
  const knock = (): void => {
    for (const card of posts.cards()) {
      const title = knockFor(card);
      const key = `${card.id}-${card.stateAt}`;
      if (!title || knocked.has(key)) continue;
      knocked.add(key);
      server.notifications
        .send({
          title,
          body: card.error ?? card.text.slice(0, 200),
          key: card.id,
          ...(card.agentId ? { open: { type: "agent" as const, agentId: card.agentId } } : {}),
        })
        .catch((err: unknown) => console.error("post card: no notification", err));
    }
  };
  const stopListening = posts.subscribe(() => {
    void notices.flush();
    knock();
  });
  void notices.flush();
  knock(); // what a restart put on hold
  if (store.unreadable > 0) {
    server.notifications
      .send({
        title: `${store.unreadable} asked post${store.unreadable === 1 ? "" : "s"} cannot be read`,
        body: "Nothing of it goes out. Ask the agent to ask again.",
        key: "post-card-unreadable",
      })
      .catch((err: unknown) => console.error("post card: no notification", err));
  }

  const port = Number(process.env.POST_CARD_PORT ?? DEFAULT_PORT);
  const listening = startServer(posts, port).then(
    (s) => {
      console.log(`post card listening on 127.0.0.1:${s.port}`);
      return s;
    },
    (err: unknown) => {
      console.error(`post card could not listen on 127.0.0.1:${port}`, err);
      return null;
    },
  );

  return async () => {
    stopListening();
    notices.stop();
    posts.dispose();
    await (await listening)?.close();
  };
}
