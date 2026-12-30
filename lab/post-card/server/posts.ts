import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { hashFile, hashParts } from "./copied/digest";
import type { OwnerEdit } from "./copied/owner-edits";
import { noteWords, notesIn } from "../shared/copied/notes";
import {
  DONE_LINE_MS,
  MAX_TEXT,
  OLD_AFTER_MS,
  agentPosts,
  openNotes,
  type DecideInput,
  type PostCard,
  type Refusal,
} from "../shared/post";
import { hiddenCharacters, isSamePost } from "../shared/words";
import { editCommand, noticeFor } from "./notices";
import { siteOf } from "./pages";
import type { FileSource, PostFile, PostRecord, PostStore } from "./store";

export interface NewPost {
  site: string;
  to: string | null;
  where: string | null;
  page: string;
  title: string | null;
  theirWords: string | null;
  liveText: string | null;
  text: string;
  files: FileSource[];
  agentId: string | null;
  notBefore: number | null;
}

export interface NewVersion {
  id: string;
  agentId: string | null;
  text: string;
  /** What is null stays as it was. */
  title: string | null;
  files: FileSource[] | null;
  notBefore: number | null;
}

export interface PostsOptions {
  /** How long an approved post waits for its agent. */
  readyMs: number;
  /** An agent that has the text and says nothing for this long: it may be out. */
  postingMs: number;
  /** A planned post this much too late (the machine slept) asks again. */
  lateMs: number;
  /** A finished post stays readable for `agent-home post show` this long. */
  keepMs: number;
  /** Takes the words he changed in a post that is out. Must not throw. */
  keepEdit(edit: OwnerEdit): void;
  now(): number;
}

const MAX_WAITING = 100;
/** So long the agent has for his notes. After that the card is his again, with his words. */
export const REWRITE_MS = 15 * 60 * 1000;
/** Of all files of one post. They are copied and hashed inside Paseo, which stands still that long. */
const MAX_BYTES = 100 * 1024 * 1024;
/** Its text may still change. Once it is taken or copied, words that are no longer on the card may be on the page. */
const REPLACEABLE = new Set<PostRecord["state"]>(["waiting", "changing", "planned", "ready", "failed"]);
const OVER = new Set<PostRecord["state"]>(["posted", "declined", "withdrawn"]);

/** Nobody sees white space at the end, so it is no part of a text: not on the card, not in his yes, not on the page. */
const asShown = (text: string): string => text.trimEnd();

/** Everything a yes covers. */
function contentDigest(r: Omit<NewPost, "files"> & { files: readonly PostFile[] }): string {
  return hashParts([
    ...[r.site, r.page, r.to, r.where, r.title, r.theirWords, r.liveText].map((part) => (part === null ? "-" : `=${part}`)),
    r.text,
    String(r.notBefore),
    ...r.files.flatMap((f) => [f.kind, f.name, f.sha256]),
  ]);
}

/** The same post for whoever reads it, whatever time it was asked for. His own words in place of the agent's count too. */
function isSameAsk(r: PostRecord, wanted: PostRecord): boolean {
  const place = (p: PostRecord) =>
    hashParts([p.site, p.page, p.to ?? "", p.title ?? "", p.liveText ?? "", ...p.files.flatMap((f) => [f.kind, f.name, f.sha256])]);
  // Older records can still end in white space.
  return (asShown(r.text) === wanted.text || (r.agentText !== null && asShown(r.agentText) === wanted.text)) && place(r) === place(wanted);
}

/** The agent works on the notes he wrote inside the text. */
const isRewriting = (r: PostRecord): boolean => r.state === "changing" && r.wish === null;

/** What was on the screen: also which version, how far it got, and how often it was tried. */
function screenDigest(r: PostRecord): string {
  return hashParts([contentDigest(r), String(r.version), r.state, String(r.attempts), r.error ?? ""]);
}

/** Raised at an agent, with a sentence it can act on. */
export class PostError extends Error {}

/**
 * Every post that waits for the owner, from the ask to its end. Only `decide` says yes, and the plugin exposes it
 * to the Paseo UI alone; the loopback server never calls it.
 */
