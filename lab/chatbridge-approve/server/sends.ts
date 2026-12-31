import { randomBytes, randomUUID } from "node:crypto";
import {
  DONE_LINE_MS,
  MAX_AHEAD_MS,
  OLD_AFTER_MS,
  isApproved,
  isOpen,
  titleOf,
  waitsForJob,
  type DecideInput,
  type JobTerms,
  type Refusal,
  type SendCard,
} from "../shared/approval";
import { EMAIL, subjectOf } from "../shared/mail";
import { applyChanges, checkJob, checkMail, checkShows, newRecord, type SendRequest, type Stage } from "./ask";
import {
  bindingDigest,
  bindingOf,
  contentDigest,
  gapsOf,
  isUnclearMessage,
  isUnsentMessage,
  keptOf,
  notesOf,
  partCount,
  pathsOf,
  screenDigest,
  toCard,
  yesDigest,
  type Binding,
} from "./content";
import type { Deliverer, DeliverJob, DeliverResult } from "./deliver";
import { hashFile } from "./digest";
import { foreignWords, putIn, readFill, tooMuch, type FillRequest } from "./fill";
import { noticeFor } from "./notices";
import type { OwnerEdit } from "./owner-edits";
import { REWRITE_MS, askForRewrite, dropNotice, keepBraces, notedOf, putHisWordsBack, readEdit, settleRewrite, takeEdit, type EditRequest } from "./rewrite";
import { filesOf, isPngOrJpeg, isTooBigPicture, markOf, tooMuchMail, type Attachment, type SendMessage, type SendRecord, type SendStore } from "./store";
import { clockOf, dueAfter } from "./when";
import type { YesBook } from "./yes";

export interface SendsOptions {
  /** A one-time token works once, within this long. */
  tokenTtlMs: number;
  /** Finished sends stay answerable to `chat sends` this long. */
  keepMs: number;
  /** What a send that waits for a job starts with. */
  terms(): JobTerms;
  /** Takes the words he changed in a message that is out. Must not throw. */
  keepEdit(edit: OwnerEdit): void;
  now(): number;
  /** Milliseconds that really went by, whatever the clock says. */
  uptime(): number;
}

const MAX_OPEN = 100;
/** On the Sends page. */
const MAX_ENDED = 100;
/** Past its time by more than this it may be old news: he is asked again. */
const MAX_LATE_MS = 2 * 60 * 60 * 1000;
/** The next look at a send comes well within this. */
const ON_TIME_MS = 60 * 1000;
/** A file that was written to this short ago may be half done. */
const SETTLE_MS = 10 * 1000;

const RESTARTED = "Paseo restarted in the middle, so the rest was not sent";
const NO_FIT = "what is kept here does not fit your yes any more";
const NOTE_LEFT = "it still holds a note to the agent";

/**
 * Every send, from the ask to its end. It goes out on his tap through `decide`, which the plugin exposes to the
 * Paseo UI alone, or in `tick` on a yes he gave there before. The loopback server calls neither.
 */
