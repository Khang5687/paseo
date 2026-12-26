import { randomBytes, randomUUID } from "node:crypto";
import {
  DONE_LINE_MS,
  OLD_AFTER_MS,
  isUnclear,
  isUnsent,
  type DecideInput,
  type Refusal,
  type SendCard,
} from "../shared/approval";
import type { Deliverer, DeliverJob, DeliverResult } from "./deliver";
import { digestOf, hashFile, hashParts, type SendBinding } from "./digest";
import { noticeFor } from "./notices";
import type { SendMessage, SendRecord, SendStore } from "./store";

export interface MessageRequest {
  text: string;
  images: string[];
  files: string[];
}

export interface SendRequest {
  kind: "send" | "allow";
  platform: string;
  ref: string;
  chatId: string;
  chatName: string | null;
  profile: string;
  agentId: string | null;
  qid: string | null;
  plannedAt: number | null;
  messages: MessageRequest[];
}

export interface SendsOptions {
  /** A token from a tap works once, within this long. */
  tokenTtlMs: number;
  /** A tap on "Allow once" covers one later send, within this long. */
  grantTtlMs: number;
  /** Finished sends stay answerable to `chat sends` this long. */
  keepMs: number;
  now(): number;
}

const MAX_WAITING = 100;
const OPEN = new Set<SendRecord["state"]>(["waiting", "sending", "failed", "unknown", "missed"]);

type MessageContent = Pick<SendMessage, "text" | "attachments">;
type Content = Pick<SendRecord, "kind" | "platform" | "chatId" | "chatName" | "profile"> & {
  messages: readonly (MessageContent & { state?: SendMessage["state"] })[];
};

/** What is asked for: every message in order. A file allowed ahead of time counts by its path. */
function contentDigest(r: Content): string {
  const kept = r.messages.filter((m) => m.state !== "removed");
  const what = (m: MessageContent) =>
    r.kind === "send" ? [digestOf(bindingOf(r, m))] : [String(m.attachments.length), ...m.attachments.flatMap((a) => [a.kind, a.from])];
  return hashParts([
    ...[r.kind, r.platform, r.chatId, r.chatName ?? "", r.profile, String(kept.length)],
    ...kept.flatMap((m) => [m.text, ...what(m)]),
  ]);
}

/**
 * What was on the screen. How far each message got counts too, and so do the attempts: "Send again" for the
 * first try is no yes to a third one.
 */
function screenDigest(r: SendRecord): string {
  return hashParts([contentDigest(r), String(r.attempts), ...r.messages.map((m) => m.state)]);
}

function bindingOf(r: Pick<SendRecord, "platform" | "chatId">, m: MessageContent): SendBinding {
  const marks = (kind: "image" | "file") =>
    m.attachments.filter((a) => a.kind === kind).map((a) => ({ name: a.name, sha256: a.sha256 ?? "" }));
  return { platform: r.platform, chatId: r.chatId, text: m.text, images: marks("image"), files: marks("file") };
}

function sourcesOf(req: MessageRequest): { kind: "image" | "file"; path: string }[] {
  return [
    ...req.images.map((path) => ({ kind: "image" as const, path })),
    ...req.files.map((path) => ({ kind: "file" as const, path })),
  ];
}

/** For a card that sends nothing itself: the names, no copies. */
function namesOf(req: MessageRequest): SendMessage["attachments"] {
  return sourcesOf(req).map(({ kind, path }) => ({
    kind,
    name: path.split("/").pop() ?? path,
    from: path,
    path: null,
    size: null,
    sha256: null,
  }));
}

function pathsOf(messages: readonly SendMessage[]): { images: string[]; files: string[] } {
  const paths = (kind: "image" | "file") =>
    messages.flatMap((m) => m.attachments).flatMap((a) => (a.kind === kind && a.path ? [a.path] : []));
  return { images: paths("image"), files: paths("file") };
}