export class Posts {
  private readonly records = new Map<string, PostRecord>();
  /** The content he said yes to, by post. In memory only: a restart leaves no yes behind. */
  private readonly approved = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(
    private readonly store: PostStore,
    private readonly options: PostsOptions,
  ) {
    for (const record of store.load()) this.records.set(record.id, record);
    for (const record of this.records.values()) {
      if (record.state === "planned" || record.state === "ready") {
        this.hold(record, "Paseo restarted before it went out");
      }
    }
    this.tick();
  }

  /** Puts a card up, or answers with the one that already asks the same. Never waits for the tap. */
  ask(post: NewPost): PostRecord {
    this.tick();
    checkContent(post);
    if (this.count("waiting") >= MAX_WAITING) throw new PostError(`${MAX_WAITING} posts already wait for a tap`);
    const id = randomUUID().slice(0, 8);
    if (this.records.has(id)) return this.ask(post);
    try {
      const now = this.options.now();
      const record: PostRecord = {
        ...post,
        text: asShown(post.text),
        ...{ v: 1, id, version: 1, files: this.store.stage(id, 1, post.files) },
        ...{ against: null, wish: null, agentText: null, asIs: false, rewritten: null, rounds: 0, notes: [] },
        ...{ askedAt: now, state: "waiting", stateAt: now, attempts: 0, maybeOut: false },
        ...{ error: null, link: null, onPage: null, learn: true, closed: false, notice: null, notices: 0 },
      };
      const same = [...this.records.values()].filter((r) => isSameAsk(r, record));
      const posted = same.find((r) => r.state === "posted");
      if (posted) throw new PostError(`exactly this is out already (post ${posted.id}, ${posted.link ?? posted.page})`);
      const open = same.find((r) => !OVER.has(r.state));
      if (open && open.agentId !== post.agentId) throw new PostError(`another chat asks for exactly this already (post ${open.id})`);
      if (open) {
        this.store.remove(id);
        return open;
      }
      this.store.save(record); // the agent hears "waits" only when it does, also after a restart
      this.records.set(id, record);
      this.changed();
      return record;
    } catch (err) {
      this.store.remove(id);
      throw err;
    }
  }

  /** Another text on the same card. A yes to the old one covers nothing any more. */
  revise(next: NewVersion): PostRecord {
    this.tick();
    const record = this.own(next.id, next.agentId);
    checkContent({ text: next.text, title: next.title, files: next.files ?? [] });
    if (!REPLACEABLE.has(record.state) || record.maybeOut) {
      throw new PostError(`post ${record.id} is "${record.state}", so its text cannot change any more. ${this.advice(record)}`);
    }
    if (isRewriting(record)) throw new PostError(`the owner wrote you notes inside the text. Hand in your edit with: ${editCommand(record)}`);
    // While he waits for a new version it is not his turn, whatever braces stand in his text.
    if (record.state !== "changing" && openNotes(record).length > 0) throw new PostError(`the owner has the card of post ${record.id}, with words of his own that you would write over. Wait until he answers`);
    const version = record.version + 1;
    const files = next.files ? this.store.stage(record.id, version, next.files) : record.files;
    const changed: PostRecord = {
      ...record,
      version,
      files,
      text: asShown(next.text),
      title: next.title ?? record.title,
      notBefore: next.notBefore ?? record.notBefore,
      ...{ agentText: null, asIs: false, rewritten: null, notes: [] },
      // Marked against what he read last: the text he asked to change, or the first one he has not answered yet.
      against: record.state === "changing" ? record.text : (record.against ?? record.text),
      askedAt: this.options.now(),
      state: "waiting",
      stateAt: this.options.now(),
      error: null,
      notice: null,
    };
    if (contentDigest(changed) === contentDigest(record) && record.state === "waiting") {
      this.store.dropVersion(record.id, version);
      return record;
    }
    this.store.save(changed);
    this.approved.delete(record.id);
    Object.assign(record, changed);
    this.changed();
    return record;
  }