export class Sends {
  private readonly records = new Map<string, SendRecord>();
  /** One-time tokens, in memory only. A yes to a later send makes one only when it starts. */
  private readonly tokens = new Map<string, { id: string; attempt: number; digest: string; expires: number }>();
  /**
   * The messages that follow the one that goes out now, by record. In memory only as well: after a restart the
   * rest waits for a new tap.
   */
  private readonly next = new Map<string, SendMessage[]>();
  /** When he was told about a finished message, in `uptime`: a clock that is set ahead must not eat his wait. */
  private readonly toldAt = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  /** Asks, taps and ticks run one at a time, so two devices or two equal asks cannot both win. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SendStore,
    private readonly yes: YesBook,
    private readonly deliverer: Deliverer,
    private readonly options: SendsOptions,
  ) {
    for (const record of store.load()) this.records.set(record.id, record);
    yes.keepOnly(new Set([...this.records.values()].flatMap((r) => (isApproved(r.state) ? [r.id] : []))));
    for (const record of this.records.values()) this.recover(record);
    this.sweep();
  }

  /** Puts a card up, or answers with the one that already asks the same. Never waits for the tap. */
  request(req: SendRequest): Promise<SendRecord> {
    return this.oneAtATime(async () => {
      this.sweep();
      checkJob(req);
      checkMail(req);
      if ([...this.records.values()].filter((r) => isOpen(r.state)).length >= MAX_OPEN) {
        throw new Error(`${MAX_OPEN} sends are open already`);
      }
      const id = randomUUID();
      try {
        const stage: Stage = (...file) => this.store.stage(id, ...file);
        const record = newRecord(id, req, stage, this.options.terms(), this.options.now());
        const [heavy] = record.messages.flatMap((m) => tooMuchMail(record.platform, m.attachments.map(({ size }) => size)) ?? []);
        if (heavy !== undefined) throw new Error(`${heavy}. Send fewer files, or a link to them`);
        const same = this.sameOpenAsk(record);
        if (same) {
          this.store.remove(id);
          return same;
        }
        this.store.save(record); // the agent hears "waits" only when it does, also after a restart
        this.records.set(id, record);
        this.changed();
        return record;
      } catch (err) {
        this.records.delete(id);
        this.store.remove(id);
        throw err;
      }
    });
  }

  /**
   * The agent's job is done. Its values and files go where he saw the blanks, and nowhere else. On his yes from
   * before, the countdown can start; what that yes did not cover goes back to him.
   */
  fill(req: FillRequest): Promise<SendRecord> {
    return this.oneAtATime(async () => {
      const record = this.records.get(req.id);
      if (!record || record.profile !== req.profile) throw new Error(`no send ${req.id} in profile ${req.profile}`);
      const { values, slots } = readFill(record, req);
      const early = record.state === "armed";
      const why = [
        ...foreignWords(req),
        ...tooMuch(values, record.job?.sentence ?? null),
        // Asked before anything in the record changes: this is what the yes was for.
        ...(early && !this.yes.holds(record.id, yesDigest(record)) ? [NO_FIT] : []),
        ...(early ? this.tooLate(record) : []),
        ...(early && record.editingSince !== null ? ["not sent, because you were changing it when the job was done"] : []),
      ];
      const staged = slots.map(({ message, at, from }) => ({
        message,
        at,
        file: this.store.stage(record.id, record.messages.indexOf(message), at, message.attachments[at].kind, from),
      }));
      // Nothing in the record changed yet, so the agent can hand in the right one.
      const fake = staged.find(({ file }) => file.kind === "image" && file.path !== null && !isPngOrJpeg(file.path));
      if (fake) {
        throw new Error(`${fake.file.name} is no PNG or JPEG inside, and the card promises a picture. Save it as a real one under this name and run the fill again`);
      }
      const big = staged.find(({ file }) => file.kind === "image" && file.path !== null && isTooBigPicture(record.platform, file.path));
      if (big) {
        throw new Error(`${big.file.name} is over 16 MB, the most WhatsApp takes for a picture. Make it smaller under this name and run the fill again`);
      }

      await this.orAsBefore(record, () => {
        for (const { message, at, file } of staged) message.attachments[at] = { ...file, later: true };
        // Only what the agent brings: his own words are his, and the agent cannot change them.
        if (record.platform === EMAIL) Object.values(values).forEach(checkShows);
        putIn(record, values);
        for (const message of keptOf(record)) {
          const heavy = tooMuchMail(record.platform, filesOf(message).map(({ size }) => size));
          if (heavy !== null) throw new Error(`${heavy}. Make them smaller and run the fill again`);
          if (message.mail && !subjectOf(message.text)) throw new Error("the subject of an email is one line, so a blank in it takes no line break. Run the fill again");
          message.parts = partCount(record.platform, message);
        }
        if (record.job) record.job.done = true;
        if (early && why.length === 0) this.approve(record, "holding", null);
        // One that ran out before says so already.
        else this.backToHim(record, why.join("; ") || record.error, false); // the answer to this call tells the agent
      });
      return record;
    });
  }

