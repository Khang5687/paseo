import { readFileSync, statSync } from "node:fs";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isOwner, type Caller } from "./server/caller";
import { ChatDeliverer, chatBinary } from "./server/deliver";
import { startServer } from "./server/http";
import { NoticeRunner, platformName } from "./server/notices";
import { Sends } from "./server/sends";
import { SendStore } from "./server/store";
import { decideCard, openCards, previewImage } from "./shared/approval";

const DEFAULT_PORT = 47821;
const TEN_MINUTES = 10 * 60 * 1000;
const ONE_DAY = 24 * 60 * 60 * 1000;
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
    return null; // sent or taken back meanwhile
  }
}

export default function contribute(server: PluginServerContext) {
  const store = new SendStore(server.dataDir);
  const sends = new Sends(store, new ChatDeliverer(chatBinary()), {
    tokenTtlMs: TEN_MINUTES,
    grantTtlMs: ONE_DAY,
    keepMs: 7 * ONE_DAY,
    now: Date.now,
  });
  const notices = new NoticeRunner(sends, {
    async tell(agentId, text, messageId) {
      const agent = server.paseo.agents.ref(agentId);
      const found = await agent.refresh();
      if (!found || agent.archivedAt) return false; // a message would bring an archived chat back
      await agent.send(text, { messageId, activeTurnBehavior: "queue" });
      return true;
    },
  });

  // The tap. Only the card's buttons in the Paseo UI call this.
  server.handle(decideCard, async (input, context) => {
    const owner = isOwner(context);
    if (!owner) {
      const { account, origin }: Caller = context;
      console.warn("chatbridge approval: answer refused, not the owner", {
        account: account.id,
        service: account.service,
        transport: origin.transport,
        agentId: origin.agentId,
        via: origin.via,
      });
    }
    const reason = owner ? await sends.decide(input) : ("not-owner" as const);
    return { ok: reason === null, reason };
  });

  server.handle(openCards, (_input, { push, signal }) => {
    const publish = (): void => void push({ now: Date.now(), cards: sends.cards() });
    const stop = sends.subscribe(publish);
    signal.addEventListener("abort", stop, { once: true });
    publish();
  });

  server.handle(previewImage, ({ id, message, index }) => ({
    uri: pictureUri(sends.image(id, message, index)),
  }));

  // A card in a chat is seen there. One that no chat asked for has to knock.
  const knocked = new Set(sends.cards().map((card) => card.id));
  const stopListening = sends.subscribe(() => {
    void notices.flush();
    for (const card of sends.cards()) {
      if (knocked.has(card.id)) continue;
      knocked.add(card.id);
      const missed = card.state === "missed";
      if (!missed && (card.state !== "waiting" || (card.agentId && card.plannedAt === null))) continue;
      const count = card.messages.length;
      const [what, was, wait, goes] =
        count === 1 ? ["Message", "was", "waits", "It goes"] : [`${count} messages`, "were", "wait", "They go"];
      server.notifications
        .send({
          title: `${what} to ${card.chatName ?? card.chatId} ${missed ? (card.maybeOut ? "may have gone out" : `${was} not sent`) : `${wait} for you`}`,
          body: `${platformName(card.platform)}. ${missed ? card.error : `${goes} out when you tap Send.`}`,
          key: card.id,
          ...(card.agentId ? { open: { type: "agent" as const, agentId: card.agentId } } : {}),
        })
        .catch((err: unknown) => console.error("chatbridge approval: no notification", err));
    }
  });
  void notices.flush();
  if (store.unreadable > 0) {
    server.notifications
      .send({
        title: `${store.unreadable} asked message${store.unreadable === 1 ? "" : "s"} cannot be read`,
        body: "Nothing of it goes out. Ask the agent to send it again.",
        key: "chatbridge-unreadable",
      })
      .catch((err: unknown) => console.error("chatbridge approval: no notification", err));
  }

  const port = Number(process.env.CHATBRIDGE_APPROVE_PORT ?? DEFAULT_PORT);
  const listening = startServer(sends, port).then(
    (s) => {
      console.log(`chatbridge approval listening on 127.0.0.1:${s.port}`);
      return s;
    },
    (err: unknown) => {
      console.error(`chatbridge approval could not listen on 127.0.0.1:${port}`, err);
      return null;
    },
  );

  return async () => {
    stopListening();
    notices.stop();
    sends.dispose();
    await (await listening)?.close();
  };
}