type Attach = (message: MessageRequest, index: number) => SendMessage["attachments"];

function newRecord(id: string, req: SendRequest, attach: Attach, now: number): SendRecord {
  return {
    v: 2,
    id,
    kind: req.kind,
    platform: req.platform,
    ref: req.ref,
    chatId: req.chatId,
    chatName: req.chatName,
    profile: req.profile,
    agentId: req.agentId,
    qid: req.qid,
    plannedAt: req.plannedAt,
    messages: req.messages.map((message, index) => {
      const content = { text: message.text, attachments: attach(message, index) };
      return {
        ...content,
        originalText: null,
        state: "waiting",
        attempt: null,
        maybeOut: false,
        error: null,
        msgIds: [],
        parts: partCount(req.platform, content),
      };
    }),
    askedAt: now,
    state: "waiting",
    stateAt: now,
    attempts: 0,
    error: null,
    allowedUntil: null,
    closed: false,
    ahead: false,
    notices: [],
  };
}

/** WhatsApp puts the text under the first picture; Zalo sends it as a message of its own. */
function partCount(platform: string, m: MessageContent): number {
  const captioned = platform === "wa" && m.attachments.some((a) => a.kind === "image");
  return m.attachments.length + (m.text.trim() !== "" && !captioned ? 1 : 0);
}

const outcome = (m: SendMessage) => ({ state: m.state, partsSent: m.msgIds.length });
const unsentOf = (r: SendRecord): SendMessage[] => r.messages.filter((m) => isUnsent(outcome(m)));
const unclearOf = (r: SendRecord): SendMessage | undefined => r.messages.find((m) => isUnclear(outcome(m)));
const RESTARTED = "Paseo restarted in the middle, so the rest was not sent";

/**
 * Every send that waits for the owner, from the ask to its end. It goes out only through `decide`,
 * which the plugin exposes to the Paseo UI alone; the loopback server never calls it.
 */
export class Sends {
  private readonly records = new Map<string, SendRecord>();
  /** One-time tokens, in memory only: a restart leaves no yes behind. */
  private readonly tokens = new Map<string, { id: string; attempt: number; digest: string; expires: number }>();
  /** Allow-once taps: content digest -> the allow record. In memory only, for the same reason. */
  private readonly grants = new Map<string, string>();
  /**
   * The messages that follow the one that goes out now, by record. In memory only as well: after a restart the
   * rest waits for a new tap.
   */
  private readonly next = new Map<string, SendMessage[]>();
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  /** Asks and taps run one at a time, so two devices or two equal asks cannot both win. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SendStore,
    private readonly deliverer: Deliverer,
    private readonly options: SendsOptions,
  ) {
    for (const record of store.load()) this.records.set(record.id, record);
    for (const record of this.records.values()) this.recover(record);
    this.sweep();
  }

  /** Puts a card up, or answers with the one that already asks the same. Never waits for the tap. */
  request(req: SendRequest): Promise<SendRecord> {
    return this.oneAtATime(async () => {
      this.sweep();
      // One queue entry is one card for good. The queue asks again when it did not hear the answer, and by then
      // the owner may have sent it.
      const queued = this.ofQueue(req);
      if (queued) return queued;
      const grant = req.kind === "send" ? this.takeGrant(req) : null;
      if (!grant && this.waitingCount() >= MAX_WAITING) throw new Error(`${MAX_WAITING} sends already wait for a tap`);
      const id = randomUUID();
      try {
        const attach: Attach = (message, index) =>
          req.kind === "allow" ? namesOf(message) : this.store.stage(id, index, sourcesOf(message));
        const record = newRecord(id, req, attach, this.options.now());
        const same = grant ? undefined : this.sameOpenAsk(record);
        if (same) {
          this.store.remove(id);
          return same;
        }
        this.store.save(record); // the agent hears "waits" only when it does, also after a restart
        this.records.set(id, record);
        if (grant) {
          record.ahead = true;
          this.start(record, record.messages);
          this.setState(grant, "used", null);
        }
        this.changed();
        return record;
      } catch (err) {
        this.records.delete(id);
        this.store.remove(id);
        // The allowance was for this send and it never started, so it still stands.
        if (grant) this.grants.set(contentDigest(grant), grant.id);
        throw err;
      }
    });
  }

