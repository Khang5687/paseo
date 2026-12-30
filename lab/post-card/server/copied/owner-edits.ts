// What the owner changed in the words an agent wrote for him, kept for a talk about how he writes.
import { chmodSync, closeSync, fchmodSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Of every plugin on this machine that shows him a text to check. Agents read it for that talk. */
export const OWNER_EDITS = join(homedir(), ".local", "share", "owner-edits");

export interface OwnerEdit {
  /** The record and the number of the message in it. */
  id: string;
  /** When it was known to be out. */
  at: number;
  /** The app or the site. */
  source: string;
  /** Who it went to, as the card named it. */
  to: string;
  agentText: string;
  ownText: string;
}

/** One line of JSON per message. Private, and only on this machine. Other plugins add to the same file. */
export class EditBook {
  private readonly file: string;

  constructor(private readonly dir: string) {
    this.file = join(dir, "edits.jsonl");
  }

  /** Each id once. A failure is only logged, and never with his words: the message is out already. */
  add({ id, at, source, to, agentText, ownText }: OwnerEdit): void {
    try {
      const start = `{"id":${JSON.stringify(id)},`;
      const lines = this.read();
      if (`\n${lines}`.includes(`\n${start}`)) return;
      const rest = JSON.stringify({ at: new Date(at).toISOString(), source, to, agentText, ownText });
      // A machine that stopped in the middle of a line left it without its end.
      const line = Buffer.from(`${lines === "" || lines.endsWith("\n") ? "" : "\n"}${start}${rest.slice(1)}\n`);
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      chmodSync(this.dir, 0o700);
      const fd = openSync(this.file, "a", 0o600);
      try {
        fchmodSync(fd, 0o600);
        // In one write, so a line of another plugin never lands inside it.
        if (writeSync(fd, line) < line.length) throw new Error("the disk is full");
      } finally {
        closeSync(fd);
      }
    } catch (err) {
      const { code, name } = err as NodeJS.ErrnoException;
      console.error(`owner edits: the changed words of ${id} are not saved (${code ?? name})`);
    }
  }

  count(): number {
    return this.read()
      .split("\n")
      .filter((line) => line.startsWith("{") && line.endsWith("}")).length;
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }

  private read(): string {
    try {
      return readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw err;
    }
  }
}
