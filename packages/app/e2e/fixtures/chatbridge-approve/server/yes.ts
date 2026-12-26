import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { syncDir, writeWhole } from "./store";

/**
 * The owner's yes to a send that goes out later, one file each. It must outlive a restart, and a `send.json` that
 * someone changed, copied or put back must never count as one. So it is kept apart from the send, and it is a
 * signature over the send's id and all he saw. The key's own place on the disk is signed too: a folder that was
 * copied or restored from a backup holds no yes.
 *
 * An agent runs as the same user and could read the key. This stops accidents, not a hostile process.
 */
export class YesBook {
  private readonly dir: string;
  private readonly key: Buffer;
  private readonly place: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "yes");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    const file = join(dataDir, "yes.key");
    if (!existsSync(file)) writeWhole(dataDir, "yes.key", randomBytes(32).toString("hex"));
    this.key = Buffer.from(readFileSync(file, "utf8"), "hex");
    if (this.key.length !== 32) throw new Error(`${file} is not a key; delete it and every early yes is asked again`);
    const { ino, birthtimeNs } = statSync(file, { bigint: true });
    this.place = `${ino}:${birthtimeNs}`;
  }

  /** On disk before it returns. It replaces an older yes to the same send. */
  give(id: string, seen: string): void {
    writeWhole(this.dir, id, this.sign(id, seen));
  }

  holds(id: string, seen: string): boolean {
    let kept: Buffer;
    try {
      kept = readFileSync(join(this.dir, id));
    } catch {
      return false;
    }
    const right = Buffer.from(this.sign(id, seen));
    return kept.length === right.length && timingSafeEqual(kept, right);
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

  private sign(id: string, seen: string): string {
    return createHmac("sha256", this.key).update(`${this.place}\n${id}\n${seen}`).digest("hex");
  }
}
