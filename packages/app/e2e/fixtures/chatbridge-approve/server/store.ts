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
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { messageState } from "../shared/approval";
import { hashFile } from "./digest";

const attachment = z.object({
  kind: z.enum(["image", "file"]),
  name: z.string(),
  /** Where the agent had it. An allow-once tap covers this path. */
  from: z.string(),
  /** The plugin's copy. Null on an allow card: the file may not exist yet. */
  path: z.string().nullable(),
  size: z.number().nullable(),
  sha256: z.string().nullable(),
});
export type Attachment = z.infer<typeof attachment>;

const sendMessage = z.object({
  text: z.string(),
  /** What the agent wrote, when the owner changed it. */
  originalText: z.string().nullable(),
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

export const sendRecord = z.object({
  v: z.literal(2),
  id: z.string(),
  kind: z.enum(["send", "allow"]),
  platform: z.string(),
  /** The chat as chatbridge stores it; its send list is checked against this once more at the tap. */
  ref: z.string(),
  /** The id the message goes to and the token is bound to. */
  chatId: z.string(),
  chatName: z.string().nullable(),
  profile: z.string(),
  agentId: z.string().nullable(),
  qid: z.string().nullable(),
  plannedAt: z.number().nullable(),
  /** They go out in this order, the next only when the one before is known to be out. */
  messages: z.array(sendMessage).min(1),
  askedAt: z.number(),
  state: z.enum([
    "waiting",
    "sending",
    "sent",
    "allowed",
    "failed",
    "unknown",
    "missed",
    "declined",
    "withdrawn",
    "used",
    "lapsed",
  ]),
  stateAt: z.number(),
  /** How many times a sender started, over all messages. */
  attempts: z.number(),
  error: z.string().nullable(),
  allowedUntil: z.number().nullable(),
  /** The owner took the finished card away. */
  closed: z.boolean(),
  /** Runs on an allow-once tap; the command that asked waits for the result itself. */
  ahead: z.boolean(),
  /** What the asking agent still has to hear. */
  notices: z.array(z.object({ id: z.string(), text: z.string(), at: z.number(), done: z.boolean() })),
});
export type SendRecord = z.infer<typeof sendRecord>;

/** A send written before a card could hold several messages. */
function upgrade(json: { v?: unknown; [field: string]: unknown }): unknown {
  if (json.v !== 1) return json;
  const { text, originalText, attachments, attempt, maybeOut, msgIds, parts, ...rest } = json;
  const state = messageState.catch("waiting").parse(json.state);
  return {
    ...rest,
    v: 2,
    attempts: (attempt as { n: number } | null)?.n ?? 0,
    messages: [{ text, originalText, attachments, state, attempt, maybeOut, error: json.error, msgIds, parts }],
  };
}

/**
 * One private folder per send: `send.json` and the plugin's own copy of each file. Nothing in here is
 * ever a yes; tokens and allow-once taps live in memory only.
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

  /** Copies the files in under their real names, each in a folder of its own so equal names cannot clash. */
  stage(id: string, message: number, sources: readonly { kind: "image" | "file"; path: string }[]): Attachment[] {
    return sources.map(({ kind, path: from }, index) => {
      const name = basename(from);
      if (!existsSync(from) || !statSync(from).isFile()) throw new Error(`attachment not found: ${name}`);
      const dir = join(this.dir(id), "files", String(message), String(index));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, name);
      copyFileSync(from, path);
      chmodSync(path, 0o600);
      return { kind, name, from, path, size: statSync(path).size, sha256: hashFile(path) };
    });
  }

  /** On disk before it returns, whole or not at all. */
  save(record: SendRecord): void {
    const dir = this.dir(record.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, "send.json.tmp");
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(record)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(dir, "send.json"));
    const dirFd = openSync(dir, "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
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
