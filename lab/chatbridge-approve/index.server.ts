import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isOwner, type Caller } from "./server/caller";
import { ChatDeliverer, chatBinary } from "./server/deliver";
import { startServer } from "./server/http";
import { Knocks } from "./server/knocks";
import { Mailboxes } from "./server/mailboxes";
import { NoticeRunner } from "./server/notices";
import { EditBook, OWNER_EDITS } from "./server/owner-edits";
import { Sends } from "./server/sends";
import { SendStore } from "./server/store";
import { YesBook } from "./server/yes";
import { allCards, decideCard, openCards, previewImage, type SendCard } from "./shared/approval";
import { deleteSavedTexts, savedTexts } from "./shared/saved-texts";
import { DEFAULT_TERMS, sendSettings } from "./shared/settings";

const DEFAULT_PORT = 47821;
const TEN_MINUTES = 10 * 60 * 1000;
const ONE_DAY = 24 * 60 * 60 * 1000;
/** So long another one may hold the port before he hears of it. */
const PORT_PATIENCE_MS = 60_000;
/** How close to its time a send goes out. */
const TICK_MS = 5_000;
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
  let terms = DEFAULT_TERMS;
  const settings = server.registerSettings(sendSettings);
  const useTerms = (state: Awaited<ReturnType<typeof settings.read>>): void => {
    if (state.status === "ready") terms = state.values;
  };
  const stopSettings = settings.subscribe(useTerms);
  settings.read().then(useTerms, (err: unknown) => console.error("chatbridge approval: settings not read", err));

  const edits = new EditBook(OWNER_EDITS);
  const mailDir = join(server.dataDir, "mail");
  const sends = new Sends(store, new YesBook(server.dataDir), new ChatDeliverer(chatBinary(), { CHATBRIDGE_MAIL_DIR: mailDir }), {
    tokenTtlMs: TEN_MINUTES,
    keepMs: 7 * ONE_DAY,
    terms: () => terms,
    keepEdit: (edit) => edits.add(edit),
    now: Date.now,
    uptime: () => performance.now(),
  });
  const notices = new NoticeRunner(sends, {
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

  server.handle(savedTexts, () => ({ count: edits.count() }));
  server.handle(deleteSavedTexts, (_input, context) => {
    const ok = isOwner(context);
    if (ok) edits.clear();
    return { ok };
  });

  const publishTo = (push: (event: { now: number; cards: SendCard[] }) => void, signal: AbortSignal, read: () => SendCard[]) => {
    const publish = (): void => push({ now: Date.now(), cards: read() });
    signal.addEventListener("abort", sends.subscribe(publish), { once: true });
    publish();
  };
  server.handle(openCards, (_input, { push, signal }) => publishTo(push, signal, () => sends.cards()));
  server.handle(allCards, (_input, { push, signal }) => publishTo(push, signal, () => sends.all()));

  server.handle(previewImage, ({ id, message, index }) => ({
    uri: pictureUri(sends.image(id, message, index)),
  }));

  const knocks = new Knocks(sends, async (knock) => (await server.notifications.send(knock)).status);
  const stopListening = sends.subscribe(() => {
    void notices.flush();
    void knocks.flush();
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

  let ticking: NodeJS.Timeout | undefined;
  let stopped = false;
  const port = Number(process.env.CHATBRIDGE_APPROVE_PORT ?? DEFAULT_PORT);
  const startedAt = performance.now();
  let toldOfPort = false;
  let listening: ReturnType<typeof listen>;
  // Only the plugin that holds the port starts sends by itself, so two of them never both do.
  const tick = (): void => {
    void sends.tick().then(() => knocks.flush());
  };
  async function listen(): Promise<Awaited<ReturnType<typeof startServer>> | null> {
    try {
      const open = await startServer(sends, port, new Mailboxes(mailDir));
      console.log(`chatbridge approval listening on 127.0.0.1:${open.port}`);
      if (!stopped) {
        ticking = setInterval(tick, TICK_MS);
        tick();
      }
      return open;
    } catch (err) {
      if (stopped) return null;
      ticking = setTimeout(() => (listening = listen()), TICK_MS);
      // The plugin from before a reload may hold it for a moment.
      if (toldOfPort || performance.now() - startedAt < PORT_PATIENCE_MS) return null;
      toldOfPort = true;
      console.error(`chatbridge approval could not listen on 127.0.0.1:${port}`, err);
      server.notifications
        .send({
          title: "No WhatsApp, Zalo or email message can go out",
          body: `Another program holds port ${port} on this machine. Scheduled messages wait too, until it is free.`,
          key: "chatbridge-port",
        })
        .catch((failed: unknown) => console.error("chatbridge approval: no notification", failed));
      return null;
    }
  }
  listening = listen();

  return async () => {
    stopped = true;
    clearInterval(ticking);
    stopSettings();
    stopListening();
    notices.stop();
    sends.dispose();
    await (await listening)?.close();
  };
}