  /** The agent's edit after his notes. The card goes back to him with it, and waits for his tap. */
  edit(req: EditRequest): Promise<SendRecord> {
    return this.oneAtATime(async () => {
      const record = this.records.get(req.id);
      if (!record || record.profile !== req.profile) throw new Error(`no send ${req.id} in profile ${req.profile}`);
      const { message, text } = readEdit(record, req);
      await this.orAsBefore(record, () => {
        if (takeEdit(record, message, text)) return this.endRewrite(record, "done", null);
        this.store.save(record);
        this.changed();
      });
      return record;
    });
  }

  /** Nobody is in the chat that wrote it, so nobody edits it. */
  agentGone(id: string): Promise<void> {
    return this.oneAtATime(async () => {
      const record = this.records.get(id);
      if (this.disposed || record?.state !== "rewriting") return;
      this.endRewrite(record, "no-answer", "the chat that wrote it is gone, so no agent can edit it");
    });
  }

  /** The card is his again. Without an edit it holds his own words, notes and all. */
  private endRewrite(record: SendRecord, ended: "done" | "no-answer" | "taken-back", why: string | null): void {
    const { rewrite } = record;
    if (!rewrite) return;
    if (ended !== "done") putHisWordsBack(record);
    record.rewrite = ended === "taken-back" ? null : { ...rewrite, ended };
    dropNotice(record);
    record.askedAt = this.options.now();
    this.setState(record, rewrite.from, why ?? rewrite.error);
  }

  /** Paseo took the notification about a finished message: his time to stop it starts now. */
  ownerTold(id: string): Promise<void> {
    return this.oneAtATime(async () => {
      const record = this.records.get(id);
      if (this.disposed || !record?.job || record.state !== "holding" || record.due !== null) return;
      if (!this.yes.holds(id, yesDigest(record))) return this.backToHim(record, NO_FIT);
      const [late] = this.tooLate(record);
      if (late !== undefined) return this.backToHim(record, late);
      const due = dueAfter(this.options.now(), record.job);
      this.toldAt.set(id, this.options.uptime());
      await this.orAsBefore(record, () => this.approve(record, "holding", due));
    });
  }