  /** The agent's edit after the notes he wrote inside the text. It waits for his tap, as before. */
  edit(id: string, agentId: string | null, written: string, round: number): PostRecord {
    this.tick();
    const record = this.own(id, agentId);
    if (!isRewriting(record)) {
      throw new PostError(
        record.rewritten === "no-answer"
          ? `too late: the owner has the card of post ${id} back, with his own words. Nothing changed`
          : `the owner does not wait for an edit of post ${id} (it is "${record.state}" now), so nothing changed. Only he can ask for one, with a note on the card`,
      );
    }
    if (round !== record.rounds) throw new PostError(`that edit is for older notes; he wrote new ones since. See: agent-home post show ${id}`);
    const text = asShown(written);
    checkContent({ text, title: null, files: [] });
    if (text.length > MAX_TEXT) throw new PostError(`the text is ${text.length} characters long, and ${MAX_TEXT} is the most`);
    if (text === "") throw new PostError("the text is empty");
    const [left] = notesIn({ text, agentText: record.agentText });
    if (left) throw new PostError(`the text still holds ${left.text.slice(0, 100)}. Do what the note asks and leave it out, braces too`);
    const now = this.options.now();
    const changed: PostRecord = {
      ...record,
      text,
      version: record.version + 1,
      against: record.text,
      agentText: record.agentText === text ? null : record.agentText,
      notes: [...record.notes, ...openNotes(record).map(noteWords)],
      ...{ rewritten: "done", askedAt: now, state: "waiting", stateAt: now, error: null, notice: null },
    };
    this.store.save(changed);
    Object.assign(record, changed);
    this.changed();
    return record;
  }

  /** The owner's tap. */
  decide(input: DecideInput): Refusal | null {
    this.tick();
    const record = this.records.get(input.id);
    if (!record || record.closed) return "gone";
    const { state } = record;
    switch (input.action) {
      case "decline":
        if (state !== "waiting" && state !== "changing" && state !== "failed") return "gone";
        return this.move(record, "declined", null, true);
      case "cancel":
        // Once the agent has the text, "taken back" would be a lie.
        if (state !== "planned" && state !== "ready") return "gone";
        if (record.maybeOut) return this.hold(record, "he took his second yes back");
        this.approved.delete(record.id);
        return this.move(record, "waiting", null, state === "ready");
      case "not-yet":
        if (state !== "copied") return "gone";
        return this.move(record, "waiting", null, false);
      case "posted":
        // After a try it may turn up on the page, whatever the card says now.
        if (state !== "copied" && state !== "unclear" && !((state === "failed" || state === "waiting") && record.attempts > 0)) return "gone";
        record.maybeOut = false;
        return this.move(record, "posted", null, true);
      case "take-back":
        if (state !== "changing") return "gone";
        record.wish = null;
        return this.move(record, "waiting", null, true);
      case "learn": {
        if (OVER.has(state)) return "gone";
        // No part of a yes: no digest holds it, so every screen and yes stays as it is.
        const changed = { ...record, learn: input.learn ?? record.learn };
        this.store.save(changed);
        record.learn = changed.learn;
        this.changed();
        return null;
      }
      case "close":
        if (state !== "posted") return "gone";
        record.closed = true;
        this.saveOrLog(record);
        this.changed();
        return null;
      default:
        return this.answerText(record, input);
    }
  }

  /** The answers that are about the words on the screen. */
  private answerText(record: PostRecord, input: DecideInput): Refusal | null {
    const { state } = record;
    if (state !== "waiting" && state !== "failed" && state !== "unclear") return "gone";
    if (input.seen !== screenDigest(record)) return "changed";
    if (input.action === "change") {
      if (state === "unclear") return "gone";
      if (record.agentId === null) return "no-agent";
      const wish = input.wish?.trim() || null;
      if (wish === null) {
        if (openNotes(withHisText(record, input.text)).length === 0) return "empty";
        record.rounds += 1;
      }
      Object.assign(record, withHisText(record, input.text), { wish, rewritten: null });
      return this.move(record, "changing", null, true);
    }
    if ((input.action === "post") !== agentPosts(record.site)) return "gone";
    // What may be out goes out a second time only as it was.
    if (state === "unclear" && input.confirm !== "again") return "confirm-again";
    if (state === "unclear" && input.text !== undefined && asShown(input.text) !== record.text) return "changed";
    const words = withHisText(record, input.text);
    if (words.text.trim() === "" && record.files.length === 0) return "empty";
    if (openNotes(words).length > 0) {
      if (input.confirm !== "braces") return "notes";
      words.asIs = true;
    }
    if (input.action === "copied") {
      // His own hands: what he has in the clipboard is what he saw, so there is nothing to stop.
      Object.assign(record, words, { rewritten: null });
      return this.move(record, "copied", null, false);
    }
    if (this.options.now() - record.askedAt > OLD_AFTER_MS && !input.confirm) return "confirm-old";
    if (!this.filesUntouched(record)) {
      this.move(record, "withdrawn", "its files on this machine changed after the card came up", true);
      return "files";
    }
    Object.assign(record, words, { rewritten: null });
    const planned = record.notBefore !== null && record.notBefore > this.options.now();
    this.approved.set(record.id, contentDigest(record));
    this.move(record, planned ? "planned" : "ready", null, !planned);
    this.tick();
    return null;
  }

