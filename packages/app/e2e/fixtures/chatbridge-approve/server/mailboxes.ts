import { createHmac } from "node:crypto";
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

  /**
   * Tells the email sender that this yes is the plugin's. The sender finds the plugin by a port, and an agent could name
   * another one, with a server on it that says yes to all.
   */
  prove(name: string, token: string): string {
    this.find(name); // a good name, of a box that is there
    return createHmac("sha256", Buffer.from(readFileSync(join(this.dir, name, "card.key"), "utf8"), "hex")).update(token).digest("hex");
  }

  private names(): string[] {
    try {
      return readdirSync(this.dir).filter((name) => NAME.test(name));
    } catch {
      return [];
    }
  }
}