  /**
   * A queued send that never got to its card: refused at its planned time, or too late. Tells the agent and puts
   * up a card that only says so. `maybeOut`: the queue lost track of it, so it may have gone out. The queue asks
   * until it hears an answer, so once per entry.
   */
  missed(req: SendRequest, reason: string, maybeOut: boolean): Promise<SendRecord> {
    return this.oneAtATime(async () => {
      this.sweep();
      const known = this.ofQueue(req);
      if (known) return known;
      const record = newRecord(randomUUID(), req, namesOf, this.options.now());
      record.state = "missed";
      record.error = reason;
      for (const message of record.messages) message.maybeOut = maybeOut;
      this.addNotice(record);
      this.store.save(record);
      this.records.set(record.id, record);
      this.changed();
      return record;
    });
  }

  /** The owner's tap. */
  decide(input: DecideInput): Promise<Refusal | null> {
    return this.oneAtATime(async () => {
      const record = this.records.get(input.id);
      if (!record || record.closed) return "gone";
      if (input.action === "close") return this.putAway(record);
      if (record.state !== "waiting" && record.state !== "failed" && record.state !== "unknown") return "gone";
      const unsent = unsentOf(record);
      const unclear = unclearOf(record);
      if (input.action === "decline") {
        // From a screen that was behind: it may be in the chat, so "not sent" would be a lie.
        if (unclear || unsent.length === 0) return "gone";
        this.end(record, "declined");
        return null;
      }
      if (input.seen !== screenDigest(record)) return "changed";
      if (input.action === "sent-already") {
        if (!unclear) return "gone";
        Object.assign(unclear, { state: "sent", maybeOut: false, error: null });
        this.conclude(record, null, false);
        return null;
      }
      // What is in the chat already, also in part, never goes out again.
      if (!unclear && unsent.length === 0) return "gone";
      if (unclear && input.confirm !== "again") return "confirm-again";
      if (this.options.now() - record.askedAt > OLD_AFTER_MS && !input.confirm) return "confirm-old";
      if (record.kind === "allow") {
        this.allow(record);
        return null;
      }
      const changes = new Map(input.changes?.map(({ index, text }) => [record.messages[index], text]));
      if ([...changes.keys()].some((m) => !m || !unsent.includes(m))) return "changed";
      const kept = unsent.filter((m) => changes.get(m) !== null);
      const isEmpty = (m: SendMessage) => (changes.get(m) ?? m.text).trim() === "" && m.attachments.length === 0;
      const going = unclear ? [unclear, ...kept] : kept;
      if (going.length === 0 || kept.some(isEmpty)) return "empty";
      if (!this.filesUntouched(going)) {
        this.setState(record, "withdrawn", "the files on this machine changed after the card came up", true);
        this.store.dropFiles(record.id);
        return "files";
      }
      for (const [message, text] of changes) {
        if (!message) continue;
        if (text === null) message.state = "removed";
        else if (text !== message.text) {
          message.originalText ??= message.text;
          message.text = text;
          if (message.originalText === text) message.originalText = null;
          message.parts = partCount(record.platform, message);
        }
      }
      record.ahead = false;
      this.start(record, going);
      return null;
    });
  }

  /** The agent takes its own ask back. Only while nothing left. */
  withdraw(id: string, profile: string): Promise<boolean> {
    return this.oneAtATime(async () => {
      const record = this.records.get(id);
      if (!record || record.profile !== profile || record.state !== "waiting") return false;
      this.setState(record, "withdrawn", null);
      this.store.dropFiles(id);
      return true;
    });
  }

