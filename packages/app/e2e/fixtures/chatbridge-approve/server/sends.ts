import { randomBytes, randomUUID } from "node:crypto";
import { DONE_LINE_MS, OLD_AFTER_MS, type DecideInput, type Refusal, type SendCard } from "../shared/approval";
import type { Deliverer, DeliverJob, DeliverResult } from "./deliver";
import { digestOf, hashFile, hashParts, type SendBinding } from "./digest";
import { noticeFor } from "./notices";
import type { SendRecord, SendStore } from "./store";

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
  text: string;
  images: string[];
  files: string[];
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

type Content = Pick<SendRecord, "kind" | "platform" | "chatId" | "chatName" | "profile" | "text" | "attachments">;

/** What is asked for. A file allowed ahead of time counts by its path. */
function contentDigest(r: Content): string {
  const what = r.kind === "send" ? [digestOf(bindingOf(r))] : r.attachments.flatMap((a) => [a.kind, a.from]);
  return hashParts([r.kind, r.platform, r.chatId, r.chatName ?? "", r.profile, r.text, ...what]);
}

/** What was on the screen. The attempt counts too: "Send again" for the first try is no yes to a third one. */
function screenDigest(r: SendRecord): string {
  return hashParts([contentDigest(r), String(r.attempt?.n ?? 0)]);
}

function bindingOf(r: Pick<SendRecord, "platform" | "chatId" | "text" | "attachments">): SendBinding {
  const marks = (kind: "image" | "file") =>
    r.attachments.filter((a) => a.kind === kind).map((a) => ({ name: a.name, sha256: a.sha256 ?? "" }));
  return { platform: r.platform, chatId: r.chatId, text: r.text, images: marks("image"), files: marks("file") };
}

function sourcesOf(req: SendRequest): { kind: "image" | "file"; path: string }[] {
  return [
    ...req.images.map((path) => ({ kind: "image" as const, path })),
    ...req.files.map((path) => ({ kind: "file" as const, path })),
  ];
}

/** For a card that sends nothing itself: the names, no copies. */
function namesOf(req: SendRequest): SendRecord["attachments"] {
  return sourcesOf(req).map(({ kind, path }) => ({
    kind,
    name: path.split("/").pop() ?? path,
    from: path,
    path: null,
    size: null,
    sha256: null,
  }));
}

function newRecord(id: string, req: SendRequest, attachments: SendRecord["attachments"], now: number): SendRecord {
  return {
    v: 1,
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
    text: req.text,
    originalText: null,
    attachments,
    askedAt: now,
    state: "waiting",
    stateAt: now,
    attempt: null,
    maybeOut: false,
    error: null,
    msgIds: [],
    parts: partCount({ platform: req.platform, text: req.text, attachments }),
    allowedUntil: null,
    closed: false,
    ahead: false,
    notices: [],
  };
}

