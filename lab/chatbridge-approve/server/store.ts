import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { cardState, jobTerms, messageState } from "../shared/approval";
import { EMAIL, MAIL_FILES_MAX_BYTES, mailOf } from "../shared/mail";
import { hashFile } from "./digest";

const attachment = z.object({
  kind: z.enum(["image", "file"]),
  name: z.string(),
  /** Where the agent had it. Empty until the job hands it in. */
  from: z.string(),
  /** How that file looked at his yes. Null when it was gone by then, which says nothing. */
  fromMark: z.object({ mtimeMs: z.number(), size: z.number() }).nullable(),
  /** The plugin's copy. Null while the job still has to hand it in. */
  path: z.string().nullable(),
  size: z.number().nullable(),
  sha256: z.string().nullable(),
  /** Comes with the job, under exactly this name. */
  later: z.boolean(),
  /** The owner took it off the card. */
  off: z.boolean(),
});
export type Attachment = z.infer<typeof attachment>;

const sendMessage = z.object({
  /** What goes out. Before the job is done it can hold blanks. An email starts with its subject line. */
  text: z.string(),
  /** Set for an email. */
  mail: mailOf.nullable().default(null),
  /** What the agent wrote, when the owner changed it. With the blanks filled in once its job is done. */
  originalText: z.string().nullable(),
  /** The owner's words with his notes, while the agent's edit stands in their place. Older records have none of these three. */
  beforeRewrite: z.string().nullable().default(null),
  /** The notes that the agent worked in, over all rounds. */
  notes: z.array(z.string()).default([]),
  /** The owner said yes to the braces in the text as they stand. */
  asIs: z.boolean().default(false),
  /** How the text came together. Null when it has no blanks, or the owner changed it after they were filled. */
  filled: z.object({ template: z.string(), values: z.record(z.string(), z.string()) }).nullable(),
  attachments: z.array(attachment),
  /** `removed`: the owner took it off the card, so it never goes out. */
  state: z.enum([...messageState.options, "removed"]),
  attempt: z
    .object({
      /** Which start of a sender it was, counted over the whole record. */
      n: z.number(),
      startedAt: z.number(),
      pid: z.number().nullable(),
      /** Set before the sender hears yes. From here on it may have gone out. */
      consumedAt: z.number().nullable(),
    })
    .nullable(),
  /** An earlier try ended unclear. A later one that did not go out says nothing about it. */
  maybeOut: z.boolean(),
  /** Why it stopped. */
  error: z.string().nullable(),
  msgIds: z.array(z.string().nullable()),
  parts: z.number(),
});
export type SendMessage = z.infer<typeof sendMessage>;

const sendJob = jobTerms.extend({
  blanks: z.array(z.string()),
  sentence: z.string().nullable(),
  suggestedWait: z.number().nullable(),
  /** Its `chat fill` came. There is no second one. */
  done: z.boolean(),
  validUntil: z.number().nullable(),
});
export type SendJob = z.infer<typeof sendJob>;

const rewrite = z.object({
  since: z.number(),
  /** Where the card goes back to, and what it said there. */
  from: z.enum(["waiting", "failed"]),
  error: z.string().nullable(),
  /** Null while the agent works on it. */
  ended: z.enum(["done", "no-answer"]).nullable(),
});

export const sendRecord = z.object({
  v: z.literal(3),
  id: z.string(),
  platform: z.string(),
  /** The chat as chatbridge stores it; its send list is checked against this once more before it goes out. */
  ref: z.string(),
  /** The id the message goes to and the token is bound to. */
  chatId: z.string(),
  chatName: z.string().nullable(),
  profile: z.string(),
  agentId: z.string().nullable(),
  /** They go out in this order, the next only when the one before is known to be out. */
  messages: z.array(sendMessage).min(1),
  /** When he was asked, or asked again. */
  askedAt: z.number(),
  /** The time the agent asked for or he picked. */
  at: z.number().nullable(),
  job: sendJob.nullable(),
  /** When an approved one goes out. */
  due: z.number().nullable(),
  /** Since when he has its words open. It does not go out under his hands. */
  editingSince: z.number().nullable(),
  state: cardState,
  stateAt: z.number(),
  /** The owner's notes to the agent. Null once they are of no more use: he took them back, or said yes to the edit. */
  rewrite: rewrite.nullable().default(null),
  /** How many times he sent notes. An edit for older ones is refused. */
  rounds: z.number().default(0),
  /** How many times a sender started, over all messages. */
  attempts: z.number(),
  /** On a waiting one: why it came back to him. */
  error: z.string().nullable(),
  /** The owner took the finished card away. */
  closed: z.boolean(),
  /** The plugin started it at its time, on a yes from before. */
  byItself: z.boolean(),
  /** The words he changes are kept once they are out, to learn how he writes. Older records do not say it. */
  learn: z.boolean().default(true),
  /** What the asking agent still has to hear. */
  notices: z.array(z.object({ id: z.string(), text: z.string(), at: z.number(), done: z.boolean() })),
});
export type SendRecord = z.infer<typeof sendRecord>;

type Json = { v?: unknown; [field: string]: unknown };

