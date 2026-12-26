import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncDir, writeWhole } from "./store";

/**
 * The owner's yes to a send that goes out later, one file each. It must outlive a restart, and a `send.json` that
 * someone changed, copied or put back must never count as one. So it is kept apart from the send, and it is a
 * signature over the send's id and all he saw. The file's own place on the disk is signed too: a yes that was copied,
 * or put back from a backup after it was used up, is another file and holds nothing.
 *
 * An agent runs as the same user and could read the key. This stops accidents, not a hostile process.
 */
export class YesBook {
  private readonly dir: string;
  private readonly key: Buffer;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "yes");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    const file = join(dataDir, "yes.key");
    if (!existsSync(file)) writeWhole(dataDir, "yes.key", randomBytes(32).toString("hex"));
    this.key = Buffer.from(readFileSync(file, "utf8"), "hex");
    if (this.key.length !== 32) throw new Error(`${file} is not a key; delete it and every early yes is asked again`);
  }

  /** On disk before it returns. It replaces an older yes to the same send. */
  give(id: string, seen: string): void {
    const fresh = join(this.dir, `${id}.tmp`);
    rmSync(fresh, { force: true }); // a new file, so a new place
    const fd = openSync(fresh, "wx", 0o600);
    try {
      writeFileSync(fd, this.sign(fd, id, seen));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(fresh, join(this.dir, id));
    syncDir(this.dir);
  }

  holds(id: string, seen: string): boolean {
    let fd: number;
    try {
      fd = openSync(join(this.dir, id), "r");
    } catch {
      return false;
    }
    try {
      const kept = readFileSync(fd);
      const right = Buffer.from(this.sign(fd, id, seen));
      return kept.length === right.length && timingSafeEqual(kept, right);
    } finally {
      closeSync(fd);
    }
  }

  /** Uses it up. True for one caller only: the file can be deleted once. */
  take(id: string, seen: string): boolean {
    if (!this.holds(id, seen)) return false;
    try {
      unlinkSync(join(this.dir, id));
    } catch {
      return false;
    }
    syncDir(this.dir); // gone for good before anything starts
    return true;
  }

  drop(id: string): void {
    rmSync(join(this.dir, id), { force: true });
  }

  /** Leaves no yes behind whose send is gone. */
  keepOnly(ids: ReadonlySet<string>): void {
    for (const id of readdirSync(this.dir)) if (!ids.has(id)) this.drop(id);
  }

  private sign(fd: number, id: string, seen: string): string {
    const { ino, birthtimeNs } = fstatSync(fd, { bigint: true });
    return createHmac("sha256", this.key).update(`${ino}:${birthtimeNs}\n${id}\n${seen}`).digest("hex");
  }
}