  /**
   * Hands the approved text to its agent. Once, only for exactly what he said yes to, and only after the fact is on
   * disk: a crash right after can then never look like "not posted".
   */
  take(id: string, agentId: string | null): PostRecord {
    this.tick();
    const record = this.own(id, agentId);
    if (record.state !== "ready" || this.approved.get(id) !== contentDigest(record)) {
      throw new PostError(`post ${id} is "${record.state}": nothing to post now. ${this.advice(record)}`);
    }
    // Every way out comes through here.
    if (openNotes(record).length > 0) throw new PostError(`post ${id} holds a note to you, so it cannot go out`);
    this.approved.delete(id);
    if (!this.filesUntouched(record)) {
      this.move(record, "failed", "its files on this machine changed after the card came up", false);
      throw new PostError(`the files of post ${id} changed after he saw them. Ask again with --new-version-of ${id}`);
    }
    const before = { ...record };
    const now = this.options.now();
    Object.assign(record, { state: "posting", stateAt: now, attempts: record.attempts + 1, notice: null });
    try {
      this.store.save(record);
    } catch (err) {
      Object.assign(record, before);
      this.approved.set(id, contentDigest(record));
      throw err;
    }
    this.changed();
    this.tick();
    return record;
  }

  /**
   * The agent says it is out, and shows what the page says. Heard in every state once it had the text: a try that
   * was given up can still turn up on the page, and then no yes may post it again.
   */
  done(id: string, agentId: string | null, link: string, onPage: string, titleOnPage: string | null): PostRecord {
    this.tick();
    const record = this.own(id, agentId);
    if (record.link === link) return record;
    if (record.attempts === 0 || record.link !== null) {
      throw new PostError(`post ${id} is "${record.state}", so it was not yours to post. ${this.advice(record)}`);
    }
    if (siteOf(record.site, link) === null) throw new PostError(`${link} is not a page of ${record.site}`);
    if (record.title !== null && titleOnPage === null) throw new PostError("it has a title: read that back too, with --title-read-back");
    const same =
      (record.title === null || record.title === titleOnPage?.trim()) &&
      isSamePost({ text: record.text, to: record.to, files: record.files.length }, onPage);
    this.approved.delete(id);
    record.link = link;
    record.maybeOut = false;
    record.onPage = same ? null : [record.title === null ? null : titleOnPage, onPage].filter((part) => part !== null).join("\n\n");
    if (!same) record.closed = false;
    this.move(record, "posted", null, false);
    return record;
  }

  /** The agent says it did not go out, or that it cannot tell. */
  failed(id: string, agentId: string | null, why: string, maybeOut: boolean): PostRecord {
    this.tick();
    const record = this.own(id, agentId);
    const { state } = record;
    if (state !== "posting" && state !== "ready" && state !== "unclear") {
      throw new PostError(`post ${id} is "${state}", so there is nothing to report. ${this.advice(record)}`);
    }
    this.approved.delete(id);
    // Only a look at the page settles an earlier try, and that is what "unclear" asks the agent for.
    if (state === "unclear" && !maybeOut) record.maybeOut = false;
    else if (state === "posting" && maybeOut) record.maybeOut = true;
    if (record.maybeOut && state !== "unclear" && !maybeOut) {
      this.hold(record, why);
      return record;
    }
    this.move(record, record.maybeOut ? "unclear" : "failed", why, false);
    return record;
  }

  /** The agent takes its own ask back. Only while nothing left. */
  withdraw(id: string, agentId: string | null): PostRecord {
    this.tick();
    const record = this.own(id, agentId);
    if (!REPLACEABLE.has(record.state) || record.maybeOut) {
      throw new PostError(`post ${id} is "${record.state}" and cannot be taken back`);
    }
    this.approved.delete(id);
    this.move(record, "withdrawn", null, false);
    return record;
  }

