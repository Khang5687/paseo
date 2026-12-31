import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** `box.json`, which `chat mailbox add` writes. The sign-in lies beside it, and nothing here opens that. */
const mailbox = z.object({
  address: z.string(),
  /** His signature as text, for the card. Null: the box adds one, and nobody kept a copy. */
  signature: z.object({ text: z.string().nullable() }).nullable(),
});
export type Mailbox = z.infer<typeof mailbox>;

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

/** The boxes his emails leave from. Read at each ask, so a new one works at once. */
export class Mailboxes {
  constructor(private readonly dir: string) {}

  /** Throws with the names that are there, for an agent that wrote another one. */
  find(name: string): Mailbox {
    if (NAME.test(name)) {
      try {
        return mailbox.parse(JSON.parse(readFileSync(join(this.dir, name, "box.json"), "utf8")));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`the mailbox ${name} cannot be read. The owner sets it up again with \`chat mailbox add\``);
      }
    }
    throw new Error(`no mailbox ${name} on this machine; it has ${this.names().join(", ") || "none"}`);
  }

  private names(): string[] {
    try {
      return readdirSync(this.dir).filter((name) => NAME.test(name));
    } catch {
      return [];
    }
  }
}