  /** Starts what is due, and gives back to him what his yes no longer covers. */
  tick(): Promise<void> {
    return this.oneAtATime(async () => {
      for (const record of [...this.records.values()]) {
        if (this.disposed) return;
        if (record.state === "rewriting" && this.options.now() - (record.rewrite?.since ?? 0) >= REWRITE_MS) {
          this.endRewrite(record, "no-answer", `the agent did not edit it within ${REWRITE_MS / 60_000} minutes`);
        }
        if (!isApproved(record.state)) continue;
        try {
          this.look(record);
        } catch (err) {
          console.error(`chatbridge approval: send ${record.id} could not go out by itself`, err);
          this.backToHim(record, `it could not go out by itself (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    });
  }

  private look(record: SendRecord): void {
    const now = this.options.now();
    if (!this.yes.holds(record.id, yesDigest(record))) return this.backToHim(record, NO_FIT);
    // From a plugin that did not know notes yet.
    if (notedOf(record).length > 0) return this.backToHim(record, NOTE_LEFT);
    if (record.state === "armed" && this.isOver(record)) return this.backToHim(record, this.ranOut(record));
    if (this.waitsOn(record)) return;
    const files = this.takeNewerFiles(record, now);
    if (files === "in-work") return;
    if (files.length > 0) {
      return this.backToHim(record, `${files.join(" and ")} changed after your yes, and this is the new one`);
    }
    if (record.due === null || now < record.due) return;
    if (record.editingSince !== null) return this.backToHim(record, "not sent, because you were changing it when its time came");
    if (record.state === "holding" && record.job) {
      // The machine slept over its time. That can be the middle of the night by now, or after his yes.
      const [late] = now - record.due > ON_TIME_MS ? this.tooLate(record) : [];
      if (late !== undefined) return this.backToHim(record, late);
      const morning = dueAfter(now, { waitMs: 0, anyHour: record.job.anyHour });
      if (morning > now) {
        if (morning > (record.job.validUntil ?? 0)) return this.backToHim(record, this.endsBeforeMorning(record));
        return this.approve(record, "holding", morning);
      }
    }
    if (now - record.due > MAX_LATE_MS) {
      return this.backToHim(record, `it was for ${clockOf(record.due, now)}, and Paseo was not running then`);
    }
    if (!this.filesUntouched(unsentOf(record))) return this.backToHim(record, "its files on this machine changed");
    // The yes is off the disk before anything starts. A crash from here on asks him again.
    if (!this.yes.take(record.id, yesDigest(record))) return this.backToHim(record, NO_FIT);
    record.byItself = true;
    record.due = null;
    this.start(record, unsentOf(record));
  }

  /** The owner's tap. */
  decide(input: DecideInput): Promise<Refusal | null> {
    return this.oneAtATime(async () => {
      const record = this.records.get(input.id);
      if (!record || record.closed) return "gone";
      if (input.action === "close") return this.putAway(record);
      if (!isOpen(record.state) || record.state === "sending") return "gone";
      const unclear = record.messages.find(isUnclearMessage);
      // The next three only hold a send back, so they count from any screen.
      if (input.action === "stop") {
        if (record.state === "rewriting") {
          this.endRewrite(record, "taken-back", null);
          return null;
        }
        if (!isApproved(record.state)) return "gone";
        this.backToHim(record, null);
        return null;
      }
      if (input.action === "edit") {
        if (record.state !== "scheduled" && record.state !== "armed") return "gone";
        record.editingSince = input.editing ? this.options.now() : null;
        this.saveOrLog(record);
        return null;
      }
      if (input.action === "learn") {
        // No part of a yes: no digest holds it, so every screen, yes and countdown stays as it is.
        await this.orAsBefore(record, () => {
          record.learn = input.learn ?? record.learn;
          this.store.save(record);
        });
        this.changed();
        return null;
      }
      if (input.action === "decline") {
        // From a screen that was behind: it may be in the chat, so "not sent" would be a lie.
        if (unclear || unsentOf(record).length === 0) return "gone";
        dropNotice(record);
        this.end(record, "declined");
        return null;
      }
      if (input.seen !== screenDigest(record)) return "changed";
      if (record.state === "rewriting") return "gone";
      if (input.action === "sent-already") {
        if (!unclear) return "gone";
        Object.assign(unclear, { state: "sent", maybeOut: false, error: null });
        this.keepEdit(record, unclear);
        this.conclude(record, null, false);
        return null;
      }
      const before = structuredClone(record);
      const no = await this.orAsBefore(record, () => input.action === "rewrite" ? this.sendNotes(record, input, unclear) : this.goAhead(record, input, unclear));
      if (no !== null && no !== "files") Object.assign(record, before);
      return no;
    });
  }

  /** His notes go to the agent, and nothing goes out. A refusal can leave the record half changed too. */
  private sendNotes(record: SendRecord, input: DecideInput, unclear: SendMessage | undefined): Refusal | null {
    const { state } = record;
    if (unclear || (state !== "waiting" && state !== "armed" && state !== "scheduled" && state !== "failed")) return "gone";
    if (record.agentId === null) return "no-agent";
    const no = applyChanges(record, input.changes ?? []);
    if (no) return no;
    if (notedOf(record).length === 0) return "changed";
    askForRewrite(record, this.options.now());
    this.yes.drop(record.id);
    if (record.job) record.job.validUntil = null;
    Object.assign(record, { due: null, editingSince: null });
    this.setState(record, "rewriting", null, true);
    return null;
  }

  /** His yes, for now or for later. A refusal can leave the record half changed: the caller puts it back. */
  private goAhead(record: SendRecord, input: DecideInput, unclear: SendMessage | undefined): Refusal | null {
    const now = this.options.now();
    const approved = isApproved(record.state);
    // An app that still runs the card from before emails cannot have shown him who gets it.
    if (!input.knowsMail && record.messages.some(({ mail }) => mail !== null)) return "changed";
    // What is in the chat already, also in part, never goes out again.
    if (!unclear && unsentOf(record).length === 0) return "gone";
    if (input.action === "send") {
      if (unclear && input.confirm !== "again") return "confirm-again";
      if (!approved && now - record.askedAt > OLD_AFTER_MS && !input.confirm) return "confirm-old";
    } else if (record.state !== "waiting" && !approved) return "gone";

    const no = applyChanges(record, input.changes ?? []);
    if (no) return no;
    const going = unclear ? [unclear, ...unsentOf(record)] : unsentOf(record);
    if (!keepBraces(record, going, input.confirm)) return "notes";
    if (input.action !== "when-done" && gapsOf(record, going).length > 0) return "gaps";
    if (!this.filesUntouched(going)) {
      this.yes.drop(record.id);
      this.setState(record, "withdrawn", "the files on this machine changed after the card came up", true);
      this.store.dropFiles(record.id);
      return "files";
    }
    settleRewrite(record);
    if (input.action === "send") {
      this.yes.drop(record.id);
      Object.assign(record, { byItself: false, due: null, editingSince: null });
      this.start(record, going);
      return null;
    }
    // He looks at the plugin's copies. From now on a newer file on the agent's side asks him again.
    for (const file of going.flatMap(filesOf)) file.fromMark = markOf(file.from);
    if (input.action === "when-done") {
      if (!record.job || record.job.done) return "gone";
      Object.assign(record.job, input.terms);
      record.job.validUntil = now + record.job.validMs;
      this.approve(record, "armed", null, true);
      return null;
    }
    if (waitsForJob(record)) return "gaps";
    const { at } = input;
    if (at === undefined || at <= now || at > now + MAX_AHEAD_MS) return "past";
    record.at = at;
    this.approve(record, "scheduled", at, true);
    this.deliverer.wakeFor(at);
    return null;
  }

  /** The agent takes its own ask back. Only while nothing left. */
  withdraw(id: string, profile: string): Promise<boolean> {
    return this.oneAtATime(async () => {
      const record = this.records.get(id);
      if (!record || record.profile !== profile) return false;
      const nothingLeft = record.state === "waiting" || (record.state === "rewriting" && record.rewrite?.from === "waiting") || isApproved(record.state);
      if (!nothingLeft) return false;
      this.yes.drop(id);
      dropNotice(record);
      this.setState(record, "withdrawn", null);
      this.store.dropFiles(id);
      return true;
    });
  }

  /**
   * Spends a token. True only once, only for exactly what the yes covered, and only after the fact is
   * on disk: a crash right after can then never look like "not sent".
   */
  consume(token: string, sending: Binding): boolean {
    const entry = this.tokens.get(token);
    this.tokens.delete(token);
    if (!entry || entry.expires <= this.options.now() || entry.digest !== bindingDigest(sending)) return false;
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

  /** The open ones, and those that went out a moment ago. */
  cards(): SendCard[] {
    const now = this.options.now();
    return [...this.records.values()]
      .filter((r) => !r.closed && (isOpen(r.state) || (r.state === "sent" && now - r.stateAt < DONE_LINE_MS)))
      .map(toCard);
  }

  /** The open ones, then what ended in the last week, the newest first. */
  all(): SendCard[] {
    this.sweep();
    const ended = [...this.records.values()].filter((r) => r.closed || !isOpen(r.state));
    ended.sort((a, b) => b.stateAt - a.stateAt);
    const open = [...this.records.values()].filter((r) => !ended.includes(r));
    return [...open, ...ended.slice(0, MAX_ENDED)].map(toCard);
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

  /** Lets go of every token. The yeses to later sends stay on the disk, and a sender that runs keeps running. */
  dispose(): void {
    this.disposed = true;
    this.next.clear();
    this.tokens.clear();
    this.listeners.clear();
  }

  /** Sends the first of `going`. The others follow one by one, each after the one before is known to be out. */
  private start(record: SendRecord, going: readonly SendMessage[]): void {
    const [message, ...rest] = going;
    if (!message) return;
    // Every way out comes through here.
    if (notesOf(record, message).length > 0) throw new Error(NOTE_LEFT);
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
      this.changed();
      throw err;
    }
    this.next.set(record.id, rest);
    const token = randomBytes(32).toString("hex");
    const binding = bindingOf(record, message);
    this.tokens.set(token, {
      id: record.id,
      attempt: n,
      digest: bindingDigest(binding),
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
      ...(binding.mail ? { mail: binding.mail } : {}),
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
      this.keepEdit(record, message);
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

  /** It is out, that is sure now. Before the record says so on disk: a crash in between does it again, under the same id. */
  private keepEdit(record: SendRecord, message: SendMessage): void {
    const { originalText: agentText, text: ownText, notes } = message;
    if (!record.learn || agentText === null) return;
    this.options.keepEdit({
      id: `${record.id}-${record.messages.indexOf(message) + 1}`,
      at: this.options.now(),
      source: record.platform === "wa" ? "whatsapp" : record.platform,
      to: titleOf(record),
      agentText,
      ownText,
      ...(notes.length > 0 ? { notes } : {}),
    });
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
    if (record.state !== "sending") return;
    const { n, pid } = record.messages.find((m) => m.state === "sending")?.attempt ?? { n: 0, pid: null };
    void this.deliverer.resume(this.store.dir(record.id), n, pid).then((result) => this.settle(record, n, result));
  }

  /**
   * Keeps his yes for later. The send is on the disk first: a crash in between leaves one without a yes, and that
   * asks him again.
   */
  private approve(record: SendRecord, state: "armed" | "holding" | "scheduled", due: number | null, tell = false): void {
    Object.assign(record, { state, stateAt: this.options.now(), due, error: null, editingSince: null });
    if (tell) this.addNotice(record);
    this.store.save(record);
    this.yes.give(record.id, yesDigest(record));
    this.changed();
  }

  /** The early yes is over: the card waits for a tap again and says why. Without a reason he stopped it himself. */
  private backToHim(record: SendRecord, why: string | null, tell = true): void {
    this.yes.drop(record.id);
    this.toldAt.delete(record.id);
    if (record.job) record.job.validUntil = null;
    Object.assign(record, { due: null, editingSince: null, byItself: false, rewrite: null, askedAt: this.options.now() });
    this.setState(record, "waiting", why, tell);
  }

  /** What fails half way leaves the send as it was, in memory and on the disk. */
  private async orAsBefore<T>(record: SendRecord, work: () => T): Promise<T> {
    const before = structuredClone(record);
    try {
      return work();
    } catch (err) {
      Object.assign(record, before);
      this.saveOrLog(record);
      this.changed();
      throw err;
    }
  }

  private isOver({ job }: SendRecord): boolean {
    return this.options.now() >= (job?.validUntil ?? 0);
  }

  /** Why the yes to a finished message does not reach to its send, counted from now. A wait may run over its end. */
  private tooLate(record: SendRecord): string[] {
    const { job } = record;
    if (!job) return [];
    if (this.isOver(record)) return [this.ranOut(record)];
    const now = this.options.now();
    const due = dueAfter(now, job);
    if (due === now + job.waitMs || due <= (job.validUntil ?? 0)) return [];
    return [this.endsBeforeMorning(record)];
  }

  private endsBeforeMorning({ job }: SendRecord): string {
    return `it would wait for the morning, and your yes ends before that, at ${clockOf(job?.validUntil ?? 0, this.options.now())}`;
  }

  /** His wait is not over yet, though the clock may say so. After a restart only the clock is left. */
  private waitsOn({ id, state, job }: SendRecord): boolean {
    const told = this.toldAt.get(id);
    return state === "holding" && told !== undefined && this.options.uptime() - told < (job?.waitMs ?? 0);
  }

  private ranOut({ job }: SendRecord): string {
    return `your yes ran out at ${clockOf(job?.validUntil ?? 0, this.options.now())}`;
  }

  /** Takes in the files that changed on the agent's side since his yes, and names them. All of them or none. */
  private takeNewerFiles(record: SendRecord, now: number): string[] | "in-work" {
    const newer: { message: SendMessage; at: number; file: Attachment }[] = [];
    for (const message of unsentOf(record)) {
      for (const [at, file] of message.attachments.entries()) {
        const mark = file.off || file.path === null ? null : markOf(file.from);
        if (!mark || (mark.mtimeMs === file.fromMark?.mtimeMs && mark.size === file.fromMark.size)) continue;
        const age = now - mark.mtimeMs;
        if (age >= 0 && age < SETTLE_MS) return "in-work";
        if (hashFile(file.from) === file.sha256) {
          file.fromMark = mark;
          continue;
        }
        newer.push({ message, at, file });
      }
    }
    const spoiled = newer.find(({ file }) => file.later && file.kind === "image" && !isPngOrJpeg(file.from));
    if (spoiled) {
      throw new Error(`${spoiled.file.name} changed after your yes and is no picture any more. The card still has what you saw`);
    }
    const big = newer.find(({ file }) => file.later && file.kind === "image" && isTooBigPicture(record.platform, file.from));
    if (big) {
      throw new Error(`${big.file.name} changed after your yes and is over 16 MB now, too big for a WhatsApp picture. The card still has what you saw`);
    }
    for (const message of unsentOf(record)) {
      const now = message.attachments.map((file) => (file.off ? null : newer.some((one) => one.file === file) ? (markOf(file.from)?.size ?? null) : file.size));
      const heavy = tooMuchMail(record.platform, now);
      if (heavy !== null) throw new Error(`${heavy}, since one changed after your yes. The card still has what you saw`);
    }
    for (const { message, at, file } of newer) {
      const copy = this.store.stage(record.id, record.messages.indexOf(message), at, file.kind, file.from);
      message.attachments[at] = { ...copy, later: file.later };
    }
    return newer.map(({ file }) => file.name);
  }

  private putAway(record: SendRecord): Refusal | null {
    const stopped = record.state === "failed" || record.state === "unknown";
    const settled = stopped && !record.messages.some(isUnclearMessage) && unsentOf(record).length === 0;
    if (record.state !== "sent" && !settled) return "gone";
    record.closed = true;
    this.saveOrLog(record);
    this.store.dropFiles(record.id);
    this.changed();
    return null;
  }

  private end(record: SendRecord, state: "sent" | "declined"): void {
    this.yes.drop(record.id);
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
      return messages.flatMap(filesOf).every((a) => (a.path === null ? a.later : hashFile(a.path) === a.sha256));
    } catch {
      return false; // gone or unreadable
    }
  }

  private sameOpenAsk(wanted: SendRecord): SendRecord | undefined {
    const digest = contentDigest(wanted);
    // While it waits for an edit the agent may ask with its first words again, and has to hear about the notes.
    const asAsked = (r: SendRecord): SendRecord =>
      r.state === "rewriting" ? { ...r, messages: r.messages.map((m) => ({ ...m, text: m.originalText ?? m.text })) } : r;
    return [...this.records.values()].find(
      (r) =>
        (r.state === "waiting" || r.state === "rewriting" || r.state === "sending" || isApproved(r.state)) &&
        !r.job?.done &&
        r.agentId === wanted.agentId &&
        (wanted.at === null || r.at === wanted.at) &&
        contentDigest(asAsked(r)) === digest,
    );
  }

  /** Drops the finished sends that are old. */
  private sweep(): void {
    const now = this.options.now();
    for (const record of this.records.values()) {
      const over = record.closed || !isOpen(record.state);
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
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (err) {
        console.error("chatbridge approval: a listener failed", err); // no reason to undo a send
      }
    }
  }
}

function unsentOf(r: SendRecord): SendMessage[] {
  return r.messages.filter(isUnsentMessage);
}
