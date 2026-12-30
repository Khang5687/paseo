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
import { hashFile } from "./copied/digest";
import { cardState, fileKind } from "../shared/post";

const postFile = z.object({
  kind: fileKind,
  name: z.string(),
  seconds: z.number().nullable(),
  /** The plugin's copy. */
  path: z.string(),
  size: z.number(),
  sha256: z.string(),
});
export type PostFile = z.infer<typeof postFile>;

export interface FileSource {
  kind: z.infer<typeof fileKind>;
  path: string;
  seconds: number | null;
}

export const postRecord = z.object({
  v: z.literal(1),
  id: z.string(),
  site: z.string(),
  to: z.string().nullable(),
  where: z.string().nullable(),
  page: z.string(),
  title: z.string().nullable(),
  theirWords: z.string().nullable(),
  liveText: z.string().nullable(),
  against: z.string().nullable(),
  wish: z.string().nullable(),
  text: z.string(),
  /** What the agent wrote, when the owner changed it. */
  agentText: z.string().nullable(),
  /** Older records have none of these four. */
  asIs: z.boolean().default(false),
  rewritten: z.enum(["done", "no-answer"]).nullable().default(null),
  /** How often he wrote notes, so an edit for older ones is known. */
  rounds: z.number().default(0),
  /** What he told the agent in them, for the texts to learn from. */
  notes: z.array(z.string()).default([]),
  files: z.array(postFile),
  /** Goes up with each text for the same post. */
  version: z.number(),
  agentId: z.string().nullable(),
  notBefore: z.number().nullable(),
  askedAt: z.number(),
  state: z.enum([...cardState.options, "declined", "withdrawn"]),
  stateAt: z.number(),
  /** How many times an agent took the text to post it. */
  attempts: z.number(),
  /** A try ended without anyone knowing how. Stays until someone looked at the page. */
  maybeOut: z.boolean(),
  error: z.string().nullable(),
  link: z.string().nullable(),
  onPage: z.string().nullable(),
  /** The words he changes are kept once it is out, to learn how he writes. Older records do not say it. */
  learn: z.boolean().default(true),
  /** The owner took the finished card away. */
  closed: z.boolean(),
  /** What the agent still has to hear. Only the last one: an older one is no longer true. */
  notice: z.object({ id: z.string(), text: z.string(), at: z.number() }).nullable(),
  notices: z.number(),
});
export type PostRecord = z.infer<typeof postRecord>;

/** One private folder per post: `post.json` and the plugin's own copy of each file. Nothing in here is ever a yes. */
export class PostStore {
  private readonly root: string;
  /** Posts on disk that `load` could not read. They stay for a look by hand. */
  unreadable = 0;

  constructor(dataDir: string) {
    this.root = join(dataDir, "posts");
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    chmodSync(this.root, 0o700);
  }

  private dir(id: string): string {
    return join(this.root, id);
  }

  /** Copies the files in under their real names, each in a folder of its own so equal names cannot clash. */
  stage(id: string, version: number, sources: readonly FileSource[]): PostFile[] {
    return sources.map(({ kind, path: from, seconds }, index) => {
      const name = basename(from);
      if (!existsSync(from) || !statSync(from).isFile()) throw new Error(`file not found: ${name}`);
      const dir = join(this.dir(id), "files", String(version), String(index));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, name);
      copyFileSync(from, path);
      chmodSync(path, 0o600);
      return { kind, name, seconds, path, size: statSync(path).size, sha256: hashFile(path) };
    });
  }

  /** On disk before it returns, whole or not at all. */
  save(record: PostRecord): void {
    const dir = this.dir(record.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, "post.json.tmp");
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(record)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(dir, "post.json"));
    const dirFd = openSync(dir, "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  }

  dropVersion(id: string, version: number): void {
    rmSync(join(this.dir(id), "files", String(version)), { recursive: true, force: true });
  }

  remove(id: string): void {
    rmSync(this.dir(id), { recursive: true, force: true });
  }

  load(): PostRecord[] {
    const records: PostRecord[] = [];
    for (const id of readdirSync(this.root)) {
      const file = join(this.root, id, "post.json");
      if (!existsSync(file)) {
        this.remove(id); // staged but never asked: a crash between the copy and the first save
        continue;
      }
      try {
        const record = postRecord.parse(JSON.parse(readFileSync(file, "utf8")));
        if (record.id === id) records.push(record);
      } catch (err) {
        this.unreadable += 1;
        console.error(`post card: cannot read ${file}; left alone`, err);
      }
    }
    return records.sort((a, b) => a.askedAt - b.askedAt);
  }
}