/** A send written before a card could hold several messages. */
function fromV1(json: Json): Json {
  const { text, originalText, attachments, attempt, maybeOut, msgIds, parts, ...rest } = json;
  const state = messageState.catch("waiting").parse(json.state);
  return {
    ...rest,
    v: 2,
    attempts: (attempt as { n: number } | null)?.n ?? 0,
    messages: [{ text, originalText, attachments, state, attempt, maybeOut, error: json.error, msgIds, parts }],
  };
}

/** A send written before the plugin kept a yes. The kinds of card that are gone end here, unsent. */
function fromV2(json: Json): Json {
  const { kind, qid: _qid, plannedAt, allowedUntil: _until, ahead: _ahead, messages, ...rest } = json;
  const state = kind === "allow" ? "withdrawn" : cardState.catch("withdrawn").parse(json.state);
  return {
    ...rest,
    v: 3,
    state,
    at: plannedAt,
    job: null,
    due: null,
    editingSince: null,
    byItself: false,
    messages: (messages as Json[]).map((m) => ({
      ...m,
      filled: null,
      attachments: (m.attachments as Json[]).map((a) => ({ ...a, fromMark: null, later: false, off: false })),
    })),
  };
}

function upgrade(json: Json): Json {
  const v2 = json.v === 1 ? fromV1(json) : json;
  return v2.v === 2 ? fromV2(v2) : v2;
}

/** The files that go out with a message. */
export const filesOf = (m: Pick<SendMessage, "attachments">): Attachment[] => m.attachments.filter((a) => !a.off);

/** How a file of the agent looks now. Null when it is gone. */
export function markOf(from: string): Attachment["fromMark"] {
  try {
    const { mtimeMs, size } = statSync(from);
    return { mtimeMs, size };
  } catch {
    return null;
  }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** By its first bytes: a name says nothing about what is inside. */
export function isPngOrJpeg(path: string): boolean {
  const start = Buffer.alloc(PNG.length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, start);
  } finally {
    closeSync(fd);
  }
  return start.equals(PNG) || start.subarray(0, JPEG.length).equals(JPEG);
}

/** The sender's own limit: `maxImageBytes` in wa/send.go. A test holds the two together. */
export const WA_IMAGE_MAX_BYTES = 16 * 1024 * 1024;

/** WhatsApp takes bigger files, but no bigger picture. */
export function isTooBigPicture(platform: string, path: string): boolean {
  return platform === "wa" && statSync(path).size > WA_IMAGE_MAX_BYTES;
}

/** Why the files of an email do not fit in one. Null when they do, and for every other send. */
export function tooMuchMail(platform: string, sizes: readonly (number | null)[]): string | null {
  const all = sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0);
  if (platform !== EMAIL || all <= MAIL_FILES_MAX_BYTES) return null;
  // Rounded up, so it never says that 25.0 MB is over 25 MB.
  return `the files are ${(Math.ceil(all / 100_000) / 10).toFixed(1)} MB together, and an email holds at most ${MAIL_FILES_MAX_BYTES / 1_000_000} MB`;
}

/** On disk before it returns, whole or not at all. */
export function writeWhole(dir: string, name: string, content: string): void {
  const tmp = join(dir, `${name}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, join(dir, name));
  syncDir(dir);
}

export function syncDir(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * One private folder per send: `send.json` and the plugin's own copy of each file. Nothing in here is
 * ever a yes: those are in `yes.ts`, and tokens live in memory only.
 */
export class SendStore {
  private readonly root: string;
  /** Sends on disk that `load` could not read. Their files stay for a look by hand. */
  unreadable = 0;

  constructor(dataDir: string) {
    this.root = join(dataDir, "sends");
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    chmodSync(this.root, 0o700);
  }

  dir(id: string): string {
    return join(this.root, id);
  }

  /** Copies a file in under its real name, in a folder of its own so equal names cannot clash. */
  stage(id: string, message: number, index: number, kind: Attachment["kind"], from: string): Attachment {
    const name = basename(from);
    const fromMark = markOf(from); // before the copy, so a change during it counts as one
    if (!existsSync(from) || !statSync(from).isFile()) throw new Error(`attachment not found: ${name}`);
    const dir = join(this.dir(id), "files", String(message), String(index));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, name);
    copyFileSync(from, path);
    chmodSync(path, 0o600);
    return { kind, name, from, fromMark, path, size: statSync(path).size, sha256: hashFile(path), later: false, off: false };
  }

  save(record: SendRecord): void {
    const dir = this.dir(record.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeWhole(dir, "send.json", `${JSON.stringify(record)}\n`);
  }

  dropFiles(id: string): void {
    rmSync(join(this.dir(id), "files"), { recursive: true, force: true });
  }

  remove(id: string): void {
    rmSync(this.dir(id), { recursive: true, force: true });
  }

  load(): SendRecord[] {
    const records: SendRecord[] = [];
    for (const id of readdirSync(this.root)) {
      const file = join(this.root, id, "send.json");
      if (!existsSync(file)) {
        this.remove(id); // staged but never asked: a crash between the copy and the first save
        continue;
      }
      try {
        const record = sendRecord.parse(upgrade(JSON.parse(readFileSync(file, "utf8"))));
        if (record.id === id) records.push(record);
      } catch (err) {
        this.unreadable += 1;
        console.error(`chatbridge approval: cannot read ${file}; left alone`, err);
      }
    }
    return records.sort((a, b) => a.askedAt - b.askedAt);
  }
}