  /**
   * Spends a token. True only once, only for exactly what the tap covered, and only after the fact is
   * on disk: a crash right after can then never look like "not sent".
   */
  consume(token: string, sending: SendBinding): boolean {
    const entry = this.tokens.get(token);
    this.tokens.delete(token);
    if (!entry || entry.expires <= this.options.now() || entry.digest !== digestOf(sending)) return false;
    const record = this.records.get(entry.id);
    const attempt = record?.messages.find((m) => m.state === "sending")?.attempt;
    if (!record || !attempt || attempt.n !== entry.attempt || attempt.consumedAt !== null) return false;
    attempt.consumedAt = this.options.now();
    try {
      this.store.save(record);
    } catch (err) {
      // The sender hears no, so nothing goes out.
      attempt.consumedAt = null;
      console.error("chatbridge approval: could not write the yes down; refused", err);
      return false;
    }
    return true;
  }

  find(id: string, profile: string): SendRecord | null {
    const record = this.records.get(id);
    return record?.profile === profile ? record : null;
  }

  list(profile: string): SendRecord[] {
    this.sweep();
    return [...this.records.values()].filter((r) => r.profile === profile);
  }

  image(id: string, message: number, index: number): string | null {
    const file = this.records.get(id)?.messages[message]?.attachments[index];
    return file?.kind === "image" ? file.path : null;
  }

  cards(): SendCard[] {
    const now = this.options.now();
    return [...this.records.values()].filter((r) => isOnScreen(r, now)).map(toCard);
  }

  /** Notices the asking agents still have to hear, oldest first. */
  untold(): { record: SendRecord; notice: SendRecord["notices"][number] }[] {
    return [...this.records.values()].flatMap((record) =>
      record.notices.filter((n) => !n.done).map((notice) => ({ record, notice })),
    );
  }

