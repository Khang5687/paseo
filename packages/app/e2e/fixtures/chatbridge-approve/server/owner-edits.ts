// What the owner changed in the words an agent wrote for him, kept for a talk about how he writes.
import { chmodSync, closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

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
  /** What he told the agent to change in it. Not there when he told it nothing. */
  notes?: string[];
}

/** Of the whole lines. One that a crash tore is no saved text. */
function idsIn(lines: string): string[] {
  return lines.split("\n").flatMap((line) => {
    if (!line.startsWith("{")) return [];
    try {
      return [(JSON.parse(line) as OwnerEdit).id];
    } catch {
      return [];
    }
  });
}

/** So that a new name in it is there after a power cut. */
function syncFolder(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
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
      const lines = this.read();
      if (idsIn(lines).includes(id)) return;
      const words = JSON.stringify({ id, at: new Date(at).toISOString(), source, to, agentText, ownText });
      // A machine that stopped in the middle of a line left it without its end.
      const line = Buffer.from(`${lines === "" || lines.endsWith("\n") ? "" : "\n"}${words}\n`);
      const newFolder = mkdirSync(this.dir, { recursive: true, mode: 0o700 }) !== undefined;
      chmodSync(this.dir, 0o700);
      const fd = openSync(this.file, "a", 0o600);
      try {
        fchmodSync(fd, 0o600);
        // In one write, so a line of another plugin never lands inside it.
        if (writeSync(fd, line) < line.length) throw new Error("the disk is full");
        // The record that says "sent" is on the disk right after this, and then nobody adds the line again.
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (lines === "") syncFolder(this.dir);
      if (newFolder) syncFolder(dirname(this.dir));
    } catch (err) {
      const { code, name } = err as NodeJS.ErrnoException;
      console.error(`owner edits: the changed words of ${id} are not saved (${code ?? name})`);
    }
  }

  count(): number {
    return idsIn(this.read()).length;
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
