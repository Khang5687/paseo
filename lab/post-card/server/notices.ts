import { noteWords } from "../shared/copied/notes";
import { openNotes, siteName } from "../shared/post";
import type { Posts } from "./posts";
import type { PostRecord } from "./store";

const GIVE_UP_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 30 * 1000;

export function postName(r: Pick<PostRecord, "site" | "to" | "where" | "liveText">): string {
  const what = r.to ? `reply to ${r.to}` : r.liveText === null ? "post" : "change to his post";
  return `${what} on ${siteName(r.site)}${r.where ? ` (${r.where})` : ""}`;
}

const hisWords = (r: PostRecord): string =>
  r.agentText === null ? "" : `\nHe changed the text on the card.\nYou wrote:\n${r.agentText}\n\nHis text:\n${r.text}`;

/** Hands in the edit after his notes. */
export const editCommand = (r: PostRecord): string => `agent-home post edit ${r.id}${r.rounds > 1 ? ` --round ${r.rounds}` : ""} --text-file <file>`;

const notesText = (r: PostRecord): string =>
  openNotes(r)
    .map((note, at) => `${at + 1}. ${noteWords(note) || "(empty: fill in what fits there)"}`)
    .join("\n");

/** Names in quotes and on one line, so none reads as the plugin's own sentence. */
const quotedName = (r: PostRecord): string =>
  `${postName({ ...r, to: r.to && JSON.stringify(r.to), where: r.where && JSON.stringify(r.where) })}, post ${r.id}`;

/**
 * What the asking agent hears when the owner answered, or when a yes ran out. `alsoReady`: its other approved
 * posts that nobody took yet.
 */
export function noticeFor(r: PostRecord, alsoReady: readonly PostRecord[] = []): string {
  const what = `The ${quotedName(r)},`;
  switch (r.state) {
    case "ready":
      return `${what} is approved. Post it now: run "agent-home post take ${r.id} --out <new folder>", post exactly that text, then run "agent-home post done ${r.id} --link <url> --read-back <file>". Skill: post-card.${
        alsoReady.length > 0 ? `\nAlso approved and not taken yet: ${alsoReady.map(quotedName).join("; ")}.` : ""
      }${hisWords(r)}`;
    case "changing":
      if (r.wish === null) {
        return `The owner wants you to edit the ${quotedName(r)}. Nothing is out, and nothing will be until he taps again. He wrote notes to you inside the text, in {braces}.\n\nThe text, with his notes in it:\n${r.text}\n\nThe notes:\n${notesText(r)}\n\nWrite the whole text into a file: do what each note asks and leave the note out, braces too. Every word outside the notes is his and stays as it is, unless a note asks for a change there. Hand it in within 15 minutes with\n${editCommand(r)}\nThen the card shows him what you changed. Do not put up another card.`;
      }
      return `${what} needs other words. The owner asks: ${r.wish}\nWrite it and run "agent-home post ask --new-version-of ${r.id} --text-file <file>". It takes the place of the old one on his card.${hisWords(r)}`;
    case "waiting":
      return r.error
        ? `${what} is on hold: ${r.error}. This is no "no": his card is up again and he taps Post once more. Do nothing until you hear that it is approved.`
        : `${what} waits again: the owner took his answer back. Do not post it and do not change it until you hear more.`;
    case "posted":
      return r.link === null ? `${what} is out: the owner says he sees it on the page.${hisWords(r)}` : `${what} is out.`;
    case "unclear":
      return `${what} may or may not be out: ${r.error}. Look at the page. It is there: run "agent-home post done ${r.id} --link <url> --read-back <file>". It is not: run "agent-home post failed ${r.id} '<why>'". Do not post it again by yourself.`;
    case "declined":
      return `${what} was NOT posted: the owner tapped "Don't post". Do not post it and do not ask again unless he asks.`;
    default:
      return `${what} was NOT posted and its card is gone: ${r.error}. If it still has to go out, ask again.`;
  }
}

/** The start of a tag that agents and hooks trust. Words from outside, like a chat's name or a message, may hold one. */
const TRUSTED_TAG = /<(?=[\s/\p{Cf}]*(?:system|paseo))/giu;

/**
 * The form Paseo and the hooks know as "a script wrote this". Without it the text would count as the owner's
 * own words, and a "Q2 yes" inside a post he edited would answer an open question.
 */
export function asScriptMessage(text: string): string {
  return `<system-agent-home kind="script">\nFrom the post card: ${text.replace(TRUSTED_TAG, "&lt;")}\n</system-agent-home>`;
}

export interface AgentLine {
  /** False when nobody is there to hear it: archived or gone. */
  tell(agentId: string, text: string, messageId: string): Promise<boolean>;
}

/** Delivers the notices one by one, and tries again until each one arrived or is a day old. */
export class NoticeRunner {
  private busy = false;
  private again = false;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly posts: Posts,
    private readonly agents: AgentLine,
    private readonly now: () => number = Date.now,
  ) {}

  async flush(): Promise<void> {
    if (this.stopped) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    let failed = false;
    try {
      do {
        this.again = false;
        failed = false;
        for (const { record, notice } of this.posts.untold()) {
          if (this.stopped) return;
          if (!record.agentId || this.now() - notice.at > GIVE_UP_MS) {
            this.posts.told(record, notice.id);
            continue;
          }
          try {
            // The id makes a second try after a crash the same message, not another one.
            const heard = await this.agents.tell(record.agentId, asScriptMessage(notice.text), `post-card-${notice.id}`);
            const stillTrue = record.notice?.id === notice.id;
            this.posts.told(record, notice.id);
            if (!heard && stillTrue) this.posts.nobodyThere(record);
          } catch (err) {
            failed = true;
            console.error(`post card: agent ${record.agentId} not told yet`, err);
          }
        }
      } while (this.again);
    } finally {
      this.busy = false;
    }
    if (failed && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, RETRY_MS);
      this.timer.unref();
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