  find(id: string): PostRecord | undefined {
    return this.records.get(id);
  }

  list(): PostRecord[] {
    this.tick();
    return [...this.records.values()];
  }

  image(id: string, version: number, index: number): string | null {
    const record = this.records.get(id);
    const file = record?.version === version ? record.files[index] : undefined;
    return file?.kind === "image" ? file.path : null;
  }

  cards(): PostCard[] {
    const now = this.options.now();
    return [...this.records.values()].flatMap((r) => (isOnScreen(r, now) ? [toCard(r)] : []));
  }

  untold(): { record: PostRecord; notice: NonNullable<PostRecord["notice"]> }[] {
    return [...this.records.values()].flatMap((record) => (record.notice ? [{ record, notice: record.notice }] : []));
  }

  told(record: PostRecord, noticeId: string): void {
    if (this.disposed || record.notice?.id !== noticeId) return;
    record.notice = null;
    this.saveOrLog(record);
  }

  /** The agent of an approved post, or of his notes, is archived or gone, so nobody would do it. */
  nobodyThere(record: PostRecord): void {
    if (!this.disposed && isRewriting(record)) return this.noEdit(record, "the chat that wrote it is gone, so no agent can edit it");
    if (this.disposed || record.state !== "ready") return;
    this.hold(record, "the chat that asked is closed, so nobody can post it");
  }

  /** The card is his again, with his own words. */
  private noEdit(record: PostRecord, why: string): void {
    record.rewritten = "no-answer";
    this.move(record, "waiting", why, false);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Lets go of every yes. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.approved.clear();
    this.listeners.clear();
  }

  /** Does what is due, and wakes again for the next thing. */
  tick(): void {
    if (this.disposed) return;
    const now = this.options.now();
    let next = Number.POSITIVE_INFINITY;
    for (const record of [...this.records.values()]) {
      const due = this.dueAt(record);
      if (due === null) continue;
      if (due > now) next = Math.min(next, due);
      else {
        this.overdue(record, now - due);
        next = Math.min(next, this.dueAt(record) ?? next);
      }
    }
    clearTimeout(this.timer);
    if (next === Number.POSITIVE_INFINITY) return;
    this.timer = setTimeout(() => this.tick(), Math.min(Math.max(next - now, 0), 60 * 60 * 1000));
    this.timer.unref();
  }

  private dueAt(r: PostRecord): number | null {
    if (r.state === "planned") return r.notBefore ?? 0;
    if (r.state === "ready") return r.stateAt + this.options.readyMs;
    if (r.state === "posting") return r.stateAt + this.options.postingMs;
    if (isRewriting(r)) return r.stateAt + REWRITE_MS;
    return OVER.has(r.state) && (r.closed || r.onPage === null) ? r.stateAt + this.options.keepMs : null;
  }

  private overdue(record: PostRecord, late: number): void {
    if (record.state === "planned") {
      if (late > this.options.lateMs) this.hold(record, "its time passed while this machine slept");
      else this.move(record, "ready", null, true);
    } else if (isRewriting(record)) {
      this.noEdit(record, `the agent did not edit it within ${REWRITE_MS / 60_000} minutes`);
    } else if (record.state === "ready") {
      this.hold(record, "the agent did not pick it up in time");
    } else if (record.state === "posting") {
      record.maybeOut = true;
      this.move(record, "unclear", "the agent took it and did not say how it ended", true);
    } else {
      this.records.delete(record.id);
      this.store.remove(record.id);
    }
  }

  /**
   * Back to the owner: his yes is gone and only a new tap posts it. The agent hears that it is no "no". When an
   * earlier try may be out, the card goes on saying so.
   */
  private hold(record: PostRecord, why: string): null {
    this.approved.delete(record.id);
    if (!record.maybeOut) return this.move(record, "waiting", `${why}. Nothing was posted`, true);
    return this.move(record, "unclear", `the last try did not go out: ${why}. An earlier one may be out`, true);
  }

