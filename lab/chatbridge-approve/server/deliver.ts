import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { MailBinding } from "./content";

/** What `chat deliver` reads on stdin: one message. The token travels here, never in the process list. */
export interface DeliverJob {
  token: string;
  profile: string;
  platform: string;
  ref: string;
  chat_id: string;
  /** The name on the card. chatbridge refuses when it knows this chat by another one. */
  chat_name: string | null;
  text: string;
  images: string[];
  files: string[];
  /** The files of this message and of those that follow it, for the project's own check. */
  to_check: { images: string[]; files: string[] };
  /** Set for an email: who it goes to, and how. */
  mail?: MailBinding;
}

const deliverResult = z.object({
  ok: z.boolean(),
  msg_ids: z.array(z.string().nullable()).default([]),
  error: z.string().nullable().default(null),
  /** The sender is certain that the part it stopped at did not go out. */
  not_sent: z.boolean().default(false),
  /** Only when the name on the card was wrong: the right one, for the next look. */
  chat_name: z.string().nullable().optional(),
});
export type DeliverResult = z.infer<typeof deliverResult>;

export interface Deliverer {
  /** Starts the sender. `done` is its answer, or null when it ended without one. */
  run(dir: string, attempt: number, job: DeliverJob): { pid: number | null; done: Promise<DeliverResult | null> };
  /** Waits for a sender that an earlier plugin process started. */
  resume(dir: string, attempt: number, pid: number | null): Promise<DeliverResult | null>;
  /** Has a machine that sleeps wake up for a send at that time. Best effort: a late one is asked again. */
  wakeFor(at: number): void;
}

const POLL_MS = 1000;
/** Longer than any sender's own time limit (30 files at 200 s). Past it, a living pid is someone else's. */
const RESUME_LIMIT_MS = 2 * 60 * 60 * 1000;

const resultPath = (dir: string, attempt: number): string => join(dir, `result-${attempt}.json`);

export function chatBinary(env: NodeJS.ProcessEnv = process.env): string {
  return env.CHATBRIDGE_BIN || join(homedir(), "working/projects/chatbridge/bin/chat");
}

/** The last JSON line of the sender's output. */
function readResult(dir: string, attempt: number): DeliverResult | null {
  let lines: string[];
  try {
    lines = readFileSync(resultPath(dir, attempt), "utf8").trim().split("\n");
  } catch {
    return null;
  }
  for (const line of lines.reverse()) {
    try {
      return deliverResult.parse(JSON.parse(line));
    } catch {
      // not the result line
    }
  }
  return null;
}

/**
 * Runs `chat deliver`. The sender is detached and writes to files, so a plugin reload in the middle of
 * a send neither kills it nor loses its answer.
 */
export class ChatDeliverer implements Deliverer {
  constructor(
    private readonly binary: string,
    /** What the sender finds in its environment besides the plugin's own. */
    private readonly env: Readonly<Record<string, string>> = {},
  ) {}

  run(dir: string, attempt: number, job: DeliverJob): { pid: number | null; done: Promise<DeliverResult | null> } {
    const out = openSync(resultPath(dir, attempt), "w", 0o600);
    const log = openSync(join(dir, `log-${attempt}.txt`), "w", 0o600);
    const child = spawn(this.binary, ["deliver"], { detached: true, stdio: ["pipe", out, log], cwd: homedir(), env: { ...process.env, ...this.env } });
    closeSync(out);
    closeSync(log);
    const done = new Promise<DeliverResult | null>((resolve) => {
      child.once("error", (err) =>
        resolve({ ok: false, msg_ids: [], error: `could not start ${this.binary}: ${err.message}`, not_sent: true }),
      );
      child.once("exit", () => resolve(readResult(dir, attempt)));
    });
    child.stdin?.on("error", () => undefined); // it ended before it read the job; "exit" tells
    child.stdin?.end(JSON.stringify(job));
    child.unref();
    return { pid: child.pid ?? null, done };
  }

  async resume(dir: string, attempt: number, pid: number | null): Promise<DeliverResult | null> {
    for (const end = Date.now() + RESUME_LIMIT_MS; pid !== null && isAlive(pid) && Date.now() < end; ) {
      const result = readResult(dir, attempt);
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS).unref());
    }
    return readResult(dir, attempt);
  }

  wakeFor(at: number): void {
    if (process.platform !== "darwin") return;
    const child = spawn(this.binary, ["wake", String(Math.floor(at / 1000))], { stdio: "ignore", cwd: homedir() });
    child.once("error", (err) => console.error("chatbridge approval: no wake for a scheduled send", err));
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