  told(record: SendRecord, noticeId: string): void {
    if (this.disposed) return; // it is told once more, under the same id, and this record is no longer the true one
    const notice = record.notices.find((n) => n.id === noticeId);
    if (!notice) return;
    notice.done = true;
    this.saveOrLog(record);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Lets go of every yes in memory. A sender that runs keeps running; the next start picks it up. */
  dispose(): void {
    this.disposed = true;
    this.next.clear();
    this.tokens.clear();
    this.grants.clear();
    this.listeners.clear();
  }

  /** Sends the first of `going`. The others follow one by one, each after the one before is known to be out. */
  private start(record: SendRecord, going: readonly SendMessage[]): void {
    const [message, ...rest] = going;
    if (!message) return;
    const now = this.options.now();
    const before = { record: { ...record }, message: { ...message } };
    const n = record.attempts + 1;
    record.attempts = n;
    Object.assign(message, { state: "sending", error: null, attempt: { n, startedAt: now, pid: null, consumedAt: null } });
    try {
      this.setState(record, "sending", null);
    } catch (err) {
      // The disk refused it, so no token exists and nothing goes out.
      Object.assign(record, before.record);
      Object.assign(message, before.message);
      this.changed(); // his edits stay, so the screen has to show them
      throw err;
    }
    this.next.set(record.id, rest);
    const token = randomBytes(32).toString("hex");
    this.tokens.set(token, {
      id: record.id,
      attempt: n,
      digest: digestOf(bindingOf(record, message)),
      expires: now + this.options.tokenTtlMs,
    });
    const job: DeliverJob = {
      token,
      profile: record.profile,
      platform: record.platform,
      ref: record.ref,
      chat_id: record.chatId,
      chat_name: record.chatName,
      text: message.text,
      ...pathsOf([message]),
      to_check: pathsOf(going),
      qid: record.qid,
    };
    let run: ReturnType<Deliverer["run"]>;
    try {
      run = this.deliverer.run(this.store.dir(record.id), n, job);
    } catch (err) {
      this.tokens.delete(token);
      this.settle(record, n, { ok: false, msg_ids: [], error: `the sender did not start (${String(err)})`, not_sent: true });
      return;
    }
    if (message.attempt) message.attempt.pid = run.pid;
    this.saveOrLog(record);
    void run.done.then((result) => {
      this.tokens.delete(token);
      this.settle(record, n, result);
    });
  }

  /** Files a sender's answer. Without one, "not sent" is only true when the token was never spent. */
  private settle(record: SendRecord, attempt: number, result: DeliverResult | null): void {
    if (this.disposed) return; // the plugin that runs now reads the same answer from disk
    const message = record.messages.find((m) => m.state === "sending");
    if (!message?.attempt || message.attempt.n !== attempt) return;
    const rest = this.next.get(record.id) ?? [];
    this.next.delete(record.id);
    if (result?.ok) {
      Object.assign(message, { state: "sent", msgIds: result.msg_ids, maybeOut: false });
      this.goOn(record, rest);
      return;
    }
    if (result?.chat_name !== undefined) record.chatName = result.chat_name;
    const spent = message.attempt.consumedAt !== null;
    message.msgIds = spent ? (result?.msg_ids ?? []) : [];
    const unsent = !spent || result?.not_sent === true;
    const error = result?.error ?? `Paseo restarted ${spent ? "while it was going out" : "before it went out"}`;
    if (!unsent) message.maybeOut = true;
    const state = !unsent || (message.maybeOut && message.msgIds.length === 0) ? "unknown" : "failed";
    Object.assign(message, { state, error });
    this.setState(record, state, error, true);
  }

  private goOn(record: SendRecord, rest: readonly SendMessage[]): void {
    if (rest.length === 0) return this.conclude(record, unsentOf(record).length > 0 ? RESTARTED : null, true);
    try {
      this.start(record, rest);
    } catch (err) {
      this.conclude(record, `the next one could not start (${String(err)})`, true);
    }
  }

  /** Nothing goes out any more: either all of it is in the chat, or it stopped before. */
  private conclude(record: SendRecord, reason: string | null, tell: boolean): void {
    if (record.messages.every((m) => m.state === "sent" || m.state === "removed")) return this.end(record, "sent");
    const why = reason ?? record.messages.find((m) => m.error)?.error ?? null;
    this.setState(record, "failed", why, tell);
  }

  private recover(record: SendRecord): void {
    if (record.state === "allowed") {
      this.end(record, "lapsed");
    } else if (record.state === "sending") {
      const { n, pid } = record.messages.find((m) => m.state === "sending")?.attempt ?? { n: 0, pid: null };
      void this.deliverer.resume(this.store.dir(record.id), n, pid).then((result) => this.settle(record, n, result));
    }
  }

  private allow(record: SendRecord): void {
    const now = this.options.now();
    record.allowedUntil = now + this.options.grantTtlMs;
    this.grants.set(contentDigest(record), record.id);
    this.setState(record, "allowed", null, true);
  }

  /** Spends the allowance that covers exactly this send, if the owner gave one. */
  private takeGrant(req: SendRequest): SendRecord | null {
    const messages = req.messages.map((m) => ({ text: m.text, attachments: namesOf(m) }));
    const digest = contentDigest({ ...req, kind: "allow", messages });
    const record = this.records.get(this.grants.get(digest) ?? "");
    this.grants.delete(digest);
    return record?.allowedUntil && record.allowedUntil > this.options.now() ? record : null;
  }

  private putAway(record: SendRecord): Refusal | null {
    const stopped = record.state === "failed" || record.state === "unknown";
    const settled = stopped && !unclearOf(record) && unsentOf(record).length === 0;
    if (record.state !== "sent" && record.state !== "allowed" && record.state !== "missed" && !settled) return "gone";
    record.closed = true;
    this.saveOrLog(record);
    this.store.dropFiles(record.id);
    this.changed();
    return null;
  }

  private end(record: SendRecord, state: "sent" | "declined" | "lapsed"): void {
    this.setState(record, state, null, true);
    this.store.dropFiles(record.id);
  }

  private setState(record: SendRecord, state: SendRecord["state"], error: string | null, tell = false): void {
    record.state = state;
    record.stateAt = this.options.now();
    record.error = error;
    if (tell) this.addNotice(record);
    if (state === "sending") this.store.save(record);
    else this.saveOrLog(record);
    this.changed();
  }

  private addNotice(record: SendRecord): void {
    const text = noticeFor(record);
    if (text) record.notices.push({ id: `${record.id}-${record.notices.length + 1}`, text, at: record.stateAt, done: false });
  }

  private ofQueue({ qid, profile }: SendRequest): SendRecord | undefined {
    return qid === null ? undefined : [...this.records.values()].find((r) => r.qid === qid && r.profile === profile);
  }

  /**
   * For what is safe to lose: read back after a crash, the older state on disk is never a yes, and a
   * spent token was written before the sender started.
   */
  private saveOrLog(record: SendRecord): void {
    try {
      this.store.save(record);
    } catch (err) {
      console.error(`chatbridge approval: could not save send ${record.id}`, err);
    }
  }

  private filesUntouched(messages: readonly SendMessage[]): boolean {
    try {
      return messages.flatMap((m) => m.attachments).every((a) => a.path !== null && hashFile(a.path) === a.sha256);
    } catch {
      return false; // gone or unreadable
    }
  }

  private sameOpenAsk(wanted: SendRecord): SendRecord | undefined {
    const digest = contentDigest(wanted);
    return [...this.records.values()].find(
      (r) =>
        (r.state === "waiting" || r.state === "sending") &&
        r.kind === wanted.kind &&
        r.profile === wanted.profile &&
        r.agentId === wanted.agentId &&
        r.qid === wanted.qid &&
        contentDigest(r) === digest,
    );
  }

  private waitingCount(): number {
    return [...this.records.values()].filter((r) => r.state === "waiting").length;
  }

  /** Drops what is over: old finished sends, and allowances nobody used. */
  private sweep(): void {
    const now = this.options.now();
    for (const record of this.records.values()) {
      if (record.state === "allowed" && (record.allowedUntil ?? 0) <= now) {
        this.grants.delete(contentDigest(record));
        this.end(record, "lapsed");
      }
      const over = record.closed || (!OPEN.has(record.state) && record.state !== "allowed");
      if (!over || now - record.stateAt < this.options.keepMs) continue;
      this.records.delete(record.id);
      this.store.remove(record.id);
    }
    for (const [token, t] of this.tokens) if (t.expires <= now) this.tokens.delete(token);
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

function isOnScreen(r: SendRecord, now: number): boolean {
  if (r.closed) return false;
  if (OPEN.has(r.state)) return true;
  return (r.state === "sent" || r.state === "allowed") && now - r.stateAt < DONE_LINE_MS;
}

function toCard(r: SendRecord): SendCard {
  return {
    id: r.id,
    kind: r.kind,
    platform: r.platform,
    chatName: r.chatName,
    chatId: r.chatId,
    profile: r.profile,
    agentId: r.agentId,
    plannedAt: r.plannedAt,
    messages: r.messages.flatMap(({ text, attachments, state, msgIds, parts }, index) =>
      state === "removed"
        ? []
        : [
            {
              ...{ index, text, state, parts, partsSent: msgIds.length },
              attachments: attachments.map(({ kind, name, size, path }) => ({ kind, name, size, path })),
            },
          ],
    ),
    digest: screenDigest(r),
    askedAt: r.askedAt,
    state: r.state as SendCard["state"], // isOnScreen lets only card states through
    stateAt: r.stateAt,
    error: r.error,
    maybeOut: r.messages.some((m) => m.maybeOut),
    allowedUntil: r.allowedUntil,
  };
}