  private move(record: PostRecord, state: PostRecord["state"], error: string | null, tell: boolean): null {
    // Before the record says so on disk: a crash in between does it again, under the same id. Once: after he said that it
    // is out, the agent may find it as well, and he may have deleted the saved texts in between.
    if (state === "posted" && record.state !== "posted") this.keepEdit(record);
    Object.assign(record, { state, error, stateAt: this.options.now(), notice: null });
    if (tell && record.agentId) {
      record.notices += 1;
      // Written once: Paseo refuses other words under the id of a message it already has.
      const alsoReady = [...this.records.values()].filter(
        (r) => r !== record && r.agentId === record.agentId && r.state === "ready",
      );
      record.notice = { id: `${record.id}-${record.notices}`, text: noticeFor(record, alsoReady), at: record.stateAt };
    }
    this.saveOrLog(record);
    this.changed();
    return null;
  }

  private keepEdit(record: PostRecord): void {
    const { id, learn, agentText, text, notes, site, to, where } = record;
    // With a note in it these are not the words that went out: he wrote it after a try that turned up later.
    if (!learn || agentText === null || openNotes(record).length > 0) return;
    this.options.keepEdit({ id: `${id}-1`, at: this.options.now(), source: site, to: to ?? where ?? "a new post", agentText, ownText: text, ...(notes.length > 0 ? { notes } : {}) });
  }

  private own(id: string, agentId: string | null): PostRecord {
    const record = this.records.get(id);
    if (!record) throw new PostError(`no post ${id}`);
    if (record.agentId !== agentId) throw new PostError(`post ${id} belongs to another chat`);
    return record;
  }

  private advice(record: PostRecord): string {
    switch (record.state) {
      case "waiting":
      case "changing":
        return "It still waits for the owner. You hear when he answers.";
      case "planned":
        return "He approved it for later. You hear when it is time.";
      case "posting":
        return `The text was handed out already. Look at the page, then say how it ended: agent-home post done ${record.id} or agent-home post failed ${record.id}.`;
      case "unclear":
        return `Look at the page, then run agent-home post done ${record.id} or agent-home post failed ${record.id}.`;
      case "copied":
        return "The owner posts it himself.";
      case "posted":
        return "It is out. For another change ask a new card with --live-text.";
      default:
        return "Do not post it unless he asks.";
    }
  }

  /** Read back after a crash, the older state on disk is never a yes, and "posting" was saved before the text left. */
  private saveOrLog(record: PostRecord): void {
    try {
      this.store.save(record);
    } catch (err) {
      console.error(`post card: could not save post ${record.id}`, err);
    }
  }

  private filesUntouched(record: PostRecord): boolean {
    try {
      return record.files.every((f) => hashFile(f.path) === f.sha256);
    } catch {
      return false; // gone or unreadable
    }
  }

  private count(state: PostRecord["state"]): number {
    return [...this.records.values()].filter((r) => r.state === state).length;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

/** The post with the words of his tap in it. A yes to its braces was for other words. */
function withHisText({ text: old, agentText, asIs }: PostRecord, written: string | undefined): Pick<PostRecord, "text" | "agentText" | "asIs"> {
  const text = written === undefined ? old : asShown(written);
  if (text === old) return { text, agentText, asIs };
  const first = agentText ?? old;
  return { text, agentText: first === text ? null : first, asIs: false };
}

/** What he could not see on the card, or what Paseo should not carry. */
function checkContent({ text, title, files }: Pick<NewPost, "text" | "title" | "files">): void {
  const hidden = hiddenCharacters(`${title ?? ""} ${text}`);
  if (hidden.length > 0) throw new PostError(`the text has characters he cannot see on the card: ${hidden.join(", ")}. Take them out`);
  const size = files.reduce((sum, { path }) => sum + (statSync(path, { throwIfNoEntry: false })?.size ?? 0), 0);
  if (size > MAX_BYTES) throw new PostError(`the files are ${Math.ceil(size / 1024 / 1024)} MB together; 100 MB is the most`);
}

function isOnScreen(r: PostRecord, now: number): boolean {
  if (r.closed || r.state === "declined" || r.state === "withdrawn") return false;
  return r.state !== "posted" || r.onPage !== null || now - r.stateAt < DONE_LINE_MS;
}

function toCard(r: PostRecord): PostCard {
  const { v, attempts, maybeOut, closed, notice, notices, rounds, notes, files, state, ...shown } = r;
  return {
    ...shown,
    state: state as PostCard["state"], // isOnScreen lets only card states through
    files: files.map(({ sha256, ...file }) => file),
    tried: attempts > 0,
    digest: screenDigest(r),
  };
}