/** WhatsApp puts the text under the first picture; Zalo sends it as a message of its own. */
function partCount(r: Pick<SendRecord, "platform" | "text" | "attachments">): number {
  const captioned = r.platform === "wa" && r.attachments.some((a) => a.kind === "image");
  return r.attachments.length + (r.text.trim() !== "" && !captioned ? 1 : 0);
}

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
  private readonly listeners = new Set<() => void>();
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
        const attachments = req.kind === "allow" ? namesOf(req) : this.store.stage(id, sourcesOf(req));
        const record = newRecord(id, req, attachments, this.options.now());
        const same = grant ? undefined : this.sameOpenAsk(record);
        if (same) {
          this.store.remove(id);
          return same;
        }
        this.store.save(record); // the agent hears "waits" only when it does, also after a restart
        this.records.set(id, record);
        if (grant) {
          record.ahead = true;
          this.start(record);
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
      const record = newRecord(randomUUID(), req, namesOf(req), this.options.now());
      record.state = "missed";
      record.error = reason;
      record.maybeOut = maybeOut;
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
      if (input.action === "decline") {
        // From a screen that was behind: some of it may be in the chat, so "not sent" would be a lie.
        if (record.state === "unknown" || record.msgIds.length > 0) return "gone";
        this.end(record, "declined");
        return null;
      }
      if (input.seen !== screenDigest(record)) return "changed";
      if (input.action === "sent-already") {
        if (record.state !== "unknown") return "gone";
        this.end(record, "sent");
        return null;
      }
      // Part of it is in the chat already: sending it all again would double that part.
      if (record.msgIds.length > 0) return "gone";
      if (record.state === "unknown" && input.confirm !== "again") return "confirm-again";
      if (this.options.now() - record.askedAt > OLD_AFTER_MS && !input.confirm) return "confirm-old";
      if (record.kind === "allow") {
        this.allow(record);
        return null;
      }
      const text = input.text ?? record.text;
      if (text.trim() === "" && record.attachments.length === 0) return "empty";
      if (!this.filesUntouched(record)) {
        this.setState(record, "withdrawn", "the files on this machine changed after the card came up", true);
        this.store.dropFiles(record.id);
        return "files";
      }
      if (text !== record.text) {
        record.originalText ??= record.text;
        record.text = text;
        if (record.originalText === text) record.originalText = null;
        record.parts = partCount(record);
      }
      record.ahead = false;
      this.start(record);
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
    if (!record?.attempt || record.state !== "sending" || record.attempt.n !== entry.attempt) return false;
    if (record.attempt.consumedAt !== null) return false;
    record.attempt.consumedAt = this.options.now();
    try {
      this.store.save(record);
    } catch (err) {
      // The sender hears no, so nothing goes out.
      record.attempt.consumedAt = null;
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

  image(id: string, index: number): string | null {
    const file = this.records.get(id)?.attachments[index];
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
    this.tokens.clear();
    this.grants.clear();
    this.listeners.clear();
  }

  private start(record: SendRecord): void {
    const now = this.options.now();
    const before = { ...record };
    const n = (record.attempt?.n ?? 0) + 1;
    record.attempt = { n, startedAt: now, pid: null, consumedAt: null };
    try {
      this.setState(record, "sending", null);
    } catch (err) {
      Object.assign(record, before); // the disk refused it, so no token exists and nothing goes out
      throw err;
    }
    const token = randomBytes(32).toString("hex");
    this.tokens.set(token, {
      id: record.id,
      attempt: n,
      digest: digestOf(bindingOf(record)),
      expires: now + this.options.tokenTtlMs,
    });
    const paths = (kind: "image" | "file") =>
      record.attachments.flatMap((a) => (a.kind === kind && a.path ? [a.path] : []));
    const job: DeliverJob = {
      token,
      profile: record.profile,
      platform: record.platform,
      ref: record.ref,
      chat_id: record.chatId,
      chat_name: record.chatName,
      text: record.text,
      images: paths("image"),
      files: paths("file"),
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
    record.attempt.pid = run.pid;
    this.saveOrLog(record);
    void run.done.then((result) => {
      this.tokens.delete(token);
      this.settle(record, n, result);
    });
  }

  /** Files a sender's answer. Without one, "not sent" is only true when the token was never spent. */
  private settle(record: SendRecord, attempt: number, result: DeliverResult | null): void {
    if (record.state !== "sending" || record.attempt?.n !== attempt) return;
    if (result?.ok) {
      record.msgIds = result.msg_ids;
      this.end(record, "sent");
      return;
    }
    if (result?.chat_name !== undefined) record.chatName = result.chat_name;
    const spent = record.attempt.consumedAt !== null;
    record.msgIds = spent ? (result?.msg_ids ?? []) : [];
    const unsent = !spent || result?.not_sent === true;
    const error = result?.error ?? `Paseo restarted ${spent ? "while it was going out" : "before it went out"}`;
    if (!unsent) record.maybeOut = true;
    const unclear = !unsent || (record.maybeOut && record.msgIds.length === 0);
    this.setState(record, unclear ? "unknown" : "failed", error, true);
  }

  private recover(record: SendRecord): void {
    if (record.state === "allowed") {
      this.end(record, "lapsed");
    } else if (record.state === "sending") {
      const { n, pid } = record.attempt ?? { n: 0, pid: null };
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
    const attachments = [
      ...req.images.map((from) => ({ kind: "image" as const, from })),
      ...req.files.map((from) => ({ kind: "file" as const, from })),
    ].map((a) => ({ ...a, name: "", path: null, size: null, sha256: null }));
    const digest = contentDigest({ ...req, kind: "allow", attachments });
    const record = this.records.get(this.grants.get(digest) ?? "");
    this.grants.delete(digest);
    return record?.allowedUntil && record.allowedUntil > this.options.now() ? record : null;
  }

  private putAway(record: SendRecord): Refusal | null {
    const partly = record.msgIds.length > 0 && (record.state === "failed" || record.state === "unknown");
    if (record.state !== "sent" && record.state !== "allowed" && record.state !== "missed" && !partly) return "gone";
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

  private filesUntouched(record: SendRecord): boolean {
    try {
      return record.attachments.every((a) => a.path !== null && hashFile(a.path) === a.sha256);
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
    text: r.text,
    attachments: r.attachments.map(({ kind, name, size, path }) => ({ kind, name, size, path })),
    digest: screenDigest(r),
    askedAt: r.askedAt,
    state: r.state as SendCard["state"], // isOnScreen lets only card states through
    stateAt: r.stateAt,
    error: r.error,
    partsSent: r.msgIds.length,
    parts: r.parts,
    maybeOut: r.maybeOut,
    allowedUntil: r.allowedUntil,
  };
}
